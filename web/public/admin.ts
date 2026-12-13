export {}; // a module, so its names stay private

/** Owner-only analytics dashboard. Reads daily totals from /api/admin/stats. */

type Item = { label: string; n: number };
type Day = { day: string; visitors: number; pageviews: number; searches: number; signups: number };
interface Stats {
  days: number; from: string; to: string; totals: Record<string, number>; accounts: number; daily: Day[];
  top: Record<"clicks" | "referrers" | "countries" | "devices" | "pages" | "filters" | "outbound", Item[]>;
}
type Metric = "visitors" | "pageviews" | "searches" | "signups";

const $ = (id: string) => document.getElementById(id) as HTMLElement;
const SVG_NS = "http://www.w3.org/2000/svg";
const fmt = new Intl.NumberFormat("en-US");
const METRIC_NAME: Record<Metric, string> = { visitors: "Visitors", pageviews: "Page views", searches: "Searches", signups: "Sign-ups" };
const CLICK_NAME: Record<string, string> = {
  example: "Example searches", signup_click: "“Create free account”", signin_click: "“Sign in”", signout: "“Sign out”",
  health_open: "“My health details”", saved_open: "“Saved searches”", filter: "Result filters", fix_profile: "“Not right? Fix it”",
  trial_details: "“What the trial asks for”", trial_link: "Opened a trial on ClinicalTrials.gov", outbound: "Links to other sites",
  source_code: "Source code link", privacy: "Privacy link",
};
const FILTER_NAME: Record<string, string> = { all: "All", likely: "Likely", possible: "Possible", unlikely: "Probably not", flagged: "May rule you out" };
const DEVICE_NAME: Record<string, string> = { desktop: "Computer", mobile: "Phone", tablet: "Tablet" };
let regions: Intl.DisplayNames | null = null;
try { regions = new Intl.DisplayNames(["en"], { type: "region" }); } catch { /* older browsers show the code */ }

let data: Stats | null = null;
let metric: Metric = "visitors";
let days = 30;

function el(tag: string, cls = "", text = ""): HTMLElement {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text) n.textContent = text;
  return n;
}
function svgEl(tag: string, attrs: Record<string, string | number>): SVGElement {
  const n = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  return n;
}
const shortDay = (d: string) => new Date(d + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const longDay = (d: string) => new Date(d + "T00:00:00Z").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

function showMessage(html: string) {
  $("admin-body").hidden = true;
  const box = $("admin-msg");
  box.innerHTML = html;
  box.hidden = false;
}

async function load() {
  $("range-note").textContent = "Loading…";
  let res: Response;
  try { res = await fetch(`/api/admin/stats?days=${days}`, { credentials: "same-origin" }); }
  catch { showMessage("<p>We couldn't reach the server. Check your connection and reload.</p>"); return; }
  if (res.status === 401) {
    $("range-note").textContent = "";
    showMessage('<h2>Sign in to see your analytics</h2><p>This page is only for the site owner. <a href="/">Sign in on the home page</a> with your passkey, then come back here.</p>');
    return;
  }
  if (res.status === 403) {
    $("range-note").textContent = "";
    showMessage("<h2>This page is only for the site owner</h2><p>You're signed in, but this account isn't the owner of this site.</p>");
    return;
  }
  if (!res.ok) { showMessage("<p>Something went wrong loading the numbers. Please reload.</p>"); return; }
  data = (await res.json()) as Stats;
  $("admin-msg").hidden = true;
  $("admin-body").hidden = false;
  render();
}

function render() {
  if (!data) return;
  $("range-note").textContent = `${longDay(data.from)} to ${longDay(data.to)}`;
  renderStats(data);
  renderChart();
  renderTable(data.daily);
  renderTop("top-clicks", data.top.clicks, (l) => CLICK_NAME[l] ?? l, "No clicks yet.");
  renderTop("top-referrers", data.top.referrers, (l) => (l === "direct" ? "Typed or bookmarked" : l), "No visits yet.");
  renderTop("top-countries", data.top.countries, (l) => (l === "unknown" ? "Unknown" : regions?.of(l.toUpperCase()) ?? l.toUpperCase()), "No visits yet.");
  renderTop("top-devices", data.top.devices, (l) => DEVICE_NAME[l] ?? l, "No visits yet.");
  renderTop("top-filters", data.top.filters, (l) => FILTER_NAME[l] ?? l, "Nobody has filtered results yet.");
  renderTop("top-outbound", data.top.outbound, (l) => l, "Nobody has opened another site yet.");
}

function renderStats(s: Stats) {
  const tiles: [string, number, string][] = [
    ["Visitors", s.totals.visitors, "counted once a day"],
    ["Page views", s.totals.pageviews, ""],
    ["Searches", s.totals.searches, s.totals.ai_reads ? `${fmt.format(s.totals.ai_reads)} read by AI` : ""],
    ["Sign-ups", s.totals.signups, `${fmt.format(s.accounts)} accounts in total`],
    ["Sign-ins", s.totals.signins, ""],
    ["Clicks", s.totals.clicks, ""],
    ["Searches saved", s.totals.saved_searches, ""],
    ["Health details saved", s.totals.health_saves, ""],
  ];
  const grid = $("stats");
  grid.replaceChildren(...tiles.map(([label, n, sub]) => {
    const t = el("div", "stat");
    t.append(el("div", "stat-label", label), el("div", "stat-value", fmt.format(n)));
    if (sub) t.append(el("div", "stat-sub", sub));
    return t;
  }));
}

/** A rounded-top bar anchored to the baseline. */
function barPath(x: number, y: number, w: number, h: number): string {
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

function niceMax(v: number): number {
  if (v <= 4) return 4;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

function renderChart() {
  if (!data) return;
  $("chart-title").textContent = `${METRIC_NAME[metric]} per day`;
  const box = $("chart");
  const tip = $("chart-tip");
  tip.hidden = true;
  const W = Math.max(280, box.clientWidth), H = 220;
  const pad = { l: 36, r: 8, t: 10, b: 26 };
  const values = data.daily.map((d) => d[metric]);
  const max = niceMax(Math.max(...values, 0));
  const plotW = W - pad.l - pad.r, plotH = H - pad.t - pad.b;
  const band = plotW / values.length;
  const gap = band > 6 ? 2 : 1;
  const barW = Math.max(1, Math.min(28, band - gap));
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: "img",
    "aria-label": `${METRIC_NAME[metric]} per day, ${data.days} days. Use the table below for exact numbers.` }) as SVGSVGElement;

  for (let i = 0; i <= 4; i++) {
    const v = (max / 4) * i;
    const y = pad.t + plotH - (v / max) * plotH;
    svg.append(svgEl("line", { x1: pad.l, x2: W - pad.r, y1: y, y2: y, class: i === 0 ? "axis" : "grid" }));
    const t = svgEl("text", { x: pad.l - 6, y: y + 4, "text-anchor": "end", class: "tick" });
    t.textContent = fmt.format(Math.round(v * 10) / 10);
    svg.append(t);
  }
  const labelAt = new Set([0, Math.floor((values.length - 1) / 2), values.length - 1]);
  data.daily.forEach((d, i) => {
    const v = d[metric];
    const cx = pad.l + band * i + band / 2;
    const h = (v / max) * plotH;
    if (v > 0) svg.append(svgEl("path", { d: barPath(cx - barW / 2, pad.t + plotH - h, barW, h), class: "bar" }));
    if (labelAt.has(i)) {
      const anchor = i === 0 && values.length > 1 ? "start" : i === values.length - 1 && values.length > 1 ? "end" : "middle";
      const t = svgEl("text", { x: anchor === "start" ? pad.l : anchor === "end" ? W - pad.r : cx, y: H - 6, "text-anchor": anchor, class: "tick" });
      t.textContent = shortDay(d.day);
      svg.append(t);
    }
    // A hover target the full height of the column, wider than the bar.
    const hit = svgEl("rect", { x: pad.l + band * i, y: pad.t, width: band, height: plotH, class: "hit" });
    const show = () => {
      tip.replaceChildren(el("strong", "", longDay(d.day)), el("span", "", `${fmt.format(v)} ${METRIC_NAME[metric].toLowerCase()}`));
      tip.hidden = false;
      const left = Math.min(Math.max(cx, 70), W - 70);
      tip.style.left = `${left}px`;
      tip.style.top = `${Math.max(pad.t + plotH - h - 8, 0)}px`;
      svg.querySelectorAll(".hit.on").forEach((n) => n.classList.remove("on"));
      hit.classList.add("on");
    };
    hit.addEventListener("pointerenter", show);
    hit.addEventListener("click", show);
    svg.append(hit);
  });
  svg.addEventListener("pointerleave", () => { tip.hidden = true; svg.querySelectorAll(".hit.on").forEach((n) => n.classList.remove("on")); });
  box.replaceChildren(svg);
}

function renderTable(daily: Day[]) {
  const table = el("table", "data-table");
  const head = el("tr");
  for (const h of ["Day", "Visitors", "Page views", "Searches", "Sign-ups"]) head.append(el("th", "", h));
  table.append(el("thead"), el("tbody"));
  table.querySelector("thead")!.append(head);
  const body = table.querySelector("tbody")!;
  for (const d of [...daily].reverse()) {
    const tr = el("tr");
    tr.append(el("td", "", longDay(d.day)));
    for (const v of [d.visitors, d.pageviews, d.searches, d.signups]) tr.append(el("td", "num", fmt.format(v)));
    body.append(tr);
  }
  $("daily-table").replaceChildren(table);
}

function renderTop(id: string, items: Item[], name: (l: string) => string, empty: string) {
  const box = $(id);
  if (!items.length) { box.replaceChildren(el("p", "hint", empty)); return; }
  const max = Math.max(...items.map((i) => i.n));
  box.replaceChildren(...items.map((i) => {
    const row = el("div", "toprow");
    const bar = el("div", "topbar");
    bar.style.width = `${Math.max(2, (i.n / max) * 100)}%`;
    row.append(bar, el("span", "toplabel", name(i.label)), el("span", "topnum", fmt.format(i.n)));
    return row;
  }));
}

function pick(attr: string, value: string) {
  document.querySelectorAll<HTMLButtonElement>(`[data-${attr}]`).forEach((b) => {
    const on = b.dataset[attr] === value;
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", String(on));
  });
}

document.querySelectorAll<HTMLButtonElement>("[data-days]").forEach((b) => b.addEventListener("click", () => {
  days = Number(b.dataset.days) || 30;
  pick("days", String(days));
  load();
}));
document.querySelectorAll<HTMLButtonElement>("[data-metric]").forEach((b) => b.addEventListener("click", () => {
  metric = (b.dataset.metric as Metric) ?? "visitors";
  pick("metric", metric);
  renderChart();
}));
let resizeTimer = 0;
window.addEventListener("resize", () => { clearTimeout(resizeTimer); resizeTimer = window.setTimeout(renderChart, 120); });

load();
