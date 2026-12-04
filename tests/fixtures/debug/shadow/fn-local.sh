#!/bin/bash
local() { echo "MYLOCAL $*"; }
f() { local y=2; echo "in f"; }
f
echo a
