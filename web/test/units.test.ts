import { describe, expect, it } from "vitest";
import { cleanProfile } from "../src/ai";
import { open, seal, fromB64url, b64url } from "../src/crypto";
import { decodeCbor, derToRaw } from "../src/webauthn";
import { emptyProfile } from "../src/profile";
import { parseRules } from "../src/parse";
import { studiesCondition } from "../src/trials";
import { cbor } from "./fakes";

describe("crypto", () => {
  it("round-trips base64url", () => {
    const b = new Uint8Array([0, 250, 251, 252, 253, 254, 255]);
    expect(fromB64url(b64url(b))).toEqual(b);
  });
  it("seals data so only the same account can open it", async () => {
    const s = await seal("k", { text: "secret" }, "user-a");
    expect(await open("k", s, "user-a")).toEqual({ text: "secret" });
    await expect(open("k", s, "user-b")).rejects.toThrow();
    await expect(open("other-key", s, "user-a")).rejects.toThrow();
  });
});

describe("cbor and signatures", () => {
  it("decodes maps, negatives, bytes and text", () => {
    const m = decodeCbor(cbor(new Map<unknown, unknown>([[1, 2], [-3, new Uint8Array([9])], ["fmt", "none"]]))).value;
    expect(m.get(1)).toBe(2);
    expect(m.get(-3)).toEqual(new Uint8Array([9]));
    expect(m.get("fmt")).toBe("none");
  });
  it("converts DER signatures with leading zeros", () => {
    const r = new Uint8Array(32).fill(0x80), s = new Uint8Array(32).fill(1);
    const der = new Uint8Array([0x30, 69, 0x02, 33, 0, ...r, 0x02, 32, ...s]);
    expect(derToRaw(der)).toEqual(new Uint8Array([...r, ...s]));
  });
});

describe("cleaning AI answers", () => {
  const rules = { ...emptyProfile(), state: "Texas", country: "United States" };
  it("keeps conditions outside the word lists instead of forcing a known one", () => {
    const p = cleanProfile({ conditions: ["Scoliosis", "T2DM", "my  lupus!"] }, emptyProfile());
    expect(p.conditions).toEqual(["scoliosis", "type 2 diabetes", "lupus"]);
  });
  it("maps free text to known conditions", () => {
    const p = cleanProfile({ conditions: ["T2DM"], age: 130, sex: "robot", country: "usa" }, emptyProfile());
    expect(p.conditions).toEqual(["type 2 diabetes"]);
    expect(p.age).toBeNull();
    expect(p.sex).toBeNull();
    expect(p.country).toBe("United States");
  });
  it("fills gaps from the rules and drops impossible facts", () => {
    const p = cleanProfile({ conditions: [], sex: "male", pregnant: true, state: "TX" }, rules);
    expect(p.state).toBe("Texas");
    expect(p.pregnant).toBeNull();
    expect(p.country).toBe("United States");
  });
});

describe("conditions outside the word lists", () => {
  it("rules reader picks up the words after 'with' or 'has'", () => {
    expect(parseRules("96 year old male with scoliosis").conditions).toEqual(["scoliosis"]);
    expect(parseRules("My mom has a rare kidney disease and lives in Ohio").conditions).toEqual(["rare kidney disease"]);
    expect(parseRules("I'm 40 and have multiple sclerosis, near Boston").conditions).toEqual(["multiple sclerosis"]);
    expect(parseRules("My dad is 78 and has Alzheimer's.").conditions).toEqual(["alzheimer's disease"]);
    expect(parseRules("I'm 30, healthy, in Texas").conditions).toEqual([]);
  });
  it("a trial studies a free-text condition when its words appear", () => {
    const t = { conditions: ["Adolescent Idiopathic Scoliosis"], title: "Bracing study" } as any;
    expect(studiesCondition(t, "scoliosis")).toBe(true);
    expect(studiesCondition(t, "crohn's disease")).toBe(false);
    expect(studiesCondition({ conditions: ["Crohn Disease"], title: "x" } as any, "crohn's disease")).toBe(true);
  });
});
