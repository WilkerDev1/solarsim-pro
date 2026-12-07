import React, { useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Eye, EyeOff } from 'lucide-react';
import { DEFAULT_AI_PROVIDER, normalizeProviderAiKey, type AiProvider, type OrganizationAiKeyStatus } from '../../../../shared/organizationAi';
import { aiKeyScope } from '../../../features/ai/aiAccess';
import { LLM_PROVIDER_NAMES } from '../../../services/llm/errors';
import { OrganizationAiKeyService } from '../../../services/organizationAiKeyService';
import { useSimulationStore } from '../../../store/useSimulationStore';
import { confirmAction } from '../../common/confirmAction';
import { InfoTip } from '../../simulator/params/ui/InfoTip';

const base = 'px-3 py-1.5 rounded-lg text-xs font-semibold border border-slate-200 dark:border-[#27272a] hover:bg-slate-50 dark:hover:bg-[#222226] transition-colors cursor-pointer disabled:opacity-50 inline-flex items-center justify-center gap-1.5';
const button = `${base} text-slate-700 dark:text-zinc-200`;
const primary = 'px-3 py-1.5 rounded-lg text-xs font-bold bg-purple-600 hover:bg-purple-500 text-white transition-colors cursor-pointer disabled:opacity-50 inline-flex items-center justify-center gap-1.5';

const INFO = 'Toda la organización usa esta clave sin escribirla: se guarda cifrada en el servidor y solo los administradores pueden verla. Mientras exista, sustituye a la clave de cada dispositivo.';

export const AI_KEY_PLACEHOLDERS: Record<AiProvider, string> = { gemini: 'AIzaSy...', anthropic: 'sk-ant-...' };
const INVALID_KEY: Record<AiProvider, string> = {
  gemini: 'Esa clave no tiene el formato de una API Key de Google Gemini.',
  anthropic: 'Esa clave no tiene el formato de una API Key de Anthropic Claude (empieza por sk-ant-).',
};

/**
 * Clave de IA de la organización (ADR 0014) para un proveedor, solo para ADMIN: ver, sustituir, quitar o adoptar la de este dispositivo.
 * La clave revelada vive únicamente en el estado de este componente: se monta con `key` por proveedor y cuenta, y se ata
 * a la versión que se pidió ver, así que cambiar de proveedor, de sesión o de clave la descarta.
 */
export const OrganizationAiKeyPanel: React.FC<{ status: OrganizationAiKeyStatus; provider?: AiProvider }> = ({ status, provider = DEFAULT_AI_PROVIDER }) => {
  const name = LLM_PROVIDER_NAMES[provider];
  const { deviceKey, save } = useSimulationStore(useShallow((s) => ({ deviceKey: normalizeProviderAiKey(provider, provider === 'anthropic' ? s.anthropicApiKey : s.geminiApiKey), save: s.saveOrganizationAiKey })));
  const [shown, setShown] = useState<{ version: number; key: string } | null>(null);
  const revealed = shown?.version === status.version ? shown.key : null;
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const run = async (task: () => Promise<string | undefined>) => {
    setBusy(true);
    setError('');
    const failure = await task().catch((e) => (e instanceof Error ? e.message : 'No se pudo completar la acción.'));
    if (!mounted.current) return;
    setBusy(false);
    if (failure) setError(failure);
  };
  const store = (key: string | null) => run(async () => {
    const result = await save(key, provider);
    if (result.success && mounted.current) { setDraft(null); setShown(null); }
    return result.error;
  });
  const reveal = () => run(async () => {
    const { syncSettings } = useSimulationStore.getState();
    if (!syncSettings.authToken || !syncSettings.currentUser) return 'Inicia sesión para ver la clave.';
    const scope = aiKeyScope(syncSettings);
    const key = await OrganizationAiKeyService.reveal({ serverUrl: syncSettings.serverUrl, token: syncSettings.authToken, organizationId: syncSettings.currentUser.organizationId }, provider);
    if (mounted.current && aiKeyScope(useSimulationStore.getState().syncSettings) === scope) setShown({ version: status.version, key });
  });
  const remove = async () => {
    if (await confirmAction({ title: 'Quitar la clave de la organización', message: `Los miembros dejarán de poder usar ${name} salvo que configuren una clave en su dispositivo.`, confirmLabel: 'Quitar', tone: 'danger' })) await store(null);
  };
  const submitDraft = () => {
    const key = normalizeProviderAiKey(provider, draft);
    if (!key) return setError(INVALID_KEY[provider]);
    void store(key);
  };

  // Con una clave ya puesta, adoptar la del dispositivo es una forma de sustituirla: solo dentro de «Sustituir».
  const canAdopt = !!deviceKey && (status.configured ? draft !== null && !deviceKey.endsWith(status.last4 ?? '\0') : draft === null);
  return (
    <div data-org-ai-key="" className="flex flex-col gap-2">
      <div className="flex items-center gap-1.5">
        <span className="text-xs font-semibold text-slate-700 dark:text-zinc-300">Clave de la organización · {name}</span>
        <InfoTip text={INFO} label="Sobre la clave de la organización" />
      </div>
      {draft === null ? (
        <div className="flex flex-wrap items-center gap-2">
          <span data-org-ai-key-value="" className={`min-w-0 flex-1 max-sm:basis-full break-all text-sm text-slate-900 dark:text-zinc-100 ${status.configured ? 'font-mono' : ''}`}>
            {status.configured ? revealed ?? `••••••••${status.last4 ?? ''}` : status.needsReentry ? 'Hay que volver a escribirla' : 'Sin configurar'}
          </span>
          <div className="flex gap-2 max-sm:w-full max-sm:[&>button]:flex-1">
            {status.configured && (
              <button type="button" className={button} disabled={busy} onClick={() => (revealed ? setShown(null) : void reveal())}>
                {revealed ? <EyeOff className="w-3.5 h-3.5" aria-hidden /> : <Eye className="w-3.5 h-3.5" aria-hidden />}
                {revealed ? 'Ocultar' : 'Ver'}
              </button>
            )}
            <button type="button" className={button} disabled={busy} onClick={() => { setShown(null); setError(''); setDraft(''); }}>{status.configured ? 'Sustituir' : 'Añadir'}</button>
            {(status.configured || status.needsReentry) && <button type="button" className={`${base} text-rose-600 dark:text-rose-400`} disabled={busy} onClick={() => void remove()}>Quitar</button>}
          </div>
        </div>
      ) : (
        <form data-settings-stack="" className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); submitDraft(); }}>
          <input
            type="password" autoFocus autoComplete="off" spellCheck={false} value={draft} onChange={(e) => setDraft(e.target.value)}
            aria-label="Nueva clave de la organización" placeholder={AI_KEY_PLACEHOLDERS[provider]}
            className="min-w-0 flex-1 px-3.5 py-2 rounded-xl text-sm border border-slate-200 dark:border-[#27272a] bg-white dark:bg-[#121214] text-slate-900 dark:text-zinc-100 font-mono focus:outline-hidden focus:ring-2 focus:ring-purple-500"
          />
          <button type="submit" className={primary} disabled={busy || !draft.trim()}>Guardar</button>
          <button type="button" className={button} disabled={busy} onClick={() => { setDraft(null); setError(''); }}>Cancelar</button>
        </form>
      )}
      {canAdopt && (
        <div data-settings-stack="" className="flex">
          <button type="button" className={status.configured ? button : primary} disabled={busy} onClick={() => void store(deviceKey)}>
            Usar la clave de este dispositivo para toda la organización
          </button>
        </div>
      )}
      {error && <p role="alert" className="m-0 text-xs text-rose-600 dark:text-rose-400">{error}</p>}
    </div>
  );
};
