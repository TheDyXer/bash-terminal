#!/bin/bash
# bash keeps the sourced file's name as typed, ./helper.sh, after the cd
cd "$(dirname "$0")"
source ./helper.sh
echo "back in cdsrc, h=$h"
