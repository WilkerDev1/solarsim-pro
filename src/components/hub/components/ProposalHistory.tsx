import { authorizeProposal } from "../../../../shared/permissions";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ProjectSimulation } from "../../../types";
import type { ProjectHistoryEntry } from "../../../../shared/projectHistory";
import { useSimulationStore } from "../../../store/useSimulationStore";
import { SyncService } from "../../../services/syncService";
import { ownsProject } from "../../../store/sync/projectReconciliation";
import { canEditCommercial } from "../../../features/proposals/commercial";
import { useCloudAccess } from "../../../features/session/useCloudAccess";
import { groupHistoryChanges, historyDate, historyEntrySummary } from "../../../features/projectHistory/describeHistory";
import { InfoTip } from "../../simulator/params/ui/InfoTip";
import { confirmAction } from "../../common/confirmAction";

/** Cambios que se ven sin desplegar; el resto queda tras «Ver todos». */
const VISIBLE_LINES = 6;

type Load = { status: "idle" | "loading" | "ready" | "error"; error?: string };

/**
 * Historial de cambios de la propuesta, guardado en la nube (migración 018): quién cambió qué y cuándo, con el antes →
 * después de cada campo, y «Restaurar a este punto». Se descarga solo al abrir esta pestaña, por páginas; nunca viaja con
 * la sincronización.
 */
export function ProposalHistory({ project }: { project: ProjectSimulation }) {
  const syncSettings = useSimulationStore((s) => s.syncSettings);
  const restoreProjectFromHistory = useSimulationStore((s) => s.restoreProjectFromHistory);
  const access = useCloudAccess();
  const [entries, setEntries] = useState<ProjectHistoryEntry[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [load, setLoad] = useState<Load>({ status: "idle" });
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [feedback, setFeedback] = useState("");
  const [restoring, setRestoring] = useState<string | null>(null);
  const request = useRef(0);
  const inCloud = !!syncSettings.currentUser && ownsProject(project, syncSettings.serverUrl, syncSettings.currentUser.organizationId) && (project.baseVersion ?? 0) > 0;
  // Volver a un punto anterior cambia el contenido: con el bloqueo de un ADMIN, solo un ADMIN (ADR 0016).
  const restoreDecision = authorizeProposal(syncSettings.currentUser, "restoreHistory", { isDeleted: !!project.isDeleted, lock: project.lock });
  const canRestore = canEditCommercial(project, syncSettings) && restoreDecision.ok && !!syncSettings.currentUser && project.syncStatus === "synced";

  const fetchPage = useCallback(async (from: string | null) => {
    if (!access.ok) return;
    const id = ++request.current;
    setLoad({ status: "loading" });
    const page = await SyncService.getProjectHistory(access.serverUrl, access.token, project.id, from);
    if (id !== request.current) return;
    if (!page.success) return setLoad({ status: "error", error: page.error });
    setEntries((current) => (from ? [...current, ...page.entries] : page.entries));
    setCursor(page.nextCursor);
    setLoad({ status: "ready" });
  }, [access.ok, access.ok ? access.token : "", access.ok ? access.serverUrl : "", project.id]);

  // Primera página al abrir la pestaña y otra vez cuando la propuesta cambia de versión (una edición ya confirmada).
  useEffect(() => {
    if (inCloud && access.ok) void fetchPage(null);
  }, [inCloud, access.ok, project.version, fetchPage]);

  const restore = async (entry: ProjectHistoryEntry) => {
    const confirmed = await confirmAction({
      title: "Restaurar a este punto",
      message: `La propuesta volverá a como estaba el ${historyDate(entry.updatedAt)} (versión ${entry.version}). Se guarda como un cambio más del historial, así que podrás volver a la versión actual. El seguimiento comercial, el grupo, el cliente vinculado y la carpeta no cambian.`,
      confirmLabel: "Restaurar",
    });
    if (!confirmed) return;
    setRestoring(entry.id);
    setFeedback("");
    const result = await restoreProjectFromHistory(project.id, entry.id);
    setRestoring(null);
    setFeedback(result.success ? `Propuesta restaurada al punto del ${historyDate(entry.updatedAt)}.` : result.error || "No se pudo restaurar.");
  };

  const toggle = (id: string) => setExpanded((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const header = (
    <header className="summary-section-actions">
      <div>
        <h2>Historial de cambios</h2>
        <p>Cada cambio guardado en la nube: quién, cuándo y qué cambió.</p>
      </div>
      <InfoTip text="Se registra cada cambio que llega a la nube desde cualquier equipo, la web o un agente. Las ediciones seguidas de una misma persona se agrupan en una entrada. Las últimas 100 entradas se pueden restaurar." />
    </header>
  );

  if (!inCloud || !access.ok) {
    const message = !syncSettings.currentUser
      ? "El historial de cambios se guarda en la nube. Inicia sesión para consultarlo."
      : !inCloud
        ? "Esta propuesta aún no está en la nube: su historial empieza cuando se sincronice."
        : access.ok ? "" : access.message;
    return (
      <section className="summary-section proposal-history">
        {header}
        <p className="summary-note" role="status">{message}</p>
      </section>
    );
  }

  return (
    <section className="summary-section proposal-history" aria-busy={load.status === "loading"}>
      {header}
      {feedback && <p className="proposal-history-feedback" role="status">{feedback}</p>}
      {load.status === "error" && (
        <div className="proposal-history-error" role="status">
          <p>No se pudo cargar el historial. {load.error}</p>
          <button type="button" onClick={() => void fetchPage(null)}>Reintentar</button>
        </div>
      )}
      {load.status === "ready" && !entries.length && <p className="summary-note">Sin cambios registrados todavía.</p>}
      <ol className="history-timeline">
        {entries.map((entry, index) => {
          const groups = groupHistoryChanges(entry.changes);
          const lines = groups.reduce((sum, group) => sum + group.lines.length, 0);
          const open = expanded.has(entry.id) || lines <= VISIBLE_LINES;
          let shown = 0;
          // La entrada más reciente describe la versión que ya está abierta: no hay nada que restaurar.
          const current = index === 0 && entry.version === (project.baseVersion ?? project.version);
          return (
            <li key={entry.id} className={`history-entry history-entry--${entry.kind}`}>
              <span className="history-dot" aria-hidden="true" />
              <div className="history-entry-body">
                <div className="history-entry-head">
                  <div>
                    <strong>{historyEntrySummary(entry)}</strong>
                    <p>
                      {entry.authorName}
                      {entry.source === "agent" ? " · vía agente" : ""} · <time dateTime={entry.updatedAt}>{historyDate(entry.updatedAt)}</time> · v{entry.version}
                    </p>
                  </div>
                  {current ? (
                    <span className="history-current">Versión actual</span>
                  ) : entry.restorable ? (
                    <button type="button" disabled={!canRestore || restoring !== null} onClick={() => void restore(entry)}
                      title={canRestore ? undefined : !restoreDecision.ok && restoreDecision.code === "proposal_locked" ? restoreDecision.message : "Solo quien puede editar, con la propuesta sincronizada y fuera de la papelera."}>
                      {restoring === entry.id ? "Restaurando…" : "Restaurar a este punto"}
                    </button>
                  ) : (
                    <span className="history-current" title="Fuera de la retención: se conservan las últimas 100 instantáneas.">Solo lectura</span>
                  )}
                </div>
                {groups.length > 0 && (
                  <div className="history-changes">
                    {groups.map((group) => {
                      const visible = open ? group.lines : group.lines.slice(0, Math.max(0, VISIBLE_LINES - shown));
                      shown += visible.length;
                      if (!visible.length) return null;
                      return (
                        <div key={group.section} className="history-group">
                          <h3>{group.title}</h3>
                          <ul>
                            {visible.map((line) => (
                              <li key={line.key}>
                                <span className="history-field">{line.label}</span>
                                {line.op === "added" ? (
                                  <span className="history-values"><em>Añadido:</em> <ins>{line.after}</ins></span>
                                ) : line.op === "removed" ? (
                                  <span className="history-values"><em>Quitado:</em> <del>{line.before}</del></span>
                                ) : (
                                  <span className="history-values"><del>{line.before}</del><span aria-label="cambia a"> → </span><ins>{line.after}</ins></span>
                                )}
                              </li>
                            ))}
                          </ul>
                        </div>
                      );
                    })}
                    {lines > VISIBLE_LINES && (
                      <button type="button" className="history-more" aria-expanded={open} onClick={() => toggle(entry.id)}>
                        {open ? "Ver menos" : `Ver los ${lines} cambios`}
                      </button>
                    )}
                    {entry.changeCount > entry.changes.length && (
                      <p className="summary-note">Y {entry.changeCount - entry.changes.length} cambios más sin detallar.</p>
                    )}
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {load.status === "loading" && <p className="summary-note" role="status">Cargando historial…</p>}
      {cursor && load.status !== "loading" && (
        <button type="button" className="history-load-more" onClick={() => void fetchPage(cursor)}>Cargar más</button>
      )}
    </section>
  );
}
