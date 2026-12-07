"""Money in OpenAPI responses is a decimal string, never a number (REQ-360, item 7f).

Walks every schema reachable from an operation's responses (following $ref
through properties, items, additionalProperties and anyOf/oneOf/allOf) and
fails when a monetary property allows ``type: number``. Integer counts (such
as a page ``total``) are not money. Request bodies are not checked: an input
may accept ``number | decimal string``.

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
NUMERIC = {"number"}
SPEC_DEFAULT = Path("openapi.json")


def is_money(name: str) -> bool:
    words = name.lower().split("_")
    return bool(MONEY_WORDS & set(words))


def _refs(node: object) -> Iterator[str]:
    if isinstance(node, dict):
        ref = node.get("$ref")
        if isinstance(ref, str) and ref.startswith("#/components/schemas/"):
            yield ref.rsplit("/", 1)[1]
        for value in node.values():
            yield from _refs(value)
    elif isinstance(node, list):
        for value in node:
            yield from _refs(value)


def response_schemas(spec: dict) -> set[str]:
    schemas = spec.get("components", {}).get("schemas", {})
    pending = []
    for operations in spec.get("paths", {}).values():
        for operation in operations.values():
            if isinstance(operation, dict):
                pending.extend(_refs(operation.get("responses", {})))
    seen: set[str] = set()
    while pending:
        name = pending.pop()
        if name in seen or name not in schemas:
            continue
        seen.add(name)
        pending.extend(_refs(schemas[name]))
    return seen


def allows_number(schema: object, schemas: dict, depth: int = 0) -> bool:
    """True when the schema (or a branch of anyOf/oneOf/allOf, or a $ref) is numeric."""
    if not isinstance(schema, dict) or depth > 20:
        return False
    kind = schema.get("type")
    kinds = set(kind) if isinstance(kind, list) else {kind}
    if NUMERIC & kinds:
        return True
    ref = schema.get("$ref")
    if isinstance(ref, str) and ref.startswith("#/components/schemas/"):
        return allows_number(schemas.get(ref.rsplit("/", 1)[1]), schemas, depth + 1)
    for key in ("anyOf", "oneOf", "allOf"):
        if any(allows_number(branch, schemas, depth + 1) for branch in schema.get(key, [])):
            return True
    return False


def check(spec: dict) -> list[str]:
    schemas = spec.get("components", {}).get("schemas", {})
    errors = []
    for name in sorted(response_schemas(spec)):
        for prop, schema in schemas[name].get("properties", {}).items():
            if not is_money(prop):
                continue
            targets = [schema]
            if isinstance(schema, dict) and isinstance(schema.get("items"), dict):
                targets.append(schema["items"])
            if any(allows_number(target, schemas) for target in targets):
                errors.append(f"{name}.{prop}: response money field allows a JSON number; "
                              "use a decimal string")
    return errors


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
