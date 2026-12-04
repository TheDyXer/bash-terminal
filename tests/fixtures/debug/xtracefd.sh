#!/bin/bash
# EXPECTED TO DIFFER under debug: a trace sent to another fd (BASH_XTRACEFD) shows the hook's own commands too
exec 5>&1
BASH_XTRACEFD=5
set -x
echo a
set +x
echo b
