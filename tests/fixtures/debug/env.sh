#!/bin/bash
# the environment the script gets, SHLVL in it, as `bash SCRIPT` gives it
echo "SHLVL=$SHLVL"
env | sort
