// The examples of the Examples list. The first one is what a new visitor sees.
// tests/shell.test.mjs runs every one of them on the real image.
export const EXAMPLES = [
  { id: "hello", title: "Hello: read, if", files: [{ name: "script.sh", text: `#!/bin/bash
# Press Run (F9). The script runs in the terminal below: answer its question there.

read -p "What is your name? " name

if [ -z "$name" ]; then
  echo "You did not type a name."
else
  echo "Hello, $name!"
  echo "Today is $(date +%A), and this is $(uname -s) on $(uname -m)."
fi
` }] },
  { id: "loops", title: "Loops and numbers", files: [{ name: "loops.sh", text: `#!/bin/bash
# for, while and arithmetic

for i in 1 2 3; do
  echo "for: $i"
done

for ((i = 10; i <= 30; i += 10)); do
  echo "C-style for: $i"
done

n=5
sum=0
while [ "$n" -gt 0 ]; do
  sum=$((sum + n))
  n=$((n - 1))
done
echo "5 + 4 + 3 + 2 + 1 = $sum"

for word in $(seq 1 3); do
  echo "seq gives $word"
done
` }] },
  { id: "args", title: "Functions and arguments", files: [{ name: "args.sh", text: `#!/bin/bash
# Run it, then try it with arguments in the terminal:
#   bash args.sh apple "two words" 42

greet() {
  local who=$1          # a function has its own $1, $2, ...
  echo "Hello, $who!"
}

is_number() {
  [[ $1 =~ ^[0-9]+$ ]]  # the exit status is the answer: 0 means yes
}

echo "This script is $0 and got $# argument(s)."

for arg in "$@"; do
  if is_number "$arg"; then
    echo "  $arg is a number, twice it is $((arg * 2))"
  else
    greet "$arg"
  fi
done

if [ $# -eq 0 ]; then
  echo "No arguments. Press the up arrow in the terminal and add some."
fi
` }] },
  { id: "arrays", title: "Arrays, strings, case", files: [{ name: "arrays.sh", text: `#!/bin/bash
fruits=(apple banana cherry)
fruits+=(date)

echo "There are \${#fruits[@]} fruits, the first is \${fruits[0]}."

for i in "\${!fruits[@]}"; do
  f=\${fruits[$i]}
  case $f in
    a*) kind="starts with a" ;;
    *an*) kind="has 'an' in it" ;;
    *) kind="is something else" ;;
  esac
  echo "$i: \${f^^} (\${#f} letters) $kind"
done

text="hello world"
echo "\${text/world/bash}"       # replace
echo "\${text:0:5}"              # the first 5 characters

declare -A age=([Anna]=31 [Ben]=27)
for name in "\${!age[@]}"; do
  echo "$name is \${age[$name]}"
done | sort
` }] },
  { id: "files", title: "Files and text tools", files: [{ name: "report.sh", text: `#!/bin/bash
# grep, sort, cut and friends, on the file next to this script

file=people.txt

echo "Lines in $file: $(wc -l < "$file")"

echo "--- sorted by age"
sort -t, -k2 -n "$file"

echo "--- from Szeged"
grep Szeged "$file" | cut -d, -f1

echo "--- line by line"
total=0
while IFS=, read -r name age city; do
  echo "$name ($age) lives in $city"
  total=$((total + age))
done < "$file"
echo "Ages added up: $total"

echo "--- a new file"
cut -d, -f3 "$file" | sort | uniq -c > cities.txt
cat cities.txt
` }, { name: "people.txt", text: `Anna,31,Szeged
Ben,27,Budapest
Csilla,45,Szeged
Dani,19,Subotica
` }] },
  { id: "lib", title: "Two files: source", files: [{ name: "main.sh", text: `#!/bin/bash
# "source" reads another file into this shell, so its functions are known here.
source lib.sh

say "a script made of two files"
say "the sum of 2 and 3 is $(add 2 3)"
` }, { name: "lib.sh", text: `# functions for main.sh
say() {
  echo "[$(date +%H:%M:%S)] $*"
}

add() {
  echo $(($1 + $2))
}
` }] },
  { id: "bug", title: "Find the bugs", files: [{ name: "bugs.sh", text: `#!/bin/bash
# Three bugs. bash itself shows the first one before the script runs: look for the red mark.
# The other two only show when it runs.

count=3
while [ $count -gt 0 ]
  echo "count is $count"
  count=$((count - 1))
done

file="my notes.txt"
echo "remember the milk" > $file
cat "$file"

if [ $count = 0 ]; then
  echo "done counting"
fi

answer=7
if [ $answer > 10 ]; then
  echo "$answer is more than 10?!"
fi
` }] },
  { id: "net", title: "The internet: curl", files: [{ name: "net.sh", text: `#!/bin/bash
# The Linux in this tab reaches web sites through this site's relay (see Help).

url=https://example.com/

echo "Asking $url ..."
status=$(curl -s -o page.html -w '%{http_code}' "$url")
echo "The server answered $status, and the page has $(wc -c < page.html) bytes."

echo "Its title:"
grep -o '<title>[^<]*' page.html | cut -d'>' -f2

# More programs: Help, "Distros", has the line for the distro that runs.
` }] },
];
