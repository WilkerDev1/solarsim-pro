import type { Hono } from "hono";
import type { Dependencies } from "../dependencies.js";
import { orgRoutes, Refusal, refuse } from "../http/orgRoute.js";
import { one } from "../sql.js";

/** A database failure answers 500 with its message (clients show it), not the generic text of the API. */
const explaining = async <T>(what: string, fallback: string, work: () => Promise<T>): Promise<T> => {
  try {
    return await work();
  } catch (error: any) {
    if (error instanceof Refusal) throw error;
    console.error(`Error al ${what}:`, error);
    return refuse(500, error.message || fallback);
  }
};

export function registerTariffsRoutes(app: Hono, deps: Dependencies): void {
  const api = orgRoutes(app, deps);

  api.get("/api/tariffs", async ({ user }) => {
    const sql = "SELECT * FROM utility_tariffs WHERE organization_id = $1 ORDER BY updated_at DESC LIMIT 1";
    const row = await explaining("consultar tarifas eléctricas", "Error al obtener tarifas", () =>
      one(deps.pool, sql, [user.organizationId]),
    );
    if (!row) return { success: true, matrix: null, message: "Sin tarifas personalizadas; usando pliego base oficial" };
    const matrix = {
      resolutionCode: row.resolution_code,
      effectiveDate: row.effective_date,
      lastUpdatedAt: new Date(row.updated_at ?? Date.now()).toISOString(),
      publishedBy: row.updated_by || "Superintendencia de Electricidad (SIE)",
      ...(row.tariffs_json || {}),
    };
    return { success: true, matrix };
  });

  const denied = "Permisos insuficientes: rol Lector/Viewer no puede actualizar tarifas";
  api.post("/api/tariffs/sync", { role: "writer", denied }, async ({ user, body, tx }) => {
    const { matrix } = await body();
    if (!matrix || typeof matrix !== "object") refuse(400, "Estructura de matriz tarifaria inválida");
    await explaining("sincronizar tarifas", "Error al guardar tarifas en la base de datos", () =>
      tx(
        (db) =>
          db.query(
            `INSERT INTO utility_tariffs (id, organization_id, resolution_code, effective_date, tariffs_json, updated_by, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, NOW())
             ON CONFLICT (id) DO UPDATE SET resolution_code = EXCLUDED.resolution_code, effective_date = EXCLUDED.effective_date,
               tariffs_json = EXCLUDED.tariffs_json, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
            [
              `trf-${user.organizationId}`,
              user.organizationId,
              matrix.resolutionCode || "SIE-VIGENTE",
              matrix.effectiveDate || new Date().toISOString().split("T")[0],
              JSON.stringify(matrix),
              user.name,
            ],
          ),
        { denied: "Permisos cambiaron" },
      ),
    );
    return {
      success: true,
      message: "Pliego tarifario actualizado y sincronizado exitosamente",
      serverTimestamp: new Date().toISOString(),
    };
  });
}
