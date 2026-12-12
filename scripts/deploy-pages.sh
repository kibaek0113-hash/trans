#!/usr/bin/env bash
# Build, publish the source to main, and the built site to the gh-pages branch.
#
#   ./scripts/deploy-pages.sh [owner/repo]
#
# Requires: node 20+, git and gh signed in to the account that owns the repo.
set -euo pipefail

REPO="${1:-kibaek0113-hash/even-g2-vi-ko-translator}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

npm run build

git add -A
git diff --cached --quiet || git commit -m "build: $(date -u +%FT%TZ)"
git push origin main

TMP="$(mktemp -d)"
cp -r dist/. "$TMP/"
touch "$TMP/.nojekyll"
(
  cd "$TMP"
  git init -q -b gh-pages
  git add -A
  git -c user.name="even-g2-vi-ko deploy" -c user.email="deploy@local" commit -q -m "site: $(date -u +%FT%TZ)"
  git remote add origin "https://github.com/$REPO.git"
  git push -f origin gh-pages
)
rm -rf "$TMP"

# Enable Pages from the gh-pages branch (ignore "already enabled").
gh api -X POST "repos/$REPO/pages" -f 'source[branch]=gh-pages' -f 'source[path]=/' >/dev/null 2>&1 ||
  gh api -X PUT "repos/$REPO/pages" -f 'source[branch]=gh-pages' -f 'source[path]=/' >/dev/null 2>&1 || true
gh api -X POST "repos/$REPO/pages/builds" >/dev/null 2>&1 || true

URL="https://${REPO%%/*}.github.io/${REPO##*/}/"
echo "Waiting for $URL"
for _ in $(seq 1 40); do
  code="$(curl -s -o /dev/null -w '%{http_code}' "$URL")"
  [ "$code" = "200" ] && { echo "OK $URL"; exit 0; }
  sleep 15
done
echo "Still not 200: $URL" >&2
exit 1
