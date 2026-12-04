#!/bin/bash
# a dump longer than DUMP_MAX: read cut, never whole
x=$(head -c 1200000 /dev/zero | tr '\0' a)
echo "${#x}"
