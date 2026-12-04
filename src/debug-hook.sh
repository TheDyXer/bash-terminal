# Loaded by bash through BASH_ENV before the script's first line. `debug` (the parent) made the session folder.
# bash parses the trap's text before every command, so each mode has its own short text; the work of a stop is
# in __dbg_x, run through eval so that `local` and "$@" still see the stopped function.
# Debug must not change what the script does, so every trap text: runs inside { …; } 2>/dev/null, so `set -x`
# traces none of it; returns 0 (under `shopt -s extdebug` a trap that returns non-zero makes bash skip the command);
# leaves $_ as it found it. (( )) and [[ ]] do not set $_, so where the text only decides "no stop", it uses only
# them (a command more would cost about a fifth of Continue's speed); a stop saves $_ first and ends with
# `builtin : "$__dbg_u"` (the words in __dbg_k), which puts it back. Running free, that last command is __dbg_e
# instead: it takes the hook's last names with it, and $_ is still its last argument (bash sets $_ after a command has run).
# The script's own functions and aliases must not run in here: a stop calls each builtin as `builtin NAME` and its
# one program as `command -p NAME` (with the default PATH), and the words the trap texts parse again at each run
# start with a backslash, which no alias matches. (A script's function named `builtin` or `command` is out of reach.)
# Every file is written with >|, which `set -C` does not refuse.
__dbg_u=$_
__dbg_e() { builtin unset -v __dbg_u __dbg_k; builtin unset -f __dbg_e; }
__dbg_k=(builtin :)      # an array: its words stay two whatever IFS the script set
unset BASH_ENV
__dbg_s=/tmp/.dbg/s.$PPID __dbg_d=0 __dbg_l=0 __dbg_f= __dbg_q=0
declare -a __dbg_b=()
declare -A __dbg_w=()
# `local` fails outside a function: "-" in the file tells the page "no function" from "a function without locals"
__dbg_x='\builtin local >|"$__dbg_s/l.$BASHPID" 2>/dev/null||\builtin echo - >|"$__dbg_s/l.$BASHPID";\__dbg "$LINENO" "$BASH_COMMAND" "$__dbg_q" "${#BASH_SOURCE[@]}" "$@"'
# n, o and c save $_ inside the eval, which is parsed only at a stop: before it their text runs only (( )) and
# [[ ]], which leave $_ as the script's (s and i save it in the text, where the assignment of $? sits)
__dbg_y='__dbg_u=$_;'$__dbg_x
declare -A __dbg_t=(
  [s]='{ __dbg_q=$? __dbg_u=$_;\builtin eval "$__dbg_x";"${__dbg_k[@]}" "$__dbg_u";} 2>/dev/null'
  # n, o, c: no stop unless a breakpoint's line, or (n) not deeper than where Next was asked, (o) shallower
  [n]='{ ((__dbg_q=$?,1));[[ ! -v __dbg_b[LINENO] ]]&&((${#BASH_SOURCE[@]}>__dbg_d))||{ \builtin eval "$__dbg_y";"${__dbg_k[@]}" "$__dbg_u";};} 2>/dev/null'
  [o]='{ ((__dbg_q=$?,1));[[ ! -v __dbg_b[LINENO] ]]&&((${#BASH_SOURCE[@]}>=__dbg_d))||{ \builtin eval "$__dbg_y";"${__dbg_k[@]}" "$__dbg_u";};} 2>/dev/null'
  [c]='{ ((__dbg_q=$?,1));[[ ! -v __dbg_b[LINENO] ]]||{ \builtin eval "$__dbg_y";"${__dbg_k[@]}" "$__dbg_u";};} 2>/dev/null'
  # the first stop: $_ is the one saved at the top of this file, not what this file's last command left
  [i]='{ __dbg_q=$?;\builtin eval "$__dbg_x";"${__dbg_k[@]}" "$__dbg_u";} 2>/dev/null'
)
# $1 line, $2 command, $3 $? before it, $4 depth (functions and sourced files: ${#BASH_SOURCE[@]}), then the stopped scope's "$@"
__dbg() {
  # after `builtin`, bash 5.2 splits local's words like any command's: every value is quoted
  builtin local __dbg_r __dbg_v __dbg_n __dbg_p="$__dbg_s/r.$BASHPID" __dbg_o="${BASH_SOURCE[1]}"
  # "next line": a command on the line it started from, at the same depth, is not a new line
  [[ $__dbg_m == n && $1 == "$__dbg_l" && $4 == "$__dbg_d" && $__dbg_o == "$__dbg_f" && ! -v __dbg_b[$1] ]] && builtin return 0
  if [[ ! -p $__dbg_p ]]; then
    # mkfifo is the hook's only program: after it bash's checkwinsize would give the script COLUMNS and LINES
    [[ -v COLUMNS ]] && __dbg_n=1 || __dbg_n=
    builtin command -p mkfifo "$__dbg_p" 2>/dev/null || builtin return 0
    [[ $__dbg_n ]] || builtin unset COLUMNS LINES
  fi
  # bash keeps a source as typed: made absolute with $PWD when the file is there, else with where that name was last
  # found (a file that cd's away from its own folder). The same name in another folder is another file.
  if [[ $__dbg_o && $__dbg_o != /* ]]; then
    __dbg_n=${__dbg_w["$PWD/$__dbg_o"]-}
    if [[ ! $__dbg_n ]]; then
      [[ -e $__dbg_o ]] && __dbg_n=$PWD/$__dbg_o || __dbg_n=${__dbg_w["$__dbg_o"]:-$PWD/$__dbg_o}
      __dbg_w["$PWD/$__dbg_o"]=$__dbg_n __dbg_w["$__dbg_o"]=$__dbg_n
    fi
    __dbg_o=$__dbg_n
  fi
  __dbg_a=("${@:5}")
  builtin declare -p >| "$__dbg_s/v.$BASHPID" 2>/dev/null
  # after the dump, which shows the script's own IFS and locale: the reply is split by the hook's IFS, and lengths
  # count bytes, so that one event stays under the 4096 bytes a pipe writes whole
  builtin local IFS=$' \t\n' LC_ALL=C
  # one event is one line of 9 fields: no tab or newline inside a field
  __dbg_o=${__dbg_o//[$'\t\n']/ } __dbg_n=${2//[$'\t\n']/ }
  ((${#__dbg_o} <= 3000)) || __dbg_o='(path too long)'
  {
    builtin printf 'stop\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "${__dbg_s##*.}" "$BASHPID" "$1" "$__dbg_o" "$4" "$BASH_SUBSHELL" "$3" "${__dbg_n:0:500}" 1<>/tmp/.dbg/ev
    # a timeout of its own (the script's TMOUT must not end a stop), and each second a look at the pipe: when the session
    # is over, `debug` has removed its folder and no answer can come (a background job of the script still stopped):
    # it runs on freely, as under Run. bash 5.2's read goes on after a trapped signal, so only the timeout ends it
    until builtin read -r -t 1 __dbg_r __dbg_v || (($? <= 128)) || [[ ! -p $__dbg_p ]]; do builtin :; done
  } <> "$__dbg_p"
  # the page has read the dump while the stop was held: emptied, so that many subshells do not fill /tmp
  >| "$__dbg_s/v.$BASHPID" >| "$__dbg_s/l.$BASHPID" || builtin :      # after the end the folder is gone: no failure for set -e or an ERR trap
  if [[ $__dbg_r != [snoc] ]]; then      # x, or no answer: run free, the script runs at full speed from here
    builtin trap - DEBUG; builtin set +o functrace; builtin unset -f __dbg; builtin unset __dbg_s __dbg_y __dbg_m __dbg_d __dbg_l __dbg_f __dbg_q __dbg_b __dbg_a __dbg_x __dbg_t __dbg_w
    __dbg_k=(__dbg_e)
    builtin return 0
  fi
  __dbg_m=$__dbg_r __dbg_d=$4 __dbg_l=$1 __dbg_f=${BASH_SOURCE[1]}
  __dbg_b=()
  for __dbg_n in $__dbg_v; do [[ $__dbg_n == [1-9]* && $__dbg_n != *[!0-9]* ]] && __dbg_b[__dbg_n]=1; done
  builtin trap "${__dbg_t[$__dbg_m]}" DEBUG
  builtin return 0
}
__dbg_m=s
set -o functrace
# the state before the first line, with functrace on: the hook's own option is not a change of the script's SHELLOPTS
declare -p >| "$__dbg_s/base" 2>/dev/null
trap "${__dbg_t[i]}" DEBUG
