#!/usr/bin/env bash
# Runs every test. The errors also go into an annotation, readable without
# opening the log.
set -o pipefail
log="${RUNNER_TEMP:-/tmp}/test.log"
cargo test --release --locked --workspace --no-fail-fast 2>&1 | tee "$log" && exit 0
sed -i 's/\x1b\[[0-9;]*m//g; s/\r$//' "$log"
why=$({ grep -E -A9 '^error(\[|:)' "$log" | head -n 90; sed -n '/^---- /,/^test result/p' "$log" | head -n 60; } | head -c 6000 || true)
echo "::error title=cargo test::$(printf '%s' "$why" | perl -pe 's/%/%25/g; s/\r//g; s/\n/%0A/')"
exit 1
