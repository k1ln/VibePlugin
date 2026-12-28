#!/bin/sh
# One round of fitting: body, then the players, then the body again. Usage: fit/round.sh [generations]
set -e
cd "$(dirname "$0")/.."
python3 fit/body.py && node build.mjs
python3 fit/players.py "${1:-30}" && node build.mjs
python3 fit/body.py && node build.mjs
python3 fit/evaluate.py
