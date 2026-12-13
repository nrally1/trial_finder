// Browser code for Trial Finder. Built with esbuild into app.js. All page text is set with
// textContent, so nothing from a trial record can inject HTML.

type Status = "pass" | "fail" | "unknown" | "note";
interface Check { name: string; status: Status; reason: string }
interface TrialResult {
  nct_id: string; title: string; url: string; phases: string[]; interventions: string[];
  verdict: "likely" | "possible" | "unlikely"; checks: Check[]; nearby_sites: string[]; site_count: number;
  plain_inclusion: string[]; plain_exclusion: string[];
}
interface Profile {
  conditions: string[]; age: number | null; sex: string | null; pregnant: boolean | null;
  state: string | null; country: string | null; [k: string]: unknown;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const ICON: Record<Status, string> = { pass: "✓", fail: "✗", unknown: "?", note: "i" };
const VERDICT = { likely: "Likely a fit", possible: "Possibly a fit", unlikely: "Probably not a fit" };
const READER: Record<string, string> = { ai: "Read by AI", rules: "Read by the basic reader", edited: "Your corrections" };

let lastProfile: Profile | null = null;
let signedIn = false;

function el(tag: string, attrs: Record<string, string> = {}, ...children: (Node | string)[]): HTMLElement {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...children);
  return node;
}

async function api<T = any>(path: string, method = "GET", data?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: data === undefined ? {} : { "Content-Type": "application/json" },
    body: data === undefined ? undefined : JSON.stringify(data),
    credentials: "same-origin",
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error || "Something went wrong. Please try again.");
  return out as T;
}

function showError(msg: string | null) {
  const e = $("error");
  e.textContent = msg ?? "";
  e.hidden = !msg;
}

// ---------------------------------------------------------------- passkeys

const toBytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
const toB64 = (b: ArrayBuffer | null) => (b ? btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") : null);

async function createAccount(name: string) {
  if (!window.PublicKeyCredential) throw new Error("This browser doesn't support passkeys. Try an up-to-date Chrome, Safari, Edge or Firefox.");
  const { challengeId, publicKey } = await api("/api/auth/register/options", "POST", { name });
  const cred = (await navigator.credentials.create({
    publicKey: { ...publicKey, challenge: toBytes(publicKey.challenge), user: { ...publicKey.user, id: toBytes(publicKey.user.id) } },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error("No passkey was created.");
  const r = cred.response as AuthenticatorAttestationResponse;
  await api("/api/auth/register/verify", "POST", {
    challengeId,
    credential: { id: cred.id, response: { clientDataJSON: toB64(r.clientDataJSON), attestationObject: toB64(r.attestationObject) } },
  });
}

async function signIn() {
  if (!window.PublicKeyCredential) throw new Error("This browser doesn't support passkeys.");
  const { challengeId, publicKey } = await api("/api/auth/login/options", "POST", {});
  const cred = (await navigator.credentials.get({
    publicKey: { ...publicKey, challenge: toBytes(publicKey.challenge) },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error("Sign-in was cancelled.");
  const r = cred.response as AuthenticatorAssertionResponse;
  await api("/api/auth/login/verify", "POST", {
    challengeId,
    credential: {
      id: cred.id,
      response: {
        clientDataJSON: toB64(r.clientDataJSON), authenticatorData: toB64(r.authenticatorData),
        signature: toB64(r.signature), userHandle: toB64(r.userHandle),
      },
    },
  });
}

function passkeyError(err: unknown): string {
  if (err instanceof DOMException && (err.name === "NotAllowedError" || err.name === "AbortError")) return "The passkey step was cancelled or timed out.";
  return err instanceof Error ? err.message : "Something went wrong.";
}

// ---------------------------------------------------------------- account UI

async function refreshAccount() {
  const me = await api<{ user: { name: string } | null }>("/api/me").catch(() => ({ user: null }));
  signedIn = !!me.user;
  $("signed-in").hidden = !signedIn;
  $("signed-out").hidden = signedIn;
  $("save-wrap").hidden = !signedIn;
  $("who").textContent = me.user ? `Signed in as ${me.user.name}` : "";
  if (!signedIn) $("saved").hidden = true;
}

async function loadSaved() {
  const list = $("saved-list");
  list.replaceChildren(el("li", {}, "Loading..."));
  try {
    const { items } = await api<{ items: { id: string; label: string; text: string; created_at: number }[] }>("/api/saved");
    list.replaceChildren();
    if (!items.length) list.append(el("li", { class: "hint" }, "Nothing saved yet. Tick “Save this search” when you search."));
    for (const it of items) {
      const run = el("button", { type: "button", class: "link" }, "Run");
      const del = el("button", { type: "button", class: "link danger" }, "Delete");
      run.addEventListener("click", () => { ($("description") as HTMLTextAreaElement).value = it.text; $("saved").hidden = true; search(); });
      del.addEventListener("click", async () => { await api(`/api/saved/${it.id}`, "DELETE"); loadSaved(); });
      list.append(el("li", {},
        el("span", {}, el("strong", {}, it.label), el("br"), el("span", { class: "hint" }, new Date(it.created_at).toLocaleDateString())),
        el("span", { class: "actions" }, run, del)));
    }
  } catch (err) {
    list.replaceChildren(el("li", {}, err instanceof Error ? err.message : "Couldn't load saved searches."));
  }
}

// ---------------------------------------------------------------- results

const SVG_NS = "http://www.w3.org/2000/svg";
function svg(viewBox: string, cls: string, d: string, fill = "none"): SVGSVGElement {
  const s = document.createElementNS(SVG_NS, "svg");
  s.setAttribute("viewBox", viewBox); s.setAttribute("class", cls); s.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", d); path.setAttribute("fill", fill);
  if (fill === "none") { path.setAttribute("stroke", "currentColor"); path.setAttribute("stroke-width", "2"); path.setAttribute("stroke-linecap", "round"); path.setAttribute("stroke-linejoin", "round"); }
  s.append(path);
  return s;
}

function phaseLabel(p: string): string | null {
  if (!p || p === "NA") return null;
  const m = /^(EARLY_)?PHASE(\d)$/.exec(p);
  if (!m) return p.charAt(0) + p.slice(1).toLowerCase();
  return (m[1] ? "Early phase " : "Phase ") + m[2];
}

function sitesLabel(t: TrialResult): string {
  if (t.nearby_sites.length) return "Near you: " + t.nearby_sites.join(" · ");
  if (!t.site_count) return "No sites listed yet";
  return t.site_count === 1 ? "1 site listed" : `${t.site_count} sites listed`;
}

function renderTrial(t: TrialResult): HTMLElement {
  const checks = el("ul", { class: "checks" });
  for (const c of t.checks) {
    checks.append(el("li", { class: c.status },
      el("span", { class: "icon", "aria-label": c.status }, ICON[c.status]),
      el("span", {}, el("strong", {}, c.name), c.reason)));
  }
  const bullets = (items: string[]) => {
    const ul = el("ul");
    for (const s of items.length ? items : ["Not listed"]) ul.append(el("li", {}, s));
    return ul;
  };
  const tags = el("div", { class: "tags" });
  for (const p of t.phases.map(phaseLabel).filter((x): x is string => !!x)) tags.append(el("span", { class: "tag phase" }, p));
  for (const i of t.interventions.slice(0, 3)) tags.append(el("span", { class: "tag" }, i));
  const link = el("a", { href: t.url, target: "_blank", rel: "noopener" }, t.title);
  link.append(svg("0 0 24 24", "ext", "M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"));
  const sites = el("p", { class: "sites" }, sitesLabel(t));
  sites.prepend(svg("0 0 24 24", "", "M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21Zm0-9a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z"));
  return el("article", { class: `trial ${t.verdict}`, "data-verdict": t.verdict },
    el("div", { class: "trial-head" },
      el("span", { class: `verdict ${t.verdict}` }, VERDICT[t.verdict]),
      el("span", { class: "nct" }, t.nct_id)),
    el("h3", {}, link),
    ...(tags.childElementCount ? [tags] : []),
    checks,
    el("div", { class: "trial-foot" },
      sites,
      el("details", {},
        el("summary", {}, "What the trial asks for, in plain words"),
        el("div", { class: "rules" },
          el("div", {}, el("h4", {}, "Who can join"), bullets(t.plain_inclusion)),
          el("div", {}, el("h4", {}, "Who can't join"), bullets(t.plain_exclusion))))));
}

function renderSummary(summary: string) {
  const box = $("summary");
  box.replaceChildren();
  for (const part of summary.split("; ")) {
    const isCond = part.startsWith("with ");
    box.append(el("span", { class: isCond ? "fact cond" : "fact" }, isCond ? part.slice(5) : part));
  }
}

let currentFilter = "all";
function applyFilter() {
  document.querySelectorAll<HTMLElement>("#results .trial").forEach((card) => {
    card.hidden = currentFilter !== "all" && card.dataset.verdict !== currentFilter;
  });
  document.querySelectorAll<HTMLButtonElement>(".filter").forEach((b) => {
    const on = b.dataset.filter === currentFilter;
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", String(on));
  });
}

function renderToolbar(results: TrialResult[]) {
  const n = { likely: 0, possible: 0, unlikely: 0 } as Record<string, number>;
  for (const t of results) n[t.verdict]++;
  const count = $("count");
  count.replaceChildren(el("strong", {}, String(results.length)), results.length === 1 ? " open trial" : " open trials",
    n.likely ? ` · ${n.likely} likely a fit` : "");
  document.querySelectorAll<HTMLButtonElement>(".filter").forEach((b) => {
    const f = b.dataset.filter ?? "all";
    const label = { all: "All", likely: "Likely", possible: "Possible", unlikely: "Probably not" }[f] ?? f;
    b.replaceChildren(label, el("span", { class: "n" }, String(f === "all" ? results.length : n[f] ?? 0)));
    b.disabled = f !== "all" && !n[f];
  });
  currentFilter = "all";
  applyFilter();
  $("toolbar").hidden = results.length === 0;
}

function fillEditForm(p: Profile) {
  ($("f-condition") as HTMLInputElement).value = p.conditions.join(", ");
  ($("f-age") as HTMLInputElement).value = p.age === null ? "" : String(p.age);
  ($("f-sex") as HTMLSelectElement).value = p.sex ?? "";
  ($("f-pregnant") as HTMLSelectElement).value = p.pregnant === null ? "" : p.pregnant ? "yes" : "no";
  ($("f-state") as HTMLInputElement).value = p.state ?? "";
  ($("f-country") as HTMLInputElement).value = p.country ?? "";
}

function editedProfile(): Profile {
  const v = (id: string) => ($(id) as HTMLInputElement).value.trim();
  const age = v("f-age");
  return {
    ...(lastProfile ?? {}),
    conditions: v("f-condition").split(/[,;]/).map((s) => s.trim()).filter(Boolean),
    age: age ? Number(age) : null,
    sex: v("f-sex") || null,
    pregnant: v("f-pregnant") ? v("f-pregnant") === "yes" : null,
    city: null,
    state: v("f-state") || null,
    country: v("f-country") || null,
  } as Profile;
}

async function search(profile?: Profile) {
  const go = $<HTMLButtonElement>("go");
  showError(null);
  const results = $("results");
  results.replaceChildren(el("div", { class: "skeleton" }), el("div", { class: "skeleton" }), el("div", { class: "skeleton" }));
  $("toolbar").hidden = true;
  $("how").hidden = true;
  go.disabled = true;
  go.replaceChildren(el("span", { class: "spinner", "aria-hidden": "true" }), "Searching...");
  try {
    const text = ($("description") as HTMLTextAreaElement).value;
    const save = signedIn && ($("save") as HTMLInputElement).checked && !profile;
    const data = await api("/api/match", "POST", profile ? { profile } : { text, save });
    lastProfile = data.profile;
    renderSummary(data.summary);
    const reader = $("reader");
    reader.textContent = READER[data.parser] ?? "";
    reader.className = data.parser === "ai" ? "badge ai" : "badge";
    const note = $("ai-note");
    note.textContent = data.ai_note ?? (!signedIn && data.parser === "rules" ? "Create a free account to have the AI reader read your description." : "");
    note.hidden = !note.textContent;
    fillEditForm(data.profile);
    $("understood").hidden = false;

    results.replaceChildren();
    const empty = (title: string, body: string) => el("div", { class: "empty" }, el("strong", {}, title), body);
    if (data.message) results.append(empty("Tell us a little more", data.message));
    else if (!data.results.length) results.append(empty("No open trials found", "Try another wording, a broader condition or a nearby state."));
    for (const t of data.results as TrialResult[]) results.append(renderTrial(t));
    renderToolbar(data.message ? [] : data.results);
    $("understood").scrollIntoView({ behavior: "smooth", block: "start" });
    if (data.source === "snapshot") results.append(el("p", { class: "hint" }, "Showing saved sample data because the live registry couldn't be reached."));
    if (data.saved) ($("save") as HTMLInputElement).checked = false;
  } catch (err) {
    results.replaceChildren();
    showError(err instanceof Error ? err.message : "Something went wrong.");
  } finally {
    go.disabled = false;
    go.replaceChildren("Find trials");
  }
}

// ---------------------------------------------------------------- wiring

$("search").addEventListener("submit", (e) => { e.preventDefault(); search(); });
$("description").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); ($("search") as HTMLFormElement).requestSubmit(); }
});
document.querySelectorAll<HTMLButtonElement>(".filter").forEach((b) =>
  b.addEventListener("click", () => { currentFilter = b.dataset.filter ?? "all"; applyFilter(); }));
$("edit-form").addEventListener("submit", (e) => { e.preventDefault(); search(editedProfile()); });
document.querySelectorAll<HTMLButtonElement>(".chip").forEach((chip) =>
  chip.addEventListener("click", () => { ($("description") as HTMLTextAreaElement).value = chip.textContent ?? ""; search(); }));

$("show-signup").addEventListener("click", () => {
  $("signup").hidden = false;
  $("signup").scrollIntoView({ behavior: "smooth", block: "center" });
  ($("signup-name") as HTMLInputElement).focus({ preventScroll: true });
});
$("hide-signup").addEventListener("click", () => { $("signup").hidden = true; });
$("signup-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  showError(null);
  try {
    await createAccount(($("signup-name") as HTMLInputElement).value);
    $("signup").hidden = true;
    await refreshAccount();
  } catch (err) { showError(passkeyError(err)); }
});
$("signin").addEventListener("click", async () => {
  showError(null);
  try { await signIn(); await refreshAccount(); } catch (err) { showError(passkeyError(err)); }
});
$("signout").addEventListener("click", async () => { await api("/api/auth/logout", "POST", {}); await refreshAccount(); });
$("show-saved").addEventListener("click", () => {
  const panel = $("saved");
  panel.hidden = !panel.hidden;
  if (!panel.hidden) loadSaved();
});
$("delete-account").addEventListener("click", async () => {
  if (!confirm("Delete your account and every saved search? This can't be undone.")) return;
  try { await api("/api/me", "DELETE"); await refreshAccount(); } catch (err) { showError(err instanceof Error ? err.message : "Couldn't delete."); }
});

refreshAccount();
