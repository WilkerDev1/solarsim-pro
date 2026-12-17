import type { Context, Hono } from "hono";
import { ACCOUNT_ERROR_CODES } from "../../../shared/accounts.js";
import type { Dependencies } from "../dependencies.js";
import { isVersion, orgRoutes, refuse } from "../http/orgRoute.js";
import { normalizeRole, resolveMembership, sameSession } from "../membership.js";
import { signSession } from "../security.js";
import { one, type Row } from "../sql.js";
import { companyProfile } from "./organization.js";

type FieldRule = { valid: (value: string) => boolean; error: (key: string) => string };
const text = (max: number): FieldRule => ({
  valid: (value) => value.length <= max,
  error: (key) => "Campo inválido: " + key,
});
const color: FieldRule = { valid: (value) => /^#[0-9a-f]{6}$/i.test(value), error: () => "Color inválido" };
const image: FieldRule = {
  valid: (value) =>
    !value || (value.length <= 2800000 && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(value)),
  error: () => "Imagen inválida; usa PNG, JPEG o WebP hasta 2 MB",
};
/** Fields of the shared company profile; anything else a client sends is dropped. Texts are trimmed. */
const PROFILE_FIELDS: Record<string, FieldRule> = {
  ...{ name: text(255), commercialName: text(3000), rncOrId: text(32), phone: text(3000), email: text(3000) },
  ...{ address: text(3000), website: text(3000), defaultPaymentTerms: text(3000), defaultWarrantyNotes: text(3000) },
  ...{ slogan: text(3000), instagram: text(3000), primaryColor: color, accentColor: color },
  ...{ logoBase64: image, signatureSealBase64: image, watermarkLogoBase64: image },
};

/** Validated profile with only the fields the client sent. */
function cleanProfile(profile: Row): Record<string, string> {
  if (typeof profile.name !== "string" || !profile.name.trim() || profile.name.length > 255)
    refuse(400, "Razón social requerida (hasta 255 caracteres)");
  const clean: Record<string, string> = {};
  for (const [key, rule] of Object.entries(PROFILE_FIELDS)) {
    const value = profile[key];
    if (value === undefined) continue;
    if (typeof value !== "string" || !rule.valid(value)) refuse(400, rule.error(key));
    clean[key] = rule === color || rule === image ? value : value.trim();
  }
  return clean;
}

const retired = (error: string, code: string) => (c: Context) => c.json({ error, code }, 410);

export function registerCompanyRoutes(app: Hono, deps: Dependencies) {
  const { pool } = deps;
  const api = orgRoutes(app, deps);

  // Solo Electsun: the only organization an account can be in is its own, while it is the primary one.
  api.get("/api/organizations", { access: "member" }, async ({ user }) => {
    const sql = "SELECT id,name,rnc,profile_version AS version FROM organizations WHERE id=$1";
    const row = await one(pool, sql, [user.organizationId]);
    return { success: true, organizations: row ? [{ ...row, role: normalizeRole(user.role) }] : [] };
  });
  app.post(
    "/api/organizations",
    retired(
      "SolarSim trabaja con una sola empresa: ya no se crean organizaciones nuevas.",
      ACCOUNT_ERROR_CODES.organizationsRetired,
    ),
  );

  // Kept for 2.17.1: only the primary organization is accepted (`resolveMembership`).
  api.post("/api/auth/switch-organization", { access: "member" }, async ({ user: actor, body }) => {
    const { organizationId } = await body();
    if (typeof organizationId !== "string") refuse(400, "Organización requerida");
    const user = await resolveMembership(pool, actor.id, organizationId);
    if (!user || !sameSession(user, actor)) return refuse(403, "No tienes acceso activo a esa organización");
    return { success: true, user, token: signSession(user, deps.jwtSecret) };
  });

  api.get("/api/organization/profile", { access: "member" }, async ({ user: { organizationId } }) => {
    const sql = "SELECT name,rnc,company_profile,profile_version FROM organizations WHERE id=$1";
    const row = await one(pool, sql, [organizationId]);
    if (!row) return refuse(404, "Organización no disponible");
    return { success: true, organizationId, ...companyProfile(row) };
  });

  const denied = "Solo ADMIN puede editar la empresa";
  api.patch("/api/organization/profile", { access: "admin", denied }, async ({ user, body, tx }) => {
    const { baseVersion, profile } = await body();
    if (!isVersion(baseVersion) || !profile || typeof profile !== "object" || Array.isArray(profile))
      refuse(400, "Perfil y baseVersion requeridos");
    const clean = cleanProfile(profile);
    const { organizationId } = user;
    const row = await tx((db) =>
      one(
        db,
        `UPDATE organizations SET name=$1,rnc=CASE WHEN $6 THEN $2 ELSE rnc END,company_profile=company_profile||$3::jsonb,profile_version=profile_version+1 WHERE id=$4 AND profile_version=$5 RETURNING name,rnc,company_profile,profile_version`,
        [
          clean.name,
          clean.rncOrId || null,
          JSON.stringify(clean),
          organizationId,
          baseVersion,
          clean.rncOrId !== undefined,
        ],
      ),
    );
    if (!row) return refuse(409, "Otra persona modificó la empresa. Recarga y revisa antes de guardar.");
    return { success: true, organizationId, ...companyProfile(row) };
  });

  // Accounts are created by an ADMIN (`POST /api/users`). 410 with an explicit `error`: the 2.17.1 client shows it as
  // is, while a 404/405 would read as an outdated server. Pending rows stay in the table.
  const invitationsRetired = retired(
    "Las invitaciones ya no existen: el administrador crea las cuentas del equipo desde «Cuentas del equipo».",
    ACCOUNT_ERROR_CODES.invitationsRetired,
  );
  app.on(["GET", "POST"], "/api/organization/invitations", invitationsRetired);
  app.delete("/api/organization/invitations/:id", invitationsRetired);
  app.post("/api/auth/accept-invitation", invitationsRetired);
}
