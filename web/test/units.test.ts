import { cleanLabel, deviceOf, isBot, refHost } from "../src/analytics";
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

import { cleanHealth, emptyHealth, healthChecks, withHealth } from "../src/health";

describe("health details", () => {
  const exclusion = [
    "Current use of anticoagulants such as warfarin",
    "Severe renal impairment (eGFR < 30)",
    "Type 1 diabetes",
  ];
  it("flags the rules a person's own details match, quoting the rule", () => {
    const h = { ...emptyHealth(), flags: ["blood_thinners", "kidney", "smoker"], medications: ["Warfarin 5mg"] };
    const checks = healthChecks(h, exclusion);
    expect(checks.map((c) => c.name)).toEqual(["Kidney problems", "Take blood thinners", "Your medicine: Warfarin 5mg"]);
    expect(checks.every((c) => c.status === "flag")).toBe(true);
    expect(checks[0].reason).toContain("kidney");
  });
  it("doesn't flag the condition being searched for", () => {
    const h = { ...emptyHealth(), conditions: ["type 2 diabetes"] };
    expect(healthChecks(h, exclusion, ["type 2 diabetes"])).toEqual([]);
    expect(healthChecks(h, exclusion, ["asthma"]).length).toBe(1);
  });
  it("drops unknown fields and odd values, and fills only gaps", () => {
    const h = cleanHealth({ birth_year: 1800, sex: "other", flags: ["kidney", 3, "x"], allergies: "penicillin; penicillin, latex" }, new Date("2026-06-01"));
    expect(h).toEqual({ birth_year: null, sex: null, flags: ["kidney"], conditions: [], medications: [], allergies: ["penicillin", "latex"] });
    const p = withHealth({ conditions: ["asthma"], age: 40, sex: null, pregnant: null, healthy_volunteer: false, city: null, state: null, country: null, other_terms: [] },
      { ...emptyHealth(), birth_year: 1970, sex: "female", flags: ["pregnant"] }, new Date("2026-06-01"));
    expect([p.age, p.sex, p.pregnant]).toEqual([40, "female", true]);
  });
});

describe("analytics helpers", () => {
  it("keeps only the referring site's host, and drops our own", () => {
    expect(refHost("https://www.linkedin.com/in/someone?x=1", "trial-finder.example.dev")).toBe("linkedin.com");
    expect(refHost("news.ycombinator.com", "trial-finder.example.dev")).toBe("news.ycombinator.com");
    expect(refHost("https://trial-finder.example.dev/privacy", "trial-finder.example.dev")).toBe("");
    expect(refHost("", "x")).toBe("");
  });
  it("tells phones, tablets and computers apart, and spots bots", () => {
    expect(deviceOf("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Mobile/15E148")).toBe("mobile");
    expect(deviceOf("Mozilla/5.0 (iPad; CPU OS 18_0)")).toBe("tablet");
    expect(deviceOf("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131")).toBe("desktop");
    expect(isBot("Mozilla/5.0 (compatible; bingbot/2.0)")).toBe(true);
    expect(isBot("")).toBe(true);
    expect(cleanLabel("Likely <script>")).toBe("likelyscript");
  });
});
