#!/usr/bin/env bash
# Runs the pinned Trivy image with the workspace at /src, the local Docker
# images reachable, and one database cache for the job.
set -euo pipefail
cache="${RUNNER_TEMP:-/tmp}/trivy-cache"
mkdir -p "$cache"
exec docker run --rm \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v "$cache:/root/.cache/" \
  -v "${GITHUB_WORKSPACE:-$PWD}:/src" \
  ghcr.io/aquasecurity/trivy:0.76.2@sha256:8f6bb947dbc528902e11f2f5be52f7b519f6a39d5d148f41166f2040499768fb \
  "$@"
