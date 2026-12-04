#!/bin/bash
# set -x traces the script's commands, and none of the hook's
set -x
echo one
n=$((1 + 2))
f() { echo "n=$n"; }
f
set +x
echo quiet
