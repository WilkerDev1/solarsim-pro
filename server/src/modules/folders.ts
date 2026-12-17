import type { Hono } from "hono";
import type { Dependencies } from "../dependencies.js";
import { registerCollection } from "../http/collection.js";
import { edit, view } from "../http/access.js";
import { isVersion, refuse } from "../http/orgRoute.js";
import { recordMeta, type Row } from "../sql.js";
import { lockOrganization } from "./projectRepository.js";
import { lockQuotations, unlinkQuotations } from "./quotations.js";

const isFolder = ({ name, visibility, baseVersion, description, color, hideFromGeneral }: Row) =>
  typeof name === "string" &&
  !!name.trim() &&
  name.length <= 255 &&
  ["public", "private"].includes(visibility ?? "public") &&
  isVersion(baseVersion, 0) &&
  (description == null || (typeof description === "string" && description.length <= 4000)) &&
  (color == null || (typeof color === "string" && /^#[a-fA-F0-9]{6}$/.test(color))) &&
  (hideFromGeneral == null || typeof hideFromGeneral === "boolean");

/** Proposal folders: public ones belong to the organization, private ones are visible only to their creator. */
export function registerFolderRoutes(app: Hono, deps: Dependencies): void {
  registerCollection(app, deps, {
    path: "/api/folders",
    // Folders group proposals and quotations alike.
    access: {
      read: { anyOf: [view("proposals"), view("quotations")] },
      write: { anyOf: [edit("proposals"), edit("quotations")] },
    },
    table: "project_folders",
    item: "folder",
    list: "folders",
    all: { where: "AND (visibility='public' OR created_by_id=$2)", params: (user) => [user.id] },
    messages: {
      changed: "La carpeta cambió. Sincroniza antes de editar.",
      changedBeforeDelete: "La carpeta cambió. Sincroniza antes de eliminar.",
      notFound: "Carpeta no encontrada",
    },
    record: ({ name, color, description, hide_from_general, visibility, ...row }) => ({
      ...recordMeta(row),
      ...{ name, color, description, hideFromGeneral: hide_from_general, visibility },
    }),
    visible: (row, user) => row.visibility !== "private" || row.created_by_id === user.id,
    parse(body, id) {
      if (!id || id.length > 64 || !isFolder(body)) refuse(400, "Carpeta inválida");
      return body;
    },
    async beforeVersion({ user, value, existing }) {
      // Only the creator can make a shared folder private: ownership is not transferred by edits.
      if (existing && value.visibility === "private" && existing.created_by_id !== user.id)
        refuse(403, "Solo el creador puede hacer privada esta carpeta");
    },
    columns: (value) => ({
      name: value.name.trim(),
      color: value.color || "#10b981",
      description: value.description || "",
      hide_from_general: value.hideFromGeneral ?? false,
      visibility: value.visibility ?? "public",
    }),
    deletedInConflict: true,
    // Project mutations acquire this lock first; preserve ordering and delta cursor consistency.
    async deleteLock(db, organizationId) {
      await lockOrganization(db, organizationId);
      await lockQuotations(db, organizationId);
    },
    async deleted(db, { organizationId }, id) {
      await db.query(
        "UPDATE projects SET data_json=data_json-'folderId',version=version+1,updated_at=clock_timestamp() WHERE organization_id=$1 AND data_json->>'folderId'=$2",
        [organizationId, id],
      );
      await unlinkQuotations(db, organizationId, "folderId", id);
    },
  });
}
