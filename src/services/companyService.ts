import { fetchWithIdleTimeout, fetchWithSessionRetry } from "./syncService";
import type { TransportOptions } from "./syncService";
import { networkErrorMessage } from "../features/session/cloudAccess";
import type { CompanyProfile } from "../types";

export interface CompanyResult {
  success: boolean;
  error?: string;
  /** Código HTTP; ausente si el servidor no respondió. */
  status?: number;
  organizationId?: string;
  profile?: Partial<CompanyProfile>;
  version?: number;
}
async function request(
  server: string,
  token: string,
  path: string,
  method = "GET",
  body?: unknown,
  options: TransportOptions = {},
): Promise<CompanyResult> {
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
            ? "Este servidor todavía no admite el perfil de la empresa. Se requiere actualizar la API."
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
  profile: (s: string, t: string, options: TransportOptions = {}) =>
    request(s, t, "organization/profile", "GET", undefined, options),
  saveProfile: (
    s: string,
    t: string,
    profile: Partial<CompanyProfile>,
    baseVersion: number,
  ) => request(s, t, "organization/profile", "PATCH", { profile, baseVersion }),
};
