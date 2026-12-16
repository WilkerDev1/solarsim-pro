import {
  can,
  isAdministrator,
  PERMISSION_MODULES,
  type PermissionModule,
  type PermissionSubject,
} from "../../../shared/permissions.js";

/**
 * What an organization route requires (ADR 0016, migration 019). Every route declares one (`orgRoutes`): the API reads
 * the account's levels from the database on each request and again inside the write transaction.
 *
 * - `member`: any signed-in member of the organization (profile, bootstrap, agent access, document images…).
 * - `admin`: the organization's ADMIN (users, organization profile and policies, AI keys).
 * - `{ module, level }`: that level in that module (`can`).
 * - `{ allOf }`: every requirement (linking a directory client to a proposal).
 * - `{ anyOf }`: at least one (folders, shared by proposals and quotations; uploads of any editor).
 */
export interface ModuleAccess {
  module: PermissionModule;
  level: "view" | "edit";
}
export type RouteAccess =
  "member" | "admin" | ModuleAccess | { allOf: readonly ModuleAccess[] } | { anyOf: readonly ModuleAccess[] };

export const view = (module: PermissionModule): ModuleAccess => ({ module, level: "view" });
export const edit = (module: PermissionModule): ModuleAccess => ({ module, level: "edit" });
/** «Editar» in at least one module: uploads, write agent grants. */
export const EDIT_ANY_MODULE: RouteAccess = Object.freeze({ anyOf: PERMISSION_MODULES.map(edit) });

const isModuleAccess = (access: RouteAccess): access is ModuleAccess =>
  typeof access === "object" && "module" in access;

/** Does the subject (with the levels the API resolved for it) meet `access`? */
export function allows(subject: PermissionSubject, access: RouteAccess): boolean {
  if (access === "member") return true;
  if (access === "admin") return isAdministrator(subject);
  if (isModuleAccess(access)) return can(subject, access.module, access.level);
  if ("allOf" in access) return access.allOf.every((need) => can(subject, need.module, need.level));
  return access.anyOf.some((need) => can(subject, need.module, need.level));
}

/** Compact text of a requirement (`proposals:edit`, `allOf(…)`, `anyOf(…)`): registry and tests. */
export function describeAccess(access: RouteAccess): string {
  if (typeof access === "string") return access;
  const one = (need: ModuleAccess) => `${need.module}:${need.level}`;
  if (isModuleAccess(access)) return one(access);
  return "allOf" in access ? `allOf(${access.allOf.map(one).join(",")})` : `anyOf(${access.anyOf.map(one).join(",")})`;
}

/** A `write` agent grant needs Editar in at least one module: the token never does more than its account. */
export const mayGrantWrite = (subject: PermissionSubject) => allows(subject, EDIT_ANY_MODULE);
