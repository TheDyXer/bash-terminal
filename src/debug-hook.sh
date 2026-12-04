# Loaded by bash through BASH_ENV before the script's first line. `debug` (the parent) made the session folder.
# bash parses the trap's text before every command, so each mode has its own short text; the work of a stop is
# in __dbg_x, run through eval so that `local` and "$@" still see the stopped function.
# Debug must not change what the script does, so every trap text: runs inside { …; } 2>/dev/null, so `set -x`
# traces none of it; returns 0 (under `shopt -s extdebug` a trap that returns non-zero makes bash skip the command);
# leaves $_ as it found it. (( )) and [[ ]] do not set $_, so where the text only decides "no stop", it uses only
# them (a command more would cost about a fifth of Continue's speed); a stop saves $_ first and ends with
# `: "$__dbg_u"`, which puts it back. Running free, that last command is __dbg_e instead: it takes the hook's last
# two names with it, and $_ is still its last argument (bash sets $_ after a command has run).
__dbg_u=$_
__dbg_e() { unset -v __dbg_u __dbg_e; unset -f __dbg_e; }
unset BASH_ENV
__dbg_s=/tmp/.dbg/s.$PPID __dbg_d=0 __dbg_l=0 __dbg_f= __dbg_q=0
declare -a __dbg_b=()
declare -A __dbg_w=()
# `local` fails outside a function: "-" in the file tells the page "no function" from "a function without locals"
__dbg_x='local >"$__dbg_s/l.$BASHPID" 2>/dev/null||echo - >"$__dbg_s/l.$BASHPID";__dbg "$LINENO" "$BASH_COMMAND" "$__dbg_q" "${#BASH_SOURCE[@]}" "$@"'
declare -A __dbg_t=(
  [s]='{ __dbg_q=$? __dbg_u=$_;eval "$__dbg_x";${__dbg_e:-:} "$__dbg_u";} 2>/dev/null'
  # n, o, c: no stop unless a breakpoint's line, or (n) not deeper than where Next was asked, (o) shallower
  [n]='{ ((__dbg_q=$?,1));[[ ! -v __dbg_b[LINENO] ]]&&((${#BASH_SOURCE[@]}>__dbg_d))||{ __dbg_u=$_;eval "$__dbg_x";${__dbg_e:-:} "$__dbg_u";};} 2>/dev/null'
  [o]='{ ((__dbg_q=$?,1));[[ ! -v __dbg_b[LINENO] ]]&&((${#BASH_SOURCE[@]}>=__dbg_d))||{ __dbg_u=$_;eval "$__dbg_x";${__dbg_e:-:} "$__dbg_u";};} 2>/dev/null'
  [c]='{ ((__dbg_q=$?,1));[[ ! -v __dbg_b[LINENO] ]]||{ __dbg_u=$_;eval "$__dbg_x";${__dbg_e:-:} "$__dbg_u";};} 2>/dev/null'
  # the first stop: $_ is the one saved at the top of this file, not what this file's last command left
  [i]='{ __dbg_q=$?;eval "$__dbg_x";${__dbg_e:-:} "$__dbg_u";} 2>/dev/null'
)
declare -p > "$__dbg_s/base" 2>/dev/null
# $1 line, $2 command, $3 $? before it, $4 depth (functions and sourced files: ${#BASH_SOURCE[@]}), then the stopped scope's "$@"
__dbg() {
  local __dbg_r __dbg_v __dbg_n __dbg_p="$__dbg_s/r.$BASHPID" __dbg_o=${BASH_SOURCE[1]}
  # "next line": a command on the line it started from, at the same depth, is not a new line
  [[ $__dbg_m == n && $1 == "$__dbg_l" && $4 == "$__dbg_d" && $__dbg_o == "$__dbg_f" && ! -v __dbg_b[$1] ]] && return 0
  if [[ ! -p $__dbg_p ]]; then
    # mkfifo is the hook's only program: after it bash's checkwinsize would give the script COLUMNS and LINES
    [[ -v COLUMNS ]] && __dbg_n=1 || __dbg_n=
    mkfifo "$__dbg_p" 2>/dev/null || return 0
    [[ $__dbg_n ]] || unset COLUMNS LINES
  fi
  # bash keeps a source as typed: made absolute with the directory of the first stop in it, before a `cd` moves it
  [[ $__dbg_o == /* || -z $__dbg_o ]] || { [[ -v __dbg_w[$__dbg_o] ]] || __dbg_w[$__dbg_o]=$PWD/$__dbg_o; __dbg_o=${__dbg_w[$__dbg_o]}; }
  # one event is one line of 9 fields: no tab or newline inside a field, and short enough to be written whole
  __dbg_o=${__dbg_o//[$'\t\n']/ } __dbg_n=${2//[$'\t\n']/ }
  ((${#__dbg_o} <= 4096)) || __dbg_o='(path too long)'
  __dbg_a=("${@:5}")
  declare -p > "$__dbg_s/v.$BASHPID" 2>/dev/null
  # after the dump, which shows the script's own IFS: the reply is split by the hook's
  local IFS=$' \t\n'
  {
    printf 'stop\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "${__dbg_s##*.}" "$BASHPID" "$1" "$__dbg_o" "$4" "$BASH_SUBSHELL" "$3" "${__dbg_n:0:500}" 1<>/tmp/.dbg/ev
    read -r __dbg_r __dbg_v
  } <> "$__dbg_p"
  if [[ $__dbg_r != [snoc] ]]; then      # x, or no answer: run free, the script runs at full speed from here
    trap - DEBUG; set +o functrace; unset -f __dbg; unset __dbg_s __dbg_m __dbg_d __dbg_l __dbg_f __dbg_q __dbg_b __dbg_a __dbg_x __dbg_t __dbg_w
    __dbg_e=__dbg_e
    return 0
  fi
  __dbg_m=$__dbg_r __dbg_d=$4 __dbg_l=$1 __dbg_f=${BASH_SOURCE[1]}
  __dbg_b=()
  for __dbg_n in $__dbg_v; do [[ $__dbg_n == [1-9]* && $__dbg_n != *[!0-9]* ]] && __dbg_b[__dbg_n]=1; done
  trap "${__dbg_t[$__dbg_m]}" DEBUG
  return 0
}
__dbg_m=s
set -o functrace
trap "${__dbg_t[i]}" DEBUG
