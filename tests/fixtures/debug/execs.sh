#!/bin/bash
echo before
exec sh -c 'echo "in sh"; exit 4'
echo never
