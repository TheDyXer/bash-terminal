#!/bin/bash
# a function named return, and several commands on one line: Next line passes the line's later commands by
# itself, without calling the script's return
return() { builtin echo MYRETURN; }
echo a; echo b; echo c
f() { echo in-f; }; f; f
