import React, { useState, useEffect, useRef } from 'react';
import { useSimulationStore } from '../../store/useSimulationStore';
import { useShallow } from 'zustand/react/shallow';
import { RD_PROVINCES } from '../../data/rdProvinces';
import { X, Building2, MapPin, Zap, ArrowRight, ChevronDown, ChevronUp, SlidersHorizontal, Sparkles } from 'lucide-react';
import electsunEmblem from '../../assets/electsun-emblem-transparent.png';
import {
  UtilityDistributor,
  getDistributorTariffOptions,
  mapTariffCodeOnDistributorChange,
} from '../../types/tariffs';
import { newProposalUtility } from '../../domain/newProposal';
import { distributorMismatch, distributorsForProvince } from '../../domain/provinceDistributors';
import { ClientPicker } from '../clients/ClientPicker';
import type { ClientRecord } from '../../types/client';
import '../clients/client-link.css';

export const NewProjectModal: React.FC = () => {
  const { isNewProjectModalOpen, closeNewProjectModal, createNewProject, sidebarTheme, clients, linkProposalToClient, updateClient, defaults } = useSimulationStore(useShallow((s) => ({ isNewProjectModalOpen: s.isNewProjectModalOpen, closeNewProjectModal: s.closeNewProjectModal, createNewProject: s.createNewProject, sidebarTheme: s.sidebarTheme, clients: s.clients, linkProposalToClient: s.linkProposalToClient, updateClient: s.updateClient, defaults: s.defaultSimulationSettings })));
  const isDark = sidebarTheme === 'dark';

  const nameInputRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState('');
  const [company, setCompany] = useState('');
  const [province, setProvince] = useState(RD_PROVINCES[0].name);
  const [distributor, setDistributor] = useState<UtilityDistributor>('EDEESTE');
  const [distributorPicked, setDistributorPicked] = useState(false);
  const [tariffCode, setTariffCode] = useState('BTS2');
  const [address, setAddress] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [error, setError] = useState('');
  const [directoryClient, setDirectoryClient] = useState<ClientRecord | null>(null);
  const [linkClient, setLinkClient] = useState(true);

  useEffect(() => {
    if (isNewProjectModalOpen) {
      setName('');
      setCompany('');
      // Provincia, distribuidora y tarifa de Ajustes, como una propuesta creada sin datos.
      const utility = newProposalUtility(defaults);
      setProvince(RD_PROVINCES.find((p) => p.name === defaults.defaultProvince)?.name ?? RD_PROVINCES[0].name);
      setDistributor(utility.distributor);
      setDistributorPicked(false);
      setTariffCode(utility.tariffCode);
      setAddress('');
      setShowAdvanced(false);
      setError('');
      setDirectoryClient(null);
      setLinkClient(true);

      const onKey = (event: KeyboardEvent) => {
        if (event.key === 'Escape' && !event.defaultPrevented) {
          event.preventDefault();
          closeNewProjectModal();
        }
      };
      window.addEventListener('keydown', onKey);
      // Auto focus on next tick to ensure input is ready
      const timer = setTimeout(() => {
        if (nameInputRef.current) {
          nameInputRef.current.focus();
          nameInputRef.current.select();
        }
      }, 60);
      return () => {
        clearTimeout(timer);
        window.removeEventListener('keydown', onKey);
      };
    }
  }, [isNewProjectModalOpen]);

  // La misma resolución que la fábrica, el asistente y los agentes; una distribuidora elegida a mano se respeta si sirve allí.
  const handleProvinceChange = (provName: string) => {
    const keep = distributorPicked && distributorsForProvince(provName).includes(distributor);
    setProvince(provName);
    if (keep) return;
    const utility = newProposalUtility(defaults, provName);
    setDistributorPicked(false);
    setDistributor(utility.distributor);
    setTariffCode(utility.tariffCode);
  };

  const handleDistributorChange = (newDist: UtilityDistributor) => {
    const newTariff = mapTariffCodeOnDistributorChange(distributor, newDist, tariffCode);
    setDistributorPicked(true);
    setDistributor(newDist);
    setTariffCode(newTariff);
  };
  // Donde sirven varias, se dice cuál se asumió; si la elegida no sirve allí, se avisa.
  const mismatch = distributorMismatch({ province, distributor });
  const assumption = distributorPicked ? null : newProposalUtility(defaults, province).assumption;
  const others = distributorsForProvince(province).filter((d) => d !== distributor).join(' o ');
  const distributorNote = mismatch ? { text: `${distributor} no sirve en esta provincia: allí sirve ${others}.`, detail: mismatch.message }
    : assumption ? { text: `Se asumió ${distributor}; aquí también sirve ${others}.`, detail: assumption } : null;

  if (!isNewProjectModalOpen) return null;

  const openAssistantFromModal = () => {
    closeNewProjectModal();
    const projectName = name;
    void import('../../features/assistant/assistantEntry').then(({ openAssistant }) => openAssistant('new-project', { projectName }));
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('Por favor, ingresa el nombre del proyecto o cliente.');
      nameInputRef.current?.focus();
      return;
    }

    createNewProject({
      name: name.trim(),
      company: company.trim() || undefined,
      province,
      distributor,
      tariffCode,
      address: address.trim() || `${province}, República Dominicana`,
    });
    // The directory only pre-fills printed data; the proposal keeps its own editable copy.
    if (directoryClient) {
      const contact = {
        ...(directoryClient.taxId ? { rnc: directoryClient.taxId } : {}),
        ...(directoryClient.phone ? { contactPhone: directoryClient.phone } : {}),
        ...(directoryClient.email ? { contactEmail: directoryClient.email } : {}),
      };
      if (Object.keys(contact).length) updateClient(contact);
      if (linkClient) linkProposalToClient(useSimulationStore.getState().activeProjectId, directoryClient.id);
    }
  };
  const selectDirectoryClient = (client: ClientRecord | null) => {
    setDirectoryClient(client);
    if (!client) return;
    setName(client.name);
    setCompany(client.kind === 'empresa' ? client.name : '');
    if (client.province && RD_PROVINCES.some((p) => p.name === client.province)) handleProvinceChange(client.province);
    setAddress(client.address);
    setError('');
  };

  return (
    <div
      className="mobile-sheet-backdrop fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-xs animate-in fade-in duration-200"
      onClick={closeNewProjectModal}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-project-title"
        onKeyDown={(e) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); closeNewProjectModal(); } }}
        className={`mobile-sheet border rounded-2xl shadow-2xl w-full max-w-md max-h-[calc(100vh-2rem)] overflow-hidden flex flex-col scale-100 animate-in zoom-in-95 duration-200 transition-colors z-50 select-text bg-white border-slate-200 text-slate-900 dark:bg-[#18181f] dark:border-[#2e2e3a] dark:text-zinc-100`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div
          className={`mobile-sheet-head px-6 py-4 flex justify-between items-center shrink-0 border-b transition-colors ${
            isDark
              ? 'bg-gradient-to-r from-emerald-950 via-[#1e1e28] to-[#18181f] border-[#2e2e3a] text-white'
              : 'bg-gradient-to-r from-emerald-800 to-emerald-700 border-emerald-800 text-white'
          }`}
        >
          <div className="flex min-w-0 items-center gap-3">
            <img
              src={electsunEmblem}
              alt="Electsun Logo"
              className="w-9 h-9 object-contain drop-shadow-sm shrink-0"
            />
            <div>
              <h3 id="new-project-title" className="font-bold text-base tracking-tight text-white">Nueva Simulación Solar</h3>
              <p className={`mobile-hide text-xs text-emerald-100 dark:text-zinc-300`}>
                Ingresa el nombre del proyecto para comenzar
              </p>
            </div>
          </div>
          <button
            onClick={closeNewProjectModal}
            aria-label="Cerrar"
            className="mobile-icon-button text-white/80 hover:text-white p-1 rounded-lg hover:bg-white/10 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Form */}
        <form onSubmit={handleSubmit} className="mobile-sheet-body p-6 space-y-4 text-xs overflow-y-auto min-h-0">
          {/* Atajo al asistente único (F5b): cierra este modal y abre el chat con «Crea una propuesta» (y el nombre, si lo hay) */}
          <div
            role="button"
            tabIndex={0}
            onClick={openAssistantFromModal}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                openAssistantFromModal();
              }
            }}
            className={`p-3.5 rounded-xl border flex items-center justify-between gap-3 cursor-pointer transition-all duration-200 group ${
              isDark
                ? 'bg-gradient-to-r from-emerald-950/50 to-teal-950/40 border-emerald-700/60 hover:border-emerald-500 text-emerald-200'
                : 'bg-gradient-to-r from-emerald-50 to-teal-50 border-emerald-200 hover:border-emerald-400 text-emerald-950 shadow-xs'
            }`}
          >
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-emerald-500/20 border border-emerald-500/30 flex items-center justify-center text-emerald-400 group-hover:scale-110 transition-transform">
                <Sparkles className="w-4 h-4 animate-pulse" />
              </div>
              <div className="space-y-0.5">
                <h4 className="font-extrabold text-xs flex items-center gap-1.5">
                  <span>Crear con el asistente de IA</span>
                  <span className="text-[9px] px-1.5 py-0.2 rounded bg-emerald-500/20 font-mono font-bold text-emerald-300">
                    IA
                  </span>
                </h4>
                <p className="text-[10px] opacity-80">
                  Pídela en el chat, con o sin factura: la crea y la abre en el simulador.
                </p>
              </div>
            </div>
            <ArrowRight className="w-4 h-4 text-emerald-400 group-hover:translate-x-1 transition-transform shrink-0" />
          </div>

          <div className="flex items-center gap-3">
            <div className="h-px bg-zinc-700/30 flex-1" />
            <span className="text-[10px] font-bold uppercase text-zinc-500 tracking-wider">o ingresar manualmente</span>
            <div className="h-px bg-zinc-700/30 flex-1" />
          </div>

          {error && (
            <div
              className={`px-3.5 py-2.5 rounded-xl font-semibold text-xs flex items-center gap-2 border bg-red-50 border-red-200 text-red-700 dark:bg-red-950/60 dark:border-red-800/80 dark:text-red-300`}
            >
              <span>⚠️</span>
              <span>{error}</span>
            </div>
          )}

          {clients.length > 0 && (
            <div className="client-link-scope client-link-dialog" style={{ width: '100%', boxShadow: 'none', padding: 14, gap: 10 }}>
              <ClientPicker collapseWhenEmpty label="Cliente del directorio (opcional)" clients={clients} selectedId={directoryClient?.id ?? null} onSelect={selectDirectoryClient} />
              {directoryClient && (
                <label style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 8, fontWeight: 400 }}>
                  <input type="checkbox" checked={linkClient} onChange={(e) => setLinkClient(e.target.checked)} style={{ width: 'auto', minHeight: 0, margin: 0 }} />
                  Enlazar la propuesta a este cliente
                </label>
              )}
              <p style={{ margin: 0, fontSize: 12, color: 'var(--clk-muted)' }}>Rellena los datos impresos, que podrás editar después.</p>
            </div>
          )}

          {/* Primary Field: Project Name */}
          <div>
            <label
              htmlFor="project-name-input"
              className={`block font-bold mb-1.5 text-slate-700 dark:text-zinc-200`}
            >
              Nombre del Proyecto / Cliente <span className="text-red-500 font-black">*</span>
            </label>
            <input
              ref={nameInputRef}
              id="project-name-input"
              type="text"
              autoComplete="off"
              placeholder="Ej. Clínica San Rafael, Res. Las Palmas, etc."
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (error) setError('');
              }}
              onKeyDown={(e) => { if (e.key !== 'Escape') e.stopPropagation(); }}
              onKeyUp={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
              className={`w-full border rounded-xl px-3.5 py-2.5 text-sm font-semibold transition-all select-text cursor-text ${
                isDark
                  ? 'bg-[#22222c] border-[#383848] text-white placeholder:text-zinc-500 focus:bg-[#282834] focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500'
                  : 'bg-slate-50 border-slate-300 text-slate-900 focus:bg-white focus:ring-2 focus:ring-emerald-600 focus:border-emerald-600 placeholder:text-slate-400 font-semibold'
              }`}
            />
            <p className={`text-[11px] mt-1.5 text-slate-400 dark:text-zinc-500`}>
              Los parámetros técnicos, tarifas y equipos se pueden personalizar dentro del simulador.
            </p>
          </div>

          {/* Toggle for Advanced / Detailed Data */}
          <div>
            <button
              type="button"
              onClick={() => setShowAdvanced(!showAdvanced)}
              className={`w-full py-2 px-3 rounded-xl border flex items-center justify-between text-xs font-bold transition-all cursor-pointer ${
                showAdvanced
                  ? isDark
                    ? 'bg-[#242430] border-emerald-500/60 text-emerald-400'
                    : 'bg-emerald-50 border-emerald-300 text-emerald-900'
                  : isDark
                  ? 'bg-[#1e1e26] border-[#2e2e3a] text-zinc-400 hover:text-zinc-200 hover:border-zinc-500'
                  : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <span className="flex items-center gap-1.5">
                <SlidersHorizontal className="w-3.5 h-3.5" />
                {showAdvanced ? 'Ocultar datos detallados' : 'Configurar datos detallados (Opcional)'}
              </span>
              {showAdvanced ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
          </div>

          {/* Collapsible Advanced Fields */}
          {showAdvanced && (
            <div
              className={`space-y-3.5 p-3.5 rounded-xl border animate-in slide-in-from-top-2 duration-200 bg-slate-50/70 border-slate-200 dark:bg-[#15151a] dark:border-[#2a2a36]`}
            >
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={`block font-bold mb-1 flex items-center gap-1 text-slate-700 dark:text-zinc-300`}>
                    <Building2 className="w-3.5 h-3.5 text-zinc-400" /> Empresa / Razón Social
                  </label>
                  <input
                    type="text"
                    placeholder="Ej. Grupo Ramos SRL"
                    value={company}
                    onChange={(e) => setCompany(e.target.value)}
                    className={`w-full border rounded-xl px-3 py-2 text-xs font-semibold transition-all select-text cursor-text bg-white border-slate-300 text-slate-900 dark:bg-[#22222a] dark:border-[#383846] dark:text-white dark:focus:bg-[#282834]`}
                  />
                </div>

                <div>
                  <label className={`block font-bold mb-1 flex items-center gap-1 text-slate-700 dark:text-zinc-300`}>
                    <MapPin className="w-3.5 h-3.5 text-zinc-400" /> Provincia / Región
                  </label>
                  <select
                    value={province}
                    onChange={(e) => handleProvinceChange(e.target.value)}
                    className={`w-full border rounded-xl px-3 py-2 text-xs font-semibold transition-all cursor-pointer bg-white border-slate-300 text-slate-900 dark:bg-[#22222a] dark:border-[#383846] dark:text-white dark:focus:bg-[#282834]`}
                  >
                    {RD_PROVINCES.map((p) => (
                      <option key={p.code} value={p.name} className={isDark ? 'bg-[#18181f] text-white' : ''}>
                        {p.name} ({p.avgHSP} HSP)
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={`block font-bold mb-1 flex items-center gap-1 text-slate-700 dark:text-zinc-300`}>
                    <Zap className="w-3.5 h-3.5 text-zinc-400" /> Distribuidora
                  </label>
                  <select
                    value={distributor}
                    onChange={(e) => handleDistributorChange(e.target.value as UtilityDistributor)}
                    className={`w-full border rounded-xl px-3 py-2 text-xs font-semibold transition-all cursor-pointer bg-white border-slate-300 text-slate-900 dark:bg-[#22222a] dark:border-[#383846] dark:text-white dark:focus:bg-[#282834]`}
                  >
                    <option value="EDEESTE" className={isDark ? 'bg-[#18181f] text-white' : ''}>EDEESTE</option>
                    <option value="EDESUR" className={isDark ? 'bg-[#18181f] text-white' : ''}>EDESUR</option>
                    <option value="EDENORTE" className={isDark ? 'bg-[#18181f] text-white' : ''}>EDENORTE</option>
                    <option value="CEPM" className={isDark ? 'bg-[#18181f] text-white' : ''}>CEPM (Punta Cana / Bayahíbe)</option>
                  </select>
                </div>

                <div>
                  <label className={`block font-bold mb-1 text-slate-700 dark:text-zinc-300`}>
                    Tarifa Eléctrica ({distributor})
                  </label>
                  <select
                    value={tariffCode}
                    onChange={(e) => setTariffCode(e.target.value)}
                    className={`w-full border rounded-xl px-3 py-2 text-xs font-semibold transition-all cursor-pointer bg-white border-slate-300 text-slate-900 dark:bg-[#22222a] dark:border-[#383846] dark:text-white dark:focus:bg-[#282834]`}
                  >
                    {getDistributorTariffOptions(distributor).map((opt) => (
                      <option key={opt.value} value={opt.value} className={isDark ? 'bg-[#18181f] text-white' : ''}>
                        {opt.label}
                      </option>
                    ))}
                    {!getDistributorTariffOptions(distributor).some((opt) => opt.value === tariffCode) && tariffCode && (
                      <option value={tariffCode} className={isDark ? 'bg-[#18181f] text-white' : ''}>
                        {tariffCode}
                      </option>
                    )}
                  </select>
                </div>
              </div>

              {distributorNote && <p role="note" data-distributor-note="" title={distributorNote.detail} className="m-0 text-[11px] text-slate-500 dark:text-zinc-400">{distributorNote.text}</p>}

              <div>
                <label className={`block font-bold mb-1 text-slate-700 dark:text-zinc-300`}>
                  Dirección del Inmueble
                </label>
                <input
                  type="text"
                  placeholder="Ej. Av. 27 de Febrero esq. Winston Churchill"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  className={`w-full border rounded-xl px-3 py-2 text-xs font-medium transition-all select-text cursor-text bg-white border-slate-300 text-slate-900 placeholder:text-slate-400 dark:bg-[#22222a] dark:border-[#383846] dark:text-white dark:placeholder:text-zinc-500 dark:focus:bg-[#282834]`}
                />
              </div>
            </div>
          )}

          {/* Buttons */}
          <div className={`mobile-sticky-foot pt-3 border-t flex justify-end gap-2.5 bg-white border-slate-200 dark:bg-[#18181f] dark:border-[#2e2e3a]`}>
            <button
              type="button"
              onClick={closeNewProjectModal}
              className={`px-4 py-2.5 rounded-xl border font-semibold text-xs transition-colors cursor-pointer border-slate-300 text-slate-700 hover:bg-slate-100 dark:border-[#383846] dark:text-zinc-300 dark:hover:bg-[#262632]`}
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="px-5 py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-600 text-white font-bold text-xs transition-all shadow-md hover:shadow-lg flex items-center gap-2 cursor-pointer active:scale-95"
            >
              <span>Crear Simulación</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
