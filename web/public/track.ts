/**
 * Cookie-free page view and click counts. Sends only the page path, the referring site's
 * host and the name of a button that was clicked. Skipped entirely when the browser asks
 * not to be tracked (Do Not Track or Global Privacy Control).
 */
(() => {
  const nav = navigator as Navigator & { globalPrivacyControl?: boolean };
  if (nav.globalPrivacyControl === true || nav.doNotTrack === "1") return;

  const send = (data: Record<string, string>) => {
    try {
      fetch("/api/event", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
        keepalive: true, credentials: "omit",
      }).catch(() => {});
    } catch { /* counting must never get in the way */ }
  };

  let ref = "";
  try { const r = new URL(document.referrer); if (r.host !== location.host) ref = r.hostname; } catch { /* direct visit */ }
  send({ type: "pageview", path: location.pathname, ref });

  document.addEventListener("click", (e) => {
    const target = e.target as Element | null;
    if (!target || typeof target.closest !== "function") return;
    const tagged = target.closest<HTMLElement>("[data-track]");
    if (tagged) {
      send({ type: "click", name: tagged.dataset.track ?? "", label: tagged.dataset.trackLabel ?? "" });
      return;
    }
    const a = target.closest<HTMLAnchorElement>("a[href]");
    if (!a || a.host === location.host) return;
    if (a.hostname.endsWith("clinicaltrials.gov") && a.pathname.startsWith("/study/")) send({ type: "click", name: "trial_link" });
    else send({ type: "click", name: "outbound", label: a.hostname.replace(/^www\./, "") });
  }, { capture: true });
})();
