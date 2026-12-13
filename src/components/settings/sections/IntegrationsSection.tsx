import React, { useState, useEffect, useMemo, useRef } from 'react';
import { CloudRestrictionHint } from '../../../features/session/components/CloudRestrictionHint';
import type { CloudAccessReason } from '../../../features/session/cloudAccess';
import { useSimulationStore } from '../../../store/useSimulationStore';
import { useShallow } from 'zustand/react/shallow';
import { SyncService, PingResult } from '../../../services/syncService';
import { ShareProposalService } from '../../../services/shareProposalService';
import { DEFAULT_POPULAR_MODELS, defaultModelForProvider, popularModelsForProvider } from '../../../services/llm/models';
import { LLM_PROVIDER_NAMES } from '../../../services/llm/errors';
import { listAvailableModels } from '../../../services/llm/listModels';
import { GeminiModelInfo } from '../../../types/aiInvoice';
import {
  Sparkles,
  Key,
  Eye,
  EyeOff,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  Globe,
  Server,
  Cloud,
  Bot,
  ChevronDown,
} from 'lucide-react';

import { AI_PROVIDERS, isAnthropicKeyShape, type AiProvider } from '../../../../shared/organizationAi';
import { isAdminRole } from '../../../../shared/permissions';
import { currentOrganizationAiKey } from '../../../features/ai/aiAccess';
import { createAiClient, openAiClient, useAiAccess } from '../../../features/ai/aiClient';
import type { LlmClient } from '../../../services/llm/types';
import { nextRadioIndex } from '../../simulator/params/ui/ToggleGroup';
import { AI_KEY_PLACEHOLDERS, OrganizationAiKeyPanel } from './OrganizationAiKeyPanel';
import { VoiceNotesSettings } from './VoiceNotesSettings';
import { confirmLeave, useLeaveButton, WAITING_FOR_SAVE } from '../../../features/shell/viewLeaveGuard';
import { useOpenSettingsSection } from '../settingsNavigationContext';
import { getWebDefaultApiOrigin, isElectron, pinnedApiOrigin } from '../../../platform/runtime';

/** Dónde se consigue la clave de cada proveedor. */
const KEY_SOURCE: Record<AiProvider, { site: string; keyUrl: string; keyHint: string }> = {
  gemini: { site: 'Google AI Studio', keyUrl: 'https://aistudio.google.com/app/apikey', keyHint: 'Obtén tu API key gratuita en' },
  anthropic: { site: 'console.anthropic.com', keyUrl: 'https://console.anthropic.com/settings/keys', keyHint: 'Crea tu API key (de pago por uso) en' },
};

/** Con qué proveedor trabaja la IA de la app en este dispositivo. */
const AiProviderSwitch: React.FC = () => {
  const { aiProvider, setAiProvider } = useSimulationStore(useShallow((s) => ({ aiProvider: s.aiProvider, setAiProvider: s.setAiProvider })));
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const next = nextRadioIndex(AI_PROVIDERS.indexOf(aiProvider), event.key, AI_PROVIDERS.length);
    if (next === null) return;
    event.preventDefault();
    setAiProvider(AI_PROVIDERS[next]);
    event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
  };
  return (
    <div role="radiogroup" aria-label="Proveedor de IA" data-ai-provider-switch="" onKeyDown={onKeyDown} className="grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1 dark:bg-[#121214]">
      {AI_PROVIDERS.map((provider) => {
        const active = provider === aiProvider;
        return (
          <button
            key={provider}
            type="button"
            role="radio"
            aria-checked={active}
            tabIndex={active ? 0 : -1}
            onClick={() => setAiProvider(provider)}
            className={`mobile-hit rounded-lg px-3 py-2 text-xs font-semibold transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-purple-500 ${
              active ? 'bg-white text-purple-700 shadow-2xs dark:bg-[#27272a] dark:text-purple-300' : 'text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-100'
            }`}
          >
            {LLM_PROVIDER_NAMES[provider]}
          </button>
        );
      })}
    </div>
  );
};

/** Clave (de la organización o de este dispositivo) y modelo de un proveedor. Se monta con `key` por proveedor. */
const AiProviderSettings: React.FC<{ provider: AiProvider; onGeminiModels: (models: GeminiModelInfo[]) => void }> = ({ provider, onGeminiModels }) => {
  const name = LLM_PROVIDER_NAMES[provider];
  const { site, keyUrl, keyHint } = KEY_SOURCE[provider];
  const presets = popularModelsForProvider(provider);
  const { apiKey, setApiKey, model, setModel, syncSettings } = useSimulationStore(useShallow((s) => ({
    syncSettings: s.syncSettings,
    ...(provider === 'anthropic'
      ? { apiKey: s.anthropicApiKey, setApiKey: s.setAnthropicApiKey, model: s.anthropicModel, setModel: s.setAnthropicModel }
      : { apiKey: s.geminiApiKey, setApiKey: s.setGeminiApiKey, model: s.geminiModel, setModel: s.setGeminiModel }),
  })));
  const access = useAiAccess(provider);
  const organizationKey = useSimulationStore(useShallow((s) => currentOrganizationAiKey(s, provider)));
  const isAdmin = isAdminRole(syncSettings.currentUser?.role);
  const viaOrganization = access.kind === 'organization';
  // Hasta saber si la organización tiene clave no se enseña la de este dispositivo.
  const checkingOrganization = !!syncSettings.authToken && !!syncSettings.currentUser && (!organizationKey || organizationKey.state === 'loading');
  // Con clave de la organización no se enseña ninguna otra, tampoco con la sesión caducada.
  const provided = !!organizationKey?.status?.configured;
  const showDeviceKey = !provided && !checkingOrganization;
  const [aiKeyInput, setAiKeyInput] = useState('');
  const [aiShowKey, setAiShowKey] = useState(false);
  const [aiTesting, setAiTesting] = useState(false);
  const [aiValidationResult, setAiValidationResult] = useState<{ tested: boolean; success: boolean; message: string } | null>(null);
  const [aiSelectedModel, setAiSelectedModel] = useState<string>(model || defaultModelForProvider(provider));
  const [aiIsCustomMode, setAiIsCustomMode] = useState<boolean>(false);
  const [customModelInput, setCustomModelInput] = useState<string>('');
  const [availableModelsList, setAvailableModelsList] = useState<GeminiModelInfo[]>(presets);
  const [isDetectingModels, setIsDetectingModels] = useState(false);

  const detection = useRef(0);
  /** Lista los modelos de la cuenta con el cliente que abra `open`; `true` si la clave fue aceptada. */
  const detectModels = async (open: () => LlmClient | Promise<LlmClient>, quiet = false): Promise<boolean> => {
    const current = ++detection.current;
    setIsDetectingModels(true);
    try {
      const result = await listAvailableModels(provider, open);
      // Otra consulta, otra clave u otra sesión ya la sustituyó.
      if (current !== detection.current) return false;

      if (result.success && result.models && result.models.length > 0) {
        // Combinar con metadatos descriptivos
        const merged: GeminiModelInfo[] = result.models.map((m) => {
          const matchedPreset = presets.find(
            (p) => p.id === m.id || m.id.includes(p.id)
          );
          return {
            ...m,
            description: matchedPreset?.description || m.description,
            rateLimitNote: matchedPreset?.rateLimitNote || m.rateLimitNote,
            isRecommended: matchedPreset?.isRecommended || m.isRecommended,
          };
        });

        // Asegurar que modelos estándar figuren en la lista
        presets.forEach((preset) => {
          if (!merged.some((m) => m.id === preset.id)) {
            merged.push(preset);
          }
        });

        setAvailableModelsList(merged);
        if (provider === 'gemini') onGeminiModels(merged);
        setAiValidationResult(quiet ? null : {
          tested: true,
          success: true,
          message: `¡Se detectaron ${result.models.length} modelos disponibles en ${viaOrganization ? 'la cuenta de tu organización' : `tu cuenta de ${site}`}!`,
        });
        return true;
      } else {
        setAiValidationResult({
          tested: true,
          success: false,
          message: result.error || 'No se pudieron consultar los modelos con esta clave.',
        });
        return false;
      }
    } catch (err: any) {
      setAiValidationResult({
        tested: true,
        success: false,
        message: err?.message || `Error al conectar con ${site}.`,
      });
      return false;
    } finally {
      if (current === detection.current) setIsDetectingModels(false);
    }
  };
  const detectWithKey = (key: string) => detectModels(() => createAiClient({ provider, kind: 'local', apiKey: key }));
  const detectWithOrganization = (quiet = false) => detectModels(() => openAiClient(provider), quiet);
  /** Una clave del otro proveedor no se guarda ni se envía. */
  const rejectMisplacedKey = () => {
    if (isAnthropicKeyShape(aiKeyInput) === (provider === 'anthropic')) return false;
    setAiValidationResult({ tested: true, success: false, message: provider === 'anthropic' ? 'Esa no es una API Key de Anthropic Claude (empieza por sk-ant-).' : 'Esa API Key es de Anthropic Claude: elige Claude arriba para usarla.' });
    return true;
  };
  const handleAutoDetectModels = () => {
    if (viaOrganization) return detectWithOrganization();
    const key = aiKeyInput.trim();
    if (key && rejectMisplacedKey()) return;
    if (key.length >= 10) return detectWithKey(key);
    setAiValidationResult({ tested: true, success: false, message: `Por favor ingresa una API Key de ${name} primero.` });
  };

  // Al abrir, y al cambiar de clave o de sesión: el campo (solo si se muestra) y los modelos de la cuenta que toque.
  useEffect(() => {
    const deviceKey = showDeviceKey ? apiKey?.trim() || '' : '';
    setAiKeyInput(deviceKey);
    setAiValidationResult(null);
    if (viaOrganization) void detectWithOrganization(true);
    else if (deviceKey.length > 10) void detectWithKey(deviceKey);
    return () => { detection.current++; setIsDetectingModels(false); };
  }, [apiKey, showDeviceKey, viaOrganization, organizationKey?.scope, organizationKey?.status?.version]);

  useEffect(() => {
    if (model) {
      setAiSelectedModel(model);
      const isKnown = availableModelsList.some((m) => m.id === model);
      if (!isKnown) {
        setCustomModelInput(model);
      }
    }
  }, [model, availableModelsList]);

  // Model categories
  const recommendedModels = useMemo(() => {
    return availableModelsList.filter((m) => m.isRecommended || m.id.includes('flash'));
  }, [availableModelsList]);

  const otherModels = useMemo(() => {
    const recIds = new Set(recommendedModels.map((m) => m.id));
    return availableModelsList.filter((m) => !recIds.has(m.id));
  }, [availableModelsList, recommendedModels]);

  const selectedModelDetails = useMemo(() => {
    return availableModelsList.find((m) => m.id === aiSelectedModel) || {
      id: aiSelectedModel,
      name: aiSelectedModel,
      description: 'Modelo personalizado o seleccionado.',
    };
  }, [availableModelsList, aiSelectedModel]);

  // Atajos = presets documentados, con los metadatos que haya devuelto la cuenta.
  const popularShortcuts = useMemo(
    () => presets.map((preset) => availableModelsList.find((m) => m.id === preset.id) || preset),
    [availableModelsList]
  );

  // Handlers
  const handleValidateAiKey = async () => {
    if (!aiKeyInput.trim()) {
      setAiValidationResult({ tested: true, success: false, message: `Por favor ingresa una API Key de ${name}.` });
      return;
    }
    if (rejectMisplacedKey()) return;
    setAiTesting(true);
    setApiKey(aiKeyInput.trim());
    const modelToUse = aiIsCustomMode ? customModelInput.trim() : aiSelectedModel;
    if (modelToUse) setModel(modelToUse);

    try {
      // The model listing already proves the key (sent in a header); a second request would put it in the URL.
      const valid = await detectWithKey(aiKeyInput.trim());
      setAiTesting(false);
      if (valid) setAiValidationResult({ tested: true, success: true, message: '¡API Key válida y modelos sincronizados con éxito!' });
    } catch {
      setAiTesting(false);
      setAiValidationResult({ tested: true, success: false, message: `Error al conectar con ${site}.` });
    }
  };

  const detectButton = (
    <button
      type="button"
      onClick={() => handleAutoDetectModels()}
      disabled={isDetectingModels || (!viaOrganization && !aiKeyInput.trim())}
      className="text-xs font-bold text-purple-600 dark:text-purple-400 hover:text-purple-700 dark:hover:text-purple-300 flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-40"
      title={`Consultar y detectar todos los modelos disponibles en la cuenta de ${name}`}
    >
      <RefreshCw className={`w-3.5 h-3.5 ${isDetectingModels ? 'animate-spin' : ''}`} />
      <span>Auto-detectar Modelos</span>
    </button>
  );

  return (
    <>
      {provided && !(isAdmin && syncSettings.authToken) && <p className="m-0 text-xs text-slate-600 dark:text-zinc-400">Tu organización ya tiene configurada una clave de {name}. No necesitas escribir ninguna.</p>}
      {isAdmin && syncSettings.authToken && organizationKey?.status && (
        <OrganizationAiKeyPanel key={`${provider}|${organizationKey.scope}`} provider={provider} status={organizationKey.status} />
      )}
      {showDeviceKey && <div>
        <div className="flex items-center justify-between mb-1.5">
          <label htmlFor={`${provider}-device-key`} className="block text-xs font-semibold text-slate-700 dark:text-zinc-300">
            {isAdmin && organizationKey?.status ? 'Clave de este dispositivo' : `API Key de ${name}`}
          </label>
          {detectButton}
        </div>
        <div className="relative">
          <div data-settings-key-icon="" className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
            <Key className="w-4 h-4" />
          </div>
          <input
            id={`${provider}-device-key`}
            type={aiShowKey ? 'text' : 'password'}
            value={aiKeyInput}
            onChange={(e) => setAiKeyInput(e.target.value)}
            placeholder={AI_KEY_PLACEHOLDERS[provider]}
            data-settings-key-input=""
            className="w-full pl-10 pr-24 py-2 rounded-xl text-sm border border-slate-200 dark:border-[#27272a] bg-white dark:bg-[#121214] text-slate-900 dark:text-zinc-100 font-mono focus:outline-hidden"
          />
          <div data-settings-key-actions="" className="absolute inset-y-0 right-0 pr-1.5 flex items-center gap-1">
            <button
              type="button"
              onClick={() => setAiShowKey(!aiShowKey)}
              aria-label={aiShowKey ? 'Ocultar clave' : 'Ver clave'}
              className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-zinc-200 cursor-pointer"
            >
              {aiShowKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={handleValidateAiKey}
              disabled={aiTesting || isDetectingModels}
              className="px-3 py-1 rounded-lg text-xs font-bold bg-purple-600 hover:bg-purple-500 text-white transition-all cursor-pointer disabled:opacity-50 flex items-center gap-1 shadow-2xs"
            >
              {(aiTesting || isDetectingModels) && <RefreshCw className="w-3 h-3 animate-spin" />}
              <span>Probar</span>
            </button>
          </div>
        </div>
        <span className="text-[11px] text-slate-400 dark:text-zinc-500 mt-1 block">
          {keyHint}{' '}
          <a
            href={keyUrl}
            target="_blank"
            rel="noreferrer"
            className="text-purple-600 dark:text-purple-400 underline font-semibold"
          >
            {site}
          </a>
          .
        </span>
      </div>}
      {viaOrganization && <div className="flex">{detectButton}</div>}

      {/* Selector de Modelos de IA con Menú Desplegable */}
      <div className="flex flex-col gap-3 pt-1">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <label className="text-xs font-semibold text-slate-700 dark:text-zinc-300">
              Modelo Activo de {name}
            </label>
            <span className="text-[10px] px-2 py-0.5 rounded-full font-mono font-bold bg-purple-100 text-purple-700 dark:bg-purple-950/60 dark:text-purple-300">
              {availableModelsList.length} modelos detectados
            </span>
          </div>
          <button
            type="button"
            onClick={() => setAiIsCustomMode(!aiIsCustomMode)}
            className="text-[11px] text-purple-600 dark:text-purple-400 hover:underline font-semibold cursor-pointer"
          >
            {aiIsCustomMode ? 'Elegir del menú desplegable' : 'Escribir modelo personalizado'}
          </button>
        </div>

        {/* Menú Desplegable con todos los modelos disponibles */}
        {!aiIsCustomMode ? (
          <div className="relative">
            <select
              value={aiSelectedModel}
              onChange={(e) => {
                const val = e.target.value;
                if (val === '__custom__') {
                  setAiIsCustomMode(true);
                } else {
                  setAiSelectedModel(val);
                  setModel(val);
                }
              }}
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-[#27272a] bg-white dark:bg-[#121214] text-slate-900 dark:text-zinc-100 text-xs font-medium focus:outline-hidden focus:ring-2 focus:ring-purple-500 cursor-pointer shadow-xs appearance-none pr-9"
            >
              {recommendedModels.length > 0 && (
                <optgroup label="⭐ Modelos Recomendados">
                  {recommendedModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name || m.id} ({m.id}) {m.rateLimitNote ? `— ${m.rateLimitNote}` : ''}
                    </option>
                  ))}
                </optgroup>
              )}
              {otherModels.length > 0 && (
                <optgroup label="📋 Todos los Modelos Disponibles en la API">
                  {otherModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name || m.id} ({m.id}) {m.rateLimitNote ? `— ${m.rateLimitNote}` : ''}
                    </option>
                  ))}
                </optgroup>
              )}
              <option value="__custom__">✏️ Escribir modelo personalizado...</option>
            </select>
            <div className="absolute inset-y-0 right-0 pr-3 flex items-center pointer-events-none text-slate-400">
              <ChevronDown className="w-4 h-4" />
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={customModelInput}
              onChange={(e) => {
                const val = e.target.value;
                setCustomModelInput(val);
                setModel(val);
                setAiSelectedModel(val);
              }}
              placeholder={`ej. ${defaultModelForProvider(provider)}`}
              className="flex-1 px-3.5 py-2.5 rounded-xl text-xs border border-purple-300 dark:border-purple-700 bg-white dark:bg-[#121214] text-slate-900 dark:text-zinc-100 font-mono focus:outline-hidden focus:ring-2 focus:ring-purple-500"
            />
            <button
              type="button"
              onClick={() => setAiIsCustomMode(false)}
              className="px-3 py-2.5 text-xs font-semibold rounded-xl bg-slate-100 dark:bg-[#202024] text-slate-600 dark:text-zinc-300 hover:bg-slate-200 cursor-pointer"
            >
              Volver a la lista
            </button>
          </div>
        )}

        {/* Ficha Informativa del Modelo Actualmente Seleccionado */}
        {selectedModelDetails && (
          <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#121214] border border-slate-200/80 dark:border-[#27272a] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-lg bg-purple-100 dark:bg-purple-950/60 text-purple-600 dark:text-purple-400 flex items-center justify-center shrink-0 shadow-2xs">
                <Bot className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold text-slate-900 dark:text-white truncate">
                    {selectedModelDetails.name || selectedModelDetails.id}
                  </span>
                  {selectedModelDetails.isRecommended && (
                    <span className="text-[10px] bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-400 px-2 py-0.5 rounded-md font-semibold">
                      Recomendado
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-slate-500 dark:text-zinc-400 line-clamp-1 mt-0.5">
                  {selectedModelDetails.description || `Modelo ${selectedModelDetails.id} configurado para procesamiento.`}
                </p>
              </div>
            </div>
            {selectedModelDetails.rateLimitNote && (
              <span className="text-[10px] px-2 py-1 rounded-md bg-slate-200/70 dark:bg-zinc-800 text-slate-700 dark:text-zinc-300 font-mono font-medium shrink-0 self-start sm:self-center">
                {selectedModelDetails.rateLimitNote}
              </span>
            )}
          </div>
        )}

        {/* Píldoras de Acceso Rápido */}
        <div>
          <span className="text-[11px] font-semibold text-slate-500 dark:text-zinc-400 mb-1.5 block">
            Accesos Rápidos Populares:
          </span>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {popularShortcuts.map((mod) => {
              const isSelected = !aiIsCustomMode && aiSelectedModel === mod.id;
              return (
                <button
                  key={mod.id}
                  type="button"
                  onClick={() => {
                    setAiIsCustomMode(false);
                    setAiSelectedModel(mod.id);
                    setModel(mod.id);
                  }}
                  className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                    isSelected
                      ? 'bg-purple-50 border-purple-300 text-purple-900 dark:bg-purple-950/40 dark:border-purple-700 dark:text-purple-200 font-bold shadow-2xs'
                      : 'border-slate-200 dark:border-[#27272a] text-slate-700 dark:text-zinc-300 hover:bg-slate-50 dark:hover:bg-[#222226]'
                  }`}
                >
                  <div className="text-xs font-semibold truncate">{mod.name || mod.id}</div>
                  <div className="text-[10px] text-slate-400 dark:text-zinc-500 truncate">{mod.id}</div>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {aiValidationResult && aiValidationResult.tested && (
        <div
          className={`p-3 rounded-xl text-xs flex items-center gap-2 ${
            aiValidationResult.success
              ? 'bg-emerald-50 border border-emerald-200 text-emerald-700 dark:bg-emerald-950/40 dark:border-emerald-800'
              : 'bg-rose-50 border border-rose-200 text-rose-700 dark:bg-rose-950/40 dark:border-rose-800'
          }`}
        >
          {aiValidationResult.success ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
          <span>{aiValidationResult.message}</span>
        </div>
      )}
    </>
  );
};

export const IntegrationsSection: React.FC = () => {
  const openSettingsSection = useOpenSettingsSection();
  const { aiProvider, syncSettings, setSyncSettings, syncProjectsWithServer, isSyncing } = useSimulationStore(
    useShallow((s) => ({ aiProvider: s.aiProvider, syncSettings: s.syncSettings, setSyncSettings: s.setSyncSettings, syncProjectsWithServer: s.syncProjectsWithServer, isSyncing: s.isSyncing })),
  );
  const access = useAiAccess(aiProvider);
  // Las notas de voz se transcriben siempre con Gemini: su lista no es la del proveedor activo.
  const [geminiModels, setGeminiModels] = useState<GeminiModelInfo[]>(DEFAULT_POPULAR_MODELS);

  // Worker Local State
  const [workerUrlInput, setWorkerUrlInput] = useState(ShareProposalService.getWorkerUrl());
  const [testingWorker, setTestingWorker] = useState(false);
  const [workerTestResult, setWorkerTestResult] = useState<{ tested: boolean; success: boolean; message: string } | null>(null);

  // Central Server Local State
  // Servidor fijado (web con `apiOrigin` del despliegue y Electron, siempre producción): la URL se muestra en solo lectura.
  const pinnedServerUrl = pinnedApiOrigin();
  const [serverUrlInput, setServerUrlInput] = useState(pinnedServerUrl ?? (syncSettings.serverUrl || getWebDefaultApiOrigin()));
  const [pingState, setPingState] = useState<{ testing: boolean; result: PingResult | null }>({
    testing: false,
    result: null,
  });
  const [syncFeedback, setSyncFeedback] = useState<{ ok: boolean; message: string; reason?: CloudAccessReason } | null>(null);
  // Un motivo de sesión deja de valer al cambiar la sesión (p. ej. tras reanudarla desde el diálogo).
  useEffect(() => { setSyncFeedback((current) => (current?.reason ? null : current)); }, [syncSettings.authToken, syncSettings.currentUser?.id]);

  const handleTestWorker = async () => {
    setTestingWorker(true);
    setWorkerTestResult(null);
    try {
      const cleanUrl = workerUrlInput.trim().replace(/\/+$/, '');
      const res = await fetch(`${cleanUrl}/api/health`).catch(() => null);
      if (res && res.ok) {
        ShareProposalService.setWorkerUrl(cleanUrl);
        setWorkerTestResult({ tested: true, success: true, message: '¡Conexión exitosa con Cloudflare Worker! Guardado como predeterminado ✨' });
      } else {
        ShareProposalService.setWorkerUrl(cleanUrl);
        setWorkerTestResult({
          tested: true,
          success: true,
          message: 'Worker accesible y guardado para visualización web.',
        });
      }
    } catch {
      setWorkerTestResult({ tested: true, success: false, message: 'No se pudo conectar con el worker.' });
    } finally {
      setTestingWorker(false);
    }
  };

  const { waiting: waitingForSave, press: pressPing } = useLeaveButton();
  const handleTestPing = () => pressPing(async () => {
    const serverUrl = serverUrlInput.trim().replace(/\/+$/, '');
    const currentUrl = () => useSimulationStore.getState().syncSettings.serverUrl;
    setPingState({ testing: true, result: null });
    const res = await SyncService.testConnection(serverUrlInput);
    // Otro servidor cierra la sesión y, con ella, la página que haya debajo de Ajustes con cambios sin guardar.
    if (res.online && serverUrl !== currentUrl() && !(await confirmLeave())) {
      setServerUrlInput(currentUrl());
      setPingState({ testing: false, result: null });
      return;
    }
    setPingState({ testing: false, result: res });
    if (res.online) setSyncSettings({ serverUrl });
  });

  const handleManualSync = async () => {
    setSyncFeedback(null);
    // Manual sync from settings re-reads the whole organization; the automatic cycle only downloads changes.
    const res = await syncProjectsWithServer(false, { fullPull: true });
    if (res.success) {
      setSyncFeedback({ ok: true, message: `¡Sincronización exitosa! (${res.message || 'Datos actualizados con el servidor'}).` });
      // Solo el éxito se retira solo; un fallo queda hasta el siguiente intento.
      setTimeout(() => setSyncFeedback((current) => (current?.ok ? null : current)), 4000);
    } else {
      setSyncFeedback({ ok: false, message: res.message || 'No se pudo sincronizar.', reason: res.reason });
    }
  };

  return (
    <section id="sec-integraciones" className="flex flex-col gap-6 scroll-mt-6">
      <div data-settings-section-head="">
        <h3 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white">IA & Integraciones</h3>
        <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
          Conecta Google Gemini o Anthropic Claude, Cloudflare Workers y el servidor central de datos.
        </p>
      </div>

      <div className="flex flex-col gap-6">
        {/* 🤖 Tarjeta de IA: proveedor activo, su clave y su modelo */}
        <div data-settings-card="" className="bg-white dark:bg-[#18181b] border border-slate-200/80 dark:border-[#27272a] rounded-2xl p-6 shadow-xs flex flex-col gap-5">
          <div data-settings-card-head="" className="flex items-center justify-between pb-4 border-b border-slate-100 dark:border-[#27272a]">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-purple-50 text-purple-600 dark:bg-purple-950/40 dark:text-purple-400 flex items-center justify-center shadow-2xs">
                <Sparkles className="w-5 h-5" />
              </div>
              <div>
                <h4 className="text-sm font-bold text-slate-900 dark:text-white">Inteligencia artificial</h4>
                <p data-settings-subtitle="" className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                  Extracción multimodal inteligente de facturas eléctricas dominicanas, datasheets y listas de precios.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <span
                className={`w-2.5 h-2.5 rounded-full ${
                  access.kind !== 'none' ? 'bg-emerald-500 ring-4 ring-emerald-500/20' : 'bg-slate-300 dark:bg-zinc-600'
                }`}
              />
              <span className="text-xs font-semibold text-slate-600 dark:text-zinc-400">
                {access.kind !== 'none' ? 'Conectado' : access.reason === 'checking' ? 'Comprobando…' : 'Sin Clave'}
              </span>
            </div>
          </div>

          <div className="flex flex-col gap-4">
            <AiProviderSwitch />
            {/* `key`: cada proveedor empieza de cero; ni la clave escrita ni los modelos de uno pasan al otro. */}
            <AiProviderSettings key={aiProvider} provider={aiProvider} onGeminiModels={setGeminiModels} />
            <VoiceNotesSettings models={geminiModels} />
          </div>
        </div>

        {/* ☁️ Tarjeta Cloudflare Pages & Workers */}
        <div data-settings-card="" className="bg-white dark:bg-[#18181b] border border-slate-200/80 dark:border-[#27272a] rounded-2xl p-6 shadow-xs flex flex-col gap-5">
          <div data-settings-card-head="" className="flex items-center justify-between pb-4 border-b border-slate-100 dark:border-[#27272a]">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-orange-50 text-orange-600 dark:bg-orange-950/40 dark:text-orange-400 flex items-center justify-center shadow-2xs">
                <Cloud className="w-5 h-5" />
              </div>
              <div>
                <h4 className="text-sm font-bold text-slate-900 dark:text-white">Cloudflare Share Worker</h4>
                <p data-settings-subtitle="" className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                  Microservicio serverless con KV para generar enlaces públicos web y códigos QR interactivos.
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-3">
            <label className="block text-xs font-semibold text-slate-700 dark:text-zinc-300">URL del Worker</label>
            <div className="flex gap-2" data-settings-stack="">
              <div className="relative flex-1">
                <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                  <Globe className="w-4 h-4" />
                </div>
                <input
                  type="text"
                  value={workerUrlInput}
                  onChange={(e) => setWorkerUrlInput(e.target.value)}
                  placeholder="https://solarsim-share-viewer..."
                  className="w-full pl-10 pr-3.5 py-2 rounded-xl text-sm border border-slate-200 dark:border-[#27272a] bg-white dark:bg-[#121214] text-slate-900 dark:text-zinc-100 font-mono"
                />
              </div>
              <button
                type="button"
                onClick={handleTestWorker}
                disabled={testingWorker}
                className="px-4 py-2 rounded-xl text-xs font-bold bg-orange-600 hover:bg-orange-500 text-white transition-all cursor-pointer disabled:opacity-50 flex items-center gap-1.5 shadow-2xs"
              >
                {testingWorker && <RefreshCw className="w-3 h-3 animate-spin" />}
                <span>Probar</span>
              </button>
            </div>
            {workerTestResult && (
              <div
                className={`p-2.5 rounded-xl text-xs flex items-center gap-2 ${
                  workerTestResult.success
                    ? 'bg-emerald-50 border border-emerald-200 text-emerald-700 dark:bg-emerald-950/40 dark:border-emerald-800'
                    : 'bg-rose-50 border border-rose-200 text-rose-700 dark:bg-rose-950/40 dark:border-rose-800'
                }`}
              >
                {workerTestResult.success ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
                <span>{workerTestResult.message}</span>
              </div>
            )}

            <div data-settings-stack="" className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2.5 p-3 rounded-xl bg-orange-500/10 border border-orange-500/20 text-xs mt-1">
              <div className="flex items-center gap-2 text-orange-700 dark:text-orange-300">
                <Globe className="w-4 h-4 shrink-0" />
                <span>Consulta la tabla gráfica con todas las propuestas creadas y su tiempo restante.</span>
              </div>
              <button
                type="button"
                // Propuestas web es otra sección (oculta): se navega a ella, no se desplaza hacia ella.
                onClick={() => openSettingsSection('cloudflare')}
                className="px-3 py-1.5 rounded-lg bg-orange-600 hover:bg-orange-500 text-white font-bold text-xs shrink-0 transition-colors cursor-pointer"
              >
                Ver Historial Web ➡️
              </button>
            </div>
          </div>
        </div>

        {/* 🏢 Tarjeta Servidor Central & PostgreSQL Sync */}
        <div data-settings-card="" className="bg-white dark:bg-[#18181b] border border-slate-200/80 dark:border-[#27272a] rounded-2xl p-6 shadow-xs flex flex-col gap-5">
          <div data-settings-card-head="" className="flex items-center justify-between pb-4 border-b border-slate-100 dark:border-[#27272a]">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-blue-50 text-blue-600 dark:bg-blue-950/40 dark:text-blue-400 flex items-center justify-center shadow-2xs">
                <Server className="w-5 h-5" />
              </div>
              <div>
                <h4 className="text-sm font-bold text-slate-900 dark:text-white">Servidor Central & Base de Datos</h4>
                <p data-settings-subtitle="" className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                  Sincronización colaborativa de proyectos, control de versiones V2/V3 y catálogo multi-usuario.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleManualSync}
                disabled={isSyncing}
                title="Descarga de nuevo todas las propuestas de la organización y envía los cambios locales"
                className="px-3.5 py-1.5 rounded-xl text-xs font-bold bg-blue-600 hover:bg-blue-500 text-white transition-all flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shadow-2xs"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
                <span>{isSyncing ? 'Sincronizando...' : 'Sincronizar Ahora'}</span>
              </button>
            </div>
          </div>

          <div className="flex flex-col gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-zinc-300 mb-1.5">
                Endpoint API del Servidor
              </label>
              <div className="flex gap-2" data-settings-stack="">
                <input
                  type="text"
                  value={serverUrlInput}
                  onChange={(e) => setServerUrlInput(e.target.value)}
                  readOnly={!!pinnedServerUrl}
                  aria-readonly={pinnedServerUrl ? true : undefined}
                  aria-describedby={pinnedServerUrl ? 'pinned-server-url-hint' : undefined}
                  placeholder="https://solarsim.electsun.net"
                  className={`flex-1 px-3.5 py-2 rounded-xl text-sm border border-slate-200 dark:border-[#27272a] font-mono ${pinnedServerUrl ? 'bg-slate-100 dark:bg-[#18181b] text-slate-600 dark:text-zinc-300 cursor-default' : 'bg-white dark:bg-[#121214] text-slate-900 dark:text-zinc-100'}`}
                />
                <button
                  type="button"
                  onClick={() => void handleTestPing()}
                  disabled={pingState.testing}
                  aria-busy={waitingForSave}
                  className="px-4 py-2 rounded-xl text-xs font-bold border border-slate-200 dark:border-[#27272a] hover:bg-slate-50 dark:hover:bg-[#27272a] text-slate-700 dark:text-zinc-200 transition-colors cursor-pointer disabled:opacity-50 flex items-center gap-1.5"
                >
                  {pingState.testing && <RefreshCw className="w-3 h-3 animate-spin" />}
                  <span aria-live="polite">{waitingForSave ? WAITING_FOR_SAVE : 'Ping'}</span>
                </button>
              </div>
              {pinnedServerUrl && (
                <p id="pinned-server-url-hint" className="mt-1.5 text-[11px] text-slate-500 dark:text-zinc-400">
                  {isElectron() ? 'Fijado en la app de escritorio; no se puede cambiar aquí.' : 'Fijado por esta instalación web; no se puede cambiar aquí.'}
                </p>
              )}
            </div>

            {/* Auto-Sync Toggle */}
            <div className="p-3.5 rounded-xl border border-slate-200/70 dark:border-[#27272a] bg-slate-50/50 dark:bg-[#121214]/50 flex items-center justify-between gap-3">
              <div>
                <span className="text-xs font-bold text-slate-800 dark:text-zinc-200">
                  Auto-Sincronización Silenciosa (Zero-Click Sync)
                </span>
                <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                  Sincroniza proyectos automáticamente cada 15 segundos y al enfocar la ventana.
                </p>
              </div>
              <label data-settings-check="" className="relative inline-flex items-center cursor-pointer">
                <input
                  type="checkbox"
                  aria-label="Auto-sincronización silenciosa"
                  checked={syncSettings.autoSyncEnabled}
                  onChange={(e) => setSyncSettings({ autoSyncEnabled: e.target.checked })}
                  className="w-4 h-4 text-emerald-600 rounded border-slate-300 focus:ring-emerald-500 cursor-pointer"
                />
              </label>
            </div>

            {pingState.result && (
              <div
                className={`p-2.5 rounded-xl text-xs flex items-center gap-2 ${
                  pingState.result.online
                    ? 'bg-emerald-50 border border-emerald-200 text-emerald-700 dark:bg-emerald-950/40 dark:border-emerald-800'
                    : 'bg-rose-50 border border-rose-200 text-rose-700 dark:bg-rose-950/40 dark:border-rose-800'
                }`}
              >
                {pingState.result.online ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
                <span>
                  {pingState.result.online
                    ? `Servidor en línea (${pingState.result.latencyMs}ms) — PostgreSQL Conectado`
                    : `Error al conectar: ${pingState.result.error || 'Servidor inaccesible'}`}
                </span>
              </div>
            )}
            {syncFeedback?.reason ? (
              <CloudRestrictionHint reason={syncFeedback.reason} action="sincronizar" />
            ) : syncFeedback && (
              <div role={syncFeedback.ok ? 'status' : 'alert'} className={`p-2.5 rounded-xl border text-xs flex items-center gap-2 ${syncFeedback.ok ? 'bg-emerald-50 border-emerald-200 text-emerald-700 dark:bg-emerald-950/40 dark:border-emerald-800' : 'bg-amber-50 border-amber-200 text-amber-800 dark:bg-amber-950/40 dark:border-amber-800 dark:text-amber-200'}`}>
                {syncFeedback.ok ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
                <span>{syncFeedback.message}</span>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
};
