#!/bin/bash
echo "flags=$-"
trap -p
declare -F
compgen -v | grep -c . 
