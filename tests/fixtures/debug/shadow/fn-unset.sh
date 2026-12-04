#!/bin/bash
unset() { echo "MYUNSET $*"; }
echo a
unset x
echo b
