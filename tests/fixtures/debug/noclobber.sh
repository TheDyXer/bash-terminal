#!/bin/bash
# set -C must not freeze what the debugger shows: x is 3 at the last stop
set -C
x=1
x=2
x=3
echo "x=$x"
