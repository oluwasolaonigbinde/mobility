import ast
import asyncio
import re
from pathlib import Path

import pytest
from sqlalchemy import Index, UniqueConstraint, text
from sqlalchemy.exc import IntegrityError

from app.db.base import Base
from app.db.integrity import EXPECTED_UNIQUE_CONSTRAINTS, integrity_constraint_name

APP_ROOT = Path(__file__).parents[1] / "app"


class NamedConstraintError(Exception):
    def __init__(self, constraint_name: str) -> None:
        super().__init__(f'constraint "{constraint_name}"')
        self.constraint_name = constraint_name


@pytest.mark.parametrize("constraint_name", sorted(EXPECTED_UNIQUE_CONSTRAINTS))
def test_expected_postgres_constraint_names_are_classified(constraint_name: str) -> None:
    exc = IntegrityError("INSERT", {}, NamedConstraintError(constraint_name))

    assert integrity_constraint_name(exc) == constraint_name


def test_every_expected_constraint_exists_in_the_models() -> None:
    """S2: the allow-list names only unique constraints, unique indexes and
    primary keys (PostgreSQL's default `<table>_pkey`) that still exist."""
    known: set[str] = set()
    for table in Base.metadata.tables.values():
        known.add(f"{table.name}_pkey")
        known.update(
            str(index.name) for index in table.indexes if index.unique and index.name is not None
        )
        known.update(
            str(constraint.name)
            for constraint in table.constraints
            if isinstance(constraint, (UniqueConstraint, Index)) and constraint.name is not None
        )
    assert sorted(EXPECTED_UNIQUE_CONSTRAINTS - known) == []


# Matched by message text in payouts/rules.py, not through app.db.integrity.
_SUBSTRING_MATCHED = {
    "uq_campaign_payout_rule_revisions_campaign_number",
    "uq_campaign_payout_rule_revisions_campaign_effective",
}


def test_every_handled_constraint_name_is_expected() -> None:
    """S2: a handler comparing against a name missing from the allow-list never fires."""
    pattern = re.compile(r"^uq_[a-z0-9_]+$|^[a-z0-9_]+_pkey$")
    handled: dict[str, str] = {}
    for path in sorted(APP_ROOT.rglob("*.py")):
        tree = ast.parse(path.read_text())
        uses_integrity = any(
            isinstance(node, ast.ImportFrom) and node.module == "app.db.integrity"
            for node in ast.walk(tree)
        )
        if not uses_integrity and path != APP_ROOT / "services" / "payouts" / "common.py":
            continue
        for node in ast.walk(tree):
            if isinstance(node, ast.Constant) and isinstance(node.value, str):
                if pattern.match(node.value) and node.value not in _SUBSTRING_MATCHED:
                    handled[node.value] = str(path.relative_to(APP_ROOT))
    missing = {
        name: where for name, where in handled.items() if name not in EXPECTED_UNIQUE_CONSTRAINTS
    }
    assert missing == {}


@pytest.mark.parametrize(
    "message",
    [
        "FOREIGN KEY constraint failed",
        "CHECK constraint failed: ck_payout_calculations_final_non_negative",
        "UNIQUE constraint failed: users.email",
        'duplicate key value violates unique constraint "unknown_constraint"',
    ],
)
def test_unexpected_integrity_failures_are_not_classified(message: str) -> None:
    exc = IntegrityError("INSERT", {}, Exception(message))

    assert integrity_constraint_name(exc) is None


@pytest.mark.parametrize(
    "constraint_name",
    [
        "uq_trip_sessions_driver_profile_active",
        "uq_trip_sessions_vehicle_active",
        "uq_payout_calculations_trip_formula_rule",
        "uq_payout_line_entries_active_ledger_entry",
        "uq_fraud_flags_trip_nonterminal_flag_type",
        "uq_installation_evidence_request",
        "uq_vehicles_plate_country_normalized",
        "uq_payout_batch_lines_provider_transfer_reference",
        "uq_payout_batch_lines_automatic_driver_week",
        "payout_batches_pkey",
    ],
)
def test_real_postgres_asyncpg_constraint_diagnostics_are_classified(
    postgis_db_sessionmaker,
    constraint_name,
) -> None:
    async def exercise() -> None:
        async with postgis_db_sessionmaker() as session:
            await session.execute(text("CREATE TEMP TABLE r05_constraint_probe (value integer)"))
            await session.execute(
                text(f'CREATE UNIQUE INDEX "{constraint_name}" ON r05_constraint_probe (value)')
            )
            await session.execute(text("INSERT INTO r05_constraint_probe VALUES (1)"))
            with pytest.raises(IntegrityError) as raised:
                async with session.begin_nested():
                    await session.execute(text("INSERT INTO r05_constraint_probe VALUES (1)"))
            assert integrity_constraint_name(raised.value) == constraint_name
            remaining = await session.scalar(text("SELECT count(*) FROM r05_constraint_probe"))
            assert remaining == 1

    asyncio.run(exercise())
