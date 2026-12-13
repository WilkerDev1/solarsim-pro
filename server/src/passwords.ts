import { randomInt } from "node:crypto";
import bcrypt from "bcryptjs";

/** bcrypt cost of every stored password (sign-in compares against the same cost for unknown emails). */
export const BCRYPT_COST = 12;

export const hashPassword = (password: string) =>
  bcrypt.hash(password, BCRYPT_COST);

/** No look-alikes (0/O, 1/l/I): it is read from a screen and typed by hand. */
const ALPHABET = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/**
 * Temporary password shown once to an ADMIN or operator: four groups of four from a 56-symbol alphabet
 * (about 93 bits), drawn with the CSPRNG. The account must change it on first sign-in (`must_change_password`).
 */
export function generateTemporaryPassword(): string {
  const groups: string[] = [];
  for (let g = 0; g < 4; g++) {
    let group = "";
    for (let i = 0; i < 4; i++) group += ALPHABET[randomInt(ALPHABET.length)];
    groups.push(group);
  }
  return groups.join("-");
}

/**
 * SET fragment for an UPDATE of `users` that turns `must_change_password` on for an existing account. An account that
 * already had its own password but no date (older than migration 016) gets its creation date, so `accountStatus`
 * never takes it for one that never signed in. An account still on its initial temporary password keeps NULL.
 */
export const KEEP_OWN_PASSWORD_DATE = `password_changed_at=CASE WHEN must_change_password THEN password_changed_at
  ELSE COALESCE(password_changed_at,created_at,clock_timestamp()) END`;
