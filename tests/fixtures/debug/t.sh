#!/bin/bash
source ./lib.sh
greet() {
  local who=$1
  shout "hi $who"
}
count=0
declare -A ages=([anna]=31 [ben]=27)
list=(a "b c")
for n in 1 2; do
  count=$((count + n))
done
greet "$1"
printf 'a\nb\n' | while read -r line; do
  seen=$line
done
now=$(echo "$count" | tr 3 x)
echo "seen=[$seen] count=$count now=$now args=$#"
false
echo "status was $?"
