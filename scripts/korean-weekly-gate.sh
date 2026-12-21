#!/bin/sh
# T3 gate_script: 0 wakes the agent, 1 skips it. Unknown state must wake it.
PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"
export PATH
umask 077
cache="$HOME/.cache/t3code-korean-weekly"
summary="$cache/gate-summary.json"
mkdir -p "$cache" || exit 0
if cd "$(dirname "$0")/.." && node scripts/korean-weekly.mjs gate; then
  code=0
else
  code=$?
fi
# 10 is a deliberate skip; startup errors (including missing Node) are not.
skip_code="${GATE_SKIP_CODE:-1}"
case $code in
  10) code=$skip_code ;;
  0) ;;
  *) printf '{"reason":"gate_error","exit":0,"at":"%s"}\n' "$(date -u +%FT%TZ)" > "$summary.$$" && mv "$summary.$$" "$summary"
     code=0 ;;
esac
if [ "${1:-}" = --verbose ] || [ "${T3K_GATE_VERBOSE:-}" = 1 ]; then
  cat "$summary"
fi
exit "$code"
