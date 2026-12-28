#!/usr/bin/env bash
set -euo pipefail
APP_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
binary="$(mktemp "${TMPDIR:-/tmp}/tms-output-queue.XXXXXX")"
trap 'rm -f "$binary"' EXIT
cc -std=c17 -O2 -Wall -Wextra -Werror "$APP_ROOT/tests/media/output-queue.test.c" -pthread -o "$binary"
"$binary"
