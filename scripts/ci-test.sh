#!/usr/bin/env bash
# Runs every test. The errors also go into an annotation, readable without
# opening the log.
#
# CI_CARGO_PROFILE=debug is what a pull request asks for: one compile instead of
# hours of optimising, and the answer to "does it still work" in minutes. A release
# run keeps --release, because that is the code that gets installed.
set -o pipefail
log="${RUNNER_TEMP:-/tmp}/test.log"
profile="${CI_CARGO_PROFILE:-release}"
case "$profile" in
  debug) flags="--locked" ;;
  release) flags="--release --locked" ;;
  *) echo "::error title=ci-test::unknown CI_CARGO_PROFILE '$profile' (use debug or release)"; exit 2 ;;
esac
echo "cargo test $flags --workspace"
cargo test $flags --workspace --no-fail-fast 2>&1 | tee "$log" && exit 0
sed -i 's/\x1b\[[0-9;]*m//g; s/\r$//' "$log"
why=$({ grep -E -A9 '^error(\[|:)' "$log" | head -n 90; sed -n '/^---- /,/^test result/p' "$log" | head -n 60; } | head -c 6000 || true)
echo "::error title=cargo test::$(printf '%s' "$why" | perl -pe 's/%/%25/g; s/\r//g; s/\n/%0A/')"
exit 1
