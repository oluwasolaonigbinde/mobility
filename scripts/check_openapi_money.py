"""Money in OpenAPI responses is a decimal string, never a number (REQ-360, item 7f).

Walks every response schema, inline or referenced (through properties, $ref,
items, additionalProperties and anyOf/oneOf/allOf), and fails when a monetary
property allows ``type: number`` or ``type: integer``. Counts are exempt only
by shape (see ``is_count``): ``total`` in a pagination page, ``*_count``,
``<list>_total`` beside a ``<list>`` array, and a narrow explicit allowlist.
Request bodies are not checked: an input may accept ``number | decimal string``.

A property is monetary when one of its snake_case words is a money word
(amount, price, rate, budget, fee, total, cost, balance, naira, kobo, ...).
"""

from __future__ import annotations

import argparse
import json
import sys
from collections.abc import Iterator
from pathlib import Path

MONEY_WORDS = {
    "amount", "amounts", "price", "prices", "budget", "budgets", "fee", "fees", "total",
    "totals", "cost", "costs", "balance", "balances", "naira", "kobo", "liability", "credit",
    "subtotal", "vat", "payout", "payouts", "rate", "rates",
}
NUMERIC = {"number", "integer"}
# Genuine counts named like money that have no pagination siblings, by
# (schema, property). Keep this narrow; a money total is never listed here.
COUNT_ALLOWLIST = {("AdminBadgeSummary", "total")}  # number of waiting work items
SPEC_DEFAULT = Path("openapi.json")
REF_PREFIX = "#/components/schemas/"


def is_money(name: str) -> bool:
    words = name.lower().split("_")
    return bool(MONEY_WORDS & set(words))


def is_count(name: str, siblings: dict, schema_name: str) -> bool:
    """Counts that share a money word, never money.

    - ``*_count``;
    - ``total`` only in a pagination page: beside an ``items`` array, or beside
      both ``limit`` and ``offset``;
    - ``<list>_total`` beside a ``<list>`` array;
    - the explicit COUNT_ALLOWLIST.
    """
    if (schema_name, name) in COUNT_ALLOWLIST:
        return True
    lowered = name.lower()
    if lowered.endswith("_count"):
        return True
    if lowered == "total":
        items = siblings.get("items")
        return (isinstance(items, dict) and items.get("type") == "array") or (
            "limit" in siblings and "offset" in siblings
        )
    if lowered.endswith("_total"):
        listed = siblings.get(name[: -len("_total")])
        return isinstance(listed, dict) and listed.get("type") == "array"
    return False


def _resolve(schema: object, schemas: dict) -> object:
    if isinstance(schema, dict):
        ref = schema.get("$ref")
        if isinstance(ref, str) and ref.startswith(REF_PREFIX):
            return schemas.get(ref.removeprefix(REF_PREFIX))
    return schema


def allows_numeric(schema: object, schemas: dict, depth: int = 0) -> bool:
    """True when the schema (or a $ref, or an anyOf/oneOf/allOf branch) is a JSON number."""
    if not isinstance(schema, dict) or depth > 20:
        return False
    kind = schema.get("type")
    kinds = set(kind) if isinstance(kind, list) else {kind}
    if NUMERIC & kinds:
        return True
    if "$ref" in schema:
        return allows_numeric(_resolve(schema, schemas), schemas, depth + 1)
    return any(
        allows_numeric(branch, schemas, depth + 1)
        for key in ("anyOf", "oneOf", "allOf")
        for branch in schema.get(key, [])
    )


def _response_roots(spec: dict) -> Iterator[tuple[str, object]]:
    for path, operations in spec.get("paths", {}).items():
        for method, operation in operations.items():
            if not isinstance(operation, dict):
                continue
            for status, response in operation.get("responses", {}).items():
                if not isinstance(response, dict):
                    continue
                for media, content in response.get("content", {}).items():
                    if isinstance(content, dict) and "schema" in content:
                        yield f"{method.upper()} {path} {status} {media}", content["schema"]


def check(spec: dict) -> list[str]:
    """Walk every response schema: inline objects, $ref, anyOf/oneOf/allOf, items."""
    schemas = spec.get("components", {}).get("schemas", {})
    errors: set[str] = set()
    visited: set[str] = set()

    def visit(node: object, label: str) -> None:
        if isinstance(node, list):
            for item in node:
                visit(item, label)
            return
        if not isinstance(node, dict):
            return
        ref = node.get("$ref")
        if isinstance(ref, str) and ref.startswith(REF_PREFIX):
            name = ref.removeprefix(REF_PREFIX)
            if name not in visited:
                visited.add(name)
                visit(schemas.get(name), name)
            return
        properties = node.get("properties")
        if isinstance(properties, dict):
            for prop, schema in properties.items():
                if is_money(prop) and not is_count(prop, properties, label):
                    targets = [schema]
                    resolved = _resolve(schema, schemas)
                    if isinstance(resolved, dict) and isinstance(resolved.get("items"), dict):
                        targets.append(resolved["items"])
                    if any(allows_numeric(target, schemas) for target in targets):
                        errors.add(f"{label}.{prop}: response money field allows a JSON "
                                   "number or integer; use a decimal string")
                visit(schema, f"{label}.{prop}")
        for key in ("items", "additionalProperties", "not"):
            visit(node.get(key), label)
        for key in ("anyOf", "oneOf", "allOf", "prefixItems"):
            visit(node.get(key), label)

    for label, schema in _response_roots(spec):
        visit(schema, label)
    return sorted(errors)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("spec", nargs="?", type=Path, default=SPEC_DEFAULT)
    args = parser.parse_args(argv)
    errors = check(json.loads(args.spec.read_text(encoding="utf-8")))
    for error in errors:
        print(error, file=sys.stderr)
    if errors:
        return 1
    print(f"OpenAPI response money fields OK ({args.spec})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
