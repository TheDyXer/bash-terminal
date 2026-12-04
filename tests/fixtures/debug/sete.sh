#!/bin/bash
set -e
echo one
false || echo "handled"
grep -q nothing /etc/hostname
echo "never printed"
