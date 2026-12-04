#!/bin/bash
echo before
trap 'n=$((n+1))' DEBUG
echo after
echo "n=$n"
