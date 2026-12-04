#!/bin/bash
# a function named like a builtin the debugger uses: the script's own, never the hook's
printf() { echo "MYPRINTF $*"; }
echo a
b=1
printf "%s
" "b=$b"
unset -f printf
echo d
