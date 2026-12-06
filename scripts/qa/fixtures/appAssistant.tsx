/** Modelo falso en el puerto LlmClient y datos locales: sin Gemini ni escrituras en servidores. */
import React from 'react';
import { createRoot } from 'react-dom/client';
import { AppAssistant } from '../../../src/features/assistant/components/AppAssistant';
import { ApplicationFeaturesSection } from '../../../src/components/settings/sections/ApplicationFeaturesSection';
import { useSimulationStore } from '../../../src/store/useSimulationStore';
import { BENCHMARK_PROJECT } from '../../../src/engine/referenceCase';
import { DEFAULT_EQUIPMENT_CATALOG } from '../../../src/data/defaultEquipmentCatalog';
import { featureScope } from '../../../shared/applicationFeatures';
import type { LlmClient, LlmContent, LlmPart, LlmRequest, LlmResponse } from '../../../src/services/llm/types';
import '../../../src/index.css';
import '../../../src/features/assistant/assistantStyles';
const id = 'qa-assistant-project';
const project = {
  ...structuredClone(BENCHMARK_PROJECT),
  id,
  client: { ...BENCHMARK_PROJECT.client, name: 'Proyecto de prueba sintético' },
  syncStatus: 'local_only' as const,
};
useSimulationStore.setState({
  workspaceScope: 'local',
  appAssistantEnabled: true,
  projects: [project],
  activeProjectId: id,
  activeView: 'simulator',
  sidebarTheme: 'light',
  equipmentCatalog: structuredClone(DEFAULT_EQUIPMENT_CATALOG).map((e) => ({
    ...e,
    imageAssetIds: undefined,
    datasheetAssetId: undefined,
  })),
  geminiApiKey: 'synthetic-key',
  syncSettings: {
    serverUrl: 'https://example.invalid',
    authToken: null,
    currentUser: null,
    autoSyncEnabled: false,
    lastSyncTimestamp: null,
  },
});
// ?estricto: el control estricto de precios (confirmar los escritos a mano), para ver la tarjeta pendiente y el «sí» por chat.
if (new URLSearchParams(location.search).has('estricto')) {
  const state = useSimulationStore.getState();
  useSimulationStore.setState({ agentPolicy: { ...state.agentPolicy, appAssistantProfile: 'confirm-manual-prices' } });
}
if (new URLSearchParams(location.search).has('assets')) {
  const server = `${location.origin}/scripts/qa/fixtures/assets`;
  const state = useSimulationStore.getState();
  useSimulationStore.setState({
    workspaceScope: featureScope(server, 'qa-org'),
    projects: state.projects.map((p) => ({
      ...p,
      organizationId: 'qa-org',
      syncServerUrl: server,
    })),
    equipmentCatalog: state.equipmentCatalog.map((e, i) => ({
      ...e,
      organizationId: 'qa-org',
      syncServerUrl: server,
      ...(i === 0
        ? {
            datasheetAssetId: 'qa-datasheet.pdf',
            datasheetName: 'Ficha sintética QA',
            imageAssetIds: ['qa-image.png'],
            imageNames: ['Imagen QA'],
          }
        : {}),
    })),
    syncSettings: {
      ...state.syncSettings,
      serverUrl: server,
      authToken: 'synthetic-token',
      currentUser: {
        id: 'qa-user',
        name: 'QA sintético',
        email: 'qa@example.invalid',
        role: 'EDITOR',
        organizationId: 'qa-org',
      } as any,
    },
  });
}
// Modelo falso en el puerto LlmClient (F4): sin red ni clave real. Un guion mínimo por palabras clave del mensaje.
const lastUserText = (contents: LlmContent[]) => {
  const user = [...contents].reverse().find((c) => c.role === 'user' && c.parts.some((p) => p.type === 'text'));
  const part = user?.parts.find((p) => p.type === 'text');
  return part && part.type === 'text' ? part.text : '';
};
function reply(request: LlmRequest): LlmResponse {
  const last = request.contents.at(-1)!;
  const fr = last.parts.find((p) => p.type === 'functionResponse');
  let parts: LlmPart[];
  if (fr && fr.type === 'functionResponse') {
    const status = String(fr.response.status);
    const asked = lastUserText(request.contents);
    // «reintenta»: la primera edición falla (ruta inexistente) y el modelo la repite bien: no debe quedar tarjeta de error.
    if (/reintenta/i.test(asked) && fr.name === 'edit_proposal' && status === 'error') {
      const active = useSimulationStore.getState().activeProjectId || id;
      const retry = { id: 'qa-retry-2', name: 'edit_proposal', args: { proposalId: active, title: 'Cobertura objetivo de 85%', ops: [{ op: 'set', path: 'rates.targetCoveragePct', valueJson: '85' }] } };
      return { model: request.model, content: { role: 'model', parts: [{ type: 'functionCall', call: retry }] }, finishReason: 'stop', text: '', functionCalls: [retry] };
    }
    const text = /reintenta/i.test(asked) && status === 'applied'
      ? 'Listo: cobertura al 85 % (el primer intento falló y lo corregí).'
      : status === 'pending_confirmation' && fr.name === 'suggest_equipment_alternative'
        ? 'Ese inversor no está en el catálogo. Te propongo el más cercano: confírmalo o recházalo.'
      : status === 'pending_confirmation'
      ? 'Espera tu confirmación: pulsa Confirmar o responde «sí».'
      : fr.name === 'edit_proposal' && status === 'applied' && /precio|hoja/i.test(lastUserText(request.contents))
        ? 'Listo: inversor a US$ 2,350 según tu hoja.'
      : fr.name === 'create_proposal' && status === 'applied'
        ? 'Listo: **creé la propuesta** y la abrí en el simulador. Supuse 1.000 kWh/mes estimados; con una factura ajusto el consumo real.'
        : status === 'applied'
          ? 'Listo: **cobertura al 90 %**. Puedes deshacerlo desde el chat.'
          : status === 'error'
            ? `No pude hacerlo: ${String((fr.response.error as { message?: string } | undefined)?.message ?? 'error')}`
            : 'Aquí tienes los datos actuales de la aplicación.';
    parts = [{ type: 'text', text }];
  } else {
    const text = lastUserText(request.contents);
    const active = useSimulationStore.getState().activeProjectId || id;
    const alternative = useSimulationStore.getState().equipmentCatalog.filter((e) => e.type === 'inverter').at(-1);
    const call = /reintenta/i.test(text)
      ? { id: 'qa-retry-1', name: 'edit_proposal', args: { proposalId: active, title: 'Cobertura objetivo de 85%', ops: [{ op: 'set', path: 'rates.coberturaInexistente', valueJson: '85' }] } }
      : /alternativa|no est[aá]|huawei/i.test(text) && alternative
        ? { id: 'qa-alt', name: 'suggest_equipment_alternative', args: { proposalId: active, requested: 'Inversor Huawei SUN2000 9.7 kW', equipment: 'inverter', catalogItemId: alternative.id, reason: 'la potencia más cercana del catálogo' } }
      : /precio|hoja/i.test(text)
      ? { id: 'qa-price', name: 'edit_proposal', args: { proposalId: active, title: 'Precio del inversor según la hoja', ops: [{ op: 'set', path: 'specs.inverters[0].unitPriceUSD', valueJson: '2350' }] } }
      : /^(s[ií]|ok|dale)\b/i.test(text.trim())
        ? { id: 'qa-state', name: 'get_proposal_state', args: { proposalId: active } }
      : /crea/i.test(text)
      ? { id: 'qa-create', name: 'create_proposal', args: {} }
      : /90/.test(text)
        ? { id: 'qa-edit', name: 'edit_proposal', args: { proposalId: active, title: 'Cobertura objetivo de 90%', ops: [{ op: 'set', path: 'rates.targetCoveragePct', valueJson: '90' }] } }
        : /equipo/i.test(text)
          ? { id: 'qa-search', name: 'search_equipment', args: { query: '' } }
          : { id: 'qa-state', name: 'get_proposal_state', args: { proposalId: active } };
    parts = [{ type: 'functionCall', call }];
  }
  return {
    model: request.model, content: { role: 'model', parts }, finishReason: 'stop',
    text: parts.map((p) => (p.type === 'text' ? p.text : '')).join(''),
    functionCalls: parts.flatMap((p) => (p.type === 'functionCall' ? [p.call] : [])),
  };
}
const fakeLlm: LlmClient = {
  // Una petición con audio es la transcripción de una nota de voz: la fixture devuelve un texto fijo.
  async generate(request) {
    if (request.contents.some((c) => c.parts.some((p) => p.type === 'inlineData' && p.mimeType.startsWith('audio/'))))
      return { model: request.model, content: { role: 'model', parts: [{ type: 'text', text: 'Sube la cobertura al 90 %.' }] }, text: 'Sube la cobertura al 90 %.', functionCalls: [], finishReason: 'stop' };
    return reply(request);
  },
  async *stream(request) {
    await new Promise((resolve) => setTimeout(resolve, 400));
    const response = reply(request);
    for (const part of response.content.parts) {
      if (part.type === 'text') yield { type: 'text', text: part.text };
      if (part.type === 'functionCall') yield { type: 'functionCall', call: part.call };
    }
    yield { type: 'done', response };
  },
  async structured() { throw new Error('La fixture no lee facturas.'); },
  async listModels() { return []; },
};
const llmClientFactory = () => fakeLlm;
function Fixture() {
  const s = useSimulationStore();
  return (
    <div
      className={s.sidebarTheme === 'dark' ? 'dark' : ''}
      style={{
        minHeight: '100vh',
        padding: 32,
        background: s.sidebarTheme === 'dark' ? '#151b25' : '#f6f8fa',
        color: s.sidebarTheme === 'dark' ? '#edf2f8' : '#182230',
      }}
    >
      <h1>QA sintética · Asistente (sesión y bucle de F4)</h1>
      <p>
        Propuesta: {s.getActiveProject().client.name} · Cobertura:{' '}
        {s.getActiveProject().rates.targetCoveragePct}%
      </p>
      <nav className="flex gap-3 my-4">
        <button onClick={() => s.setActiveView('simulator')}>Simulador</button>
        <button onClick={() => s.setActiveView('project-hub')}>Hub</button>
        <button onClick={() => s.setActiveView('dashboard')}>Inicio</button>
        <button onClick={s.toggleSidebarTheme}>Cambiar tema</button>
        <button
          onClick={() =>
            useSimulationStore.setState({
              sessionGeneration: s.sessionGeneration + 1,
            })
          }
        >
          Cambiar sesión
        </button>
      </nav>
      {!new URLSearchParams(location.search).has('assets') && (
        <ApplicationFeaturesSection />
      )}
      <AppAssistant llmClientFactory={llmClientFactory} />
    </div>
  );
}
createRoot(document.getElementById('root')!).render(<Fixture />);
