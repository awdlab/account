import { describe, expect, it } from 'vitest';
import { tokenBoxFromEnv } from './token-box';

const key = Buffer.alloc(32, 7).toString('base64');

describe('token box', () => {
  it('seals and opens, never the same twice', () => {
    const b = tokenBoxFromEnv({ GRANT_TOKEN_KEY: key })!;
    const s = b.seal('1//refresh', 'u1|k');
    expect(s).not.toContain('refresh');
    expect(b.seal('1//refresh', 'u1|k')).not.toBe(s);
    expect(b.open(s, 'u1|k')).toBe('1//refresh');
    expect(() => b.open(s, 'u2|k')).toThrow();
    expect(() => tokenBoxFromEnv({ GRANT_TOKEN_KEY: Buffer.alloc(32, 8).toString('base64') })!.open(s, 'u1|k')).toThrow();
  });

  it('refuses a tampered or cut-off value', () => {
    const b = tokenBoxFromEnv({ GRANT_TOKEN_KEY: key })!;
    const raw = Buffer.from(b.seal('1//refresh', 'u1|k'), 'base64url');
    for (const i of [0, 12, raw.length - 1]) { // nonce, tag, ciphertext
      const bad = Buffer.from(raw);
      bad[i] ^= 1;
      expect(() => b.open(bad.toString('base64url'), 'u1|k')).toThrow();
    }
    // A 4-byte tag, of an empty text: with data missing too, the tag check would fail anyway and prove nothing.
    const empty = Buffer.from(b.seal('', 'u1|k'), 'base64url');
    expect(() => b.open(empty.subarray(0, 16).toString('base64url'), 'u1|k')).toThrow();
  });

  it('is off without a key and refuses a malformed one', () => {
    expect(tokenBoxFromEnv({})).toBeNull();
    for (const bad of ['short', `${key}!`, Buffer.alloc(31).toString('base64'), Buffer.alloc(33).toString('base64')]) {
      expect(() => tokenBoxFromEnv({ GRANT_TOKEN_KEY: bad })).toThrow('GRANT_TOKEN_KEY');
    }
  });
});
