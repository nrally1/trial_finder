// Test doubles: D1 over Node's built-in SQLite, a fake Workers AI, and a software passkey.
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { webcrypto } from "node:crypto";
import { b64url, sha256 } from "../src/crypto";

const root = new URL("../", import.meta.url);

class Stmt {
  constructor(private db: DatabaseSync, private sql: string, private params: unknown[] = []) {}
  bind(...params: unknown[]) { return new Stmt(this.db, this.sql, params); }
  private norm() { return this.params.map((p) => (p === undefined ? null : p)) as any[]; }
  async first<T>(): Promise<T | null> { return ((this.db.prepare(this.sql).get(...this.norm()) as T) ?? null); }
  async all<T>() { return { results: this.db.prepare(this.sql).all(...this.norm()) as T[], success: true }; }
  async run() { const r = this.db.prepare(this.sql).run(...this.norm()); return { success: true, meta: { changes: Number(r.changes) } }; }
  runSync() { this.db.prepare(this.sql).run(...this.norm()); }
}

export function fakeD1(): any {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("schema.sql", root), "utf8"));
  return {
    raw: db,
    prepare: (sql: string) => new Stmt(db, sql),
    batch: async (stmts: Stmt[]) => {
      db.exec("BEGIN");
      try { for (const s of stmts) s.runSync(); db.exec("COMMIT"); } catch (e) { db.exec("ROLLBACK"); throw e; }
      return stmts.map(() => ({ success: true }));
    },
  };
}

export function fakeAI(answer: object | Error) {
  const calls: unknown[] = [];
  return {
    calls,
    run: async (_model: string, input: unknown) => {
      calls.push(input);
      if (answer instanceof Error) throw answer;
      return { response: answer, usage: { prompt_tokens: 900, completion_tokens: 60 } };
    },
  };
}

// ---------- tiny CBOR encoder, enough to build an attestation object ----------

function head(major: number, n: number): number[] {
  if (n < 24) return [(major << 5) | n];
  if (n < 256) return [(major << 5) | 24, n];
  return [(major << 5) | 25, n >> 8, n & 255];
}

export function cbor(v: unknown): Uint8Array {
  const out: number[] = [];
  const put = (x: unknown) => {
    if (typeof x === "number") out.push(...(x >= 0 ? head(0, x) : head(1, -1 - x)));
    else if (typeof x === "string") { const b = new TextEncoder().encode(x); out.push(...head(3, b.length), ...b); }
    else if (x instanceof Uint8Array) out.push(...head(2, x.length), ...x);
    else if (x instanceof Map) { out.push(...head(5, x.size)); for (const [k, val] of x) { put(k); put(val); } }
    else throw new Error("cbor: unsupported");
  };
  put(v);
  return new Uint8Array(out);
}

function rawToDer(raw: Uint8Array): Uint8Array {
  const int = (b: Uint8Array) => {
    let i = 0; while (i < b.length - 1 && b[i] === 0) i++;
    let v = Array.from(b.slice(i)); if (v[0] & 0x80) v = [0, ...v];
    return [0x02, v.length, ...v];
  };
  const body = [...int(raw.slice(0, 32)), ...int(raw.slice(32))];
  return new Uint8Array([0x30, body.length, ...body]);
}

const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const u32 = (n: number) => new Uint8Array([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);

/** A software passkey (ES256) that answers create() and get() like a browser would. */
export class SoftPasskey {
  counter = 0;
  credId = webcrypto.getRandomValues(new Uint8Array(16));
  keys!: CryptoKeyPair;
  userHandle = "";

  async init() {
    this.keys = await webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]) as CryptoKeyPair;
    return this;
  }

  async create(opts: any, origin: string, overrides: { rpId?: string; origin?: string } = {}) {
    this.userHandle = opts.user.id;
    const jwk = await webcrypto.subtle.exportKey("jwk", this.keys.publicKey);
    const b = (s: string) => Uint8Array.from(Buffer.from(s, "base64url"));
    const cose = cbor(new Map<number, unknown>([[1, 2], [3, -7], [-1, 1], [-2, b(jwk.x!)], [-3, b(jwk.y!)]]));
    const authData = concat(
      await sha256(overrides.rpId ?? opts.rp.id), new Uint8Array([0x45]), u32(this.counter),
      new Uint8Array(16), new Uint8Array([0, this.credId.length]), this.credId, cose,
    );
    const clientData = JSON.stringify({ type: "webauthn.create", challenge: opts.challenge, origin: overrides.origin ?? origin });
    return {
      id: b64url(this.credId),
      response: {
        clientDataJSON: b64url(new TextEncoder().encode(clientData)),
        attestationObject: b64url(cbor(new Map<string, unknown>([["fmt", "none"], ["attStmt", new Map()], ["authData", authData]]))),
      },
    };
  }

  async get(opts: any, origin: string, overrides: { key?: CryptoKey; counter?: number } = {}) {
    this.counter = overrides.counter ?? this.counter + 1;
    const authData = concat(await sha256(opts.rpId), new Uint8Array([0x05]), u32(this.counter));
    const clientData = new TextEncoder().encode(JSON.stringify({ type: "webauthn.get", challenge: opts.challenge, origin }));
    const signed = concat(authData, await sha256(clientData));
    const raw = new Uint8Array(await webcrypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, overrides.key ?? this.keys.privateKey, signed));
    return {
      id: b64url(this.credId),
      response: {
        clientDataJSON: b64url(clientData), authenticatorData: b64url(authData),
        signature: b64url(rawToDer(raw)), userHandle: this.userHandle,
      },
    };
  }
}
