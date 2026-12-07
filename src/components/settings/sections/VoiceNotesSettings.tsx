import React from 'react';
import { AlertCircle, ChevronDown, Mic } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import type { AiAccess } from '../../../features/ai/aiAccess';
import { useAiAccess } from '../../../features/ai/aiClient';
import { isAnthropicModelId } from '../../../services/llm/models';
import { useSimulationStore } from '../../../store/useSimulationStore';
import { DEFAULT_TRANSCRIPTION_MODEL, TRANSCRIPTION_LANGUAGES, VOICE_NOTE_LIMITS, isTranscriptionLanguage, type VoiceSettings } from '../../../services/llm/transcription';
import type { GeminiModelInfo } from '../../../types/aiInvoice';

const selectClass = 'w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-[#27272a] bg-white dark:bg-[#121214] text-slate-900 dark:text-zinc-100 text-xs font-medium focus:outline-hidden focus:ring-2 focus:ring-purple-500 cursor-pointer shadow-xs appearance-none pr-9 disabled:opacity-50 disabled:cursor-not-allowed';
const labelClass = 'block text-xs font-semibold text-slate-700 dark:text-zinc-300 mb-1.5';

function Toggle({ id, checked, disabled, onChange, label, hint }: { id: string; checked: boolean; disabled?: boolean; onChange: (value: boolean) => void; label: string; hint: string }) {
  return (
    <label htmlFor={id} data-settings-toggle-row="" className={`flex items-start justify-between gap-4 ${disabled ? 'opacity-50' : 'cursor-pointer'}`}>
      <span>
        <span className="block text-xs font-semibold text-slate-700 dark:text-zinc-300">{label}</span>
        <span className="block text-[11px] text-slate-500 dark:text-zinc-400 mt-0.5">{hint}</span>
      </span>
      <input id={id} type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 h-4 w-4 shrink-0 accent-purple-600 cursor-pointer disabled:cursor-not-allowed" />
    </label>
  );
}

/**
 * Notas de voz del asistente (Ajustes → IA): si se pueden grabar, con qué modelo de Gemini se transcriben, en qué idioma y si
 * la transcripción se envía sola o queda en el mensaje para revisarla. `models` son los de Gemini,
 * también cuando el asistente usa Claude, que no transcribe audio.
 */
export const VoiceNotesSettings: React.FC<{ models: readonly GeminiModelInfo[] }> = ({ models }) => {
  const voice = useSimulationStore(useShallow((s) => ({
    enabled: s.voiceInputEnabled, model: s.transcriptionModel, language: s.transcriptionLanguage, autoSend: s.voiceAutoSend, set: s.setVoiceSettings,
  })));
  const usesClaude = useSimulationStore((s) => s.aiProvider === 'anthropic');
  const geminiAccess = useAiAccess('gemini');
  return <VoiceNotesFields models={models} voice={voice} geminiAccess={usesClaude ? geminiAccess : undefined} />;
};

/** Con Claude como asistente: quién transcribe, o qué falta para poder hacerlo. Mientras se comprueba la organización, nada. */
const GeminiForVoiceNote: React.FC<{ access: AiAccess }> = ({ access }) => {
  if (access.kind !== 'none')
    return <p data-voice-gemini="ready" className="m-0 text-[11px] text-slate-500 dark:text-zinc-400">El asistente usa Anthropic Claude; las notas de voz se transcriben con Google Gemini.</p>;
  if (access.reason === 'checking') return null;
  return (
    <p data-voice-gemini="missing" className="m-0 flex items-start gap-1.5 text-xs text-amber-800 dark:text-amber-300">
      <AlertCircle className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden />
      <span>{access.reason === 'missing'
        ? 'Anthropic Claude no transcribe audio: las notas de voz requieren una clave de Google Gemini, de la organización o de este dispositivo. Elige Google Gemini arriba, añádela y vuelve a Anthropic Claude.'
        : access.message}</span>
    </p>
  );
};

export interface VoiceNotesFieldsProps {
  models: readonly GeminiModelInfo[];
  voice: { enabled: boolean; model: string; language: VoiceSettings['transcriptionLanguage']; autoSend: boolean; set: (patch: Partial<VoiceSettings>) => void };
  /** Solo con Claude como asistente: cómo se llega a Gemini para transcribir. */
  geminiAccess?: AiAccess;
}

/** Los campos, sin store (lo que pinta `VoiceNotesSettings`). */
export const VoiceNotesFields: React.FC<VoiceNotesFieldsProps> = ({ models, voice, geminiAccess }) => {
  // El modelo guardado siempre está en la lista, aunque la cuenta no lo haya devuelto (o sea uno escrito a mano).
  const options = [DEFAULT_TRANSCRIPTION_MODEL, voice.model, ...models.map((m) => m.id)].filter((id, index, list) => !!id && !isAnthropicModelId(id) && list.indexOf(id) === index);
  const nameOf = (id: string) => models.find((m) => m.id === id)?.name || id;
  return (
    <div className="pt-4 border-t border-slate-100 dark:border-[#27272a] flex flex-col gap-4" data-voice-settings>
      <div className="flex items-center gap-2.5">
        <div className="w-8 h-8 rounded-lg bg-purple-50 text-purple-600 dark:bg-purple-950/40 dark:text-purple-400 flex items-center justify-center shrink-0">
          <Mic className="w-4 h-4" />
        </div>
        <div>
          <h5 className="text-xs font-bold text-slate-900 dark:text-white">Notas de voz del asistente</h5>
          <p className="text-[11px] text-slate-500 dark:text-zinc-400 mt-0.5">
            Graba un mensaje con el micrófono y Gemini lo transcribe (hasta {Math.round(VOICE_NOTE_LIMITS.maxSeconds / 60)} minutos por nota). El audio se envía a Google Gemini.
          </p>
        </div>
      </div>
      {geminiAccess && <GeminiForVoiceNote access={geminiAccess} />}
      <Toggle id="voice-enabled" checked={voice.enabled} onChange={(value) => voice.set({ voiceInputEnabled: value })}
        label="Permitir notas de voz" hint="Muestra el botón de micrófono en el mensaje del asistente." />
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label htmlFor="voice-model" className={labelClass}>Modelo de transcripción</label>
          <div className="relative">
            <select id="voice-model" value={voice.model} disabled={!voice.enabled} onChange={(e) => voice.set({ transcriptionModel: e.target.value })} className={selectClass}>
              {options.map((id) => (
                <option key={id} value={id}>{nameOf(id)} ({id}){id === DEFAULT_TRANSCRIPTION_MODEL ? ' — recomendado' : ''}</option>
              ))}
            </select>
            <div className="absolute inset-y-0 right-0 pr-3 flex items-center pointer-events-none text-slate-400"><ChevronDown className="w-4 h-4" /></div>
          </div>
          <span className="text-[11px] text-slate-400 dark:text-zinc-500 mt-1 block">Un modelo Flash basta y es el más rápido.{geminiAccess ? '' : ' Usa «Auto-detectar Modelos» para ver los de tu cuenta.'}</span>
        </div>
        <div>
          <label htmlFor="voice-language" className={labelClass}>Idioma de las notas</label>
          <div className="relative">
            <select id="voice-language" value={voice.language} disabled={!voice.enabled}
              onChange={(e) => { if (isTranscriptionLanguage(e.target.value)) voice.set({ transcriptionLanguage: e.target.value }); }} className={selectClass}>
              {TRANSCRIPTION_LANGUAGES.map((language) => <option key={language.id} value={language.id}>{language.label}</option>)}
            </select>
            <div className="absolute inset-y-0 right-0 pr-3 flex items-center pointer-events-none text-slate-400"><ChevronDown className="w-4 h-4" /></div>
          </div>
        </div>
      </div>
      <Toggle id="voice-autosend" checked={voice.autoSend} disabled={!voice.enabled} onChange={(value) => voice.set({ voiceAutoSend: value })}
        label="Enviar al terminar de transcribir" hint="Apagado, la transcripción queda en el mensaje para que la revises antes de enviarla." />
    </div>
  );
};
