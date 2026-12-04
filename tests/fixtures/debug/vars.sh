#!/bin/bash
s='plain'; q='say "hi" \ $x `t`'; nl=$'two\nlines'; u='ő ü 漢'
declare -i n=42
declare -A ages=([anna]=31 ["ben b"]=27)
list=(apple "two words" '')
show() {
  local who=$1 count=0
  local -a parts=(x y)
  s='changed in show'
  echo "$who $count ${parts[*]}"
}
show "$1"
PATH=$PATH:/opt/x
IFS=,
echo "$s $n ${#list[@]}"
