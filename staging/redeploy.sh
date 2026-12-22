#!/usr/bin/env bash
# Brings hosted staging to the head of its branch: pull, install, build, migrate,
# seed, restart. Run it on the staging host from anywhere:
#   bash <checkout>/staging/redeploy.sh
# Settings (optional): ORIENTATION_STAGING_BRANCH (default
# release/od1-20261217-015255), plus those in staging/service.sh. The reviewer
# passcode stays in staging.env: staging:up keeps the existing one, and nothing
# here reads or prints it.
set -euo pipefail

# Everything runs from inside main, which bash has read in full before the pull
# below can rewrite this file.
main() {
  local branch="${ORIENTATION_STAGING_BRANCH:-release/od1-20261217-015255}"
  cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
  if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
    echo "The staging checkout has local changes. Commit or discard them first." >&2
    return 1
  fi
  git fetch -q origin "$branch"
  git checkout -q --detach FETCH_HEAD
  echo "Checkout at $(git rev-parse --short HEAD) ($branch)."
  npm ci --no-audit --no-fund --loglevel=error
  npm run -s build
  npm run -s staging:up
  npm run -s staging:migrate
  npm run -s staging:seed
  . staging/service.sh
  staging_restart
  local origin_head
  origin_head="$(git rev-parse "FETCH_HEAD")"
  if [ "$(git rev-parse HEAD)" != "$origin_head" ]; then
    echo "HEAD does not match origin/$branch." >&2
    return 1
  fi
  echo "Staging serves $(git rev-parse --short HEAD), the head of origin/$branch."
}
main "$@"
