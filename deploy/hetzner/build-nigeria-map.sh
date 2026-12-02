#!/bin/bash
# Builds the self-hosted Nigeria street map (D180, REQ-349) and swaps it in.
#
# Usage: build-nigeria-map.sh <SITE>     e.g. build-nigeria-map.sh https://terraxmedia.com
#
# MAP_DATA_DIR (default /opt/cardvert/map) is the served directory that Compose
# mounts read-only into the edge at /srv/map. MAP_WORK_DIR (default
# /opt/cardvert/map-work) holds Planetiler's sources/ (kept between runs), tmp/
# and out/. MAP_STYLE_TEMPLATE (default map/style.template.json beside this
# script) is the pinned style. Any failure leaves the live map exactly as it was.
set -euo pipefail

SITE="${1:-}"
[[ "${SITE}" =~ ^https://[A-Za-z0-9.-]+$ ]] \
  || { echo "usage: $0 https://<host>   (no path, port or trailing slash)" >&2; exit 2; }
MAP_DATA_DIR="${MAP_DATA_DIR:-/opt/cardvert/map}"
MAP_WORK_DIR="${MAP_WORK_DIR:-/opt/cardvert/map-work}"
TEMPLATE="${MAP_STYLE_TEMPLATE:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/map/style.template.json}"
PLANETILER="ghcr.io/onthegomap/planetiler@sha256:cf32202dbc001a9ab4bc11534b642b13de3798179817da8558e567a3d13dd403" # v0.10.2
OFM="https://tiles.openfreemap.org"
FONTSTACKS=("Noto Sans Regular" "Noto Sans Bold" "Noto Sans Italic")
SPRITES=(ofm.json ofm.png ofm@2x.json ofm@2x.png)
MIN_PMTILES_BYTES=$((100 * 1024 * 1024))
BUILD_ID="$(date -u +%Y%m%dT%H%M%SZ)"
PMTILES="nigeria-${BUILD_ID}.pmtiles"
NEW_ARCHIVE=""

log() { echo "$(date -u +%FT%TZ) $*"; }
fail() { log "ERROR: $*" >&2; exit 1; }

[[ -f "${TEMPLATE}" ]] || fail "style template missing: ${TEMPLATE}"
mkdir -p "${MAP_DATA_DIR}" "${MAP_WORK_DIR}/sources" "${MAP_WORK_DIR}/out"
exec 9>"${MAP_WORK_DIR}/build.lock"
flock -n 9 || fail "another map build is running"

cleanup() {
  local status=$?
  rm -rf "${MAP_WORK_DIR}/tmp" "${MAP_WORK_DIR}/out/build.pmtiles"* \
    "${MAP_DATA_DIR}"/*.part "${MAP_DATA_DIR}"/fonts/*.part "${MAP_DATA_DIR}"/style.json.tmp
  # An archive that never became live is removed too.
  if [[ -n "${NEW_ARCHIVE}" ]]; then rm -f "${NEW_ARCHIVE}"; fi
  if ((status != 0)); then log "map build FAILED; the live map is unchanged"; fi
}
trap cleanup EXIT

not_gzip() { [[ "$(head -c 2 "$1" | od -An -tx1 | tr -d ' ')" != "1f8b" ]]; }

# Fonts and sprites: fetched once from OpenFreeMap, then reused by every build.
mkdir -p "${MAP_DATA_DIR}/fonts"
for stack in "${FONTSTACKS[@]}"; do
  [[ -d "${MAP_DATA_DIR}/fonts/${stack}" ]] && continue
  log "fetching font ${stack}"
  part="${MAP_DATA_DIR}/fonts/${stack}.part"
  mkdir -p "${part}"
  for ((start = 0; start < 65536; start += 256)); do
    range="${start}-$((start + 255)).pbf"
    curl -fsS --compressed --retry 3 -o "${part}/${range}" "${OFM}/fonts/${stack// /%20}/${range}"
    not_gzip "${part}/${range}" || fail "font ${stack}/${range} is still gzip-encoded"
  done
  mv "${part}" "${MAP_DATA_DIR}/fonts/${stack}"
done
if [[ ! -d "${MAP_DATA_DIR}/sprites" ]]; then
  log "fetching sprites"
  part="${MAP_DATA_DIR}/sprites.part"
  mkdir -p "${part}"
  for file in "${SPRITES[@]}"; do
    curl -fsS --compressed --retry 3 -o "${part}/${file}" "${OFM}/sprites/ofm_f384/${file}"
  done
  mv "${part}" "${MAP_DATA_DIR}/sprites"
fi

# Tiles: the OSM extract is refreshed when Geofabrik has a newer one; the other
# Planetiler sources are downloaded once and kept.
log "building ${PMTILES}"
docker run --rm --memory=3g --memory-swap=3g --cpus=2 -e JAVA_TOOL_OPTIONS=-Xmx2g \
  -v "${MAP_WORK_DIR}:/data" "${PLANETILER}" \
  --download --refresh_osm --area=nigeria --maxzoom=14 --output=/data/out/build.pmtiles --force

# Validate everything before the live map can see it.
built="${MAP_WORK_DIR}/out/build.pmtiles"
[[ "$(head -c 7 "${built}")" == "PMTiles" ]] || fail "output is not a PMTiles archive"
[[ "$(head -c 8 "${built}" | tail -c 1 | od -An -tu1 | tr -d ' ')" == "3" ]] || fail "output is not PMTiles v3"
(($(stat -c %s "${built}") >= MIN_PMTILES_BYTES)) || fail "output is smaller than ${MIN_PMTILES_BYTES} bytes"
for stack in "${FONTSTACKS[@]}"; do
  count="$(find "${MAP_DATA_DIR}/fonts/${stack}" -name '*.pbf' | wc -l)"
  ((count == 256)) || fail "font ${stack} has ${count} of 256 ranges"
  [[ -s "${MAP_DATA_DIR}/fonts/${stack}/0-255.pbf" ]] || fail "font ${stack} is empty"
  not_gzip "${MAP_DATA_DIR}/fonts/${stack}/0-255.pbf" || fail "font ${stack} is gzip-encoded"
done
for file in "${SPRITES[@]}"; do
  [[ -s "${MAP_DATA_DIR}/sprites/${file}" ]] || fail "sprite ${file} is missing"
done

# style.json may name only SITE/map/ resources (attribution links are text, not fetches).
SITE="${SITE}" PMTILES="${PMTILES}" python3 - "${TEMPLATE}" "${MAP_DATA_DIR}" <<'PY'
import json, os, sys
template, data_dir = sys.argv[1:]
site, pmtiles = os.environ["SITE"], os.environ["PMTILES"]
text = open(template).read().replace("{{SITE}}", site).replace("{{PMTILES}}", pmtiles)
style = json.loads(text)
fetched = [style["sprite"], style["glyphs"]]
for source in style["sources"].values():
    fetched += [source["url"]] if "url" in source else []
    fetched += source.get("tiles", [])
for url in fetched:
    if not url.removeprefix("pmtiles://").startswith(site + "/map/"):
        sys.exit(f"style.json would fetch from outside {site}/map/: {url}")
if not style["sources"]["openmaptiles"].get("attribution"):
    sys.exit("style.json has no attribution")
for name in ("ofm.json", "ofm@2x.json"):
    json.load(open(os.path.join(data_dir, "sprites", name)))
with open(os.path.join(data_dir, "style.json.tmp"), "w") as out:
    json.dump(style, out, ensure_ascii=False)
PY

# Swap: the new archive goes in under its own name; style.json then moves atomically.
NEW_ARCHIVE="${MAP_DATA_DIR}/${PMTILES}"
mv "${built}" "${NEW_ARCHIVE}.part"
mv "${NEW_ARCHIVE}.part" "${NEW_ARCHIVE}"
chmod 644 "${MAP_DATA_DIR}/style.json.tmp" "${NEW_ARCHIVE}"
mv -f "${MAP_DATA_DIR}/style.json.tmp" "${MAP_DATA_DIR}/style.json"
NEW_ARCHIVE=""
log "live map now uses ${PMTILES}"

# Keep the new build and the one before it; nothing older.
find "${MAP_DATA_DIR}" -maxdepth 1 -name 'nigeria-*.pmtiles' -printf '%f\n' | sort | head -n -2 \
  | while read -r old; do log "removing ${old}"; rm -f "${MAP_DATA_DIR}/${old}"; done
log "map build done"
