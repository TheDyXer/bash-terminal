#!/bin/bash
# $_ is the last argument of the command before: the hook's own commands must not show in it
echo "first=$_"
echo foo bar
echo "last=$_"
f() { echo "in f $_"; }
f one two
echo "after f=$_"
x=1
echo "after assignment=[$_]"
