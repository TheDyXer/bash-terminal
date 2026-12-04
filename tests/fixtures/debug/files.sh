#!/bin/bash
# writes files: after Debug they must hold what they hold after Run
rm -rf made
mkdir -p made/sub
echo "one" > made/a.txt
for i in 1 2 3; do echo "line $i" >> made/a.txt; done
printf '%s\n' "$@" > made/args.txt
cp made/a.txt made/sub/b.txt
echo gone > made/gone.txt
rm made/gone.txt
ls -R made > made/list.txt
echo wrote
