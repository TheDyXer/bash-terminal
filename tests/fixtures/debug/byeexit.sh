#!/bin/bash
trap 'echo bye from EXIT; rm -f made-by-script.txt' EXIT
echo hi > made-by-script.txt
echo one
echo two
