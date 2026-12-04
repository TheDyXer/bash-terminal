#!/bin/bash
# debug SCRIPT [ARGUMENTS...]: runs SCRIPT with bash, stopping before each command for the page's debugger.
D=/tmp/.dbg
if (( $# < 1 )); then echo "usage: debug SCRIPT [ARGUMENTS...]" >&2; exit 2; fi
if ! [[ -p $D/ev ]] || ! kill -0 "$(cat "$D/chan.pid" 2>/dev/null)" 2>/dev/null; then
  echo "debug: the page's debugger is not listening (reload the page)" >&2; exit 2
fi
# as root (sudo) the session's pipes would be root's, and the page's channel could never answer a stop
[[ -O $D ]] || { echo "debug: run it without sudo" >&2; exit 2; }
S=$D/s.$$
mkdir -p "$S"
# a handler, not "ignore": the script gets the default again, and this shell lives to report the end
int=; trap 'int=1' INT
read -r _ _ _ _ pgid _ < /proc/$$/stat      # the job's group, for the page; Stop finds the session's processes itself
# one event is one line of tab-separated fields: none of them may hold a tab or a newline, and the line stays under
# the 4096 bytes a pipe writes whole (lengths in bytes: LC_ALL=C, local, so the script's locale is not touched)
field() { local LC_ALL=C; REPLY=${1//[$'\t\n']/ }; ((${#REPLY} <= 2000)) || REPLY='(path too long)'; }
field "$PWD"; cwd=$REPLY; field "$1"
printf 'start\t%s\t%s\t%s\t%s\n' "$$" "$cwd" "$REPLY" "$pgid" 1<>"$D/ev"
# this shell is one level more than Run has: the script sees the SHLVL that `bash SCRIPT` gives it
SHLVL=$((SHLVL - 1)) BASH_ENV=/usr/local/lib/bash-debug/hook.sh bash "$@"
st=$?
printf 'end\t%s\t%s\n' "$$" "$st" 1<>"$D/ev"
rm -rf "$S"
# ended by Ctrl+C: end the same way, by SIGINT, after the report above. The terminal's shell then does what it does
# for `bash SCRIPT`: puts the terminal's settings back, starts a new line, and runs nothing more of the typed line.
[[ $int && $st == 130 ]] && { trap - INT; kill -INT $$; }
exit "$st"
