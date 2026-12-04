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
trap : INT          # a handler, not "ignore": the script gets the default again, and this shell lives to report the end
read -r _ _ _ _ pgid _ < /proc/$$/stat      # the job's group, for the page; Stop finds the session's processes itself
# one event is one line of tab-separated fields: none of them may hold a tab or a newline
printf 'start\t%s\t%s\t%s\t%s\n' "$$" "${PWD//[$'\t\n']/ }" "${1//[$'\t\n']/ }" "$pgid" 1<>"$D/ev"
# this shell is one level more than Run has: the script sees the SHLVL that `bash SCRIPT` gives it
SHLVL=$((SHLVL - 1)) BASH_ENV=/usr/local/lib/bash-debug/hook.sh bash "$@"
st=$?
printf 'end\t%s\t%s\n' "$$" "$st" 1<>"$D/ev"
rm -rf "$S"
exit "$st"
