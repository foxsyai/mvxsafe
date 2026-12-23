#!/usr/bin/env bash
# Builds and ships mvxsafe.io to the websites droplet.
#
#   ./deploy.sh            # mainnet build  -> https://mvxsafe.io
#   ./deploy.sh devnet     # devnet build   -> https://devnet.mvxsafe.io
#
# The droplet serves nine other sites from the same nginx. Since 6 Dec 2026
# mvxsafe has its own account there, `mvxsafe`, which can do one thing: receive
# an rsync into one folder (ops audit FIN-OPS-01). Its two keys are each bound
# by `restrict,command="rrsync <folder>"` to one site: mvxsafe.io is
# /srv/mvxsafe/mvxsafe.io, devnet.mvxsafe.io is /srv/mvxsafe/devnet.mvxsafe.io.
# /srv/mvxsafe is root's, so the shared `web` account, which other sites' deploys
# use, can neither write nor swap them. This script never touches the nginx
# config, /etc/nginx/sites-available/mvxsafe.io (and devnet.mvxsafe.io).
set -euo pipefail

NETWORK="${1:-mainnet}"
REMOTE="mvxsafe@134.209.228.52"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

case "$NETWORK" in
  mainnet|devnet|testnet) ;;
  *) echo "Unknown network: $NETWORK (use mainnet, devnet or testnet)"; exit 1 ;;
esac

cd "$HERE"

# What goes live must be what is on GitHub, on every network (both sites show
# their commit): no changed or untracked file (Vite copies all of public/ into
# the build), and a commit that origin/main already contains. The same gate as
# mvxvest.io's (its third audit, O4 and O5, 14 Oct 2026).
[ -z "$(git status --porcelain --untracked-files=all -- .)" ] || { echo "REFUSING: uncommitted changes. Commit and push first."; git status --short -- .; exit 1; }
git fetch -q origin main
git merge-base --is-ancestor HEAD origin/main ||
  { echo "REFUSING: $(git rev-parse --short HEAD) is not on origin/main. Push it first."; exit 1; }
# Any older commit of main passed the check above, so a stale checkout rolled
# the site back. The tip of origin/main is what a deploy means; an older commit
# only on purpose (ops audit OPX-02, 21 Oct 2026).
[ "${OLD_COMMIT:-}" = 1 ] || [ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] ||
  { echo "REFUSING: $(git rev-parse --short HEAD) is behind origin/main ($(git rev-parse --short origin/main)). Pull first, or OLD_COMMIT=1 to ship an older commit on purpose."; exit 1; }
# git status does not list what .gitignore hides, and Vite copies all of
# public/ as it is: a *.pem or a screenshot there shipped under a clean
# commit's name (OPX-01). An ignored .env.production.local at the root turned
# the whole build into a development one (OPZ-07). So no ignored file anywhere
# but the generated ones: the installed tree, the old build, and the config
# that the build below overwrites.
ignored="$(git ls-files --others --ignored --exclude-standard)"
stray="$(printf '%s\n' "$ignored" | grep -vE '^(node_modules(/|$)|build/|src/config/index\.ts$)' || true)"
[ -z "$stray" ] || { echo "REFUSING: files git ignores could change or join the build:"; echo "$stray" | sed 's/^/  /'; exit 1; }
# Nor is git status told about a tracked file flagged skip-worktree or
# assume-unchanged, which then ships changed (OPX-07).
flagged="$(git ls-files -v | grep -E '^[a-zS] ' || true)"
[ -z "$flagged" ] || { echo "REFUSING: files hidden from git status (skip-worktree / assume-unchanged):"; echo "$flagged" | sed 's/^/  /'; exit 1; }
# A tracked symbolic link is clean for git, and the build copies what it
# points to on THIS machine (ops audit FIN-OPS-02, 5 Dec 2026). Refuse them all:
# the tree has none, and the site needs none.
links="$(git ls-files -s | grep '^120000' | cut -f2- || true)"
[ -z "$links" ] || { echo "REFUSING: symbolic links in the tree (the build would copy what they point to on this machine):"; echo "$links" | sed 's/^/  /'; exit 1; }

# Exactly the locked dependencies, and nothing ships that fails lint or its
# tests, run against the network's own config.
pnpm install --frozen-lockfile
# No high advisory in the production dependencies, except the ones
# pnpm-workspace.yaml passes over by id: each has no way into the bundle and no
# fixed release the tree can take, with the reason there (OPX-05).
pnpm audit --prod --audit-level=high
pnpm -s "copy-$NETWORK-config"
npx eslint src --max-warnings 0
npx jest --silent

echo "Building for $NETWORK..."
pnpm "build-$NETWORK"

# The bundle has to say, twice and independently, that it is what we are about
# to publish: the marker the build writes from its config, and the network that
# was actually compiled into the code. A "mainnet" build used to be able to
# carry devnet when its steps raced (ops audit OPS-01 and OPS-03, 7 Oct 2026).
COMMIT="$(git rev-parse HEAD)"
read -r built_commit built_network < build/version.txt || true
[ "${built_network:-}" = "$NETWORK" ] ||
  { echo "REFUSING: build/ says it is a '${built_network:-}' build, not $NETWORK."; exit 1; }
[ "${built_commit:-}" = "$COMMIT" ] ||
  { echo "REFUSING: build/ is commit '${built_commit:-}', not $COMMIT."; exit 1; }
compiled="$(grep -ohE 'environment=[A-Za-z0-9_$]+\.(mainnet|devnet|testnet)' build/assets/index-*.js | head -1)"
case "$compiled" in
  *".$NETWORK") echo "build/ is ${COMMIT:0:7}, compiled for $NETWORK." ;;
  *) echo "REFUSING: the code in build/ was compiled for '${compiled:-nothing recognisable}', not $NETWORK."; exit 1 ;;
esac
# A production React carries its error decoder, a development one does not; a
# NODE_ENV set in the shell does what the .env file did above (OPZ-07).
grep -q 'Minified React error' build/assets/index-*.js ||
  { echo "REFUSING: the code in build/ is a development build."; exit 1; }

# devnet goes to its own host, which exists so the whole cycle can be tried with
# play money; testnet is built but not published anywhere.
case "$NETWORK" in
  mainnet) URL="https://mvxsafe.io/" ;;
  devnet)  URL="https://devnet.mvxsafe.io/" ;;
  *)
    echo
    echo "Built for $NETWORK. There is no host for it: the build is in ./build."
    exit 0
    ;;
esac

# The key for this site only: the server binds it to the site's folder, so the
# destination below is that folder's root, whatever path is given. The key, not
# $NETWORK, picks the site; so an override is per site, never one variable for
# both, which left set for one site would upload to it from the other (review of
# PR #33).
case "$NETWORK" in
  mainnet) KEY="${DEPLOY_KEY_MAINNET:-$HOME/.ssh/mvxsafe_deploy_mainnet}"; KEY_VAR=DEPLOY_KEY_MAINNET ;;
  devnet)  KEY="${DEPLOY_KEY_DEVNET:-$HOME/.ssh/mvxsafe_deploy_devnet}"; KEY_VAR=DEPLOY_KEY_DEVNET ;;
esac
[ -z "${DEPLOY_KEY:-}" ] || { echo "REFUSING: DEPLOY_KEY is set; name the key per site with DEPLOY_KEY_MAINNET or DEPLOY_KEY_DEVNET."; exit 1; }
[ -r "$KEY" ] || { echo "REFUSING: no deploy key at $KEY ($KEY_VAR=<file> names another)."; exit 1; }
export RSYNC_RSH="ssh -o IdentitiesOnly=yes -o BatchMode=yes -i $KEY"

echo "Shipping to $URL as $REMOTE ..."
# Every file lands under a temporary name and all are switched in together at
# the end, the old ones deleted after: a plain --delete removed the old bundle
# while the old index.html still named it, a blank page for whoever loaded the
# site during the upload (OPX-03). Modes are set here, not taken from this
# machine's umask.
rsync -a --delete --delay-updates --delete-delay --chmod=D755,F644 build/ "$REMOTE:"

code=$(curl -s -o /dev/null -w '%{http_code}' "$URL")
echo "$URL -> HTTP $code"
[ "$code" = "200" ] || { echo "The site did not answer 200."; exit 1; }

# A 200 says nothing about WHICH build answered; the version file does.
live="$(curl -s "${URL}version.txt")"
# The site chooses this text: it is echoed only as "<commit> <network>", so no
# escape sequence in it reaches the terminal (X-ae65b3ec06).
[ "$live" = "$(cat build/version.txt)" ] || {
  [[ "$live" =~ ^[0-9a-f]{40}\ [a-z]+$ ]] && said="'$live'" || said='something other than "<commit> <network>"'
  echo "The live site does not serve this build: version.txt says $said."; exit 1; }
echo "Live: ${COMMIT:0:7} on $NETWORK."

