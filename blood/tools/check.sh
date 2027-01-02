#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
tools/fetch-psychoscript.sh
blood check madmanscript
blood test madmanscript
blood lint madmanscript
