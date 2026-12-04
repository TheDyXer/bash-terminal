#!/bin/bash
f() {
  source lib4.sh
}
echo top
source lib4.sh
f
echo x | while read -r v; do
  echo "$v"
done
