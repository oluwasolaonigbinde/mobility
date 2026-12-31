#!/usr/bin/env bash
# The whole-system journeys (REQ-435): a complete, empty Cardvert and one journey through it.
#
#   run_journeys.sh fleet          start the system, run frontend/e2e/journeys/fleet.spec.ts, remove it
#   run_journeys.sh up             only start it
#   run_journeys.sh test fleet     only run a journey against the system `up` started
#   run_journeys.sh down           only remove it
#
# Needs Docker, and the website's packages and Playwright's Chromium installed. The clock
# moves on GitHub's runners only; elsewhere a journey stops where it first needs another day.
set -Eeuo pipefail
umask 077

cd "$(dirname "${BASH_SOURCE[0]}")/.."

export R59_PROJECT=cardvert-journeys
export R59_GIT_SHA="$(git rev-parse HEAD)"
export R59_API_PORT=48170
export R59_FRONTEND_PORT=34170
export PAYOUT_CRYPTO_KEYRING_B64='{"1":"AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8="}'
export PAYOUT_CRYPTO_KEY_VERSION=1
export JOURNEYS_WEBSITE="http://localhost:$R59_FRONTEND_PORT"
export JOURNEYS_DIR="${TMPDIR:-/tmp}/$R59_PROJECT" # the certificates and the first login
# Ignore credentials and telemetry configuration from a developer's usual stack.
export SENTRY_DSN="" NEXT_PUBLIC_SENTRY_DSN=""
export MINIO_ROOT_USER=cardvert-local MINIO_ROOT_PASSWORD=cardvert-local-secret
results=frontend/test-results/journeys
compose=(docker compose --env-file /dev/null -p "$R59_PROJECT" --profile full -f docker-compose.yml
  -f frontend/e2e/support/docker-compose.r59.yml -f frontend/e2e/support/docker-compose.journeys.yml)
source scripts/real_stack_waits.sh

# A certificate authority for this run alone, and Paystack's names signed by it. Both are
# valid from before the clock is moved until after.
make_certificates() {
  rm -rf -- "$JOURNEYS_DIR"
  mkdir -p "$JOURNEYS_DIR"
  (
    cd "$JOURNEYS_DIR"
    openssl req -x509 -newkey rsa:2048 -nodes -days 365 -subj "/CN=Cardvert journeys" \
      -keyout ca.key -out ca.pem
    openssl req -newkey rsa:2048 -nodes -subj /CN=api.paystack.co -keyout paystack.key -out paystack.csr
    openssl x509 -req -in paystack.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 365 -out paystack.pem \
      -extfile <(echo "subjectAltName=DNS:api.paystack.co,DNS:checkout.paystack.com")
    # The one certificate the browser accepts on the stand-in's word.
    openssl x509 -in paystack.pem -pubkey -noout | openssl pkey -pubin -outform der |
      openssl dgst -sha256 -binary | base64 >paystack.spki
  ) 2>"$JOURNEYS_DIR/openssl.log" || { cat "$JOURNEYS_DIR/openssl.log" >&2; return 1; }
  rm -- "$JOURNEYS_DIR/ca.key" "$JOURNEYS_DIR/ca.srl" "$JOURNEYS_DIR/paystack.csr"
  chmod 755 "$JOURNEYS_DIR"
  chmod 644 "$JOURNEYS_DIR/ca.pem" "$JOURNEYS_DIR/paystack.spki"
}

up() {
  local containers
  containers=$("${compose[@]}" ps -aq)
  if [[ -n "$containers" ]]; then
    echo "The journeys' system already exists; remove it first: $0 down" >&2
    exit 2
  fi
  if [[ ${1:-} == --with-cleanup ]]; then
    trap down EXIT
  fi
  make_certificates
  # Side by side: the two images, and everything that needs neither.
  "${compose[@]}" up -d --no-build db redis minio minio-init clamav mailpit &
  local services_pid=$!
  local build_status=0 services_status=0
  "${compose[@]}" build api frontend || build_status=$?
  wait "$services_pid" || services_status=$?
  if (( build_status != 0 )); then
    return "$build_status"
  fi
  if (( services_status != 0 )); then
    return "$services_status"
  fi
  "${compose[@]}" up -d --no-build paystack api
  wait_for_postgres
  "${compose[@]}" exec -T api alembic upgrade head
  "${compose[@]}" up -d --no-build worker frontend
  wait_for_url "http://127.0.0.1:$R59_API_PORT/health" API
  wait_for_url "$JOURNEYS_WEBSITE/login" website
  wait_for_local_dependencies
  # docs/runbook.md, "First staff account".
  "${compose[@]}" exec -T api python -m app.operations.create_staff \
    --email ada.obi@terrax.example --name "Ada Obi" |
    sed -n 's/^Temporary password (shown once): //p' >"$JOURNEYS_DIR/first-password"
}

run_test() {
  local journey=$1
  rm -rf -- "$results"
  mkdir -p "$results"
  (
    cd frontend
    JOURNEYS=1 PLAYWRIGHT_BASE_URL="$JOURNEYS_WEBSITE" PLAYWRIGHT_LIST_PRINT_STEPS=1 \
      PLAYWRIGHT_JSON_OUTPUT_FILE=test-results/journeys/result.json \
      npx playwright test "e2e/journeys/$journey.spec.ts" --reporter=list,json
  )
  # Playwright also passes when a test was skipped.
  node -e '
    const { stats } = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    if (!stats.expected || stats.skipped || stats.unexpected || stats.flaky) {
      console.error("Every journey must run and pass:", stats);
      process.exit(1);
    }' "$results/result.json"
}

down() {
  mkdir -p "$results"
  "${compose[@]}" ps --all >"$results/compose-ps.txt" 2>&1 || true
  "${compose[@]}" logs --no-color --timestamps api worker frontend paystack >"$results/stack.log" 2>&1 || true
  "${compose[@]}" down -v --remove-orphans
  rm -rf -- "$JOURNEYS_DIR"
}

# All entry points share a project, ports and output directory.
exec {journey_lock}>"${XDG_RUNTIME_DIR:-/tmp}/$R59_PROJECT-$UID.lock"
flock -n "$journey_lock" || { echo "Another journey command is running" >&2; exit 2; }

case "${1:-}" in
  up) up ;;
  test) run_test "${2:?which journey?}" ;;
  down) down ;;
  *[!a-z-]* | "") sed -n '2,11s/^# \{0,1\}//p' "$0" >&2; exit 2 ;;
  *)
    [[ -f "frontend/e2e/journeys/$1.spec.ts" ]] || { echo "There is no journey called $1" >&2; exit 2; }
    up --with-cleanup
    run_test "$1"
    ;;
esac
