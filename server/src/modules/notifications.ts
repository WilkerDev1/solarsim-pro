import type { Hono } from "hono";
import type { Dependencies } from "../dependencies.js";
import { edit, view } from "../http/access.js";
import { orgRoutes } from "../http/orgRoute.js";
import { many } from "../sql.js";

export function registerNotificationsRoutes(app: Hono, deps: Dependencies): void {
  const api = orgRoutes(app, deps);
  // The team's proposal activity (client names included): Propuestas ≥ Ver, marking it read affects the whole team.
  const proposals = { access: view("proposals") };
  api.get("/api/notifications", proposals, async ({ user }) => ({
    success: true,
    notifications: await many(
      deps.pool,
      `SELECT id, organization_id, user_id, project_id, project_code, client_name, author_name, action, message, read, created_at
       FROM team_notifications WHERE organization_id = $1 ORDER BY created_at DESC LIMIT 50`,
      [user.organizationId],
    ),
  }));
  api.patch("/api/notifications/mark-read", { access: edit("proposals") }, async ({ user, tx }) => {
    await tx((db) =>
      db.query("UPDATE team_notifications SET read = TRUE WHERE organization_id = $1", [user.organizationId]),
    );
    return { success: true, message: "Notificaciones marcadas como leídas" };
  });
}
