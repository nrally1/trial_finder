// Plain JavaScript, no build step: send the description, render the results.
const form = document.getElementById("search");
const box = document.getElementById("description");
const results = document.getElementById("results");
const understood = document.getElementById("understood");
const errorEl = document.getElementById("error");
const go = document.getElementById("go");

const ICON = { pass: "✓", fail: "✗", unknown: "?", note: "i" };
const VERDICT = {
  likely: "Likely a fit",
  possible: "Possibly a fit",
  unlikely: "Probably not a fit",
};

document.querySelectorAll(".chip").forEach((chip) =>
  chip.addEventListener("click", () => { box.value = chip.textContent; form.requestSubmit(); })
);

// Build elements with textContent only, so trial text can never inject HTML.
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  for (const c of children) node.append(c);
  return node;
}

function list(items) {
  const ul = el("ul");
  items.forEach((t) => ul.append(el("li", {}, t)));
  return ul;
}

function renderTrial(t) {
  const checks = el("ul", { class: "checks" });
  t.checks.forEach((c) =>
    checks.append(el("li", { class: c.status },
      el("span", { class: "icon", "aria-label": c.status }, ICON[c.status]),
      el("strong", {}, c.name + ": "), c.reason))
  );

  const details = el("details", {},
    el("summary", {}, "What the trial asks for, in plain words"),
    el("h4", {}, "Who can join"), list(t.plain_inclusion.length ? t.plain_inclusion : ["Not listed"]),
    el("h4", {}, "Who can't join"), list(t.plain_exclusion.length ? t.plain_exclusion : ["Not listed"]));

  const sites = t.nearby_sites.length
    ? el("p", { class: "sites" }, "Nearby: " + t.nearby_sites.join(" · "))
    : el("p", { class: "sites" }, `${t.site_count} site(s) listed`);

  return el("article", { class: "trial" },
    el("div", { class: `verdict ${t.verdict}` }, VERDICT[t.verdict]),
    el("h3", {}, el("a", { href: t.url, target: "_blank", rel: "noopener" }, t.title)),
    el("p", { class: "meta" }, [t.nct_id, ...t.phases, t.interventions.slice(0, 3).join(", ")]
      .filter(Boolean).join(" · ")),
    checks, sites, details);
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  errorEl.hidden = true;
  results.replaceChildren();
  understood.hidden = true;
  go.disabled = true;
  go.textContent = "Searching...";
  try {
    const res = await fetch("/api/match", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ description: box.value }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail?.[0]?.msg || data.detail || "Something went wrong.");

    understood.replaceChildren(
      el("strong", {}, "What we understood: "), data.understood,
      el("span", { class: "hint" }, " Not right? Add or reword details and search again."));
    understood.hidden = false;

    if (!data.results.length) {
      results.append(el("p", {}, "No open trials found for that. Try another wording or a nearby state."));
    }
    data.results.forEach((t) => results.append(renderTrial(t)));
    if (data.source === "snapshot") {
      results.append(el("p", { class: "hint" }, "Showing saved sample data because the live registry couldn't be reached."));
    }
  } catch (err) {
    errorEl.textContent = err.message;
    errorEl.hidden = false;
  } finally {
    go.disabled = false;
    go.textContent = "Find trials";
  }
});
