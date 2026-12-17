import type { Context, Hono } from "hono";
import type { Dependencies } from "../dependencies.js";
import { isVersion, orgRoutes, refuse } from "../http/orgRoute.js";
import { one, type Row } from "../sql.js";
import { featureSettingsForClient, isFeatureSettingsForClient } from "../../../shared/applicationFeatures.js";
import { CLIENT_HEADER } from "../../../shared/clientVersion.js";

/** La política de funciones según la versión del cliente: cada uno recibe solo las claves que gestiona. */
export const featurePolicy = (c: Context, organization: Row) => ({
  version: organization.feature_policy_version,
  settings: featureSettingsForClient(organization.feature_settings, c.req.header(CLIENT_HEADER)),
});
/** El perfil de la empresa tal como se guarda, con la razón social y el RNC de su fila. */
export const companyProfile = (organization: Row) => ({
  version: organization.profile_version,
  profile: { ...organization.company_profile, name: organization.name, rncOrId: organization.rnc || "" },
});

export function registerOrganizationRoutes(app: Hono, deps: Dependencies): void {
  const api = orgRoutes(app, deps);
  const path = "/api/organization/features";

  api.get(path, { access: "member" }, async ({ c, user: { organizationId } }) => {
    const sql = "SELECT feature_settings, feature_policy_version FROM organizations WHERE id = $1";
    return { organizationId, ...featurePolicy(c, (await one(deps.pool, sql, [organizationId]))!) };
  });

  const denied = "Solo ADMIN puede configurar las funciones";
  api.patch(path, { access: "admin", denied }, async ({ c, user: { organizationId }, body, tx }) => {
    const { settings, baseVersion } = await body();
    // Exactamente las claves que gestiona la versión del cliente (`featureKeysForClient`), booleanas; las demás se
    // conservan como están guardadas. Un cliente anterior a V3 no puede cambiar ni reiniciar `quotations` (tres claves
    // desde 2.9.x: 400) y uno anterior a V2 no guarda.
    if (!isFeatureSettingsForClient(settings, c.req.header(CLIENT_HEADER)) || !isVersion(baseVersion))
      refuse(400, "Configuración o versión inválida");
    const saved = await tx((db) =>
      one(
        db,
        `UPDATE organizations SET feature_settings = feature_settings || $1::jsonb, feature_policy_version = feature_policy_version + 1 WHERE id = $2 AND feature_policy_version = $3 RETURNING feature_settings, feature_policy_version`,
        [JSON.stringify(settings), organizationId, baseVersion],
      ),
    );
    if (!saved) return refuse(409, "La configuración cambió; actualiza antes de guardar");
    return { organizationId, ...featurePolicy(c, saved) };
  });
}
