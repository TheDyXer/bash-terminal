#!/bin/bash
# EXPECTED TO DIFFER under Debug: $PPID is the `debug` command, not the terminal's shell; bash sets PPID itself
# and a script cannot be given another one
echo "parent=$(cat /proc/$PPID/comm)"
