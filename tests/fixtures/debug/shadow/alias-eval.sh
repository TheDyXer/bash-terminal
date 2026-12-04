#!/bin/bash
# an alias named like a word of the trap texts: they are parsed again at every command
shopt -s expand_aliases
alias eval='echo ALIAS-eval'
echo a
f() { echo "in f"; }
f
echo b
