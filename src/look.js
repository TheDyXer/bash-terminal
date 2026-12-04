// The page's look: "b" (distro colours, what a new visitor gets) or "a" (Tiles), kept as bash.look; data-look on <html>.
// And whether the screen is a phone's: narrow, or low and touched (app.js has the same condition).
// A plain script in <head>, so the page is never drawn in the wrong look, colours or layout first.
(() => {
  const html = document.documentElement, KEY = "bash.look";
  const FONTS_A = new URL("fonts-a.css", document.currentScript.src).href;      // next to this script, in b/<id>/
  const phone = matchMedia("(max-width: 820px), (max-height: 480px) and (pointer: coarse)"), mark = () => html.classList.toggle("phone", phone.matches);
  mark();
  phone.addEventListener("change", mark);
  // the browser's bar: the look's band, the distro's in B (theme.css is in)
  const tint = () => document.querySelector('meta[name="theme-color"]')?.setAttribute("content", getComputedStyle(html).getPropertyValue("--band").trim());
  const apply = (name) => {
    html.dataset.look = name === "a" ? "a" : "b";
    tint();
    // A's fonts are fetched only once A is chosen; back on B the sheet stays (a face is only fetched when it is used)
    if (name === "a" && !document.getElementById("fonts-a")) document.head.append(Object.assign(document.createElement("link"), { id: "fonts-a", rel: "stylesheet", href: FONTS_A }));
  };
  let saved = null, distro = null;
  try { saved = localStorage.getItem(KEY); distro = localStorage.getItem("bash.distro"); localStorage.removeItem("bash.theme"); } catch (e) { /* storage is switched off: look B */ }
  // the remembered distro's colours from the first paint; an id theme.css does not know has Debian's. app.js sets the running Linux's once it is up.
  // The id's pattern is pick()'s in distros.js too: change both
  html.dataset.distro = distro && /^[a-z]{1,20}$/.test(distro) ? distro : "debian";
  apply(saved);
  new MutationObserver(tint).observe(html, { attributeFilter: ["data-distro"] });
  /** Settings: applies at once and is kept. */
  window.setLook = (name) => {
    apply(name);
    try { localStorage.setItem(KEY, html.dataset.look); } catch (e) { /* holds until the page is closed */ }
  };
})();
