# Shared by staging/redeploy.sh and staging/reset.sh: restarts the hosted staging
# server in its tmux session. Sourced, not run.
#
# Settings (all optional):
#   ORIENTATION_STAGING_HOME     staging home (default ~/.hueytown-staging)
#   ORIENTATION_STAGING_TMUX     tmux session name (default svc-8787)
#   ORIENTATION_STAGING_START    command that starts the server: the same command the
#                                hosted service is registered with (default
#                                $ORIENTATION_STAGING_HOME/start.sh)
#   PORT                         port the server listens on (default 8787)
#
# Nothing here reads or prints the reviewer passcode: it stays in staging.env.

staging_home="${ORIENTATION_STAGING_HOME:-$HOME/.hueytown-staging}"
staging_session="${ORIENTATION_STAGING_TMUX:-svc-8787}"
staging_start="${ORIENTATION_STAGING_START:-$staging_home/start.sh}"
staging_port="${PORT:-8787}"

staging_answers() {
  # The passcode gate answers before any data, so any HTTP status means the server is up.
  [ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 "http://127.0.0.1:$staging_port/" || true)" != "000" ]
}

staging_restart() {
  if [ ! -x "$staging_start" ]; then
    echo "No start command at $staging_start. Set ORIENTATION_STAGING_START to the command the hosted service runs." >&2
    return 1
  fi
  if tmux has-session -t "$staging_session" 2>/dev/null; then
    tmux kill-session -t "$staging_session"
    echo "Stopped $staging_session."
  fi
  # Let the old process release the port. The hosting supervisor may already have
  # started a fresh copy from the same start command; that copy runs the new build.
  for _ in $(seq 1 20); do staging_answers || break; sleep 0.5; done
  for _ in $(seq 1 60); do
    tmux has-session -t "$staging_session" 2>/dev/null || tmux new-session -d -s "$staging_session" "$staging_start"
    if staging_answers; then
      echo "Staging is up in $staging_session on port $staging_port."
      return 0
    fi
    sleep 0.5
  done
  echo "Staging did not answer on port $staging_port within 30 seconds. Check: tmux attach -t $staging_session" >&2
  return 1
}
