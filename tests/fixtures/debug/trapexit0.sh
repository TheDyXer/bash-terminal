#!/bin/bash
# Ctrl+C is caught and the script ends well: the shell it came from goes on with the typed line
trap 'echo caught; exit 0' INT
echo started
sleep infinity
