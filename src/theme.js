// Light or dark: what the system says, until the visitor picks the other one (kept as bash.theme). And whether the screen
// is a phone's: narrow, or low and touched (app.js has the same condition).
// A plain script in <head>, so the page is never drawn in the wrong colours or layout first.
(() => {
  const phone = matchMedia("(max-width: 820px), (max-height: 480px) and (pointer: coarse)"), mark = () => document.documentElement.classList.toggle("phone", phone.matches);
  mark();
  phone.addEventListener("change", mark);
  const KEY = "bash.theme", system = matchMedia("(prefers-color-scheme: dark)");
  const name = (dark) => (dark ? "dark" : "light");
  let picked = null;
  try { picked = localStorage.getItem(KEY); } catch (e) { /* storage is switched off: follow the system */ }
  const isDark = () => (picked === "dark" || picked === "light" ? picked : name(system.matches)) === "dark";
  function apply() {
    const dark = isDark(), bar = document.querySelector('meta[name="theme-color"]'), btn = document.getElementById("theme-btn");
    document.documentElement.dataset.theme = name(dark);
    if (bar) bar.content = dark ? "#17202A" : "#FFFFFF";      // --sheet
    if (btn) btn.setAttribute("aria-pressed", dark);
  }
  apply();
  system.addEventListener("change", apply);
  document.addEventListener("DOMContentLoaded", () => {
    apply();
    document.getElementById("theme-btn")?.addEventListener("click", () => {
      const next = name(!isDark());
      picked = next === name(system.matches) ? null : next;      // back to what the system says = follow it again
      try { picked ? localStorage.setItem(KEY, picked) : localStorage.removeItem(KEY); } catch (e) { /* holds until the page is closed */ }
      apply();
    });
  });
})();
