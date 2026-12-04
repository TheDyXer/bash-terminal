#!/bin/bash
trap 'echo "EXIT trap, status $?"' EXIT
trap 'echo "ERR trap at line $LINENO"' ERR
echo a
false
echo b
(exit 3)
echo c
