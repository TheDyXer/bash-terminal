#!/bin/bash
# the script's own IFS must not change how the hook splits the page's reply
IFS=$'\n'
echo one
echo two
echo three
x="a b"
echo "$x"
