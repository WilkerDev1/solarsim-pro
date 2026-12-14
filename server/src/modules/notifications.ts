import type { Hono } from "hono";
import type { Dependencies } from "../dependencies.js";
import { orgRoutes } from "../http/orgRoute.js";
import { many } from "../sql.js";

export function registerNotificationsRoutes(app: Hono, deps: Dependencies): void {
  const api = orgRoutes(app, deps);
  api.get("/api/notifications", async ({ user }) => ({
    success: true,
    notifications: await many(
      deps.pool,
      `SELECT id, organization_id, user_id, project_id, project_code, client_name, author_name, action, message, read, created_at
       FROM team_notifications WHERE organization_id = $1 ORDER BY created_at DESC LIMIT 50`,
      [user.organizationId],
    ),
  }));
  api.patch("/api/notifications/mark-read", async ({ user }) => {
    await deps.pool.query("UPDATE team_notifications SET read = TRUE WHERE organization_id = $1", [
      user.organizationId,
    ]);
    return { success: true, message: "Notificaciones marcadas como leídas" };
  });
}
