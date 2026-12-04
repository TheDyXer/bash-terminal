import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { DISTROS, DEFAULT, idOf, pick, chipText, memoryNote, startText } from "../src/distros.js";
// /etc/os-release of each image as built (cat in the booted image), whole but Fedora's (its URL and support lines left out)
const OS = {
  debian: 'PRETTY_NAME="Debian GNU/Linux 13 (trixie)"\nNAME="Debian GNU/Linux"\nVERSION_ID="13"\nVERSION="13 (trixie)"\nVERSION_CODENAME=trixie\nDEBIAN_VERSION_FULL=13.7\nID=debian\nHOME_URL="https://www.debian.org/"\nSUPPORT_URL="https://www.debian.org/support"\nBUG_REPORT_URL="https://bugs.debian.org/"\n',
  ubuntu: 'PRETTY_NAME="Ubuntu 26.04.1 LTS"\nNAME="Ubuntu"\nVERSION_ID="26.04"\nVERSION="26.04.1 LTS (Resolute Raccoon)"\nVERSION_CODENAME=resolute\nID=ubuntu\nID_LIKE=debian\nHOME_URL="https://www.ubuntu.com/"\nSUPPORT_URL="https://help.ubuntu.com/"\nBUG_REPORT_URL="https://bugs.launchpad.net/ubuntu/"\nPRIVACY_POLICY_URL="https://www.ubuntu.com/legal/terms-and-policies/privacy-policy"\nUBUNTU_CODENAME=resolute\nLOGO=ubuntu-logo\n',
  fedora: 'NAME="Fedora Linux"\nVERSION="45 (Container Image)"\nRELEASE_TYPE=stable\nID=fedora\nVERSION_ID=45\nVERSION_CODENAME=""\nPRETTY_NAME="Fedora Linux 45 (Container Image)"\nANSI_COLOR="0;38;2;60;110;180"\nLOGO=fedora-logo-icon\nCPE_NAME="cpe:/o:fedoraproject:fedora:45"\nDEFAULT_HOSTNAME="fedora"\nHOME_URL="https://fedoraproject.org/"\nVARIANT="Container Image"\nVARIANT_ID=container\n',
  arch: 'NAME="Arch Linux ARM"\nPRETTY_NAME="Arch Linux ARM"\nID=archarm\nID_LIKE=arch\nBUILD_ID=rolling\nANSI_COLOR="38;2;23;147;209"\nHOME_URL="https://archlinuxarm.org/"\nDOCUMENTATION_URL="https://archlinuxarm.org/wiki"\nSUPPORT_URL="https://archlinuxarm.org/forum"\nBUG_REPORT_URL="https://github.com/archlinuxarm/PKGBUILDs/issues"\nLOGO=archlinux-logo\n',
  alpine: 'NAME="Alpine Linux"\nID=alpine\nVERSION_ID=3.24.4\nPRETTY_NAME="Alpine Linux v3.24"\nHOME_URL="https://alpinelinux.org/"\nBUG_REPORT_URL="https://gitlab.alpinelinux.org/alpine/aports/-/issues"\n',
};

test("DISTROS: the five, Debian first and the default", () => {
  assert.deepEqual(DISTROS.map((d) => d.id), ["debian", "ubuntu", "fedora", "arch", "alpine"]);
  assert.equal(DEFAULT, "debian");
});

test("idOf and chipText: what the Linux says about itself", () => {
  for (const id of Object.keys(OS)) assert.equal(idOf(OS[id]), id);
  assert.equal(idOf("ID=gentoo\n"), null);
  assert.equal(chipText(OS.debian, "5.2.37"), "Debian 13 · bash 5.2.37");
  assert.equal(chipText(OS.ubuntu, "5.3.9"), "Ubuntu 26.04 · bash 5.3.9");
  assert.equal(chipText(OS.fedora, "5.3.15"), "Fedora Linux 45 · bash 5.3.15");
  assert.equal(chipText(OS.arch, "5.3.20"), "Arch Linux ARM · bash 5.3.20");
  assert.equal(chipText(OS.alpine, "5.3.9"), "Alpine Linux 3.24.4 · bash 5.3.9");
});

test("pick: the remembered distro, or Debian and what was remembered", () => {
  assert.deepEqual(pick("fedora"), { id: "fedora", gone: null });
  assert.deepEqual(pick(null), { id: "debian", gone: null });
  assert.deepEqual(pick("gentoo"), { id: "debian", gone: "gentoo" });
  assert.deepEqual(pick("<img src=x>"), { id: "debian", gone: "it" });
  // near misses: only an id itself is a distro
  assert.deepEqual(pick("deb"), { id: "debian", gone: "deb" });
  assert.deepEqual(pick("constructor"), { id: "debian", gone: "constructor" });
  assert.deepEqual(pick("Debian"), { id: "debian", gone: "it" });
  assert.deepEqual(pick(" debian"), { id: "debian", gone: "it" });
  assert.deepEqual(pick(""), { id: "debian", gone: null });
});

// look.js (a plain script, run before everything else) has its own copy of what an id looks like: run it here
const LOOK = readFileSync(new URL("../src/look.js", import.meta.url), "utf8");
function lookTakes(saved) {
  const html = { dataset: {}, classList: { toggle() {} } };
  const media = { matches: false, addEventListener() {} };
  runInNewContext(LOOK, {
    document: { documentElement: html, currentScript: { src: "http://x/b/1/look.js" }, querySelector: () => null, getElementById: () => null, head: { append() {} } },
    matchMedia: () => media, getComputedStyle: () => ({ getPropertyValue: () => "" }), MutationObserver: class { observe() {} }, URL, window: {},
    localStorage: { getItem: (k) => (k === "bash.distro" ? saved : null), removeItem() {}, setItem() {} },
  });
  return html.dataset.distro === saved;
}
test("look.js and pick() take the same remembered texts as an id", () => {
  for (const saved of ["debian", "alpine", "gentoo", "deb2", "x1", "Debian", " debian", "<img src=x>", "a".repeat(20), "a".repeat(21), "arch-arm"]) {
    const p = pick(saved);
    assert.equal(lookTakes(saved), p.id === saved || p.gone === saved, `look.js and pick() differ on ${JSON.stringify(saved)}`);
  }
});

test("memoryNote: only Fedora, only under 320000 kB", () => {
  assert.equal(memoryNote("fedora", 375808), "");
  assert.equal(memoryNote("fedora", 320000), "");
  assert.ok(memoryNote("fedora", 319999));
  assert.equal(memoryNote("fedora", 246784), "This browser gave the Linux too little memory for dnf: installing programs does not work here. Everything else does.");
  assert.equal(memoryNote("debian", 246784), "");
});

test("startText: the size the first time, then plain; 'kept' only where the browser keeps it", () => {
  const ubuntu = DISTROS.find((d) => d.id === "ubuntu");
  assert.equal(startText(ubuntu, true, 9437184, true), "Starting Ubuntu: 10 MB the first time, kept for next time");
  assert.equal(startText(ubuntu, true, 9437184, false), "Starting Ubuntu: 10 MB");
  assert.equal(startText(ubuntu, false, 9437184, true), "Starting Ubuntu…");
});
