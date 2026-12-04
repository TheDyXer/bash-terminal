#!/bin/bash
# EXPECTED TO DIFFER under Debug: set -v makes bash print every text it reads, and the trap's text is read again
# before each command. Nothing inside the trap can hide it, because it is printed before any of it runs.
set -v
echo one
echo two
