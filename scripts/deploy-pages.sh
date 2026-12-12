#!/usr/bin/env bash
# Build, publish the source to main, and the built site (+ .ehpk) to gh-pages.
#
#   ./scripts/deploy-pages.sh [owner/repo]
#
# Requires: node 20+, git and gh signed in to the account that owns the repo.
set -euo pipefail

REPO="${1:-kibaek0113-hash/trans}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

npm run build

# Pack the Even Hub bundle from a clean copy of dist (so an old .ehpk inside
# dist is never packed into the new one).
PACK_TMP="$ROOT/.pack"
rm -rf "$PACK_TMP"
mkdir -p "$PACK_TMP"
cp -r dist/. "$PACK_TMP/"
mkdir -p downloads
# Pack outside downloads/, then copy in: writing the .ehpk straight into
# downloads/ has silently kept an older file on this machine.
npx --yes @evenrealities/evenhub-cli@0.3.1 pack app.json "$PACK_TMP" -o "$ROOT/vn-only-trans.ehpk"
rm -rf "$PACK_TMP"
# downloads/ has silently kept an older copy on this machine, so replace it and
# prove the bytes match before deploying.
for _ in 1 2 3; do
  rm -f downloads/vn-only-trans.ehpk
  cp "$ROOT/vn-only-trans.ehpk" downloads/vn-only-trans.ehpk
  sync
  [ "$(md5sum <"$ROOT/vn-only-trans.ehpk")" = "$(md5sum <"downloads/vn-only-trans.ehpk")" ] && break
  sleep 1
done
[ "$(md5sum <"$ROOT/vn-only-trans.ehpk")" = "$(md5sum <"downloads/vn-only-trans.ehpk")" ] ||
  { echo "downloads/vn-only-trans.ehpk did not update" >&2; exit 1; }

git add -A
git diff --cached --quiet || git commit -m "build: $(date -u +%FT%TZ)"
git push origin main

TMP="$(mktemp -d)"
cp -r dist/. "$TMP/"
cp downloads/vn-only-trans.ehpk "$TMP/vn-only-trans.ehpk"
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

BASE="https://${REPO%%/*}.github.io/${REPO##*/}/"
echo "Waiting for $BASE"
for path in "" "vn-only-trans.ehpk"; do
  for _ in $(seq 1 40); do
    code="$(curl -s -o /dev/null -w '%{http_code}' "$BASE$path")"
    [ "$code" = "200" ] && { echo "OK $BASE$path"; break; }
    sleep 15
  done
  [ "$code" = "200" ] || { echo "Still not 200: $BASE$path ($code)" >&2; exit 1; }
done

# A 200 is not proof: GitHub Pages' edge cache (max-age=600) keeps serving the
# previous build for up to ten minutes, which once looked like a finished deploy.
# Wait until the page itself names the script file this build just made.
ASSET="$(grep -o 'assets/index-[^"]*\.js' "$ROOT/dist/index.html" | head -1)"
if [ -n "$ASSET" ]; then
  served=""
  for _ in $(seq 1 40); do
    served="$(curl -s "$BASE" | grep -o 'assets/index-[^"]*\.js' | head -1)"
    [ "$served" = "$ASSET" ] && { echo "OK live asset $ASSET"; break; }
    sleep 15
  done
  [ "$served" = "$ASSET" ] || { echo "Still serving $served (want $ASSET)" >&2; exit 1; }
else
  echo "No built script found in dist/index.html; skipped the cache check" >&2
fi
