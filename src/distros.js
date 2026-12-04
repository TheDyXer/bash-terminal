// The Linux distributions the page offers, in the picker's order. A distro is offered only while its image passes
// tests/gonogo.test.mjs; one that fails is taken out here, and image/build.mjs then neither builds nor tests it.
// `install` is the line Help shows and the go/no-go test runs; `probe` is the program it installs; `title` the picker's
// tooltip when "name, pm" does not say enough.
export const DISTROS = [
  { id: "debian", name: "Debian", pm: "apt",    install: "sudo apt install -y nano",                    probe: "nano" },
  { id: "ubuntu", name: "Ubuntu", pm: "apt",    install: "sudo apt update && sudo apt install -y nano", probe: "nano" },
  { id: "fedora", name: "Fedora", pm: "dnf",    install: "sudo dnf install -y nano",                    probe: "nano" },
  { id: "arch",   name: "Arch",   pm: "pacman", install: "sudo pacman -Sy --noconfirm htop",            probe: "htop",
    title: "Arch Linux ARM, pacman: a separate community project that brings Arch Linux to ARM computers" },
  { id: "alpine", name: "Alpine", pm: "apk",    install: "sudo apk add nano",                           probe: "nano" },
];
export const DEFAULT = "debian";
/** what the page asks the Linux about itself once it is up (bash -c): bash's version, MemTotal, /etc/os-release */
export const ABOUT = 'echo "${BASH_VERSION%%(*}"; grep -m1 ^MemTotal: /proc/meminfo; cat /etc/os-release';

/** the remembered choice -> { id, gone }. gone: null, or what was remembered when it is not offered
 *  ("it" when that is not /^[a-z]{1,20}$/, so no stranger's text reaches the page). look.js has the same pattern
 *  (it runs before any module and imports nothing): change both */
export function pick(saved) {
  if (!saved || DISTROS.some((d) => d.id === saved)) return { id: saved || DEFAULT, gone: null };
  return { id: DEFAULT, gone: /^[a-z]{1,20}$/.test(saved) ? saved : "it" };
}

const field = (osRelease, key) => new RegExp(`^${key}=["']?([^"'\\n]*)`, "m").exec(String(osRelease))?.[1] || "";
/** the chip: NAME without " GNU/Linux", then VERSION_ID when there is one, then the bash version */
export function chipText(osRelease, bashVersion) {
  return [field(osRelease, "NAME").replace(" GNU/Linux", "") || "Linux", field(osRelease, "VERSION_ID")].filter(Boolean).join(" ") + ` · bash ${bashVersion}`;
}

/** "" or the one-time notice when Fedora got too little memory for dnf (MemTotal under 320000 kB). Measured: dnf is
 *  killed at 256 MiB and works at 384; apt (Ubuntu) and pacman (Arch) install at 256 MiB. */
export function memoryNote(id, memTotalKiB) {
  return id === "fedora" && memTotalKiB < 320000 ? "This browser gave the Linux too little memory for dnf: installing programs does not work here. Everything else does." : "";
}

/** the status line while a distro starts; kept: the browser keeps the download (a service worker is in control) */
export function startText(distro, firstTime, startBytes, kept) {
  return firstTime ? `Starting ${distro.name}: ${Math.ceil(startBytes / 1e6)} MB${kept ? " the first time, kept for next time" : ""}` : `Starting ${distro.name}…`;
}

/** the text of /etc/os-release -> a DISTROS id, or null. ID=archarm is "arch". */
export function idOf(osRelease) {
  const id = /^ID=["']?([^"'\s]*)/m.exec(String(osRelease))?.[1];
  const known = id === "archarm" ? "arch" : id;
  return DISTROS.some((d) => d.id === known) ? known : null;
}
