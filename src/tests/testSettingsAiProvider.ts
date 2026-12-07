// Ajustes → IA con dos proveedores: selector, clave y modelos del activo, y las notas de voz, siempre con Gemini. Marcado real
// (react-dom/server) sobre el store; sin red ni claves reales.
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useSimulationStore } from '../store/useSimulationStore';
import { aiKeyScope } from '../features/ai/aiAccess';
import { IntegrationsSection } from '../components/settings/sections/IntegrationsSection';
import { OrganizationAiKeyPanel } from '../components/settings/sections/OrganizationAiKeyPanel';
import { VoiceNotesSettings } from '../components/settings/sections/VoiceNotesSettings';
import { DEFAULT_ANTHROPIC_MODELS, DEFAULT_POPULAR_MODELS } from '../services/llm/models';
import type { AiProvider } from '../../shared/organizationAi';
import type { SyncSettings, UserProfile } from '../types';

const store = useSimulationStore;
/** El render de servidor de zustand lee el estado inicial. */
const set = (patch: Partial<ReturnType<typeof store.getState>>) => { store.setState(patch); Object.assign(store.getInitialState(), store.getState()); };
const settings = () => renderToStaticMarkup(createElement(IntegrationsSection));
const GEMINI_DEVICE_KEY = 'synthetic-gemini-device-0001';
const CLAUDE_DEVICE_KEY = 'sk-ant-synthetic-device-0002';
const signedOut: SyncSettings = { serverUrl: 'https://settings.solarsim.invalid', autoSyncEnabled: false, lastSyncTimestamp: null, authToken: null, currentUser: null };

const signIn = (role: UserProfile['role'], configured: Partial<Record<AiProvider, boolean>>) => {
  const currentUser = { id: `u-${role}`, name: 'Cuenta', email: 'cuenta@empresa.invalid', role, organizationId: 'org-a', organizationName: 'A' } as UserProfile;
  const syncSettings = { ...signedOut, authToken: 'token-sintetico', currentUser };
  const status = (provider: AiProvider) => ({ organizationId: 'org-a', provider, configured: !!configured[provider], version: configured[provider] ? 1 : 0, ...(role === 'ADMIN' && configured[provider] ? { last4: provider === 'gemini' ? 'GEMI' : 'CLAU' } : {}) });
  set({ syncSettings, organizationAiKeys: { scope: aiKeyScope(syncSettings)!, state: 'ready', statuses: { gemini: status('gemini'), anthropic: status('anthropic') } } });
};
const radio = (html: string, name: string) => html.match(new RegExp(`<button[^>]*role="radio"[^>]*>${name}</button>`))?.[0] ?? '';
/** Valores de un `<select>`: el de modelos es el primero y el de voz lleva id. */
const optionsOf = (select: string | undefined) => [...(select ?? '').matchAll(/<option value="([^"]+)"/g)].map((m) => m[1]);
const modelOptions = (html: string) => optionsOf(html.match(/<select[\s\S]*?<\/select>/)?.[0]);
const voiceOptions = (html: string) => optionsOf(html.match(/<select id="voice-model"[\s\S]*?<\/select>/)?.[0]);

// ── 1. Selector y contenido del proveedor activo, sin sesión ─────────────────────────────────────────────────────────────
set({ syncSettings: signedOut, organizationAiKeys: null, aiProvider: 'gemini', geminiApiKey: '', anthropicApiKey: '' });
{
  const html = settings();
  assert.match(html, /role="radiogroup" aria-label="Proveedor de IA"/);
  assert.match(radio(html, 'Google Gemini'), /aria-checked="true" tabindex="0"/);
  assert.match(radio(html, 'Anthropic Claude'), /aria-checked="false" tabindex="-1"/);
  assert.match(html, /API Key de Google Gemini/);
  assert.match(html, /placeholder="AIzaSy\.\.\."/);
  assert.match(html, /aistudio\.google\.com/);
  assert.deepEqual(modelOptions(html), [...DEFAULT_POPULAR_MODELS.map((m) => m.id), '__custom__']);
  assert.ok(!/claude-|sk-ant-|data-voice-gemini|data-org-ai-key/.test(html), 'con Gemini no hay nada de Claude');
}
store.getState().setAiProvider('anthropic');
set({});
{
  const html = settings();
  assert.match(radio(html, 'Anthropic Claude'), /aria-checked="true" tabindex="0"/);
  assert.match(html, /API Key de Anthropic Claude/);
  assert.match(html, /placeholder="sk-ant-\.\.\."/);
  assert.match(html, /console\.anthropic\.com/);
  assert.ok(!/AIzaSy|aistudio/.test(html));
  assert.deepEqual(DEFAULT_ANTHROPIC_MODELS.map((m) => m.id), ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5', 'claude-fable-5-2']);
  assert.deepEqual(modelOptions(html), [...DEFAULT_ANTHROPIC_MODELS.map((m) => m.id), '__custom__'], 'solo modelos de Claude');
  assert.match(html, /Modelo Activo de Anthropic Claude/);
  assert.deepEqual(voiceOptions(html).filter((id) => !id.startsWith('gemini-')), [], 'la voz sigue con modelos de Gemini');
}

// ── 2. Clave de la organización, por proveedor y rol ─────────────────────────────────────────────────────────────────────
signIn('ADMIN', { gemini: true });
{
  const html = settings();
  assert.match(html, /data-org-ai-key=""[\s\S]*Clave de la organización · Anthropic Claude/);
  assert.match(html, /data-org-ai-key-value=""[^>]*>Sin configurar</, 'la de Gemini no cuenta para Claude');
  assert.ok(!html.includes('GEMI'));
  assert.match(html, /<label for="anthropic-device-key"[^>]*>Clave de este dispositivo</);
}
signIn('ADMIN', { gemini: true, anthropic: true });
assert.match(settings(), /data-org-ai-key-value=""[^>]*>••••••••CLAU</);
set({ aiProvider: 'gemini' });
assert.match(settings(), /Clave de la organización · Google Gemini[\s\S]*data-org-ai-key-value=""[^>]*>••••••••GEMI</);
signIn('EDITOR', { gemini: true, anthropic: true });
for (const [provider, name] of [['gemini', 'Google Gemini'], ['anthropic', 'Anthropic Claude']] as const) {
  set({ aiProvider: provider });
  const html = settings();
  assert.ok(html.includes(`Tu organización ya tiene configurada una clave de ${name}.`), name);
  assert.ok(!/data-org-ai-key|data-settings-key-input/.test(html), 'un miembro no ve ninguna clave ni campo');
}

// Adoptar la clave del dispositivo: solo la del mismo proveedor.
{
  const ADOPT = 'Usar la clave de este dispositivo para toda la organización';
  const panel = (provider?: AiProvider) => renderToStaticMarkup(createElement(OrganizationAiKeyPanel, { provider, status: { organizationId: 'org-a', configured: false, version: 0 } }));
  set({ geminiApiKey: GEMINI_DEVICE_KEY, anthropicApiKey: '' });
  assert.ok(panel().includes(ADOPT) && panel('gemini').includes(ADOPT), 'sin proveedor, Gemini');
  assert.ok(!panel('anthropic').includes(ADOPT));
  set({ geminiApiKey: '', anthropicApiKey: CLAUDE_DEVICE_KEY });
  assert.ok(panel('anthropic').includes(ADOPT) && !panel('gemini').includes(ADOPT));
}

// ── 3. Notas de voz: siempre Gemini, con el aviso que toque cuando se conversa con Claude ─────────────────────────────────
{
  const voice = () => renderToStaticMarkup(createElement(VoiceNotesSettings, { models: [...DEFAULT_POPULAR_MODELS, ...DEFAULT_ANTHROPIC_MODELS] }));
  set({ syncSettings: signedOut, organizationAiKeys: null, aiProvider: 'anthropic', geminiApiKey: '', anthropicApiKey: CLAUDE_DEVICE_KEY });
  const missing = voice();
  assert.match(missing, /data-voice-gemini="missing"[\s\S]*Anthropic Claude no transcribe audio: las notas de voz requieren una clave de Google Gemini/);
  assert.ok(voiceOptions(missing).includes('gemini-3.8-flash') && !voiceOptions(missing).some((id) => id.startsWith('claude-')), 'nunca modelos de Claude');

  set({ geminiApiKey: GEMINI_DEVICE_KEY });
  assert.match(voice(), /data-voice-gemini="ready"[^>]*>El asistente usa Anthropic Claude; las notas de voz se transcriben con Google Gemini\./);
  set({ geminiApiKey: '' });
  signIn('EDITOR', { gemini: true });
  assert.match(voice(), /data-voice-gemini="ready"/, 'también con la clave de la organización');
  set({ organizationAiKeys: null });
  assert.ok(!voice().includes('data-voice-gemini'), 'mientras se comprueba la organización no se afirma nada');

  set({ aiProvider: 'gemini', syncSettings: signedOut });
  assert.ok(!voice().includes('data-voice-gemini'), 'con Gemini de asistente el aviso sobra');
}

console.log('Settings AI provider: switch, per-provider key and models, organization key by role and Gemini voice notes passed.');
process.exit(0);
