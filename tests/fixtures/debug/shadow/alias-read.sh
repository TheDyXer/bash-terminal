#!/bin/bash
shopt -s expand_aliases
alias read='echo ALIAS-read'
echo a
f() { echo "in f"; }
f
echo b
