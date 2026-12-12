import type { Context, Hono } from "hono";
import type { Dependencies } from "../dependencies.js";
import { readObjectBody } from "../request.js";
import {
  lockOrganizationAdmin,
  resolveMembership,
  normalizeRole,
} from "../membership.js";
import jwt from "jsonwebtoken";
import { ACCOUNT_ERROR_CODES } from "../../../shared/accounts.js";
import { isAdminRole } from "../../../shared/permissions.js";
const stringFields = [
  "name",
  "commercialName",
  "rncOrId",
  "phone",
  "email",
  "address",
  "website",
  "defaultPaymentTerms",
  "defaultWarrantyNotes",
  "slogan",
  "instagram",
];
export function registerCompanyRoutes(app: Hono, deps: Dependencies) {
  const sign = (user: unknown) =>
    jwt.sign(user as object, deps.jwtSecret, {
      algorithm: "HS256",
      expiresIn: "7d",
    });
  // Solo Electsun: the only organization an account can be in is its own, while it is the primary one.
  app.get("/api/organizations", async (c) => {
    const actor = await deps.authenticate(c);
    if (!actor) return c.json({ error: "No autorizado" }, 401);
    const row = (
      await deps.pool.query(
        "SELECT id,name,rnc,profile_version AS version FROM organizations WHERE id=$1",
        [actor.organizationId],
      )
    ).rows[0];
    return c.json({
      success: true,
      organizations: row ? [{ ...row, role: normalizeRole(actor.role) }] : [],
    });
  });
  app.post("/api/organizations", (c) =>
    c.json(
      {
        error:
          "SolarSim trabaja con una sola empresa: ya no se crean organizaciones nuevas.",
        code: ACCOUNT_ERROR_CODES.organizationsRetired,
      },
      410,
    ),
  );
  // Kept for 2.17.1: only the primary organization is accepted (`resolveMembership`).
  app.post("/api/auth/switch-organization", async (c) => {
    const actor = await deps.authenticate(c);
    if (!actor) return c.json({ error: "No autorizado" }, 401);
    const body = await readObjectBody(c);
    if (typeof body.organizationId !== "string")
      return c.json({ error: "Organización requerida" }, 400);
    const user = await resolveMembership(
      deps.pool,
      actor.id,
      body.organizationId,
    );
    if (!user || (user.authVersion ?? 0) !== (actor.authVersion ?? 0))
      return c.json(
        { error: "No tienes acceso activo a esa organización" },
        403,
      );
    return c.json({ success: true, user, token: sign(user) });
  });
  app.get("/api/organization/profile", async (c) => {
    const actor = await deps.authenticate(c);
    if (!actor) return c.json({ error: "No autorizado" }, 401);
    const row = (
      await deps.pool.query(
        "SELECT name,rnc,company_profile,profile_version FROM organizations WHERE id=$1",
        [actor.organizationId],
      )
    ).rows[0];
    if (!row) return c.json({ error: "Organización no disponible" }, 404);
    return c.json({
      success: true,
      organizationId: actor.organizationId,
      version: row.profile_version,
      profile: {
        ...row.company_profile,
        name: row.name,
        rncOrId: row.rnc || "",
      },
    });
  });
  app.patch("/api/organization/profile", async (c) => {
    const actor = await deps.authenticate(c);
    if (!actor) return c.json({ error: "No autorizado" }, 401);
    if (!isAdminRole(actor.role))
      return c.json({ error: "Solo ADMIN puede editar la empresa" }, 403);
    const body = await readObjectBody(c),
      profile = body.profile;
    if (
      !Number.isSafeInteger(body.baseVersion) ||
      body.baseVersion < 1 ||
      !profile ||
      typeof profile !== "object" ||
      Array.isArray(profile)
    )
      return c.json({ error: "Perfil y baseVersion requeridos" }, 400);
    if (
      typeof profile.name !== "string" ||
      !profile.name.trim() ||
      profile.name.length > 255
    )
      return c.json(
        { error: "Razón social requerida (hasta 255 caracteres)" },
        400,
      );
    const clean: Record<string, string> = {};
    for (const key of stringFields) {
      if (profile[key] !== undefined) {
        if (
          typeof profile[key] !== "string" ||
          profile[key].length >
            (key === "name" ? 255 : key === "rncOrId" ? 32 : 3000)
        )
          return c.json({ error: "Campo inválido: " + key }, 400);
        clean[key] = profile[key].trim();
      }
    }
    for (const key of ["primaryColor", "accentColor"])
      if (profile[key] !== undefined) {
        if (
          typeof profile[key] !== "string" ||
          !/^#[0-9a-f]{6}$/i.test(profile[key])
        )
          return c.json({ error: "Color inválido" }, 400);
        clean[key] = profile[key];
      }
    for (const key of [
      "logoBase64",
      "signatureSealBase64",
      "watermarkLogoBase64",
    ])
      if (profile[key] !== undefined) {
        if (
          typeof profile[key] !== "string" ||
          profile[key].length > 2800000 ||
          (profile[key] &&
            !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(
              profile[key],
            ))
        )
          return c.json(
            { error: "Imagen inválida; usa PNG, JPEG o WebP hasta 2 MB" },
            400,
          );
        clean[key] = profile[key];
      }
    const client = await deps.pool.connect();
    try {
      await client.query("BEGIN");
      const denied = await lockOrganizationAdmin(client, actor);
      if (denied) {
        await client.query("ROLLBACK");
        return c.json({ error: "Permisos cambiaron" }, denied);
      }
      const result = await client.query(
        `UPDATE organizations SET name=$1,rnc=CASE WHEN $6 THEN $2 ELSE rnc END,company_profile=company_profile||$3::jsonb,profile_version=profile_version+1 WHERE id=$4 AND profile_version=$5 RETURNING name,rnc,company_profile,profile_version`,
        [
          clean.name,
          clean.rncOrId || null,
          JSON.stringify(clean),
          actor.organizationId,
          body.baseVersion,
          clean.rncOrId !== undefined,
        ],
      );
      if (!result.rows.length) {
        await client.query("ROLLBACK");
        return c.json(
          {
            error:
              "Otra persona modificó la empresa. Recarga y revisa antes de guardar.",
          },
          409,
        );
      }
      await client.query("COMMIT");
      const row = result.rows[0];
      return c.json({
        success: true,
        organizationId: actor.organizationId,
        version: row.profile_version,
        profile: {
          ...row.company_profile,
          name: row.name,
          rncOrId: row.rnc || "",
        },
      });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  });
  // Accounts are created by an ADMIN (`POST /api/users`). 410 with an explicit `error`: the 2.17.1 client shows it as
  // is, while a 404/405 would read as an outdated server. Pending rows stay in the table.
  const invitationsRetired = (c: Context) =>
    c.json(
      {
        error:
          "Las invitaciones ya no existen: el administrador crea las cuentas del equipo desde «Cuentas del equipo».",
        code: ACCOUNT_ERROR_CODES.invitationsRetired,
      },
      410,
    );
  app.get("/api/organization/invitations", invitationsRetired);
  app.post("/api/organization/invitations", invitationsRetired);
  app.delete("/api/organization/invitations/:id", invitationsRetired);
  app.post("/api/auth/accept-invitation", invitationsRetired);
}
