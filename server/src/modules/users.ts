import { readObjectBody } from "../request.js";
import type { Hono } from "hono";
import type { Dependencies } from "../dependencies.js";
import bcrypt from "bcryptjs";
import { normalizeRole, lockOrganizationAdmin } from "../membership.js";
import { isAdminRole } from "../../../shared/permissions.js";
import { ACCOUNT_ERROR_CODES } from "../../../shared/accounts.js";
const knownRole = (role: unknown) =>
  typeof role === "string" &&
  ["ADMIN", "EDITOR", "LECTOR", "VIEWER"].includes(role.toUpperCase());
/** The team: accounts whose own organization is this one. Secondary memberships no longer grant access (Solo Electsun). */
const roster = `SELECT u.id,u.name,u.email,u.password_hash,u.organization_id,u.created_at,u.role,u.is_active,
  TRUE AS can_edit_identity
  FROM users u WHERE u.organization_id=$1`;
const publicMember = (row: any, org: string) => ({
  id: row.id,
  name: row.name,
  email: row.email,
  role: normalizeRole(row.role),
  isActive: row.is_active,
  organizationId: org,
  createdAt: row.created_at,
  canEditIdentity: row.can_edit_identity,
});
export function registerUsersRoutes(
  app: Hono,
  { pool, authenticate }: Dependencies,
): void {
  app.get("/api/users", async (c) => {
    const actor = await authenticate(c);
    if (!actor) return c.json({ error: "No autorizado" }, 401);
    if (!isAdminRole(actor.role))
      return c.json({ error: "Solo ADMIN puede consultar los miembros" }, 403);
    const result = await pool.query(roster + " ORDER BY u.created_at", [
      actor.organizationId,
    ]);
    // Preserve the legacy snake-case fields while exposing contextual membership restrictions.
    return c.json({
      success: true,
      users: result.rows.map((r) => ({
        id: r.id,
        name: r.name,
        email: r.email,
        role: normalizeRole(r.role),
        is_active: r.is_active,
        created_at: r.created_at,
        canEditIdentity: r.can_edit_identity,
        organizationId: actor.organizationId,
      })),
    });
  });
  app.post("/api/users", async (c) => {
    const actor = await authenticate(c);
    if (!actor) return c.json({ error: "No autorizado" }, 401);
    if (!isAdminRole(actor.role))
      return c.json({ error: "Solo ADMIN puede crear usuarios" }, 403);
    const { name, email, password, role } = await readObjectBody(c);
    if (
      ![name, email, password].every(
        (v) => typeof v === "string" && v.trim(),
      ) ||
      name.length > 255 ||
      email.length > 255 ||
      !/^\S+@\S+\.\S+$/.test(email.trim()) ||
      password.length < 8 ||
      (role !== undefined && !knownRole(role))
    )
      return c.json(
        {
          error:
            "Nombre, correo, contraseña de 8 caracteres y rol válido requeridos",
        },
        400,
      );
    const passwordHash = await bcrypt.hash(password, 12),
      id = "usr-" + crypto.randomUUID(),
      resolvedRole = normalizeRole(role ?? "EDITOR");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const denied = await lockOrganizationAdmin(client, actor);
      if (denied) {
        await client.query("ROLLBACK");
        return c.json(
          { error: "La cuenta ya no tiene permisos ADMIN" },
          denied,
        );
      }
      await client.query(
        "INSERT INTO users(id,organization_id,name,email,password_hash,role,is_active) VALUES($1,$2,$3,$4,$5,$6,TRUE)",
        [
          id,
          actor.organizationId,
          name.trim(),
          email.trim().toLowerCase(),
          passwordHash,
          resolvedRole,
        ],
      );
      await client.query("COMMIT");
      return c.json({
        success: true,
        user: {
          id,
          name: name.trim(),
          email: email.trim().toLowerCase(),
          role: resolvedRole,
          isActive: true,
          canEditIdentity: true,
        },
      });
    } catch (error: any) {
      await client.query("ROLLBACK");
      if (error.code === "23505") {
        // Emails are unique in the whole database: say whose account holds it (never which organization).
        // On the connection already held (after ROLLBACK): a second one could wait for a saturated pool.
        const owner = (
          await client.query(
            "SELECT organization_id FROM users WHERE lower(email)=$1",
            [email.trim().toLowerCase()],
          )
        ).rows[0];
        return c.json(
          owner && owner.organization_id !== actor.organizationId
            ? {
                error:
                  "Ese correo ya tiene una cuenta. Pide a quien opera el servidor que la traslade a Electsun.",
                code: ACCOUNT_ERROR_CODES.emailInRetiredOrganization,
              }
            : {
                error: "Ese correo ya pertenece a otra cuenta del equipo.",
                code: ACCOUNT_ERROR_CODES.emailTaken,
              },
          409,
        );
      }
      throw error;
    } finally {
      client.release();
    }
  });
  app.patch("/api/users/:id", async (c) => {
    const actor = await authenticate(c);
    if (!actor) return c.json({ error: "No autorizado" }, 401);
    if (!isAdminRole(actor.role))
      return c.json({ error: "Solo ADMIN puede editar miembros" }, 403);
    const body = await readObjectBody(c);
    if (
      (body.role !== undefined && !knownRole(body.role)) ||
      (body.password !== undefined &&
        (typeof body.password !== "string" || body.password.length < 8)) ||
      (body.name !== undefined &&
        (typeof body.name !== "string" ||
          !body.name.trim() ||
          body.name.length > 255)) ||
      (body.isActive !== undefined && typeof body.isActive !== "boolean")
    )
      return c.json(
        { error: "Nombre, rol, estado o contraseña inválidos" },
        400,
      );
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const denied = await lockOrganizationAdmin(client, actor);
      if (denied) {
        await client.query("ROLLBACK");
        return c.json(
          { error: "La cuenta ya no tiene permisos ADMIN" },
          denied,
        );
      }
      await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [
        c.req.param("id"),
      ]);
      const current = (
        await client.query(roster + " AND u.id=$2", [
          actor.organizationId,
          c.req.param("id"),
        ])
      ).rows[0];
      if (!current) {
        await client.query("ROLLBACK");
        return c.json({ error: "Miembro no encontrado" }, 404);
      }
      if (
        !current.can_edit_identity &&
        (body.password !== undefined ||
          (body.name !== undefined && body.name.trim() !== current.name))
      ) {
        await client.query("ROLLBACK");
        return c.json(
          {
            error:
              "Esta cuenta pertenece a otras empresas. Aquí solo puedes editar sus permisos y acceso a esta organización.",
          },
          403,
        );
      }
      const nextRole =
          body.role === undefined
            ? normalizeRole(current.role)
            : normalizeRole(body.role),
        nextActive = body.isActive ?? current.is_active;
      if (
        current.is_active &&
        isAdminRole(normalizeRole(current.role)) &&
        (!nextActive || !isAdminRole(nextRole))
      ) {
        const others = (
          await client.query(roster + " AND u.id<>$2", [
            actor.organizationId,
            current.id,
          ])
        ).rows.filter((r) => r.is_active && isAdminRole(normalizeRole(r.role)));
        if (!others.length) {
          await client.query("ROLLBACK");
          return c.json(
            { error: "La organización debe conservar un administrador activo" },
            409,
          );
        }
      }
      {
        await client.query(
          "UPDATE users SET name=$1,role=$2,is_active=$3,password_hash=$4,auth_version=auth_version+$5,updated_at=clock_timestamp() WHERE id=$6",
          [
            current.can_edit_identity && body.name
              ? body.name.trim()
              : current.name,
            nextRole,
            nextActive,
            body.password
              ? await bcrypt.hash(body.password, 12)
              : current.password_hash,
            body.password ? 1 : 0,
            current.id,
          ],
        );
      }
      if (!nextActive || nextRole !== normalizeRole(current.role))
        await client.query(
          "UPDATE organization_invitations SET revoked_at=clock_timestamp() WHERE organization_id=$1 AND email=$2 AND accepted_at IS NULL AND revoked_at IS NULL",
          [actor.organizationId, current.email.toLowerCase()],
        );
      await client.query("COMMIT");
      return c.json({
        success: true,
        user: publicMember(
          {
            ...current,
            name:
              current.can_edit_identity && body.name
                ? body.name.trim()
                : current.name,
            role: nextRole,
            is_active: nextActive,
          },
          actor.organizationId,
        ),
      });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  });
  app.delete("/api/users/:id", async (c) => {
    const actor = await authenticate(c);
    if (!actor) return c.json({ error: "No autorizado" }, 401);
    if (!isAdminRole(actor.role))
      return c.json({ error: "Solo ADMIN puede retirar miembros" }, 403);
    if (c.req.param("id") === actor.id)
      return c.json({ error: "No puedes retirar tu propio acceso" }, 400);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const denied = await lockOrganizationAdmin(client, actor);
      if (denied) {
        await client.query("ROLLBACK");
        return c.json(
          { error: "La cuenta ya no tiene permisos ADMIN" },
          denied,
        );
      }
      await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [
        c.req.param("id"),
      ]);
      const current = (
        await client.query(roster + " AND u.id=$2", [
          actor.organizationId,
          c.req.param("id"),
        ])
      ).rows[0];
      if (!current) {
        await client.query("ROLLBACK");
        return c.json({ error: "Miembro no encontrado" }, 404);
      }
      if (current.is_active && isAdminRole(normalizeRole(current.role))) {
        const others = (
          await client.query(roster + " AND u.id<>$2", [
            actor.organizationId,
            current.id,
          ])
        ).rows.filter((r) => r.is_active && isAdminRole(normalizeRole(r.role)));
        if (!others.length) {
          await client.query("ROLLBACK");
          return c.json(
            { error: "La organización debe conservar un administrador activo" },
            409,
          );
        }
      }
      await client.query(
        "UPDATE organization_invitations SET revoked_at=clock_timestamp() WHERE organization_id=$1 AND email=$2 AND accepted_at IS NULL AND revoked_at IS NULL",
        [actor.organizationId, current.email.toLowerCase()],
      );
      // Removed from the organization: the account is disabled (identity and attribution are kept).
      await client.query(
        "UPDATE users SET is_active=FALSE,updated_at=clock_timestamp() WHERE id=$1",
        [current.id],
      );
      await client.query("COMMIT");
      return c.json({ success: true, deletedId: current.id });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  });
}
