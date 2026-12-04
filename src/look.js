// The page's look: "b" (distro colours, what a new visitor gets) or "a" (Tiles), kept as bash.look; data-look on <html>.
// And whether the screen is a phone's: narrow, or low and touched (app.js has the same condition).
// A plain script in <head>, so the page is never drawn in the wrong look or layout first.
(() => {
  const html = document.documentElement, KEY = "bash.look";
  const FONTS_A = new URL("fonts-a.css", document.currentScript.src).href;      // next to this script, in b/<id>/
  const phone = matchMedia("(max-width: 820px), (max-height: 480px) and (pointer: coarse)"), mark = () => html.classList.toggle("phone", phone.matches);
  mark();
  phone.addEventListener("change", mark);
  const apply = (name) => {
    html.dataset.look = name === "a" ? "a" : "b";
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", getComputedStyle(html).getPropertyValue("--band").trim());      // the browser's bar: the look's band (theme.css is in)
    // A's fonts are fetched only once A is chosen; back on B the sheet stays (a face is only fetched when it is used)
    if (name === "a" && !document.getElementById("fonts-a")) document.head.append(Object.assign(document.createElement("link"), { id: "fonts-a", rel: "stylesheet", href: FONTS_A }));
  };
  let saved = null;
  try { saved = localStorage.getItem(KEY); localStorage.removeItem("bash.theme"); } catch (e) { /* storage is switched off: look B */ }
  apply(saved);
  html.dataset.distro ||= "debian";      // app.js sets the running Linux's once it is up
  /** Settings: applies at once and is kept. */
  window.setLook = (name) => {
    apply(name);
    try { localStorage.setItem(KEY, html.dataset.look); } catch (e) { /* holds until the page is closed */ }
  };
})();
