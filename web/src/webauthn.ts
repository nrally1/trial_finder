/**
 * A small WebAuthn (passkey) verifier: enough of the spec for sign-up and sign-in
 * with attestation "none". It checks the challenge, origin, relying-party id hash,
 * user-presence flag, signature and signature counter. Kept dependency-free so the
 * Worker bundle stays small.
 */
import { b64url, equalBytes, fromB64url, sha256 } from "./crypto";

// ---------- minimal CBOR decoder (maps, arrays, ints, byte/text strings, simple values) ----------

export type CborValue = number | string | boolean | null | Uint8Array | CborValue[] | Map<CborValue, CborValue>;

export function decodeCbor(buf: Uint8Array): { value: CborValue; length: number } {
  let pos = 0;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const readLen = (info: number): number => {
    if (info < 24) return info;
    if (info === 24) return buf[pos++];
    if (info === 25) { const v = view.getUint16(pos); pos += 2; return v; }
    if (info === 26) { const v = view.getUint32(pos); pos += 4; return v; }
    if (info === 27) { const v = Number(view.getBigUint64(pos)); pos += 8; return v; }
    throw new Error("CBOR: indefinite lengths are not supported");
  };
  const item = (): CborValue => {
    if (pos >= buf.length) throw new Error("CBOR: unexpected end");
    const first = buf[pos++];
    const major = first >> 5, info = first & 31;
    switch (major) {
      case 0: return readLen(info);
      case 1: return -1 - readLen(info);
      case 2: { const n = readLen(info); const v = buf.slice(pos, pos + n); pos += n; return v; }
      case 3: { const n = readLen(info); const v = new TextDecoder().decode(buf.subarray(pos, pos + n)); pos += n; return v; }
      case 4: { const n = readLen(info); const a: CborValue[] = []; for (let i = 0; i < n; i++) a.push(item()); return a; }
      case 5: { const n = readLen(info); const m = new Map<CborValue, CborValue>(); for (let i = 0; i < n; i++) { const k = item(); m.set(k, item()); } return m; }
      case 7:
        if (info === 20) return false;
        if (info === 21) return true;
        if (info === 22) return null;
        throw new Error("CBOR: unsupported simple value");
      default: throw new Error("CBOR: unsupported major type " + major);
    }
  };
  const value = item();
  return { value, length: pos };
}

// ---------- authenticator data ----------

export interface AuthData {
  rpIdHash: Uint8Array;
  flags: number;
  counter: number;
  credentialId?: Uint8Array;
  publicKey?: Uint8Array; // COSE key bytes
}

export function parseAuthData(d: Uint8Array): AuthData {
  if (d.length < 37) throw new Error("authenticator data is too short");
  const view = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const out: AuthData = { rpIdHash: d.slice(0, 32), flags: d[32], counter: view.getUint32(33) };
  if (out.flags & 0x40) {
    // attested credential data: aaguid(16) | idLen(2) | id | COSE key
    const idLen = view.getUint16(53);
    out.credentialId = d.slice(55, 55 + idLen);
    const rest = d.subarray(55 + idLen);
    const { length } = decodeCbor(rest);
    out.publicKey = rest.slice(0, length);
  }
  return out;
}

/** Narrows a decoded value to a map, or throws: untrusted input never reaches the checks below untyped. */
function asMap(v: CborValue): Map<CborValue, CborValue> {
  if (!(v instanceof Map)) throw new Error("expected a CBOR map");
  return v;
}

function asBytes(v: CborValue | undefined): Uint8Array {
  if (!(v instanceof Uint8Array)) throw new Error("expected CBOR bytes");
  return v;
}

// ---------- COSE keys ----------

export const ALGS = [-7, -8, -257]; // ES256, EdDSA, RS256

async function importCose(coseBytes: Uint8Array): Promise<{ key: CryptoKey; alg: number }> {
  const m = asMap(decodeCbor(coseBytes).value);
  const kty = m.get(1), alg = m.get(3);
  if (kty === 2 && alg === -7) {
    const jwk = { kty: "EC", crv: "P-256", x: b64url(asBytes(m.get(-2))), y: b64url(asBytes(m.get(-3))), ext: true };
    return { alg, key: await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]) };
  }
  if (kty === 1 && alg === -8) {
    return { alg, key: await crypto.subtle.importKey("raw", asBytes(m.get(-2)), { name: "Ed25519" }, false, ["verify"]) };
  }
  if (kty === 3 && alg === -257) {
    const jwk = { kty: "RSA", n: b64url(asBytes(m.get(-1))), e: b64url(asBytes(m.get(-2))), alg: "RS256", ext: true };
    return { alg, key: await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]) };
  }
  throw new Error("unsupported key type");
}

/** ECDSA signatures come DER-encoded; WebCrypto wants the raw r||s form. */
export function derToRaw(der: Uint8Array): Uint8Array {
  if (der[0] !== 0x30) throw new Error("bad signature");
  let p = 2;
  const part = () => {
    if (der[p++] !== 0x02) throw new Error("bad signature");
    const len = der[p++];
    let v = der.subarray(p, p + len); p += len;
    while (v.length > 32 && v[0] === 0) v = v.subarray(1);
    const out = new Uint8Array(32); out.set(v, 32 - v.length);
    return out;
  };
  const r = part(), s = part();
  const raw = new Uint8Array(64); raw.set(r); raw.set(s, 32);
  return raw;
}

async function verifySig(coseKey: Uint8Array, sig: Uint8Array, data: Uint8Array): Promise<boolean> {
  const { key, alg } = await importCose(coseKey);
  if (alg === -7) return crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, derToRaw(sig), data);
  if (alg === -8) return crypto.subtle.verify({ name: "Ed25519" }, key, sig, data);
  return crypto.subtle.verify({ name: "RSASSA-PKCS1-v1_5" }, key, sig, data);
}

// ---------- ceremonies ----------

export interface Expected { challenge: string; origin: string; rpId: string }

function checkClientData(clientDataJSON: Uint8Array, type: string, exp: Expected) {
  const c = JSON.parse(new TextDecoder().decode(clientDataJSON));
  if (c.type !== type) throw new Error("wrong ceremony type");
  if (c.challenge !== exp.challenge) throw new Error("challenge mismatch");
  if (c.origin !== exp.origin) throw new Error("origin mismatch");
}

async function checkRp(auth: AuthData, rpId: string) {
  if (!equalBytes(auth.rpIdHash, await sha256(rpId))) throw new Error("relying party mismatch");
  if (!(auth.flags & 0x01)) throw new Error("user was not present");
}

export interface RegistrationResponse {
  id: string;
  response: { clientDataJSON: string; attestationObject: string };
}

export async function verifyRegistration(r: RegistrationResponse, exp: Expected) {
  const clientData = fromB64url(r.response.clientDataJSON);
  checkClientData(clientData, "webauthn.create", exp);
  const att = asMap(decodeCbor(fromB64url(r.response.attestationObject)).value);
  const auth = parseAuthData(asBytes(att.get("authData")));
  await checkRp(auth, exp.rpId);
  if (!auth.credentialId || !auth.publicKey) throw new Error("no credential in response");
  if (b64url(auth.credentialId) !== r.id) throw new Error("credential id mismatch");
  await importCose(auth.publicKey); // rejects key types we can't verify later
  return { credentialId: r.id, publicKey: b64url(auth.publicKey), counter: auth.counter };
}

export interface AssertionResponse {
  id: string;
  response: { clientDataJSON: string; authenticatorData: string; signature: string; userHandle?: string | null };
}

export async function verifyAssertion(r: AssertionResponse, exp: Expected, stored: { publicKey: string; counter: number }) {
  const clientData = fromB64url(r.response.clientDataJSON);
  checkClientData(clientData, "webauthn.get", exp);
  const authBytes = fromB64url(r.response.authenticatorData);
  const auth = parseAuthData(authBytes);
  await checkRp(auth, exp.rpId);
  const signed = new Uint8Array(authBytes.length + 32);
  signed.set(authBytes); signed.set(await sha256(clientData), authBytes.length);
  if (!(await verifySig(fromB64url(stored.publicKey), fromB64url(r.response.signature), signed))) throw new Error("bad signature");
  // A counter that doesn't move forward can mean a cloned key. Many passkeys always send 0.
  if ((auth.counter !== 0 || stored.counter !== 0) && auth.counter <= stored.counter) throw new Error("signature counter went backwards");
  return { counter: auth.counter };
}
