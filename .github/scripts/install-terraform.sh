#!/usr/bin/env bash
# Installs the pinned Terraform release after checking its SHA-256, and puts it on PATH.
# The hash is taken from SHA256SUMS after checking HashiCorp's signature on that file.
set -euo pipefail
version="1.17.2"
sha256="e6f16b2f0b137ee5729caa8c4e79a3bae4ee261acd198a1fcfa8584a6296605b"
zip="terraform_${version}_linux_amd64.zip"
work="$(mktemp -d)"
bin="${RUNNER_TEMP:-/tmp}/terraform-bin"
curl -fsSL --proto '=https' --tlsv1.2 -o "$work/$zip" "https://releases.hashicorp.com/terraform/${version}/${zip}"
echo "${sha256}  $work/$zip" | sha256sum -c -
mkdir -p "$bin"
unzip -o -q "$work/$zip" terraform -d "$bin"
rm -rf "$work"
echo "$bin" >> "$GITHUB_PATH"
"$bin/terraform" version
