// sum-ocr — lee con IA la foto de una lista de compra de suministros.
//
// POST { orden_id, imagen: "data:image/jpeg;base64,..." }  (Authorization: Bearer <sesión AppOLO>)
// → { propuesta }  (no escribe nada: la persona revisa y confirma con la RPC
//   sum_compra_reportar, y el admin valida la recepción después).
//
// Seguridad: verify_jwt activo. Lee la orden con el JWT del usuario, así que la
// RLS de sum_ordenes (alcance país/compañía/almacén + permiso de compras)
// decide si puede verla. La imagen solo se manda al modelo; no se guarda acá.
//
// Secrets: OPENAI_API_KEY; opcional SUM_OCR_MODEL (por defecto gpt-4o).

import { createClient } from "npm:@supabase/supabase-js@2";
import { ESQUEMA, armarPropuesta, prompt, type Lectura, type Renglon } from "./lib.ts";

const MODEL = Deno.env.get("SUM_OCR_MODEL") || "gpt-4o";
const MAX_BYTES = 8 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Método no permitido" }, 405);

  const auth = req.headers.get("Authorization") || "";
  if (!auth.startsWith("Bearer ")) return json({ error: "Falta la sesión." }, 401);
  const apiKey = Deno.env.get("OPENAI_API_KEY");
  if (!apiKey) return json({ error: "La lectura con IA no está configurada." }, 503);

  let body: { orden_id?: string; imagen?: string };
  try {
    body = await req.json();
  } catch {
    return json({ error: "Cuerpo inválido." }, 400);
  }
  const ordenId = String(body.orden_id || "");
  const imagen = String(body.imagen || "");
  if (!UUID.test(ordenId)) return json({ error: "Orden inválida." }, 400);
  if (!/^data:image\/(jpeg|png|webp);base64,/.test(imagen)) return json({ error: "Mandá la foto como JPG, PNG o WEBP." }, 400);
  if (imagen.length * 0.75 > MAX_BYTES) return json({ error: "La foto es muy pesada (máximo 8 MB)." }, 413);

  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: auth } },
    auth: { persistSession: false },
  });
  const { data: orden, error: eo } = await sb.from("sum_ordenes").select("id, numero, estado").eq("id", ordenId).maybeSingle();
  if (eo) return json({ error: "No se pudo leer la orden." }, 500);
  if (!orden) return json({ error: "La orden no existe o no tenés permiso de compras." }, 404);
  const { data: filas, error: el } = await sb
    .from("sum_orden_lineas")
    .select("id, renglon, cantidad_comprar, articulo:sum_articulos(nombre, unidad)")
    .eq("orden_id", ordenId)
    .gt("cantidad_comprar", 0)
    .order("renglon");
  if (el) return json({ error: "No se pudieron leer los renglones." }, 500);
  const renglones: Renglon[] = (filas || []).map((f: any) => ({
    id: f.id, renglon: f.renglon, cantidad_comprar: Number(f.cantidad_comprar),
    nombre: f.articulo?.nombre || "", unidad: f.articulo?.unidad || "",
  }));
  if (!renglones.length) return json({ error: "La orden no tiene nada para comprar." }, 400);
  const numero = `OC-${String(orden.numero).padStart(6, "0")}`;

  const r = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: MODEL,
      temperature: 0,
      response_format: { type: "json_schema", json_schema: ESQUEMA },
      messages: [
        { role: "system", content: "Leés formularios impresos llenados a mano. Respondés solo con el JSON pedido." },
        {
          role: "user",
          content: [
            { type: "text", text: prompt(numero, renglones) },
            { type: "image_url", image_url: { url: imagen, detail: "high" } },
          ],
        },
      ],
    }),
  });
  if (!r.ok) {
    const detalle = await r.text().catch(() => "");
    console.error("openai", r.status, detalle.slice(0, 500));
    return json({ error: r.status === 429 ? "La IA está saturada; probá en un minuto." : "La IA no pudo leer la foto." }, 502);
  }
  const out = await r.json();
  let lectura: Lectura;
  try {
    lectura = JSON.parse(out?.choices?.[0]?.message?.content || "{}");
  } catch {
    return json({ error: "La IA devolvió una respuesta inválida." }, 502);
  }
  return json({ propuesta: armarPropuesta(numero, renglones, lectura), modelo: MODEL, uso: out?.usage || null });
});
