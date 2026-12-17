import type { Hono } from "hono";
import type { PoolClient } from "pg";
import { REFERENCE_EQUIPMENT_IDS } from "../../../shared/referenceEquipment.js";
import {
  PRICE_OBSERVATION_LIMITS,
  hasNulCharacter,
  isObservationId,
  validateObservation,
  type EquipmentPriceObservation,
  type GenericPriceInfo,
  type ObservationInput,
} from "../../../shared/equipmentPrices.js";
import { parsePriceHistoryFilter, supplierKey, type PriceHistoryFilter } from "../../../shared/priceHistoryFilter.js";
import type { AuthUser, Dependencies } from "../dependencies.js";
import { can, PERMISSION_ERROR_CODES } from "../../../shared/permissions.js";
import { edit, view } from "../http/access.js";
import { isVersion, orgRoutes, refuse } from "../http/orgRoute.js";
import { iso, many, one, type Row } from "../sql.js";

const REFERENCE_ORGANIZATION = "org-electsun-default";
const REFERENCE_IDS = new Set<string>(REFERENCE_EQUIPMENT_IDS);
const DEFAULT_HISTORY_LIMIT = 100;

/** SQL twin of `supplierKey` (shared/priceHistoryFilter.ts): NFKC, trimmed, collapsed spaces, lower case. */
const SUPPLIER_KEY_SQL = `lower(regexp_replace(btrim(normalize(o.supplier_name, NFKC)), '\\s+', ' ', 'g'))`;
/** SQL twin of `priceTypeOf`. */
const PRICE_TYPE_SQL = `CASE WHEN o.kind = 'generic' THEN 'generic'
  WHEN o.supplier_name IS NOT NULL AND o.source <> 'proposal' THEN 'supplier' ELSE 'other' END`;

/**
 * WHERE fragments for a history filter, same meaning as `matchesPriceHistoryFilter`. Parameters are appended to
 * `params` (placeholders continue from its length).
 */
function historyFilterSql(filter: PriceHistoryFilter, params: unknown[]): string {
  const bind = (value: unknown) => `$${params.push(value)}`;
  const clauses = [
    filter.from && `o.observed_at >= ${bind(filter.from)}::timestamptz`,
    filter.to && `o.observed_at <= ${bind(filter.to)}::timestamptz`,
    filter.types?.length && `(${PRICE_TYPE_SQL}) = ANY(${bind(filter.types)}::text[])`,
    filter.suppliers?.length &&
      `((${PRICE_TYPE_SQL}) <> 'supplier' OR ${SUPPLIER_KEY_SQL} = ANY(${bind(filter.suppliers.map(supplierKey))}::text[]))`,
    filter.currency && `COALESCE(o.original_currency, 'USD') = ${bind(filter.currency)}`,
  ];
  return clauses.map((clause) => (clause ? ` AND ${clause}` : "")).join("");
}

/** Optional field of a record: omitted when the column is empty. */
const optional = <K extends string, V>(key: K, value: V | null | undefined) =>
  (value ? { [key]: value } : {}) as { [P in K]?: V };
/** The content of a record as the client sent it (shared/equipmentPrices.ts), from its database row. */
const observationContent = (row: Row) => ({
  id: row.id,
  equipmentId: row.equipment_id,
  kind: row.kind,
  priceUSD: Number(row.price_usd),
  source: row.source,
  ...optional("originalCurrency", row.original_currency),
  ...(row.original_price == null ? {} : { originalPrice: Number(row.original_price) }),
  ...optional("supplierName", row.supplier_name),
  ...optional("supplierOfferId", row.supplier_offer_id),
  ...optional("projectId", row.project_id),
  ...optional("derivedFromId", row.derived_from_id),
});

/** Database row → API record. Optional client fields are omitted when absent. */
const observationJson = (row: Row): EquipmentPriceObservation => ({
  ...observationContent(row),
  seq: Number(row.seq),
  observedAt: iso(row.observed_at)!,
  createdById: row.created_by_id ?? null,
  createdAt: iso(row.created_at)!,
  voidedAt: iso(row.voided_at),
  voidedById: row.voided_by_id ?? null,
  ...("created_by_name" in row ? { createdByName: row.created_by_name ?? null } : {}),
  ...("project_name" in row ? { projectName: row.project_name ?? null, projectCode: row.project_code ?? null } : {}),
});

/**
 * Same record as one already stored? `observed_at` was clamped to the insertion time when the client sent a future
 * date (then it equals `created_at`), so a replay of that record is still the same content.
 */
function sameContent(row: Row, input: ObservationInput): boolean {
  const { observedAt, ...content } = input;
  const stored = row.observed_at.getTime();
  const requested = Date.parse(observedAt);
  const saved: Row = observationContent(row);
  const same = Object.keys({ ...saved, ...content }).every((key) => saved[key] === (content as Row)[key]);
  return same && (stored === requested || (stored === row.created_at.getTime() && requested >= stored));
}

/** Equipment ids the organization cannot price: another organization's private models (reference ones are shared). */
async function foreignEquipment(db: PoolClient, user: AuthUser, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await many(db, "SELECT id, organization_id FROM equipment_catalog WHERE id = ANY($1::varchar[])", [ids]);
  const shared = (row: Row) => REFERENCE_IDS.has(row.id) && row.organization_id === REFERENCE_ORGANIZATION;
  return new Set(rows.filter((r) => r.organization_id !== user.organizationId && !shared(r)).map((r) => r.id));
}

const FIND_OBSERVATION = "SELECT * FROM equipment_price_observations WHERE organization_id=$1 AND id=$2";

/** Stores one record; the same id again is a `duplicate` with the same content and a `conflict` with another one. */
async function recordObservation(db: PoolClient, user: AuthUser, input: ObservationInput): Promise<Row> {
  // One clock reading for both columns: a clamped `observed_at` equals `created_at` (see sameContent).
  const inserted = await one(
    db,
    `WITH t AS (SELECT clock_timestamp() AS now)
     INSERT INTO equipment_price_observations
       (organization_id,id,equipment_id,kind,price_usd,original_currency,original_price,source,supplier_name,
        supplier_offer_id,project_id,derived_from_id,observed_at,created_by_id,created_at)
     SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,LEAST($13::timestamptz,t.now),$14,t.now FROM t
     ON CONFLICT (organization_id,id) DO NOTHING
     RETURNING *`,
    [
      ...[user.organizationId, input.id, input.equipmentId, input.kind, input.priceUSD],
      ...[input.originalCurrency ?? null, input.originalPrice ?? null, input.source, input.supplierName ?? null],
      ...[input.supplierOfferId ?? null, input.projectId ?? null, input.derivedFromId ?? null],
      ...[input.observedAt, user.id],
    ],
  );
  if (inserted) return { status: "created", observation: observationJson(inserted) };
  const existing = (await one(db, FIND_OBSERVATION, [user.organizationId, input.id]))!;
  return sameContent(existing, input)
    ? { status: "duplicate", observation: observationJson(existing) }
    : { status: "conflict" };
}

async function voidObservation(db: PoolClient, user: AuthUser, id: string): Promise<string> {
  const voided = await one(
    db,
    `UPDATE equipment_price_observations SET voided_at=clock_timestamp(), voided_by_id=$3
     WHERE organization_id=$1 AND id=$2 AND voided_at IS NULL RETURNING id`,
    [user.organizationId, id, user.id],
  );
  if (voided) return "voided";
  // not_found: the record may still be on its way from another client; the caller retries.
  return (await one(db, FIND_OBSERVATION, [user.organizationId, id])) ? "already_voided" : "not_found";
}

const { batchObservations, batchVoids, historyPage } = PRICE_OBSERVATION_LIMITS;
const reportedId = (entry: unknown) => {
  const id = (entry as { id?: unknown } | null)?.id;
  return typeof id === "string" ? id.slice(0, 64) : null;
};

export function registerEquipmentPriceRoutes(app: Hono, deps: Dependencies): void {
  const { pool } = deps;
  const api = orgRoutes(app, deps);

  /**
   * Price records of the catalog (supplier offers, generic prices: Catálogo = Editar) and of a proposal (`source:
   * 'proposal'` and `kind: 'observation'`, a price typed in one proposal: Propuestas = Editar). The batch needs one of them; an entry the account
   * may not write is `rejected` with `reason: module_forbidden` (clients acknowledge it and drop it). Voids belong to the
   * catalog's price history.
   */
  const forbiddenEntry = { status: "rejected", reason: PERMISSION_ERROR_CODES.moduleForbidden };
  const priceWriters = { access: { anyOf: [edit("catalog"), edit("proposals")] } };
  api.post("/api/equipment-prices/batch", priceWriters, async ({ user, body, tx }) => {
    const data = await body();
    const observations = data.observations ?? [];
    const voids = data.voids ?? [];
    const isBatch = (value: unknown, max: number) => Array.isArray(value) && value.length <= max;
    if (!isBatch(observations, batchObservations) || !isBatch(voids, batchVoids))
      refuse(400, `Lote de precios inválido (máximo ${batchObservations} registros y ${batchVoids} anulaciones)`);
    // Membership lock only: price records never take the project lock. Each entry is decided with the account as the
    // transaction read it (`currentUser`), not as it was when the request started.
    return tx(async (db, currentUser) => {
      // Only a proposal's own observation rides on Propuestas = Editar; a generic price is the organization's shared
      // price and always needs Catálogo = Editar, whatever origin it claims.
      const mayRecord = ({ kind, source }: { kind: string; source: string }) =>
        can(currentUser, source === "proposal" && kind === "observation" ? "proposals" : "catalog", "edit");
      const validated = (observations as unknown[]).map((entry) => validateObservation(entry));
      const equipmentIds = validated.flatMap((v) => (v.ok ? [v.value.equipmentId] : []));
      const foreign = await foreignEquipment(db, user, [...new Set(equipmentIds)]);
      const observationResults: Row[] = [];
      // Records first, then voids: a batch can create a record and void it.
      for (const [index, check] of validated.entries()) {
        const result = !check.ok
          ? { status: "rejected", reason: "invalid", error: check.error }
          : !mayRecord(check.value)
            ? forbiddenEntry
            : foreign.has(check.value.equipmentId)
              ? { status: "rejected", reason: "foreign_equipment" }
              : await recordObservation(db, user, check.value);
        observationResults.push({ id: reportedId(observations[index]), ...result });
      }
      const voidResults: Row[] = [];
      for (const entry of voids) {
        const id = entry?.id;
        if (isObservationId(id) && !can(currentUser, "catalog", "edit")) {
          voidResults.push({ id: reportedId(entry), ...forbiddenEntry });
          continue;
        }
        const status = isObservationId(id) ? await voidObservation(db, user, id) : "rejected";
        voidResults.push({ id: reportedId(entry), status });
      }
      return { success: true, observations: observationResults, voids: voidResults };
    });
  });

  /** History of one equipment, newest first, paginated by `seq`. Plain read: no locks. */
  api.get("/api/equipment-prices", { access: view("catalog") }, async ({ c, user }) => {
    const { organizationId } = user;
    const { equipmentId = "", limit: limitText, before: beforeText } = c.req.query();
    const limit = limitText === undefined ? DEFAULT_HISTORY_LIMIT : Number(limitText);
    const before = beforeText || null;
    if (
      !equipmentId ||
      equipmentId.length > PRICE_OBSERVATION_LIMITS.equipmentId ||
      hasNulCharacter(equipmentId) ||
      !isVersion(limit) ||
      limit > historyPage ||
      (before && !/^\d{1,18}$/.test(before))
    )
      refuse(400, `Consulta de historial inválida (equipmentId, limit ≤ ${historyPage}, before)`);
    const filter = parsePriceHistoryFilter(c.req.queries() ?? {});
    if (!filter.ok) return refuse(400, `Filtro de historial inválido: ${filter.error}`);
    // The proposal name comes from the organization's own project while it exists (trash included).
    const params: unknown[] = [organizationId, equipmentId, before, limit];
    const rows = await many(
      pool,
      `SELECT o.*, u.name AS created_by_name, p.client_name AS project_name, p.project_code
       FROM equipment_price_observations o
       LEFT JOIN users u ON u.id = o.created_by_id
       LEFT JOIN projects p ON p.id = o.project_id AND p.organization_id = o.organization_id
       WHERE o.organization_id=$1 AND o.equipment_id=$2 AND ($3::bigint IS NULL OR o.seq < $3::bigint)${historyFilterSql(filter.value, params)}
       ORDER BY o.seq DESC
       LIMIT $4`,
      params,
    );
    // Which proposal a price came from is proposal data: only for Propuestas ≥ Ver.
    const proposals = can(user, "proposals", "view");
    const observations = rows.map((row) =>
      observationJson(proposals ? row : { ...row, project_id: null, project_name: null, project_code: null }),
    );
    const nextBefore = observations.length === limit ? (observations.at(-1)?.seq ?? null) : null;
    if (before !== null) return { success: true, observations, nextBefore };
    // First page only: every supplier of the whole history (live records, unfiltered), one per normalized name with
    // its latest spelling, so the filter can offer suppliers the loaded pages do not show.
    const suppliers = await many(
      pool,
      `SELECT supplier_name FROM (
         SELECT DISTINCT ON (${SUPPLIER_KEY_SQL}) ${SUPPLIER_KEY_SQL} AS key, o.supplier_name
         FROM equipment_price_observations o
         WHERE o.organization_id=$1 AND o.equipment_id=$2 AND o.voided_at IS NULL
           AND (${PRICE_TYPE_SQL}) = 'supplier'
         ORDER BY ${SUPPLIER_KEY_SQL}, o.seq DESC
       ) s ORDER BY key`,
      [organizationId, equipmentId],
    );
    return { success: true, observations, nextBefore, suppliers: suppliers.map((row) => row.supplier_name) };
  });

  /** Current generic price per equipment, without equipment the organization hid. Plain read: no locks. */
  api.get("/api/equipment-prices/generic", { access: view("catalog") }, async ({ user }) => {
    const rows = await many(
      pool,
      `SELECT DISTINCT ON (o.equipment_id) o.equipment_id, o.price_usd, o.observed_at, o.id
       FROM equipment_price_observations o
       WHERE o.organization_id=$1 AND o.kind='generic' AND o.voided_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM equipment_tombstones t WHERE t.organization_id=$1 AND t.id=o.equipment_id)
       ORDER BY o.equipment_id, o.seq DESC`,
      [user.organizationId],
    );
    const price = (row: Row): [string, GenericPriceInfo] => [
      row.equipment_id,
      { priceUSD: Number(row.price_usd), observedAt: iso(row.observed_at)!, observationId: row.id },
    ];
    return { success: true, prices: Object.fromEntries(rows.map(price)) };
  });
}
