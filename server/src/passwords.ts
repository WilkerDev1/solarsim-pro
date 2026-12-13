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
