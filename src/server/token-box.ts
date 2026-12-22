import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/** Seals long-lived tokens for the database. `aad` ties a sealed value to its row: it opens only with the same one. */
export interface TokenBox { seal(plain: string, aad: string): string; open(sealed: string, aad: string): string }

const ALG = 'aes-256-gcm';

/** `GRANT_TOKEN_KEY`: base64 of 32 random bytes. Unset: null (the feature is off). Sealed = base64url(nonce | tag | ciphertext). */
export function tokenBoxFromEnv(env: NodeJS.ProcessEnv): TokenBox | null {
  const raw = env['GRANT_TOKEN_KEY'];
  if (!raw) return null;
  // Buffer.from skips what is not base64, so check the text itself. The key never goes into the message.
  if (!/^[A-Za-z0-9+/]{43}=$/.test(raw)) throw new Error('GRANT_TOKEN_KEY must be base64 of exactly 32 bytes');
  const key = Buffer.from(raw, 'base64');
  return {
    seal(plain, aad) {
      const nonce = randomBytes(12);
      const c = createCipheriv(ALG, key, nonce).setAAD(Buffer.from(aad));
      const data = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
      return Buffer.concat([nonce, c.getAuthTag(), data]).toString('base64url');
    },
    open(sealed, aad) {
      const b = Buffer.from(sealed, 'base64url');
      // authTagLength: without it a cut-off (4 byte) tag would be accepted.
      const d = createDecipheriv(ALG, key, b.subarray(0, 12), { authTagLength: 16 }).setAAD(Buffer.from(aad));
      d.setAuthTag(b.subarray(12, 28));
      return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
    },
  };
}
