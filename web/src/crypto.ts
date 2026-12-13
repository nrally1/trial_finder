/** Small helpers over WebCrypto: base64url, random tokens, hashing, AES-GCM. */

const enc = new TextEncoder();
const dec = new TextDecoder();

export function b64url(bytes: ArrayBuffer | Uint8Array): string {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = "";
  for (const b of u8) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromB64url(s: string): Uint8Array {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function randomBytes(n: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(n));
}

export const randomToken = (n = 32) => b64url(randomBytes(n));

export async function sha256(data: string | Uint8Array): Promise<Uint8Array> {
  const bytes = typeof data === "string" ? enc.encode(data) : data;
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
}

export const sha256b64 = async (data: string | Uint8Array) => b64url(await sha256(data));

/** Keyed hash, used so IP addresses are never stored in readable form. */
export async function hmac(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
}

async function aesKey(secret: string): Promise<CryptoKey> {
  // DATA_KEY is base64url of 32 random bytes; anything else is hashed down to 32 bytes.
  let raw: Uint8Array;
  try { raw = fromB64url(secret); } catch { raw = new Uint8Array(0); }
  if (raw.length !== 32) raw = await sha256(secret);
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

/** Encrypts a value with AES-256-GCM. The user id is bound in as associated data,
 *  so a row copied to another account will not decrypt. */
export async function seal(secret: string, value: unknown, userId: string): Promise<{ iv: string; data: string }> {
  const iv = randomBytes(12);
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: enc.encode(userId) },
    await aesKey(secret), enc.encode(JSON.stringify(value)),
  );
  return { iv: b64url(iv), data: b64url(ct) };
}

export async function open<T = unknown>(secret: string, sealed: { iv: string; data: string }, userId: string): Promise<T> {
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromB64url(sealed.iv), additionalData: enc.encode(userId) },
    await aesKey(secret), fromB64url(sealed.data),
  );
  return JSON.parse(dec.decode(pt)) as T;
}

export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
