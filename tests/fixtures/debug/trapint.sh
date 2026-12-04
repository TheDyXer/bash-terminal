#!/bin/bash
trap 'echo "got INT, going on"' INT
echo started
while :; do sleep 1; done
