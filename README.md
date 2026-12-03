# bash.colombus.fun

Write bash scripts and run them in a real Linux terminal, in the browser. Debian 13 and the real bash run inside the
tab on [unkernel](https://github.com/pithings/unkernel) (the Linux kernel as WebAssembly); the page is an editor for the
files, a Run key and a terminal ([xterm.js](https://github.com/xtermjs/xterm.js)). Sister site of
[cc.colombus.fun](https://cc.colombus.fun/) (C and C++), from which the theme, the build and the offline cache come.

Live: https://bash.colombus.fun/ · Source: https://github.com/TheDyXer/bash-terminal

## Work on it

```
npm install --ignore-scripts
npm run get-image        # out/debian.erofs: unkernel's Debian image for the installed version (74 MB, once)
npm run build            # dist/site
npm test                 # Node: the guest side and every example on the real image, and the relay's limits
npm run test:browser     # headless Chrome on the built site; BASH_URL=https://bash.colombus.fun/ for the live one
node tools/serve.mjs     # http://127.0.0.1:8790/ with the relay on /wisp/
```

## What is where

| File | What |
| --- | --- |
| `src/shell.js` | What the page asks of the Linux: write the files into `~/project`, `bash -n`, the terminal's shell, Run |
| `src/app.js` | The page: editor, file tabs, Run and Stop, the terminal |
| `src/vm.js` | Boots the kernel in a worker, with the relay as its network |
| `src/examples.js` | The Examples list; `tests/shell.test.mjs` runs each one |
| `src/sw.js` | Keeps the downloads (the image in 256 KiB chunks), so a second visit works offline |
| `proxy/server.mjs` | The terminal's internet: a Wisp relay (wisp-js) and its limits. Read its first lines before changing it |
| `build.mjs` | `dist/site`, with versions in the paths of everything that may be cached for good |

## How Run works

Run writes the tabs into `~/project` and types `bash NAME` into the visitor's own shell, after checking in
`/proc/PID/stat` that the shell has the terminal (no program is in the foreground). The files are also written while
typing, and `bash -n` marks the line bash cannot read.

## The relay

A browser cannot open TCP connections, so the Linux sends them over one WebSocket to `/wisp/`. The relay runs on the
site's server and is open to every visitor, so it only connects to names (never to an address typed as numbers), never
to private, local or loopback addresses or to the server's own public address, only to ports 80 and 443, with limits
on tabs, connections, new connections per second and bytes per second, and it switches itself off for a while after a
flood of refused connections. Each limit has a test in `tests/proxy.test.mjs`. Without the relay the site works and the
Linux has no internet.

## Not built (on purpose, so far)

A debugger (step, breakpoints, variables: bash's DEBUG trap), an image of our own with nano, man pages and shellcheck
preinstalled (today: `sudo apt install`), a disk that survives a reload, tabs for files made in the terminal,
autocomplete, a formatter (shfmt), colours for here-documents, separate code per browser tab.
