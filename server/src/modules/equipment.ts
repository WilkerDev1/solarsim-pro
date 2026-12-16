import type { Hono } from "hono";
import type { PoolClient } from "pg";
import { REFERENCE_EQUIPMENT_IDS } from "../../../shared/referenceEquipment.js";
import type { AuthUser, Dependencies } from "../dependencies.js";
import { edit, view } from "../http/access.js";
import { isVersion, orgRoutes, refuse } from "../http/orgRoute.js";
import { advisoryLock, many, one, type Row } from "../sql.js";
import { EQUIPMENT_DETAIL_KEYS, equipmentItem, NUMERIC_COLUMNS } from "./equipmentRepository.js";

const lockEquipment = (db: PoolClient, id: string) => advisoryLock(db, `solarsim-equipment:${id}`);
const findEquipment = (db: PoolClient, id: string) =>
  one(db, "SELECT * FROM equipment_catalog WHERE id=$1 FOR UPDATE", [id]);
const isShortId = (id: unknown): id is string => typeof id === "string" && !!id && id.length <= 64;

/** Each model references at most one datasheet; several models can reference the same stored blob. */
async function assetsAreValid(db: PoolClient, user: AuthUser, item: Row): Promise<boolean> {
  const { datasheetAssetId: datasheet } = item;
  const images = item.imageAssetIds ?? [];
  if (datasheet != null && (typeof datasheet !== "string" || datasheet.length > 64)) return false;
  if (!Array.isArray(images) || images.length > 6 || !images.every(isShortId)) return false;
  if (new Set(images).size !== images.length) return false;
  const references = [
    ...(datasheet ? [{ id: datasheet, kind: "datasheet" }] : []),
    ...images.map((id) => ({ id, kind: "image" })),
  ];
  if (!references.length) return true;
  const sql = "SELECT id,kind FROM equipment_assets WHERE organization_id=$1 AND id=ANY($2::varchar[])";
  const assets = await many(db, sql, [user.organizationId, references.map((r) => r.id)]);
  return references.every((ref) => assets.some((asset) => asset.id === ref.id && asset.kind === ref.kind));
}

async function pushEquipment(db: PoolClient, user: AuthUser, item: Row): Promise<Row> {
  const { organizationId } = user;
  await lockEquipment(db, item.id);
  const existing = await findEquipment(db, item.id);
  const conflict = (reason: string, current?: Row) => ({
    ...{ id: item.id, status: "conflict", reason },
    ...(current && { serverVersion: current.version, serverItem: equipmentItem(current, organizationId) }),
  });
  const hidden = "SELECT id FROM equipment_tombstones WHERE id=$1 AND organization_id=$2";
  if (await one(db, hidden, [item.id, organizationId])) return conflict("deleted");
  if (existing && existing.organization_id !== organizationId) return conflict("organization_mismatch");
  if (item.organizationId && item.organizationId !== organizationId) return conflict("organization_mismatch");
  if (existing && !isVersion(item.baseVersion)) return conflict("base_version_required", existing);
  if (existing && item.baseVersion !== existing.version) return conflict("version_conflict", existing);
  if (!(await assetsAreValid(db, user, item))) return conflict("invalid_assets");
  const details = EQUIPMENT_DETAIL_KEYS.filter((key) => item[key] !== undefined).map((key) => [key, item[key]]);
  const columns: Row = {
    type: item.type,
    brand: item.brand?.trim() || "General",
    model_series: item.modelSeries || "Modelo",
    display_name: item.displayName || "Equipo",
    category: item.category ?? null,
    voltage_mppt: item.voltageMPPT ?? null,
    supplier_prices: JSON.stringify(Array.isArray(item.supplierPrices) ? item.supplierPrices : []),
    details: JSON.stringify(Object.fromEntries(details)),
    ...Object.fromEntries(Object.entries(NUMERIC_COLUMNS).map(([field, column]) => [column, item[field] ?? null])),
  };
  const names = Object.keys(columns);
  const row = await one(
    db,
    `INSERT INTO equipment_catalog (id,organization_id,${names},version,updated_at)
     VALUES ($1,$2,${names.map((_, i) => `$${i + 3}`)},1,clock_timestamp())
     ON CONFLICT(id) DO UPDATE SET ${names.map((name) => `${name}=EXCLUDED.${name}`)},version=equipment_catalog.version+1,updated_at=clock_timestamp()
     WHERE equipment_catalog.organization_id=EXCLUDED.organization_id RETURNING *`,
    [item.id, organizationId, ...Object.values(columns)],
  );
  const saved = equipmentItem(row!, organizationId);
  return { id: item.id, status: existing ? "updated" : "created", version: saved.version, item: saved };
}

export function registerEquipmentRoutes(app: Hono, deps: Dependencies): void {
  const { pool } = deps;
  const api = orgRoutes(app, deps);

  api.get("/api/equipment", { access: view("catalog") }, async ({ c, user: { organizationId } }) => {
    const params: unknown[] = [organizationId, [...REFERENCE_EQUIPMENT_IDS]];
    let sql = `SELECT * FROM equipment_catalog e WHERE (e.organization_id=$1 OR (e.organization_id='org-electsun-default' AND e.id=ANY($2::varchar[]))) AND NOT EXISTS(SELECT 1 FROM equipment_tombstones t WHERE t.id=e.id AND t.organization_id=$1)`;
    const { type, brand } = c.req.query();
    if (type && type !== "all") sql += ` AND type=$${params.push(type)}`;
    if (brand && brand !== "all") sql += ` AND brand ILIKE $${params.push(`%${brand.trim()}%`)}`;
    const items = await many(pool, `${sql} ORDER BY display_name,id`, params);
    const deleted = await many(pool, "SELECT id FROM equipment_tombstones WHERE organization_id=$1", [organizationId]);
    return {
      success: true,
      items: items.map((r) => equipmentItem(r, organizationId)),
      deletedIds: deleted.map((r) => r.id),
    };
  });

  api.post("/api/equipment/batch", { access: edit("catalog") }, async ({ user, body, tx }) => {
    const { items } = await body();
    const isItem = (item: any) => isShortId(item?.id) && ["panel", "inverter", "battery"].includes(item.type);
    if (!Array.isArray(items) || items.length > 500 || !items.every(isItem))
      refuse(400, "Lote de equipos inválido (máximo 500)");
    const results = await tx(async (db) => {
      const done: Row[] = [];
      // Stable order avoids deadlocks when two batches contain the same equipment in reverse order.
      for (const item of [...items].sort((a, b) => a.id.localeCompare(b.id)))
        done.push(await pushEquipment(db, user, item));
      return done;
    });
    return { success: true, count: results.filter((r) => r.status !== "conflict").length, results };
  });

  api.delete("/api/equipment/:id", { access: edit("catalog") }, async ({ c, user: { organizationId }, id, tx }) => {
    await tx(async (db) => {
      await lockEquipment(db, id);
      const row = await findEquipment(db, id);
      if (row && ![organizationId, "org-electsun-default"].includes(row.organization_id))
        refuse(404, "Equipo no encontrado");
      // Hiding shared reference models affects only the requesting tenant.
      if (row?.organization_id === organizationId) {
        if (Number(c.req.query("baseVersion")) !== row.version)
          refuse(409, "Actualiza antes de eliminar el equipo", {
            serverVersion: row.version,
            serverItem: equipmentItem(row, organizationId),
          });
        await db.query("DELETE FROM equipment_catalog WHERE id=$1 AND organization_id=$2", [id, organizationId]);
      }
      await db.query(
        "INSERT INTO equipment_tombstones (id,organization_id) VALUES ($1,$2) ON CONFLICT(organization_id,id) DO NOTHING",
        [id, organizationId],
      );
    });
    return { success: true, id, deletedIds: [id] };
  });
}
