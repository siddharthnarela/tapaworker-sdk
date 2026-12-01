#!/usr/bin/env bash
# One-time npm bootstrap, run by the owner on their own machine.
#
# npm lets you add a trusted publisher (GitHub Actions OIDC) only to a package that already exists. This script
# creates each @tapaworker/* package with a tiny placeholder version, 0.0.0-bootstrap.0, which contains only a
# README and package.json, no code. Every real version (0.1.0 onwards) is then published by
# .github/workflows/release.yml with provenance, so no real release is ever uploaded from a laptop.
#
#   npm login                                  # as an owner of the "tapaworker" npm org, with 2FA on
#   bash scripts/release/npm-bootstrap.sh      # npm asks for a 2FA code (or opens the browser) per package
#
# Safe to re-run: packages that already exist are skipped.
set -euo pipefail

PACKAGES=(manifest resource-sdk testing security cli)
VERSION="0.0.0-bootstrap.0"
REPO="https://github.com/siddharthnarela/tapaworker-sdk"

user=$(npm whoami 2>/dev/null) || { echo "Not logged in to npm. Run: npm login"; exit 1; }
echo "Logged in to npm as: $user"
if ! npm org ls tapaworker 2>/dev/null | grep -q "^$user"; then
  echo "Warning: could not confirm that $user is a member of the npm org 'tapaworker'. Publishing may fail with E403/E404."
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

for pkg in "${PACKAGES[@]}"; do
  name="@tapaworker/$pkg"
  if npm view "$name" name >/dev/null 2>&1; then
    echo "skip $name (already exists on npm)"
    continue
  fi
  dir="$work/$pkg"
  mkdir -p "$dir"
  cat > "$dir/package.json" <<JSON
{
  "name": "$name",
  "version": "$VERSION",
  "description": "Placeholder that reserves $name. Install version 0.1.0 or later.",
  "license": "Apache-2.0",
  "repository": { "type": "git", "url": "git+$REPO.git", "directory": "packages/$pkg" },
  "homepage": "$REPO/tree/main/packages/$pkg#readme",
  "files": ["README.md"]
}
JSON
  cat > "$dir/README.md" <<MD
# $name

This version (\`$VERSION\`) is an empty placeholder that reserves the package name, so that releases can be
published from GitHub Actions with npm trusted publishing and provenance. It contains no code.

Install a real release instead: \`npm install $name@latest\`. Source: $REPO
MD
  echo "publishing $name@$VERSION (placeholder)"
  (cd "$dir" && npm publish --access public --tag bootstrap)
done

cat <<'NEXT'

Done. Next, for EACH package on npmjs.com (https://www.npmjs.com/package/@tapaworker/<name>/access):
  Settings → Trusted publishing → GitHub Actions:
    Organization or user:  siddharthnarela
    Repository:            tapaworker-sdk
    Workflow filename:     release.yml
    Environment name:      release
  Then Publishing access → "Require two-factor authentication and disallow tokens" → Update.
NEXT
