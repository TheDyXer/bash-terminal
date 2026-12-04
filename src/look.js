// The page's look: "b" (distro colours, what a new visitor gets) or "a" (Tiles), kept as bash.look; data-look on <html>.
// And whether the screen is a phone's: narrow, or low and touched (app.js has the same condition).
// A plain script in <head>, so the page is never drawn in the wrong look or layout first.
(() => {
  const html = document.documentElement, KEY = "bash.look";
  const phone = matchMedia("(max-width: 820px), (max-height: 480px) and (pointer: coarse)"), mark = () => html.classList.toggle("phone", phone.matches);
  mark();
  phone.addEventListener("change", mark);
  const apply = (name) => { html.dataset.look = name === "a" ? "a" : "b"; };
  let saved = null;
  try { saved = localStorage.getItem(KEY); localStorage.removeItem("bash.theme"); } catch (e) { /* storage is switched off: look B */ }
  apply(saved);
  html.dataset.distro ||= "debian";      // app.js sets the running Linux's once it is up
  /** Task 7's Settings: applies at once and is kept. */
  window.setLook = (name) => {
    apply(name);
    try { localStorage.setItem(KEY, html.dataset.look); } catch (e) { /* holds until the page is closed */ }
  };
})();
