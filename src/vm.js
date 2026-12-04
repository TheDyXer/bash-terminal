// Boots the Linux guest in this tab. Loaded after the editor shows, so the page is there before the megabytes arrive.
import { IMAGES, UNKERNEL, KERNEL } from "./build.js";

/** Resolves to unkernel's kernel handle. Rejects with an Error that says in plain words why not.
 *  id: a key of IMAGES, the distro to start. onLost(text): the kernel ended under the page (a crash of the guest, the tab out of memory). */
export async function startLinux(id, onStage, onLost) {
  onStage("Loading…");
  const { createKernel, checkSupport } = await import(new URL(UNKERNEL, import.meta.url).href);
  const support = await checkSupport();
  if (!support.ok) {
    const e = new Error("it lacks a WebAssembly feature the Linux needs (JSPI). A current Chrome, Edge, Firefox or Safari has it");
    e.unsupported = true;
    throw e;
  }
  onStage("Starting Linux…");
  const at = (path) => new URL(path, import.meta.url).href;
  // In a worker, so a busy script never freezes the page. 512 MiB hold the Linux and what apt installs; phones may
  // only give less. The network is the site's own relay (proxy/server.mjs): without it the guest simply has no internet.
  const vm = await createKernel({
    worker: true, kernel: at(KERNEL), distro: at(IMAGES[id].path), memoryMiB: 512, memoryFallbackMiB: [384, 256],
    net: { kind: "net", backend: { kind: "wisp", servers: at("/wisp/").replace(/^http/, "ws") } },
  });
  vm.exited.then((end) => onLost(end && end.reason ? String(end.reason) : "the Linux in this tab ended"), () => onLost("the Linux in this tab ended"));
  return vm;
}
