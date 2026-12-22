#!/usr/bin/env bash
# npm run staging:reset: stops hosted staging, rebuilds its database from the seed,
# reloads the private course when its source is on this machine, and starts
# staging again. See staging/service.sh for the settings it reads.
set -euo pipefail
cd "$(dirname "$0")/.."
. staging/service.sh
started=$SECONDS
if tmux has-session -t "$staging_session" 2>/dev/null; then tmux kill-session -t "$staging_session"; fi
node staging/reset.mjs
staging_restart
echo "staging:reset took $((SECONDS-started)) s, including the restart."
