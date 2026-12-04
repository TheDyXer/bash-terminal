#!/bin/bash
shopt -s expand_aliases
alias local='echo ALIAS-local'
echo a
f() { echo "in f"; }
f
echo b
