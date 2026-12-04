#!/bin/bash
shopt -s expand_aliases
alias printf='echo ALIAS-printf' declare='echo ALIAS-declare' builtin='echo ALIAS-builtin' command='echo ALIAS-command' echo='command echo'
echo a
f() { echo "in f"; }
f
( echo "in a subshell" )
echo b
