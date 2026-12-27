"""Driver, fleet and advertiser responses carry no staff-only fields (REQ-430).

Walks every response schema reachable from a route under ``/api/v1/driver``,
``/api/v1/fleet`` or ``/api/v1/advertiser`` in ``openapi.json`` and fails on a
property whose name marks it as staff information: who on the staff acted, what
Cardvert owes, internal scoring. It reads the contract, so a new route or
schema is covered without anyone listing it.

Past leaks this would have stopped: a16ec79a, 10e006fb, 3279f48b, 13f82952.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

AUDIENCES = ("/api/v1/driver", "/api/v1/fleet", "/api/v1/advertiser")
STAFF_ONLY = re.compile(
    r"(?:_by_user_id$|^actor_user_id$|liabilit|^route_scores$|^internal_|^staff_)"
)
REF_PREFIX = "#/components/schemas/"


def check(spec: dict) -> list[str]:
    schemas = spec.get("components", {}).get("schemas", {})
    errors: set[str] = set()

    def visit(node: object, label: str, seen: frozenset[str]) -> None:
        if isinstance(node, list):
            for item in node:
                visit(item, label, seen)
            return
        if not isinstance(node, dict):
            return
        ref = node.get("$ref")
        if isinstance(ref, str) and ref.startswith(REF_PREFIX):
            name = ref.removeprefix(REF_PREFIX)
            if name not in seen:
                visit(schemas.get(name), f"{label} > {name}", seen | {name})
            return
        properties = node.get("properties")
        if isinstance(properties, dict):
            for name, schema in properties.items():
                if STAFF_ONLY.search(name):
                    errors.add(f"{label}.{name}: staff-only field in a non-staff response")
                visit(schema, f"{label}.{name}", seen)
        for key in ("items", "additionalProperties", "anyOf", "oneOf", "allOf", "prefixItems"):
            visit(node.get(key), label, seen)

    for path, operations in spec.get("paths", {}).items():
        if not path.startswith(AUDIENCES) or not isinstance(operations, dict):
            continue
        for method, operation in operations.items():
            if not isinstance(operation, dict):
                continue
            for response in operation.get("responses", {}).values():
                for content in (response.get("content") or {}).values():
                    visit(content.get("schema"), f"{method.upper()} {path}", frozenset())
    return sorted(errors)


def main() -> int:
    spec = json.loads((Path(__file__).resolve().parents[1] / "openapi.json").read_text())
    errors = check(spec)
    for error in errors:
        print(error)
    if errors:
        print(f"{len(errors)} staff-only field(s) in non-staff responses", file=sys.stderr)
        return 1
    print("OpenAPI audience OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
