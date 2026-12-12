import { fetchWithIdleTimeout, fetchWithSessionRetry } from "./syncService";
import type { AuthResponse, TransportOptions } from "./syncService";
import { networkErrorMessage } from "../features/session/cloudAccess";
import type { CompanyProfile, UserRole } from "../types";

export interface OrganizationSummary {
  id: string;
  name: string;
  rnc: string | null;
  role: UserRole;
  version: number;
}
export interface OrganizationInvitation {
  id: string;
  email: string;
  role: UserRole;
  expiresAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
}
export interface CompanyResult {
  success: boolean;
  error?: string;
  /** Código HTTP; ausente si el servidor no respondió. */
  status?: number;
  organizations?: OrganizationSummary[];
  organization?: OrganizationSummary;
  organizationId?: string;
  profile?: Partial<CompanyProfile>;
  version?: number;
  invitations?: OrganizationInvitation[];
  code?: string;
}
async function request(
  server: string,
  token: string,
  path: string,
  method = "GET",
  body?: unknown,
  options: TransportOptions = {},
): Promise<CompanyResult & AuthResponse> {
  try {
    const call = (signal?: AbortSignal) =>
      fetchWithSessionRetry(server.trim().replace(/\/+$/, "") + "/api/" + path, {
        method,
        headers: {
          Authorization: "Bearer " + token,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        ...(signal ? { signal } : {}),
      });
    // Primera configuración: el perfil trae los logos en base64 y se corta por inactividad, no a los 12 s.
    const response =
      options.transport === "idle"
        ? await fetchWithIdleTimeout(call, "La descarga de la empresa", options)
        : await call();
    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.success)
      return {
        success: false,
        status: response.status,
        error:
          response.status === 404 || response.status === 405
            ? "Este servidor todavía no admite la gestión de organizaciones. Se requiere actualizar la API."
            : data?.error ||
              "No se pudo completar la operación (HTTP " +
                response.status +
                ").",
      };
    return { ...data, status: response.status };
  } catch (error) {
    return {
      success: false,
      error: networkErrorMessage(error, "No se pudo conectar al servidor."),
    };
  }
}
export const CompanyService = {
  list: (s: string, t: string) => request(s, t, "organizations"),
  create: (s: string, t: string, name: string) =>
    request(s, t, "organizations", "POST", { name }),
  switch: (s: string, t: string, organizationId: string) =>
    request(s, t, "auth/switch-organization", "POST", { organizationId }),
  profile: (s: string, t: string, options: TransportOptions = {}) =>
    request(s, t, "organization/profile", "GET", undefined, options),
  saveProfile: (
    s: string,
    t: string,
    profile: Partial<CompanyProfile>,
    baseVersion: number,
  ) => request(s, t, "organization/profile", "PATCH", { profile, baseVersion }),
  invitations: (s: string, t: string) =>
    request(s, t, "organization/invitations"),
  invite: (s: string, t: string, email: string, role: UserRole) =>
    request(s, t, "organization/invitations", "POST", { email, role }),
  revokeInvitation: (s: string, t: string, id: string) =>
    request(
      s,
      t,
      "organization/invitations/" + encodeURIComponent(id),
      "DELETE",
    ),
  acceptInvitation: (s: string, t: string, code: string) =>
    request(s, t, "auth/accept-invitation", "POST", { code }),
};
