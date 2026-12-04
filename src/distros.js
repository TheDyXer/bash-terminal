// The Linux distributions the page offers, in the picker's order. A distro is offered only while its image passes
// tests/gonogo.test.mjs; one that fails is taken out here, and image/build.mjs then neither builds nor tests it.
// `install` is the line Help shows and the go/no-go test runs; `probe` is the program it installs.
export const DISTROS = [
  { id: "debian", name: "Debian", pm: "apt",    install: "sudo apt install -y nano",                    probe: "nano" },
  { id: "ubuntu", name: "Ubuntu", pm: "apt",    install: "sudo apt update && sudo apt install -y nano", probe: "nano" },
  { id: "fedora", name: "Fedora", pm: "dnf",    install: "sudo dnf install -y nano",                    probe: "nano" },
  { id: "arch",   name: "Arch",   pm: "pacman", install: "sudo pacman -Sy --noconfirm htop",            probe: "htop" },
  { id: "alpine", name: "Alpine", pm: "apk",    install: "sudo apk add nano",                           probe: "nano" },
];
export const DEFAULT = "debian";
/** what the page asks the Linux about itself once it is up (bash -c): bash's version, MemTotal, /etc/os-release */
export const ABOUT = 'echo "${BASH_VERSION%%(*}"; grep -m1 ^MemTotal: /proc/meminfo; cat /etc/os-release';

/** the text of /etc/os-release -> a DISTROS id, or null. ID=archarm is "arch". */
export function idOf(osRelease) {
  const id = /^ID=["']?([^"'\s]*)/m.exec(String(osRelease))?.[1];
  const known = id === "archarm" ? "arch" : id;
  return DISTROS.some((d) => d.id === known) ? known : null;
}
