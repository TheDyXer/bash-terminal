#!/bin/bash
# two files sourced by the same typed name from two folders: each is itself
cd "${0%/*}/d1"
source ./x.sh
cd ../d2
source ./x.sh
echo done
