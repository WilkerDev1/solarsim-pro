import { useId, useRef, useState } from 'react';
import { ImagePlus, Trash2 } from 'lucide-react';
import { useAssetImage } from '../../features/quotations/assetImages';
import { readClientLogo } from '../../features/clients/clientLogo';
import { InfoTip } from '../simulator/params/ui/InfoTip';
import './logo-field.css';

/**
 * Logo de un cliente o proveedor, o el impreso en una cotización: vista previa, subir/reemplazar y quitar. El valor es un
 * data URL (lo elegido en este equipo) o una referencia `asset:sha256:` del servidor, que se resuelve al dibujar.
 */
export function LogoField({ value, owner, readOnly, onChange, label = 'Logo', info, className = '' }: {
  value: string;
  /** Nombre para el texto alternativo («Logo de …»). */
  owner: string;
  readOnly: boolean;
  /** '' quita el logo. Devuelve un error del store o `null`. */
  onChange: (logo: string) => string | null | void;
  label?: string;
  /** Explicación discreta (InfoTip ⓘ). */
  info?: string;
  className?: string;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const image = useAssetImage(value || null);
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const pick = async (file: File | undefined) => {
    if (!file) return;
    setReading(true);
    const read = await readClientLogo(file);
    setReading(false);
    setError(read.error ?? onChange(read.dataUrl) ?? null);
  };
  return (
    <div className={`logo-field ${className}`.trim()} role="group" aria-labelledby={`${id}-label`}>
      <span className="logo-field-label" id={`${id}-label`}>
        {label}
        {info && <InfoTip label={`Sobre ${label.toLowerCase()}`} text={info} />}
      </span>
      <div className="logo-field-row">
        <div className="logo-field-preview" data-empty={!value || undefined}>
          {image ? <img src={image} alt={`Logo de ${owner || 'este registro'}`} /> : <span>{value ? 'Cargando…' : 'Sin logo'}</span>}
        </div>
        {!readOnly && (
          <div className="logo-field-actions">
            <button type="button" disabled={reading} aria-busy={reading} onClick={() => input.current?.click()}>
              <ImagePlus className="h-4 w-4" aria-hidden="true" />{value ? 'Reemplazar' : 'Subir logo'}
            </button>
            {value && (
              <button type="button" className="logo-field-remove" onClick={() => setError(onChange('') ?? null)}>
                <Trash2 className="h-4 w-4" aria-hidden="true" />Quitar
              </button>
            )}
            <input ref={input} type="file" hidden accept="image/png,image/jpeg,image/webp" aria-label={`${value ? 'Reemplazar' : 'Subir'} ${label.toLowerCase()}`}
              onChange={(event) => { void pick(event.target.files?.[0]); event.target.value = ''; }} />
          </div>
        )}
      </div>
      {error && <p className="logo-field-error" role="alert">{error}</p>}
    </div>
  );
}
