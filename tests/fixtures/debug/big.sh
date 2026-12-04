#!/bin/bash
big=( $(seq 1 10000) )
text=$(seq 1 20000)
echo "${#big[@]} ${#text}"
echo done
