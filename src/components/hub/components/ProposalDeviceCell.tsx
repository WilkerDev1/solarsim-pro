import { useState } from "react";
import { FileText } from "lucide-react";
import { EquipmentPreviewThumb } from "../../common/equipment/EquipmentPreviewThumb";
import { EquipmentPreviewDialog } from "../../common/equipment/EquipmentPreviewDialog";
import type { ProposalDevice } from "../proposalSummaryData";

/**
 * Celda «Equipo / modelo» del resumen: la miniatura del catálogo a la izquierda (la misma de la tabla del catálogo:
 * foto, si no la primera página de la ficha, si no el icono del tipo; con archivos abre la galería) y, si el equipo
 * tiene ficha en el servidor, «Ficha» abre solo la ficha en la vista previa del catálogo (con su «Descargar»). Sin
 * catálogo cargado o sin sesión queda el icono del tipo en el mismo hueco, así que nada salta al cargar.
 */
export function ProposalDeviceCell({ device }: { device: ProposalDevice }) {
  const [datasheetOpen, setDatasheetOpen] = useState(false);
  const { item, thumbnail, datasheet } = device.media;
  const name = device.name || item.displayName;
  return (
    <td>
      <div className="summary-device" data-device-media={thumbnail}>
        <EquipmentPreviewThumb item={{ ...item, displayName: name }} size={36} className="summary-device-thumb" />
        <div className="summary-device-text">
          <strong>{device.name}</strong>
          <span>
            {device.kind}
            {datasheet && (
              <button type="button" className="summary-device-datasheet" title="Abrir la ficha técnica"
                aria-label={`Abrir la ficha técnica de ${name}`} onClick={() => setDatasheetOpen(true)}>
                <FileText size={12} aria-hidden="true" />Ficha
              </button>
            )}
          </span>
        </div>
      </div>
      {datasheetOpen && <EquipmentPreviewDialog item={{ ...item, displayName: name, imageAssetIds: [] }} onClose={() => setDatasheetOpen(false)} />}
    </td>
  );
}
