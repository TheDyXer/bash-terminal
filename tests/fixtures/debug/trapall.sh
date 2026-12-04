#!/bin/bash
trap 'echo "got INT, going on"' INT
trap 'echo "got TERM, going on"' TERM
echo started
while :; do sleep 1; done
