#!/bin/bash
big=( $(seq 1 10000) )
for (( j = 0; j < 300; j++ )); do
  big[j]=x$j
done
