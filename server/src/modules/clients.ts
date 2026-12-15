import type { Hono } from "hono";
import { CLIENT_LIMITS, validateClientInput } from "../../../shared/clients.js";
import type { Dependencies } from "../dependencies.js";
import { registerCollection } from "../http/collection.js";
import { isVersion, refuse } from "../http/orgRoute.js";
import { recordMeta } from "../sql.js";
import { lockOrganization } from "./projectRepository.js";
import { lockQuotations, unlinkQuotations } from "./quotations.js";

/** Organization-wide client records; proposals link to them through data_json.clientId. */
export function registerClientRoutes(app: Hono, deps: Dependencies): void {
  registerCollection(app, deps, {
    path: "/api/clients",
    table: "clients",
    item: "client",
    list: "clients",
    all: { orderBy: "name, id" },
    messages: {
      changed: "El cliente cambió. Sincroniza antes de editar.",
      changedBeforeDelete: "El cliente cambió. Sincroniza antes de eliminar.",
      notFound: "Cliente no encontrado",
    },
    record: ({ kind, name, tax_id, phone, email, address, province, notes, ...row }) => ({
      ...recordMeta(row),
      ...{ kind, name, taxId: tax_id, phone, email, address, province, notes },
    }),
    parse(body, id) {
      const input = validateClientInput(body);
      if (!input.ok) return refuse(400, input.error);
      if (!id || id.length > CLIENT_LIMITS.id || !isVersion(body.baseVersion, 0)) refuse(400, "Cliente inválido");
      return input.value;
    },
    columns: ({ kind, name, taxId, phone, email, address, province, notes }) => ({
      ...{ kind, name, tax_id: taxId, phone, email, address, province, notes },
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
