#!/bin/bash
work() {
  i=0
  while (( i < 20000 )); do i=$((i + 1)); done
}
echo go
work
echo "$i"
