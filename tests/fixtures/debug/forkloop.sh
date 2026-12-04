#!/bin/bash
# a runaway loop that starts a program in the background every few milliseconds
echo started
while :; do sleep 1009 & sleep 0.02; done
