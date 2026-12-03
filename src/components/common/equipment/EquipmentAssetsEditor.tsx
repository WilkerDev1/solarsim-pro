import { isWriterRole } from '../../../../shared/permissions';
import { EquipmentImagePreview } from './EquipmentImagePreview';
import React, { useEffect, useRef, useState } from 'react';
import type { SolarEquipmentItem } from '../../../types/equipment';
import { useSimulationStore } from '../../../store/useSimulationStore';
import { useShallow } from 'zustand/react/shallow';
import { fetchEquipmentAsset, uploadEquipmentAsset } from '../../../services/equipmentAssetService';
import { seedEquipmentAssetBlob } from '../../../features/equipmentPreview/equipmentPreviewLoader';
import { datasheetDisplayName, datasheetFileName } from '../../../utils/proposalDatasheets';
import { InfoTip } from '../../simulator/params/ui/InfoTip';

const MAX_IMAGES = 6;

/** Resumen para el plegable cerrado: «Ficha técnica · 2 imágenes», «1 imagen» o «Sin archivos». */
export function assetsSummary(item: Pick<Partial<SolarEquipmentItem>, 'datasheetAssetId' | 'imageAssetIds'>): string {
  const images = item.imageAssetIds?.length ?? 0;
  const parts = [item.datasheetAssetId ? 'Ficha técnica' : '', images ? `${images} ${images === 1 ? 'imagen' : 'imágenes'}` : ''].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'Sin archivos';
}

/**
 * Selector de archivo en español: botón propio «Elegir archivo…» y el nombre elegido o «Ningún archivo». El input nativo
 * (con su texto en inglés) queda oculto y fuera del orden de tabulación; el botón lo abre.
 */
function FilePicker({ label, accept, disabled, current, onFile, hint }: { label: string; accept: string; disabled: boolean; current: React.ReactNode; onFile: (file: File | undefined) => void; hint?: string }) {
  const input = useRef<HTMLInputElement>(null);
  const labelId = React.useId();
  return (
    <div className="grid gap-1.5">
      <span id={labelId} className="flex items-center gap-1 text-[13px] font-semibold">
        {label}
        {hint && <InfoTip text={hint} label={`Sobre ${label.toLowerCase()}`} />}
      </span>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
        <button type="button" className="supplier-button !min-h-[34px] !py-1" aria-describedby={labelId} disabled={disabled} onClick={() => input.current?.click()}>
          Elegir archivo…
        </button>
        <span className="min-w-0 text-[13px] text-[color:var(--sp-muted)] [overflow-wrap:anywhere]">{current}</span>
      </div>
      <input
        ref={input}
        type="file"
        accept={accept}
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        disabled={disabled}
        onChange={(event) => { onFile(event.target.files?.[0]); event.target.value = ''; }}
      />
    </div>
  );
}

export function EquipmentAssetsEditor({ item, onChange, disabled, onBusy }: { item: Partial<SolarEquipmentItem>; onChange: (patch: Partial<SolarEquipmentItem>) => void; disabled: boolean; onBusy: (busy: boolean) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const controller = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; controller.current?.abort(); onBusy(false); }; }, [onBusy]);
  const current = useSimulationStore(useShallow((s) => ({ syncSettings: s.syncSettings })));
  const run = async (operation: (server: string, token: string, signal: AbortSignal, valid: () => boolean) => Promise<void>) => {
    const initial = useSimulationStore.getState();
    const { authToken, currentUser, serverUrl } = initial.syncSettings;
    if (!authToken || !currentUser) { setError('Inicia sesión para guardar o abrir los adjuntos del servidor.'); return; }
    const valid = () => mounted.current && useSimulationStore.getState().sessionGeneration === initial.sessionGeneration;
    controller.current = new AbortController(); setBusy(true); onBusy(true); setError('');
    try { await operation(serverUrl, authToken, controller.current.signal, valid); }
    catch (cause) { if (valid()) setError(cause instanceof Error ? cause.message : 'No se pudo procesar el adjunto.'); }
    finally { if (valid()) { setBusy(false); onBusy(false); } }
  };
  const upload = (file: File | undefined, kind: 'datasheet' | 'image') => {
    if (!file || busy || disabled) return;
    void run(async (server, token, signal, valid) => {
      if (!isWriterRole(useSimulationStore.getState().syncSettings.currentUser?.role || '')) throw new Error('Tu cuenta solo puede consultar adjuntos.');
      const asset = await uploadEquipmentAsset(server, token, file, kind, signal);
      if (!valid()) return;
      void seedEquipmentAssetBlob({ scope: useSimulationStore.getState().workspaceScope || 'local', serverUrl: server, authToken: token }, asset.id, file).catch(() => undefined);
      // The server keeps the first upload's name for identical files: name the datasheet after the model.
      if (kind === 'datasheet') onChange({ datasheetAssetId: asset.id, datasheetName: item.displayName ? datasheetFileName(item.displayName, file.type) : file.name });
      else if (!(item.imageAssetIds || []).includes(asset.id)) onChange({ imageAssetIds: [...(item.imageAssetIds || []), asset.id], imageNames: [...(item.imageAssetIds || []).map((_, index) => item.imageNames?.[index] || `Imagen ${index + 1}`), asset.name] });
    });
  };
  const download = (id: string, name: string) => void run(async (server, token, signal, valid) => {
    const blob = await fetchEquipmentAsset(server, token, id, signal);
    if (!valid()) return;
    const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  const signedIn = !!current.syncSettings.currentUser;
  const images = item.imageAssetIds || [];
  const datasheetName = datasheetDisplayName({ displayName: item.displayName || '', datasheetName: item.datasheetName });
  const link = 'text-left text-[13px] font-medium text-[color:var(--sp-green)] underline underline-offset-2 [overflow-wrap:anywhere] disabled:opacity-50';
  const unlink = 'supplier-button !min-h-[30px] !px-2.5 !py-0.5 shrink-0';
  const signInHint = signedIn ? undefined : 'Los adjuntos se guardan en el servidor: inicia sesión para subirlos o abrirlos. El resto del equipo puede editarse sin conexión.';
  return (
    <div className="space-y-4" data-equipment-assets>
      <p className="text-[13px]">Una ficha por modelo y hasta seis imágenes. Los archivos idénticos de tu organización se reutilizan.</p>
      <FilePicker
        label={item.datasheetAssetId ? 'Ficha técnica (reemplazar)' : 'Ficha técnica'}
        accept="application/pdf,image/jpeg,image/png,image/webp"
        disabled={disabled || busy || !signedIn}
        hint={signInHint ?? 'PDF o imagen. Reemplazar la ficha solo cambia este modelo.'}
        onFile={(file) => upload(file, 'datasheet')}
        current={item.datasheetAssetId ? (
          <span className="inline-flex flex-wrap items-center gap-2">
            <button type="button" disabled={busy} className={link} onClick={() => download(item.datasheetAssetId!, datasheetName)}>{datasheetName}</button>
            {!disabled && <button type="button" disabled={busy} className={unlink} onClick={() => onChange({ datasheetAssetId: undefined, datasheetName: undefined })}>Desvincular</button>}
          </span>
        ) : 'Ningún archivo'}
      />
      <FilePicker
        label={`Imágenes del equipo (${images.length}/${MAX_IMAGES})`}
        accept="image/jpeg,image/png,image/webp"
        disabled={disabled || busy || !signedIn || images.length >= MAX_IMAGES}
        hint={signInHint ?? 'JPG, PNG o WebP. Se agregan de una en una.'}
        onFile={(file) => upload(file, 'image')}
        current={images.length ? `${images.length} ${images.length === 1 ? 'imagen' : 'imágenes'}` : 'Ningún archivo'}
      />
      {images.length > 0 && (
        <ul className="space-y-2">
          {images.map((id, index) => {
            const name = item.imageNames?.[index] || `Imagen ${index + 1}`;
            return (
              <li key={id} className="flex items-center gap-3">
                <EquipmentImagePreview id={id} name={name} />
                <button type="button" disabled={busy} className={`min-w-0 flex-1 ${link}`} onClick={() => download(id, item.imageNames?.[index] || 'imagen')}>{name}</button>
                {!disabled && <button type="button" disabled={busy} className={unlink} aria-label={`Desvincular ${name}`} onClick={() => onChange({ imageAssetIds: item.imageAssetIds?.filter((_, i) => i !== index), imageNames: item.imageNames?.filter((_, i) => i !== index) })}>Desvincular</button>}
              </li>
            );
          })}
        </ul>
      )}
      {busy && <p role="status" className="text-[13px]">Procesando archivo…</p>}
      {error && <p role="alert" className="text-[13px] !text-[color:var(--sp-danger)]">{error}</p>}
    </div>
  );
}
