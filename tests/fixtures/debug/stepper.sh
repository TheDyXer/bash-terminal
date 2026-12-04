#!/bin/bash
i=0
total=0
while (( i < 400 )); do
  i=$((i + 1))
  total=$((total + i))
done
echo "$total"
