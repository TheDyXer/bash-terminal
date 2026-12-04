#!/bin/bash
mkfifo() { echo "MYMKFIFO $*"; }
echo a
( echo in a subshell )
echo b
