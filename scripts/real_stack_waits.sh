# Waits shared by run_r59_real_stack.sh and run_journeys.sh. The caller sets the
# `compose` array to its own project's docker compose command.

wait_for_postgres() {
  for attempt in $(seq 1 60); do
    if "${compose[@]}" exec -T db pg_isready -h 127.0.0.1 -U mobility -d mobility >/dev/null; then
      return 0
    fi
    if [[ "$attempt" == "60" ]]; then
      echo "PostGIS did not become ready" >&2
      return 1
    fi
    sleep 2
  done
}

wait_for_url() {
  local url=$1
  local label=$2
  for attempt in $(seq 1 90); do
    if curl --fail --silent --show-error "$url" >/dev/null; then
      return 0
    fi
    if [[ "$attempt" == "90" ]]; then
      echo "$label did not become ready" >&2
      return 1
    fi
    sleep 2
  done
}

wait_for_local_dependencies() {
  for attempt in $(seq 1 90); do
    if "${compose[@]}" exec -T api python - <<'PY' >/dev/null 2>&1
import socket
from urllib.request import urlopen

for host, port in (("redis", 6379), ("clamav", 3310), ("mailpit", 1025)):
    with socket.create_connection((host, port), timeout=2):
        pass
with urlopen("http://minio:9000/minio/health/live", timeout=2) as response:
    if response.status != 200:
        raise RuntimeError("MinIO health check failed")
PY
    then
      return 0
    fi
    if [[ "$attempt" == "90" ]]; then
      echo "Redis, MinIO, ClamAV, or Mailpit did not become ready" >&2
      return 1
    fi
    sleep 2
  done
}
