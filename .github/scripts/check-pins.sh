#!/usr/bin/env bash
# Fails if any `uses:` in the given workflow files (default: all of them) is
# not pinned to a full 40-character commit SHA. Local paths (./...) and
# docker:// images pinned by sha256 digest are allowed.
set -euo pipefail
files=("$@")
if [ ${#files[@]} -eq 0 ]; then
  files=(.github/workflows/*.yml .github/workflows/*.yaml)
fi
bad=0
checked=0
for file in "${files[@]}"; do
  [ -f "$file" ] || continue
  while IFS= read -r match; do
    line="${match%%:*}"
    ref=$(printf '%s' "${match#*:}" | sed -E 's/^[[:space:]-]*uses:[[:space:]]*//; s/[[:space:]]+#.*$//; s/^["'\'']//; s/["'\'']$//')
    checked=$((checked + 1))
    if [[ "$ref" == ./* ]] \
      || [[ "$ref" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_./-]+@[0-9a-f]{40}$ ]] \
      || [[ "$ref" =~ ^docker://[^[:space:]]+@sha256:[0-9a-f]{64}$ ]]; then
      continue
    fi
    echo "$file:$line: not pinned to a full commit SHA: $ref"
    bad=1
  done < <(grep -nE '^[[:space:]-]*uses:' "$file" || true)
done
if [ "$checked" -eq 0 ]; then
  echo "No uses: lines found; wrong path?"
  exit 1
fi
echo "$checked uses: lines checked."
exit $bad
