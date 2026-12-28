#!/usr/bin/env bash
# Move a CI runner's clock, so the tests run on a date that has not come yet (REQ-431).
#
#   ci_move_clock.sh move week-end    next Sunday, 12:00 UTC: the last day of the Lagos week
#   ci_move_clock.sh move week-start  next Monday, 06:00 UTC: the first day of the Lagos week
#   ci_move_clock.sh move month-end   the month's last day, 23:30 UTC: already the 1st in Lagos
#   ci_move_clock.sh move '2027-02-28 10:00'   any later UTC time
#   ci_move_clock.sh restore          back to the real time
#
# Containers share the runner's clock, so PostgreSQL and Redis move with it. Install
# packages before moving, and restore before any step that talks to the network.
set -euo pipefail

if [[ "${GITHUB_ACTIONS:-}" != "true" ]]; then
  echo "refusing to change the clock outside GitHub Actions" >&2
  exit 1
fi

case "${1:-}" in
  move)
    now="$(date -u +%s)"
    case "${2:-}" in
      week-end) target="$(date -u -d 'next sunday 12:00' +%s)" ;;
      week-start) target="$(date -u -d 'next monday 06:00' +%s)" ;;
      month-end)
        first="$(date -u +%Y-%m-01)"
        target="$(date -u -d "$first +1 month -1 day 23:30" +%s)"
        if (( target <= now )); then
          target="$(date -u -d "$first +2 month -1 day 23:30" +%s)"
        fi
        ;;
      "") echo "usage: $0 move week-end|week-start|month-end|'<UTC time>'" >&2; exit 2 ;;
      *) target="$(date -u -d "$2" +%s)" ;;
    esac
    if (( target <= now )); then
      echo "the clock only moves forward: $(date -u -d "@$target") is not after now" >&2
      exit 1
    fi
    sudo timedatectl set-ntp false
    sudo date -u -s "@$target" > /dev/null
    echo "clock moved to $(date -u)"
    ;;
  restore)
    sudo timedatectl set-ntp true
    sudo chronyc makestep > /dev/null 2>&1 || true
    # Only say so once the time service confirms the clock is right again: later steps
    # that reach the network (saving caches) must not run on the moved date.
    for _ in $(seq 1 60); do
      if [[ "$(timedatectl show -p NTPSynchronized --value)" == "yes" ]]; then
        echo "clock restored to $(date -u)"
        exit 0
      fi
      sleep 2
    done
    echo "the clock was not put back: it still reads $(date -u)" >&2
    exit 1
    ;;
  *) echo "usage: $0 move <when> | restore" >&2; exit 2 ;;
esac
