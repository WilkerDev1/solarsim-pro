import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from "node:crypto";

/** Its own label: the derived key is unrelated to the one that signs sessions. */
const LABEL = "solarsim/organization-ai-key/v1";
const FORMAT = "v1";

export interface AiKeyVault {
  encrypt(organizationId: string, plaintext: string): string;
  /** `null` for anything that does not authenticate: tampered, from another organization or another secret. */
  decrypt(organizationId: string, stored: string): string | null;
}

/**
 * Encryption at rest of the organization AI key (ADR 0014): AES-256-GCM, random IV, organization id as AAD, stored as
 * `v1.<iv>.<tag>.<data>` in base64url. The key comes from AI_KEY_ENCRYPTION_SECRET or, without it, from JWT_SECRET by
 * HKDF. With the dedicated secret, values written earlier with JWT_SECRET are still readable.
 */
export function createAiKeyVault(secrets: {
  jwtSecret: string;
  encryptionSecret?: string;
}): AiKeyVault {
  const derive = (secret: string) =>
    Buffer.from(hkdfSync("sha256", secret, "", LABEL, 32));
  const keys = [secrets.encryptionSecret, secrets.jwtSecret]
    .filter((secret): secret is string => !!secret)
    .map(derive);
  const aad = (organizationId: string) =>
    Buffer.from(`${LABEL}:${organizationId}`);
  return {
    encrypt(organizationId, plaintext) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", keys[0], iv).setAAD(
        aad(organizationId),
      );
      const data = Buffer.concat([
        cipher.update(plaintext, "utf8"),
        cipher.final(),
      ]);
      return [
        FORMAT,
        ...[iv, cipher.getAuthTag(), data].map((b) => b.toString("base64url")),
      ].join(".");
    },
    decrypt(organizationId, stored) {
      const [format, ...parts] = stored.split(".");
      if (format !== FORMAT || parts.length !== 3) return null;
      const [iv, tag, data] = parts.map((p) => Buffer.from(p, "base64url"));
      if (iv.length !== 12 || tag.length !== 16) return null;
      for (const key of keys) {
        try {
          const decipher = createDecipheriv("aes-256-gcm", key, iv, {
            authTagLength: 16,
          })
            .setAAD(aad(organizationId))
            .setAuthTag(tag);
          return Buffer.concat([
            decipher.update(data),
            decipher.final(),
          ]).toString("utf8");
        } catch {
          /* Wrong key or tampered value: try the next one. */
        }
      }
      return null;
    },
  };
}
