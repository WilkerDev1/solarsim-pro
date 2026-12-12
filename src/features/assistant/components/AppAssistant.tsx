import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { MessageCircle, X, Maximize2, Minimize2, RotateCcw, Settings, SquarePen, Pencil } from 'lucide-react';
import { aiReady, type AiAccess } from '../../ai/aiAccess';
import { useAiAccess } from '../../ai/aiClient';
import { isAdminRole } from '../../../../shared/permissions';
import { useSimulationStore } from '../../../store/useSimulationStore';
import { accessHold } from '../../session/accessGate';
import { useShallow } from 'zustand/react/shallow';
import { assistantOwner } from '../tools';
import { assistantComposerState, assistantPanelKey, assistantProjectId, assistantVisibleIn } from '../assistantScope';
import { ChatMessage } from './ChatMessage';
import { ChatComposer, ScrollToLatest } from './ChatComposer';
import { assistantErrorGuide, useChatAnnouncement, useStickToBottom } from '../chatUi';
import { AssistantTurnDetails } from './AssistantTurnDetails';
import { assistantSession, voiceUnavailableMessage, type AssistantSession, type SessionAssistantMessage } from '../session/assistantSession';
import { assistantPanelLayout, draggedAssistantWidth, type AssistantPanelLayout } from '../panelLayout';
import { assistantBadge, assistantPanelBlock, turnVisibleText } from '../panelState';
import { useQuotationsFeature } from '../../application/quotationsFeature';
import type { LlmClient } from '../../../services/llm/types';
import { AssistantMenu } from './AssistantMenu';
import { buildChatExport, chatExportFileName } from '../chatExport';
import { listAssistantToolset } from '../../agentTools/appAssistant/toolset';
import { buildSystemInstruction } from '../../agentTools/appAssistant/instructions';
import type { AiProvider } from '../../../../shared/organizationAi';
import { activeAiModel } from '../../../store/slices/aiSlice';
import { CLIENT_VERSION } from '../../../services/clientIdentity';
import { useVoiceNote } from '../voice/useVoiceNote';
import { VOICE_NOTE_LIMITS } from '../../../services/llm/transcription';
// Los estilos (`../assistantStyles`) los carga quien monta el panel, junto a este módulo: así las suites lo importan sin CSS.
import { useShellMode } from '../../shell/useShellMode';
import type { MobileSurface } from '../../shell/shellMode';
import { AssistantHome, AssistantHomePrompts } from './AssistantHome';
import { AgentLiveStatus, TurnTrace } from './AgentStates';
import { turnActivity, turnStepsOf } from '../agentActivity';
import { assistantToolLabel, isWriteTool } from '../session/assistantSession';
import { chatFileName } from '../chatFiles';

// Panel del asistente único (F4 → F5b): pinta la sesión (`session/assistantSession.ts`), que vive fuera de React. Se monta una
// vez por espacio de trabajo/sesión (`assistantPanelKey`) y está en todas las vistas de trabajo. En el simulador, el resumen
// y el PDF se acopla como columna derecha redimensionable cuando al contenido le quedan al menos 640 px
// (`assistantPanelLayout`, puro); si no, y en el resto de vistas, flota. Acoplar o flotar es el mismo elemento con otra clase:
// no se remonta. Se puede escribir mientras trabaja (la sesión encola y entrega al terminar el paso); cerrarlo no cancela
// («Detener» es aparte) y el botón muestra una insignia discreta con trabajo en curso o cambios sin ver.
// En el shell móvil (web con menos de 1024 px) el mismo elemento ocupa la pantalla (`fullscreen`): es la pantalla principal,
// con la portada `AssistantHome` mientras la conversación está vacía; al pasar a una vista se oculta sin desmontarse.

const PROJECT_SUGGESTIONS = ['Ponle baterías a esta propuesta', 'Resume esta propuesta y sus supuestos', '¿Por qué el ahorro del primer año es este?'];
const GLOBAL_SUGGESTIONS = ['Crea una propuesta', 'Muestra mis propuestas más recientes', 'Busca baterías de litio en el inventario'];

/** Qué sale del equipo y qué se confirma: al pie del compositor en escritorio y en «Más opciones» a pantalla completa. */
const privacyNote = (provider: AiProvider) => `Solo se consulta el espacio actual. ${provider === 'anthropic'
  ? 'Texto, archivos adjuntos y resultados de las herramientas se envían a Anthropic Claude; las notas de voz, a Google Gemini para transcribirlas.'
  : 'Texto, archivos adjuntos, notas de voz y resultados de las herramientas se envían a Google Gemini.'} Los cambios dentro de una propuesta se aplican al momento y se pueden deshacer; catálogo, estados, papelera y lo compartido piden confirmación (Ajustes → Agentes e IA).`;

/** El Markdown de la conversación actual con su registro (exportación para depurar): lee la sesión y los Ajustes de ahora. */
function currentChatExport(session: AssistantSession, project?: { client: { projectId?: string; name: string } }): string {
  const s = useSimulationStore.getState();
  const tools = listAssistantToolset();
  return buildChatExport(session.getState().messages, {
    exportedAt: new Date().toISOString(), appVersion: CLIENT_VERSION, model: activeAiModel(s),
    ...(s.voiceInputEnabled !== false ? { transcriptionModel: s.transcriptionModel } : {}),
    permissionProfile: s.agentPolicy.appAssistantProfile, view: s.activeView,
    ...(project ? { proposal: `${project.client.projectId ?? ''} ${project.client.name}`.trim() } : {}),
    systemInstruction: buildSystemInstruction('app-assistant', { tools }),
    tools: tools.map((tool) => ({ name: tool.name, kind: tool.kind, title: tool.title })),
  });
}

function downloadText(fileName: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Opciones de `agentActivity` con los datos reales de la sesión: títulos de herramientas y nombres de archivos del chat. */
const activityOptions = (turnFiles: readonly string[]) => ({ label: assistantToolLabel, isWrite: isWriteTool, resolveFileName: chatFileName, turnFiles });

const useSession = (session: AssistantSession) => useSyncExternalStore(session.subscribe, session.getState, session.getState);

/** Ancho de la ventana, al día con los cambios de tamaño. */
function useViewportWidth(): number {
  const [width, setWidth] = useState(() => (typeof window === 'undefined' ? 1280 : window.innerWidth));
  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return width;
}

/**
 * Hora actual para la caducidad de las confirmaciones pendientes: solo late (cada 30 s) mientras hay alguna pendiente, para
 * que una tarjeta se vea caducada sin tener que pulsarla.
 */
function useNowWhile(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

/** Borde izquierdo de la columna acoplada: arrastrar o flechas (24 px; Inicio vuelve al ancho de fábrica). */
function DockResizeHandle({ session, layout }: { session: AssistantSession; layout: AssistantPanelLayout }) {
  const drag = useRef<{ x: number; width: number } | null>(null);
  useEffect(() => {
    const move = (e: PointerEvent) => { if (drag.current) session.setPanelWidth(draggedAssistantWidth(drag.current.width, drag.current.x, e.clientX, layout)); };
    const end = () => { drag.current = null; };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
    };
  }, [session, layout]);
  return (
    <div
      className="assistant-dock-resize"
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label="Cambiar ancho del asistente"
      aria-valuemin={layout.minWidth}
      aria-valuemax={layout.maxWidth}
      aria-valuenow={layout.width}
      onPointerDown={(e) => { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); drag.current = { x: e.clientX, width: layout.width }; }}
      onKeyDown={(e) => {
        if (e.key === 'Home') { e.preventDefault(); session.setPanelWidth(undefined); }
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          session.setPanelWidth(draggedAssistantWidth(layout.width, 0, e.key === 'ArrowLeft' ? -24 : 24, layout));
        }
      }}
    />
  );
}

export function AssistantPanel({ projectId, belowToolbar, layout, surface = 'chat' }: { projectId?: string; belowToolbar?: boolean; layout: AssistantPanelLayout; surface?: MobileSurface }) {
  const session = assistantSession();
  const ai = useSession(session);
  const picker = useRef<(() => void) | null>(null);
  const state = useSimulationStore(useShallow((s) => ({ projects: s.projects, isSettingsModalOpen: s.isSettingsModalOpen, isAIDatasheetModalOpen: s.isAIDatasheetModalOpen, isAIPriceCatalogModalOpen: s.isAIPriceCatalogModalOpen, isNewProjectModalOpen: s.isNewProjectModalOpen, activeConflict: s.activeConflict, isTrashActive: s.isTrashActive, openSettingsModal: s.openSettingsModal, agentActivity: s.agentActivity, pendingAgentActions: s.pendingAgentActions, voiceInputEnabled: s.voiceInputEnabled, held: !!accessHold(s) })));
  const access = useAiAccess();
  // Las notas de voz se transcriben siempre con Gemini, aunque se converse con Claude.
  const voiceAccess = useAiAccess('gemini');
  const aiProvider = access.provider;
  const admin = useSimulationStore((s) => isAdminRole(s.syncSettings.currentUser?.role));
  const requestSignIn = useSimulationStore((s) => s.requestSignIn);
  // Lo que pasa mientras la nota se decodifica también cuenta (un Detener, una conversación nueva): el estado de la sesión se
  // anota al terminar cada grabación (a mano o por el tope de duración) y viaja con su audio.
  const voice = useVoiceNote((audio, capture) => void session.sendVoiceNote(audio, { capture }), session.voiceCapture);
  const log = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  // Pantalla completa (shell móvil): no hay botón ni cierre; se ve con la superficie `chat` y se oculta, montado, con `view`.
  const fullscreen = layout.mode === 'fullscreen';
  const covered = fullscreen && surface !== 'chat';
  const open = fullscreen ? true : ai.panelOpen;
  const last = ai.messages[ai.messages.length - 1];
  const liveLength = last?.role === 'assistant' ? last.liveText.length + last.turn.text.length + last.turn.toolOrder.length : 0;
  const scroll = useStickToBottom(log, [ai.messages.length, liveLength, ai.busy, open]);
  const now = useNowWhile(state.pendingAgentActions.some((a) => a.status === 'pending'));
  const live = { agentActivity: state.agentActivity, pendingAgentActions: state.pendingAgentActions, projects: state.projects, now };
  const project = state.projects.find((p) => p.id === projectId);
  const announcement = useChatAnnouncement(ai.busy, () => {
    const reply = ai.messages[ai.messages.length - 1];
    if (reply?.role !== 'assistant') return 'Respuesta lista.';
    return reply.outcome === 'cancelled' ? 'Respuesta detenida.' : reply.outcome === 'failed' ? 'La respuesta no se completó.' : 'Respuesta lista.';
  });
  useEffect(() => {
    // En móvil no se enfoca solo: abriría el teclado encima de la portada.
    if (open && !fullscreen) input.current?.focus();
  }, [open, fullscreen]);
  // La sesión sabe si la conversación está a la vista (insignia de cambios sin ver): en móvil lo decide la superficie.
  useEffect(() => {
    if (fullscreen) session.setPanelOpen(!covered);
  }, [fullscreen, covered, session]);
  const docked = open && layout.mode === 'docked';
  // Un modal o la papelera ocultan el panel; el turno sigue (las herramientas revalidan permisos y conflictos al aplicar).
  // Acoplado, con un modal encima se reserva la columna vacía: el contenido no salta de ancho al abrir y cerrar el modal.
  // A pantalla completa un modal se dibuja encima y el panel sigue debajo (no hay vista que destapar); la papelera lo oculta.
  const panelBlock = assistantPanelBlock(state, docked);
  const block = fullscreen && panelBlock !== null && !state.isTrashActive && !state.isSettingsModalOpen ? null : panelBlock;
  // La puerta (contraseña temporal) va encima de todo: el panel sigue montado con su borrador, pero nadie puede usarlo.
  const blocked = panelBlock !== null || covered || state.held;
  // «Autocompletar con factura» pidió el selector de archivos: se abre en cuanto el panel (y su compositor) están montados.
  useEffect(() => {
    if (!open || blocked || !ai.filePickerRequested || !picker.current) return;
    session.consumeFilePickerRequest();
    picker.current();
  }, [open, blocked, ai.filePickerRequested, session]);
  // Sin el panel a la vista (cerrado, o tapado por un modal, la papelera o la puerta) no hay controles para parar una grabación: se
  // descarta, también la que aún espera el permiso del micrófono. Nunca se envía audio grabado sin que el usuario lo vea.
  const cancelVoice = voice.cancel;
  useEffect(() => {
    if (!open || blocked) cancelVoice();
  }, [open, blocked, cancelVoice]);
  if (block === 'hide') return null;
  if (block === 'reserve') return <div className="assistant-widget assistant-docked" style={{ width: layout.width }} aria-hidden="true" data-pdf-chrome="" />;
  const badge = assistantBadge(ai);
  const openSettings = () => state.openSettingsModal('ai');
  const composer = assistantComposerState({ draft: ai.draft, loadingFiles: ai.loadingFiles });
  const actions = {
    confirmPending: (actionId: string) => { session.confirmPending(actionId); },
    rejectPending: (actionId: string) => session.rejectPending(actionId),
    // El resultado (también el fallo) queda en el mensaje: la tarjeta lo pinta.
    undo: (activityId: string) => { session.undoActivity(activityId); },
    undoTurn: (turnId: string) => { session.undoTurn(turnId); },
    continueTurn: () => void session.continueTurn(),
  };
  // Sugerencias de la portada: tira sobre el compositor en el panel; dentro de la portada a pantalla completa.
  const prompts = {
    suggestions: project ? PROJECT_SUGGESTIONS : GLOBAL_SUGGESTIONS,
    hasProposal: !!project,
    onAttach: () => picker.current?.(),
    onPick: (text: string) => {
      session.setDraft(text);
      requestAnimationFrame(() => input.current?.focus());
    },
  };
  const lastAssistant = [...ai.messages].reverse().find((m): m is SessionAssistantMessage => m.role === 'assistant');
  return (
    // data-pdf-chrome: en la vista del documento el chat nunca se imprime ni se exporta. Acoplado o flotante es el MISMO
    // elemento con otra clase (no se remonta al cambiar de modo).
    <div
      className={`assistant-widget${docked ? ' assistant-docked' : ''}${fullscreen ? ' assistant-widget-fullscreen' : ''}${belowToolbar && !docked && !fullscreen ? ' assistant-widget-below-toolbar' : ''}`}
      style={docked ? { width: layout.width } : undefined}
      data-pdf-chrome=""
      hidden={covered || undefined}
    >
      {docked && <DockResizeHandle session={session} layout={layout} />}
      {!open ? (
        <button className="assistant-fab" aria-label={`Abrir asistente de IA${badge.label ? ` (${badge.label})` : ''}`} onClick={() => session.setPanelOpen(true)}>
          <MessageCircle size={18} />
          Asistente
          {badge.kind && <span className="assistant-fab-badge" data-kind={badge.kind} aria-hidden="true" title={badge.label} />}
        </button>
      ) : (
        <section
          className={`assistant-widget-panel ${fullscreen ? 'assistant-fullscreen' : ai.expanded && !docked ? 'assistant-expanded' : ''}`}
          aria-label="Asistente de SolarSim"
          onKeyDown={(e) => {
            // Esc cierra el panel flotante y nunca detiene el turno (en modo cola el compositor tampoco: Detener es solo su
            // botón). Acoplado, Esc no cierra ni cancela (movería el contenido de la vista).
            if (e.key === 'Escape' && !docked && !fullscreen) {
              e.preventDefault();
              e.stopPropagation();
              session.setPanelOpen(false);
            }
          }}
        >
          <div className="assistant-widget-header">
            <h2>
              Asistente
              {project && <small>{`${project.client.projectId} · ${project.client.name}`}</small>}
            </h2>
            <AssistantMenu
              disabled={!ai.messages.length}
              onExport={() => downloadText(chatExportFileName(new Date()), currentChatExport(session, project))}
              onCopy={() => navigator.clipboard.writeText(currentChatExport(session, project))}
              compact={fullscreen ? { onOpenSettings: openSettings, privacy: privacyNote(aiProvider) } : undefined}
            />
            {!fullscreen && (
              <button className="assistant-icon" title="Configurar IA" aria-label="Configurar IA" onClick={openSettings}>
                <Settings size={16} />
              </button>
            )}
            <button className="assistant-icon" title="Nueva conversación" aria-label="Nueva conversación" disabled={ai.busy} onClick={() => { voice.cancel(); session.reset(); }}>
              {fullscreen ? <SquarePen size={18} /> : <RotateCcw size={16} />}
            </button>
            {!docked && !fullscreen && (
              <button className="assistant-icon" title={ai.expanded ? 'Comprimir chat' : 'Ampliar chat'} aria-label={ai.expanded ? 'Comprimir chat' : 'Ampliar chat'} onClick={() => session.setExpanded(!ai.expanded)}>
                {ai.expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
              </button>
            )}
            {!fullscreen && (
              <button className="assistant-icon" title="Cerrar asistente (no detiene el trabajo en curso)" aria-label="Cerrar asistente" onClick={() => session.setPanelOpen(false)}>
                <X size={18} />
              </button>
            )}
          </div>
          <div className="chat-log-wrap">
            <div className="assistant-widget-log" ref={log} onScroll={scroll.onScroll} role="log" aria-live="off" tabIndex={0} aria-label="Conversación con SolarSim">
              {!ai.messages.length && <AssistantHome variant={fullscreen ? 'screen' : 'panel'} prompts={fullscreen ? prompts : undefined} />}
              {ai.messages.map((m, index) => {
                if (m.role === 'user')
                  return (
                    <ChatMessage key={m.id} role="user" text={m.text} files={m.files}
                      onReuse={!ai.busy ? () => { session.setDraft(m.text); requestAnimationFrame(() => input.current?.focus()); } : undefined} />
                  );
                const running = ai.busy && m.id === lastAssistant?.id && !m.outcome;
                if (m.error && !m.turn.text)
                  return (
                    <ChatMessage key={m.id} role="assistant" variant="error" text={m.error.message}
                      onRetry={m.retryText && !ai.busy ? () => void session.send(m.retryText) : undefined}
                      guide={assistantErrorGuide(m.error, admin)} onSignIn={requestSignIn} onOpenSettings={openSettings}>
                      <AssistantTurnDetails message={m} busy={ai.busy} actions={actions} live={live} />
                    </ChatMessage>
                  );
                const { text, progress } = turnVisibleText(m);
                // Estados animados REALES del turno (nunca el razonamiento) y, al terminar, sus pasos plegados.
                const previous = ai.messages[index - 1];
                const turnFiles = previous?.role === 'user' ? previous.files : [];
                return (
                  <React.Fragment key={m.id}>
                    {(text || !running) && (
                      <ChatMessage role="assistant" text={text || m.notice || ''} progress={progress}
                        onCopy={!running && text ? () => navigator.clipboard.writeText(text) : undefined}
                        onRetry={m.retryText && !ai.busy ? () => void session.send(m.retryText) : undefined}>
                        {text && m.notice && <p className="assistant-turn-notice">{m.notice}</p>}
                        {!running && <TurnTrace steps={turnStepsOf(m, activityOptions(turnFiles))} />}
                        {!running && <AssistantTurnDetails message={m} busy={ai.busy} actions={actions} live={live} />}
                      </ChatMessage>
                    )}
                    {running && <AgentLiveStatus activity={turnActivity(m, activityOptions(turnFiles))} turnStartedAt={m.startedAt} />}
                  </React.Fragment>
                );
              })}
              {ai.queued && (
                <div className="assistant-queued" role="status">
                  <p><span className="assistant-queued-label">En cola, al terminar el paso:</span> {ai.queued.text}{ai.queued.files.length ? ` (${ai.queued.files.length} ${ai.queued.files.length === 1 ? 'archivo' : 'archivos'})` : ''}</p>
                  <button type="button" onClick={session.unqueue}><Pencil size={12} aria-hidden /> Editar</button>
                </div>
              )}
            </div>
            <ScrollToLatest visible={scroll.away && ai.messages.length > 0} onClick={() => scroll.scrollToBottom()} />
          </div>
          {!ai.messages.length && !fullscreen && <AssistantHomePrompts {...prompts} />}
          <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">{announcement}</p>
          <ChatComposer
            id="app-assistant-input"
            label="Mensaje al asistente"
            inputRef={input}
            value={ai.draft}
            onChange={session.setDraft}
            onSubmit={() => void session.send()}
            onCancel={session.cancel}
            onPickFiles={(files) => void session.addFiles(files)}
            pickerRef={picker}
            enterKeyHint={fullscreen ? 'send' : undefined}
            voice={state.voiceInputEnabled !== false && voice.supported ? {
              recording: voice.recording, transcribing: ai.transcribing || voice.processing, seconds: voice.seconds, maxSeconds: VOICE_NOTE_LIMITS.maxSeconds, levels: voice.levels,
              disabledReason: voiceAccess.kind !== 'none' || aiReady(voiceAccess) ? undefined : voiceUnavailableMessage(voiceAccess, aiProvider),
              onStart: voice.start, onStop: voice.stop, onCancel: voice.cancel,
            } : undefined}
            busy={ai.busy}
            canSend={composer.canSend}
            disabledReason={composer.disabledReason}
            placeholder={ai.busy ? 'Escribe…' : fullscreen ? 'Pide o pregunta…' : project ? 'Pide un cambio o pregunta…' : 'Pide una propuesta o pregunta…'}
            accept="application/pdf,image/png,image/jpeg,image/webp"
            attachments={ai.files.map((f) => ({ key: f.id, name: f.name, onRemove: () => session.removeFile(f.id) }))}
            notices={
              <>
                {ai.composerError && <p role="alert" className="chat-notice" data-tone="error">{ai.composerError}</p>}
                {voice.error && <p role="alert" className="chat-notice" data-tone="error">{voice.error}</p>}
                {ai.loadingFiles > 0 && <p role="status" className="chat-notice">Leyendo archivos adjuntos…</p>}
                {access.kind === 'none' && access.reason !== 'checking' && (
                  <div className="chat-notice">
                    {access.reason === 'missing' ? `Configura ${aiProvider === 'anthropic' ? 'Claude' : 'Gemini'} para conversar.` : access.message}
                    {access.reason === 'missing' && (
                      <button type="button" onClick={openSettings}>
                        <Settings size={14} aria-hidden />Abrir ajustes de IA
                      </button>
                    )}
                    {access.reason === 'reauth_required' && <button type="button" onClick={requestSignIn}>Iniciar sesión</button>}
                  </div>
                )}
              </>
            }
            footer={fullscreen ? undefined : (
              <details className="proposal-note-details">
                <summary>Contexto y privacidad</summary>{privacyNote(aiProvider)}
              </details>
            )}
          />
        </section>
      )}
    </div>
  );
}

export function AppAssistant({ llmClientFactory }: { llmClientFactory?: (access: AiAccess) => LlmClient | Promise<LlmClient> } = {}) {
  const state = useSimulationStore(useShallow((s) => ({ activeView: s.activeView, activeProjectId: s.activeProjectId, appAssistantEnabled: s.appAssistantEnabled, sidebarWidth: s.sidebarWidth, mobileSurface: s.mobileSurface })));
  const shell = useShellMode();
  const quotations = useQuotationsFeature();
  const viewportWidth = useViewportWidth();
  const session = assistantSession();
  const panelWidth = useSyncExternalStore(session.subscribe, () => session.getState().panelWidth);
  // Solo fixtures de QA pasan un modelo falso; la app usa el adaptador del proveedor activo.
  useEffect(() => {
    if (llmClientFactory) session.configure({ createClient: llmClientFactory });
  }, [llmClientFactory, session]);
  const projectId = assistantProjectId(state.activeView, state.activeProjectId);
  if (!state.appAssistantEnabled || !assistantVisibleIn(state.activeView, { quotations })) return null;
  const layout = assistantPanelLayout({ view: state.activeView, viewportWidth, panelWidth, parameterSidebarWidth: state.sidebarWidth, shell });
  return (
    <AssistantPanel
      // Solo por espacio de trabajo y sesión (F5b): otra propuesta u otra vista no remontan el panel.
      key={assistantPanelKey(assistantOwner())}
      projectId={projectId}
      belowToolbar={state.activeView === 'pdf-preview'}
      layout={layout}
      surface={state.mobileSurface}
    />
  );
}
