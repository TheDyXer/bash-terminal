#!/bin/bash
# a block of several lines in the background, and no wait: the script ends while the block still runs
echo m1
{
  echo bg1
  echo bg2
  echo bg3
} &
echo m2
