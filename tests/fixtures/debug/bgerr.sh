#!/bin/bash
# bgblock.sh with set -eE and an ERR trap of the script's own: nothing fails, so under bash the trap never runs
set -eE
trap 'echo ERR-fired' ERR
echo m1
{
  echo bg1
  echo bg2
  echo bg3
} &
echo m2
