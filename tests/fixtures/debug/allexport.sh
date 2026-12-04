#!/bin/bash
# EXPECTED TO DIFFER under debug: with set -a the hook's own variables are exported to the script's children too
set -a
x=1
env | grep -c '^__dbg'
true
