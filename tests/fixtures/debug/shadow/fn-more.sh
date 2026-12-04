#!/bin/bash
# more builtins the hook calls: echo, eval, :, trap, set, return, command
echo() { builtin echo "MYECHO $*"; }
eval() { builtin echo "MYEVAL $*"; }
:() { builtin echo "MYCOLON $*"; }
trap() { builtin echo "MYTRAP $*"; }
set() { builtin echo "MYSET $*"; }
return() { builtin echo "MYRETURN $*"; }
command() { builtin echo "MYCOMMAND $*"; }
f() { builtin echo "in f"; }
f
( builtin echo "in a subshell" )
x=1
echo "x=$x"
