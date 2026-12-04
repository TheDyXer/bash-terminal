#!/bin/bash
read() { echo "MYREAD $*"; }
echo a
read -r x
echo b
