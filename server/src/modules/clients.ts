import type { Hono } from "hono";
import { CLIENT_LIMITS, validateClientInput, type ClientInput } from "../../../shared/clients.js";
import { UNKNOWN_DOCUMENT_ASSET, isAssetRef } from "../../../shared/documentAssets.js";
import type { Dependencies } from "../dependencies.js";
import { registerCollection } from "../http/collection.js";
import { edit, view } from "../http/access.js";
import { isVersion, refuse } from "../http/orgRoute.js";
import { recordMeta } from "../sql.js";
import { missingAssets } from "./documentAssets.js";
import { lockOrganization } from "./projectRepository.js";
import { lockQuotations, unlinkQuotations } from "./quotations.js";

/** Validated content and which of the fields added in 2.19.2 the body carried (older clients never send them). */
interface ClientWrite {
  input: ClientInput;
  sent: { role: boolean; logo: boolean };
}

/** Organization-wide client and supplier records; proposals and quotations link to them through `clientId`. */
export function registerClientRoutes(app: Hono, deps: Dependencies): void {
  registerCollection<ClientWrite>(app, deps, {
    path: "/api/clients",
    access: { read: view("clients"), write: edit("clients") },
    table: "clients",
    item: "client",
    list: "clients",
    all: { orderBy: "name, id" },
    messages: {
      changed: "El cliente cambió. Sincroniza antes de editar.",
      changedBeforeDelete: "El cliente cambió. Sincroniza antes de eliminar.",
      notFound: "Cliente no encontrado",
    },
    record: ({ kind, role, name, tax_id, phone, email, address, province, notes, logo, ...row }) => ({
      ...recordMeta(row),
      ...{ kind, role, name, taxId: tax_id, phone, email, address, province, notes, logo },
    }),
    parse(body, id) {
      const input = validateClientInput(body);
      if (!input.ok) return refuse(400, input.error);
      if (!id || id.length > CLIENT_LIMITS.id || !isVersion(body.baseVersion, 0)) refuse(400, "Cliente inválido");
      // As in quotations, the image is uploaded first (`POST /api/document-assets`) and only its reference travels.
      if (input.value.logo && !isAssetRef(input.value.logo))
        refuse(400, "El logo debe subirse como referencia de activo, no en línea.", {
          code: "inline_image_not_allowed",
        });
      return { input: input.value, sent: { role: body.role !== undefined, logo: body.logo !== undefined } };
    },
    async beforeVersion({ db, user, value }) {
      const missing = await missingAssets(db, user.organizationId, value.input.logo);
      if (missing.length) refuse(400, "El logo no está en el servidor.", { code: UNKNOWN_DOCUMENT_ASSET, missing });
    },
    // A client older than 2.19.2 (and the remote MCP) does not know role and logo: what it leaves out keeps the stored value.
    async afterVersion({ value, existing }) {
      if (!existing) return value;
      const { sent, input } = value;
      return {
        sent,
        input: { ...input, role: sent.role ? input.role : existing.role, logo: sent.logo ? input.logo : existing.logo },
      };
    },
    columns: ({ input: { kind, role, name, taxId, phone, email, address, province, notes, logo } }) => ({
      ...{ kind, role, name, tax_id: taxId, phone, email, address, province, notes, logo },
    }),
    // Project mutations acquire this lock first; preserve ordering and delta cursor consistency.
    async deleteLock(db, organizationId) {
      await lockOrganization(db, organizationId);
      await lockQuotations(db, organizationId);
    },
    async deleted(db, { organizationId }, id) {
      // Only the link is removed: the client data printed in each proposal is kept.
      await db.query(
        "UPDATE projects SET data_json=data_json-'clientId',version=version+1,updated_at=clock_timestamp() WHERE organization_id=$1 AND data_json ? 'clientId' AND data_json->>'clientId'=$2",
        [organizationId, id],
      );
      await unlinkQuotations(db, organizationId, "clientId", id);
    },
  });
}
