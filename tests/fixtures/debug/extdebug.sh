#!/bin/bash
# under extdebug a DEBUG trap that returns non-zero makes bash skip the command: the hook's must return 0
shopt -s extdebug
echo one
f() { echo "in f"; return 0; }
f
false
echo "status $?"
