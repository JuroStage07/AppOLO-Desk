import React, { useContext, useEffect, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  BarChart3,
  CalendarClock,
  ClipboardList,
  Lock,
  CheckSquare,
  Star,
  Wrench,
} from "lucide-react";
import { AuthCtx } from "../../../auth/AuthProvider";
import { canAccessByRoleOrPermission } from "../../../config/permissions";
import {
  Badge,
  Brand,
  Container,
  GhostButton,
  Hero,
  Main,
  ModuleCard,
  ModuleGrid,
  Shell,
  Topbar,
  useToast,
} from "../../../components/ui";
import usePinnedModules from "../../../hooks/usePinnedModules";
import useOtAccess from "../../../hooks/useOtAccess";
import { OT_ANY_PERMS } from "../../../config/otAccess";

export default function OTsHubMantenimiento() {
  const nav = useNavigate();
  const toast = useToast();
  const { permisos, loading, role, profile } = useContext(AuthCtx);
  const { isPinned, togglePin } = usePinnedModules("mantenimiento");
  const ot = useOtAccess();
  const canAccess = canAccessByRoleOrPermission(
    { role, permisos, profile },
    { anyPerms: OT_ANY_PERMS }
  );

  useEffect(() => {
    if (loading) return;
    if (!canAccess) {
      toast.error("No tenés permisos para acceder a este módulo.");
      nav(-1);
    }
  }, [loading, canAccess, nav, toast]);

  const go = (path) => nav(path);

  const modules = useMemo(
    () => [
      {
        key: "dashboard",
        title: "Dashboard OTs",
        desc: "Métricas por período: volumen, estados, líderes y días de baja demanda.",
        path: "/mantenimiento/ots/dashboard",
        icon: BarChart3,
        tag: "OT",
      },
      {
        key: "gestion",
        title: "Gestión de OT",
        desc: "Tablero: pendientes, en proceso y en revisión. Arrastrá y asigná responsables.",
        path: "/mantenimiento/OTsPage",
        icon: ClipboardList,
        tag: "OT",
      },
      {
        key: "programado",
        title: "Mantenimiento programado",
        desc: "OTs preventivas con fecha, responsable y subtareas. Se activan solas al llegar el deadline.",
        path: "/mantenimiento/ots/programado",
        icon: CalendarClock,
        tag: "OT",
      },
      {
        key: "finalizadas",
        title: "OT finalizadas",
        desc: "Órdenes de trabajo ya cerradas o finalizadas para consulta.",
        path: "/mantenimiento/ots/finalizadas",
        icon: CheckSquare,
        tag: "OT",
      },
      {
        key: "mis-ots",
        title: "Mis OTs",
        desc: "Las OTs que vos solicitaste: en qué van y, al terminar, calificá el trabajo.",
        path: "/mis-ots",
        icon: ClipboardList,
        tag: "Solicitante",
      },
      {
        key: "calidad",
        title: "Calidad del trabajo",
        desc: "Calificaciones de los solicitantes: promedio mensual, técnicos, comentarios y Excel.",
        path: "/mantenimiento/ots/calidad",
        icon: Star,
        tag: "Reporte",
      },
    ].filter((m) =>
      m.key === "mis-ots" ? true : m.key === "programado" ? ot.programado : m.key === "calidad" ? ot.full || ot.finalizar || ot.gestionar : ot.ver
    ),
    [ot.programado, ot.ver, ot.full, ot.finalizar, ot.gestionar]
  );

  if (!canAccess) return null;

  return (
    <Shell>
      <Topbar>
        <Brand
          icon={Wrench}
          title="Mantenimiento"
          subtitle="Órdenes de trabajo"
          onClick={() => go("/mantenimiento")}
        />
        <Topbar.Right>
          <GhostButton icon={ArrowLeft} onClick={() => go("/mantenimiento")}>
            Mantenimiento
          </GhostButton>
        </Topbar.Right>
      </Topbar>

      <Main>
        <Container>
          <Hero
            kicker="Centro de control"
            title="Submódulos"
            subtitle="Elegí si trabajás el tablero operativo o consultás OT ya finalizadas."
            badge={<Badge icon={Lock}>Órdenes de trabajo</Badge>}
          />

          <ModuleGrid>
            {modules.map((m) => (
              <ModuleCard
                key={m.key}
                title={m.title}
                desc={m.desc}
                icon={m.icon}
                tag={m.tag}
                tone="accent"
                href={m.path}
                onClick={() => go(m.path)}
                pinned={isPinned(m.path)}
                onTogglePin={() => togglePin(m.title, m.path)}
              />
            ))}
          </ModuleGrid>
        </Container>
      </Main>
    </Shell>
  );
}
