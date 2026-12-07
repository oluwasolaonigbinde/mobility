from __future__ import annotations

import importlib.util
import re
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location(
    "validate_progress", ROOT / "scripts" / "validate_progress.py"
)
assert SPEC and SPEC.loader
VALIDATOR = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = VALIDATOR
SPEC.loader.exec_module(VALIDATOR)


def _progress() -> str:
    return (ROOT / "docs" / "progress.md").read_text()


def _contracts() -> str:
    return (ROOT / "docs" / "delivery-contracts.md").read_text()


def _with_control_pointer(text: str, *, state: str, package: str, checkpoint: str) -> str:
    """Replace the live pointer without depending on its current checkpoint."""
    text = re.sub(
        r"^\*\*Controller state:\*\* `[^`]+`$",
        f"**Controller state:** `{state}`",
        text,
        count=1,
        flags=re.MULTILINE,
    )
    text = re.sub(
        r"^\*\*Control package:\*\* `PKG-\d{2}`",
        f"**Control package:** `{package}`",
        text,
        count=1,
        flags=re.MULTILINE,
    )
    return re.sub(
        r"^\*\*Current checkpoint:\*\* `PKG-\d{2} / [A-Z0-9-]+`",
        f"**Current checkpoint:** `{package} / {checkpoint}`",
        text,
        count=1,
        flags=re.MULTILINE,
    )


def _with_remediation_capacity(
    text: str, *, capacity: int, active_slice_ids: list[str]
) -> str:
    text = re.sub(
        r"^\*\*Current justified remediation writer capacity:\*\* `\d+`$",
        f"**Current justified remediation writer capacity:** `{capacity}`",
        text,
        count=1,
        flags=re.MULTILINE,
    )
    text = re.sub(
        r"^\*\*Current capacity assignment:\*\* `[^`]*`$",
        f"**Current capacity assignment:** `{', '.join(active_slice_ids)}`",
        text,
        count=1,
        flags=re.MULTILINE,
    )
    return re.sub(
        r"^\*\*Current capacity justification:\*\* .+$",
        "**Current capacity justification:** synthetic validator fixture",
        text,
        count=1,
        flags=re.MULTILINE,
    )


def _queue_all_remediation(text: str) -> str:
    lines: list[str] = []
    for line in text.splitlines():
        if re.match(r"^\| R\d{2} \|", line):
            cells = [cell.strip() for cell in line.strip("|").split("|")]
            checkpoint = cells[6].split(" ", 1)[0]
            cells[3] = "QUEUED"
            cells[4] = "PENDING"
            cells[5] = "PENDING"
            cells[6] = f"{checkpoint} PENDING"
            line = "| " + " | ".join(cells) + " |"
        lines.append(line)
    return _with_remediation_capacity(
        "\n".join(lines) + "\n", capacity=2, active_slice_ids=[]
    )


def _complete_all_remediation(text: str) -> str:
    lines: list[str] = []
    for line in text.splitlines():
        if re.match(r"^\| R\d{2} \|", line):
            cells = [cell.strip() for cell in line.strip("|").split("|")]
            slice_id = cells[0]
            checkpoint = cells[6].split(" ", 1)[0]
            cells[3] = "COMPLETE"
            cells[4] = f"PASS — {slice_id}-P"
            cells[5] = f"PASS — {slice_id}-M"
            cells[6] = f"{checkpoint} PASS — {slice_id}-{checkpoint}"
            line = "| " + " | ".join(cells) + " |"
        lines.append(line)
    return _with_remediation_capacity(
        "\n".join(lines) + "\n", capacity=2, active_slice_ids=[]
    )


def _r01_active_remediation() -> str:
    text = _queue_all_remediation(_progress())
    text = re.sub(
        r"^(\| R01 \| GOV-001 \| none \| )QUEUED( \| )PENDING( \| PENDING "
        r"\| CP-CONTROL PENDING \|)$",
        r"\1ACTIVE\2PASS — R01-P\3",
        text,
        count=1,
        flags=re.MULTILINE,
    )
    text = re.sub(
        r"^(\| 10 \| \*\*PKG-10 —.*?\| )(?:\*\*[^|]+\*\*|[A-Z ]+)( \|)",
        r"\1**IN PROGRESS**\2",
        text,
        count=1,
        flags=re.MULTILINE,
    )
    return _with_remediation_capacity(
        _with_control_pointer(
            text,
            state="ACTIVE",
            package="PKG-10",
            checkpoint="R01",
        ),
        capacity=2,
        active_slice_ids=["R01"],
    )


def _pkg01_active() -> str:
    """Reconstruct the immediately preceding valid frontier for transition tests."""
    text = re.sub(
        r"^(\| 1 \| \*\*PKG-01 —.*?\| )"
        r"(?:\*\*[^|]+\*\*|DONE|QUEUED|BLOCKED|NEXT|IN PROGRESS|REVIEW)( \|)",
        r"\1**IN PROGRESS**\2",
        _progress(),
        count=1,
        flags=re.MULTILINE,
    )
    for package_number in range(2, 11):
        text = re.sub(
            rf"^(\| {package_number} \| \*\*PKG-{package_number:02d} —.*?\| )"
            r"(?:\*\*[^|]+\*\*|DONE|QUEUED|BLOCKED|NEXT|IN PROGRESS|REVIEW)( \|)",
            r"\1QUEUED\2",
            text,
            count=1,
            flags=re.MULTILINE,
        )
    text = _with_control_pointer(
        text,
        state="ACTIVE",
        package="PKG-01",
        checkpoint="FND-02A",
    )
    lines = []
    for line in text.splitlines():
        pkg01_fixture_item = re.match(
            r"\| ([1-5]) \| \*\*.*\| PKG-01 \| DONE \|", line
        )
        later_live_item = re.match(
            r"\| \d+ \| \*\*.*\| PKG-(?:0[2-9]) \| DONE \|", line
        )
        if pkg01_fixture_item or later_live_item:
            line = line.replace("| DONE |", "| TODO |", 1)
        lines.append(line)
    return _queue_all_remediation("\n".join(lines) + "\n")


def _errors(text: str) -> list[str]:
    return VALIDATOR.validate_text(text)


def _queue_errors(text: str) -> list[str]:
    """Errors for a synthetic historical queue state.

    The real contract files archive today's DONE cards, so a replayed earlier
    state (an item reopened to TODO) also reports that its card sits in the
    archive. That placement rule has its own tests below.
    """
    return [error for error in _errors(text) if not error.startswith("archived ")]


def _paused_at_final_gate() -> str:
    """Create the canonical no-runnable-work pause at W4-03B."""
    text = _progress()
    package_lines = []
    for line in text.splitlines():
        match = re.match(r"\| (\d+) \| \*\*PKG-", line)
        if match:
            number = int(match.group(1))
            replacement = "DONE" if number < 8 or number == 10 else "BLOCKED"
            line = re.sub(
                r"\| (?:\*\*NEXT\*\*|\*\*IN PROGRESS\*\*|\*\*REVIEW\*\*|"
                r"\*\*BLOCKED\*\*|QUEUED|DONE|BLOCKED|NEXT|IN PROGRESS|REVIEW) \|",
                f"| {replacement} |",
                line,
                count=1,
            )
        item_match = re.match(r"\| (\d+) \| \*\*(?!PKG-).*\| PKG-\d{2} \|", line)
        if item_match:
            number = int(item_match.group(1))
            if number < 68:
                line = re.sub(
                    r"\| (?:TODO|BLOCKED — [^|]+) \|", "| DONE |", line, count=1
                )
            elif number == 68:
                line = re.sub(
                    r"\| (?:TODO|BLOCKED — [^|]+) \|",
                    "| BLOCKED — EXT-LEGAL-PRIVACY |",
                    line,
                    count=1,
                )
            elif number == 69:
                line = re.sub(
                    r"\| (?:TODO|BLOCKED — [^|]+) \|", "| DONE |", line, count=1
                )
            else:
                line = re.sub(
                    r"\| (?:TODO|BLOCKED — [^|]+) \|",
                    "| BLOCKED — EXT-LEGAL-PRIVACY |",
                    line,
                    count=1,
                )
        if line.startswith("| **EXT-") and "**EXT-LEGAL-PRIVACY**" not in line:
            line = line.replace("| MISSING |", "| PRESENT |", 1).replace(
                "| — |", "| fixture evidence |", 1
            )
        if line.startswith("| **DV-"):
            line = re.sub(r"\| NOT RUN — [^|]+\|", "| COMPLETE |", line, count=1)
        package_lines.append(line)
    text = _complete_all_remediation("\n".join(package_lines) + "\n")
    return _with_control_pointer(
        text,
        state="PAUSED — EXT-LEGAL-PRIVACY",
        package="PKG-08",
        checkpoint="W4-03B",
    )


def test_remediation_manifest_and_non_topological_dependency_are_pinned() -> None:
    current = _r01_active_remediation()
    assert "| R09 | GOV-007, AUT-001, AUT-002 | R10 | QUEUED |" in current
    drifted = current.replace(
        "| R09 | GOV-007, AUT-001, AUT-002 | R10 | QUEUED |",
        "| R09 | GOV-007, AUT-001, AUT-002 | none | QUEUED |",
        1,
    )
    assert any(
        "remediation slice 9 identity/candidates/dependencies/checkpoint changed" in error
        for error in _errors(drifted)
    )


def test_remediation_active_capacity_and_dependency_admission_are_enforced() -> None:
    over_capacity = (
        _r01_active_remediation()
        .replace(
            "| R04 | DB-004 | none | QUEUED | PENDING |",
            "| R04 | DB-004 | none | ACTIVE | PASS — R04-P |",
            1,
        )
        .replace(
            "| R08 | GOV-005 | none | QUEUED | PENDING |",
            "| R08 | GOV-005 | none | ACTIVE | PASS — R08-P |",
            1,
        )
    )
    assert any(
        "current remediation capacity assignment does not match ACTIVE slices" in error
        for error in _errors(over_capacity)
    )

    over_recorded_capacity = _with_remediation_capacity(
        over_capacity,
        capacity=2,
        active_slice_ids=["R01", "R04", "R08"],
    )
    assert any(
        "current remediation writer capacity exceeded: capacity 2, found 3" in error
        for error in _errors(over_recorded_capacity)
    )

    missing_justification = _progress().replace(
        "**Current capacity justification:**",
        "**Removed capacity justification:**",
        1,
    )
    assert any(
        "current remediation capacity justification is missing" in error
        for error in _errors(missing_justification)
    )

    unmet = _r01_active_remediation().replace(
        "| R02 | GOV-003, TST-001, DB-005 | R01, R04 | QUEUED | PENDING |",
        "| R02 | GOV-003, TST-001, DB-005 | R01, R04 | ACTIVE | PASS — R02-P |",
        1,
    )
    assert any("ACTIVE R02 has unfinished dependencies: R01" in error for error in _errors(unmet))


def test_r02_requires_accepted_r04_schema_authority() -> None:
    assert "| R02 | GOV-003, TST-001, DB-005 | R01, R04 |" in _progress()

    text = _queue_all_remediation(_progress()).replace(
        "| R01 | GOV-001 | none | QUEUED | PENDING | PENDING | CP-CONTROL PENDING |",
        "| R01 | GOV-001 | none | COMPLETE | PASS — R01-P | PASS — R01-M "
        "| CP-CONTROL PASS — R01-CP-CONTROL |",
        1,
    ).replace(
        "| R02 | GOV-003, TST-001, DB-005 | R01, R04 | QUEUED | PENDING |",
        "| R02 | GOV-003, TST-001, DB-005 | R01, R04 | ACTIVE | PASS — R02-P |",
        1,
    )
    text = _with_control_pointer(
        text,
        state="ACTIVE",
        package="PKG-10",
        checkpoint="R02",
    )
    assert any("ACTIVE R02 has unfinished dependencies: R04" in error for error in _errors(text))


def test_remediation_complete_requires_slice_bound_review_and_checkpoint_receipts() -> None:
    text = _r01_active_remediation().replace(
        "| R01 | GOV-001 | none | ACTIVE | PASS — R01-P | PENDING | CP-CONTROL PENDING |",
        "| R01 | GOV-001 | none | COMPLETE | PASS — R01-P | PENDING | CP-CONTROL PENDING |",
        1,
    )
    assert any(
        "COMPLETE R01 requires P, M, and domain-checkpoint PASS" in error
        for error in _errors(text)
    )

    wrong_plan = _r01_active_remediation().replace("PASS — R01-P", "PASS — R02-P", 1)
    assert any("invalid R01 plan-review receipt" in error for error in _errors(wrong_plan))

    wrong_diff = _r01_active_remediation().replace(
        "| R01 | GOV-001 | none | ACTIVE | PASS — R01-P | PENDING |",
        "| R01 | GOV-001 | none | ACTIVE | PASS — R01-P | PASS — R02-M |",
        1,
    )
    assert any("invalid R01 diff-review receipt" in error for error in _errors(wrong_diff))

    wrong_checkpoint = _r01_active_remediation().replace(
        "PENDING | CP-CONTROL PENDING |",
        "PASS — R01-M | CP-CONTROL PASS — R02-CP-CONTROL |",
        1,
    )
    assert any(
        "invalid R01 domain-checkpoint receipt" in error
        for error in _errors(wrong_checkpoint)
    )

    wrong_checkpoint_code = _r01_active_remediation().replace(
        "| R01 | GOV-001 | none | ACTIVE | PASS — R01-P | PENDING | CP-CONTROL PENDING |",
        "| R01 | GOV-001 | none | ACTIVE | PASS — R01-P | PENDING | CP-DB PENDING |",
        1,
    )
    assert any(
        "identity/candidates/dependencies/checkpoint changed" in error
        for error in _errors(wrong_checkpoint_code)
    )


def test_rejects_second_active_package_and_stale_pointer() -> None:
    text = (
        _pkg01_active()
        .replace(
            "| 2 | **PKG-02 — money integrity and payout operations** | QUEUED |",
            "| 2 | **PKG-02 — money integrity and payout operations** | REVIEW |",
        )
        .replace("**Control package:** `PKG-01`", "**Control package:** `PKG-09`")
    )
    errors = _errors(text)
    assert any("exactly one package may be active" in error for error in errors)


def test_rejects_checklist_mapping_or_card_drift() -> None:
    text = (
        _progress()
        .replace(
            "| 10 | **MNY-08A — current fraud assessments** | PKG-02 |",
            "| 10 | **MNY-08A — current fraud assessments** | PKG-03 |",
        )
        .replace("#### MNY-09A —", "#### WRONG-11 —")
    )
    errors = _errors(text)
    assert any("checklist 10 identity/package/prerequisites changed" in error for error in errors)
    assert any("specification-card ids" in error for error in errors)


def test_rejects_forward_dependency_and_unready_checkpoint() -> None:
    text = re.sub(
        r"^(\| 4 \| \*\*FND-02A —.*\| )none \|$",
        r"\1leaf: MNY-08A |",
        _pkg01_active(),
        flags=re.MULTILINE,
    )
    errors = _errors(text)
    assert any("missing or not earlier" in error for error in errors)
    assert any("checkpoint is not" in error for error in errors)


def test_rejects_done_package_with_unfinished_items() -> None:
    text = _pkg01_active().replace(
        "| 1 | **PKG-01 — foundations and empirical risk proof** | **IN PROGRESS** |",
        "| 1 | **PKG-01 — foundations and empirical risk proof** | DONE |",
    )
    errors = _errors(text)
    assert any("DONE package contains unfinished" in error for error in errors)


def test_rejects_falsely_blocked_package_with_runnable_todo() -> None:
    text = (
        _pkg01_active()
        .replace(
            "| 1 | **PKG-01 — foundations and empirical risk proof** | **IN PROGRESS** |",
            "| 1 | **PKG-01 — foundations and empirical risk proof** | BLOCKED |",
        )
        .replace(
            "**Controller state:** `ACTIVE`", "**Controller state:** `PAUSED — EXT-RM2-POLICY`"
        )
    )
    errors = _errors(text)
    assert any("BLOCKED package still has runnable" in error for error in errors)


def test_blocked_item_must_name_its_missing_registered_input() -> None:
    text = _pkg01_active().replace(
        "| 5 | **FND-02B — stationary policy implementation** | PKG-01 | TODO |",
        "| 5 | **FND-02B — stationary policy implementation** | PKG-01 "
        "| BLOCKED — EXT-EMAIL-PROVIDER |",
        1,
    )
    errors = _errors(text)
    assert any("is not an item prerequisite" in error for error in errors)


def test_next_package_after_completed_package_is_allowed() -> None:
    text = (
        _pkg01_active()
        .replace(
            "| 1 | **PKG-01 — foundations and empirical risk proof** | **IN PROGRESS** |",
            "| 1 | **PKG-01 — foundations and empirical risk proof** | DONE |",
        )
        .replace(
            "| 2 | **PKG-02 — money integrity and payout operations** | QUEUED |",
            "| 2 | **PKG-02 — money integrity and payout operations** | **NEXT** |",
        )
        .replace("**Control package:** `PKG-01`", "**Control package:** `PKG-02`")
        .replace(
            "**Current checkpoint:** `PKG-01 / FND-02A`",
            "**Current checkpoint:** `PKG-02 / MNY-08A`",
        )
    )
    # Close every PKG-01 obligation, then activate PKG-02.
    lines = []
    for line in text.splitlines():
        if re.match(r"\| ([1-9]) \| \*\*.*\| PKG-01 \| TODO \|", line):
            line = line.replace("| TODO |", "| DONE |", 1)
        lines.append(line)
    text = "\n".join(lines) + "\n"
    assert _queue_errors(text) == []


def test_live_use_gate_does_not_block_provider_neutral_item() -> None:
    # EXT-LEGAL-PRIVACY remains MISSING, but W3-00A has no entry dependency and
    # therefore remains a valid future runnable item once selected.
    text = _progress()
    assert "| **EXT-LEGAL-PRIVACY** | MISSING |" in text
    w3_row = next(
        line for line in text.splitlines() if "**W3-00A —" in line and line.startswith("| 44 |")
    )
    assert w3_row.endswith("| none |")
    assert _errors(text) == []


def test_done_item_requires_done_item_dependencies() -> None:
    text = _progress().replace(
        "| 49 | **W3-01A — typed retargeting source registry** | PKG-05 | DONE |",
        "| 49 | **W3-01A — typed retargeting source registry** | PKG-05 | TODO |",
    ).replace(
        "| 50 | **W3-01B — source/campaign/zone linkage** | PKG-05 | TODO |",
        "| 50 | **W3-01B — source/campaign/zone linkage** | PKG-05 | DONE |",
    )
    errors = _errors(text)
    assert any("DONE item W3-01B has unfinished dependencies: W3-01A" in error for error in errors)


def test_done_item_requires_present_external_prerequisites() -> None:
    text = _progress().replace(
        "| 25 | **W2-01C — gateway adapter and webhook ingestion** | PKG-03 "
        "| BLOCKED — EXT-PAYMENT-PROVIDER |",
        "| 25 | **W2-01C — gateway adapter and webhook ingestion** | PKG-03 | DONE |",
    )
    errors = _errors(text)
    assert any(
        "DONE item W2-01C has missing external prerequisites: EXT-PAYMENT-PROVIDER" in error
        for error in errors
    )


def test_deferred_validation_rows_and_gates_are_pinned() -> None:
    removed = re.sub(
        r"^\| \*\*DV-PWA-PHYSICAL-MATRIX\*\* \|.*\n",
        "",
        _progress(),
        flags=re.MULTILINE,
    )
    weakened = _progress().replace(
        "W4 client-owned release and pilot gates",
        "informational only",
        1,
    )
    assert any(
        "deferred validation identities/order/gates changed" in error
        for error in _errors(removed)
    )
    assert any(
        "deferred validation identities/order/gates changed" in error
        for error in _errors(weakened)
    )


def test_pilot_acceptance_rejects_incomplete_deferred_validation() -> None:
    text = re.sub(
        r"^(\| 68 \| \*\*W4-03B — Cardvert pilot gate and acceptance suite\*\* "
        r"\| PKG-08 \| )[^|]+( \|)",
        r"\1DONE\2",
        _progress(),
        count=1,
        flags=re.MULTILINE,
    )
    errors = _errors(text)
    assert any(
        "W4-03B cannot be DONE while deferred validation remains incomplete" in error
        for error in errors
    )


def test_release_environment_rejects_incomplete_live_staging_validation() -> None:
    text = re.sub(
        r"^(\| 67 \| \*\*W4-03A — client-owned release environment\*\* "
        r"\| PKG-08 \| )[^|]+( \|)",
        r"\1DONE\2",
        _progress(),
        count=1,
        flags=re.MULTILINE,
    )
    errors = _errors(text)
    assert any(
        "W4-03A cannot be DONE while DV-STAGING-LIVE is incomplete" in error
        for error in errors
    )


def test_all_done_terminal_complete_state_is_valid() -> None:
    text = _progress()
    text = re.sub(
        r"^(\| \d+ \| \*\*PKG-\d{2} —.*?\| )"
        r"(?:\*\*NEXT\*\*|\*\*IN PROGRESS\*\*|\*\*REVIEW\*\*|\*\*BLOCKED\*\*|"
        r"QUEUED|BLOCKED|NEXT|IN PROGRESS|REVIEW)( \|)",
        r"\1DONE\2",
        text,
        flags=re.MULTILINE,
    )
    text = re.sub(
        r"^(\| \d+ \| \*\*(?!PKG-)[A-Z0-9-]+ —.*?\| PKG-\d{2} \| )"
        r"(?:TODO|BLOCKED — [^|]+)( \|)",
        r"\1DONE\2",
        text,
        flags=re.MULTILINE,
    )
    external_lines = []
    for line in text.splitlines():
        if line.startswith("| **EXT-"):
            line = line.replace("| MISSING |", "| PRESENT |", 1).replace(
                "| — |", "| terminal acceptance evidence |", 1
            )
        if line.startswith("| **DV-"):
            line = re.sub(r"\| NOT RUN — [^|]+\|", "| COMPLETE |", line, count=1)
        external_lines.append(line)
    text = "\n".join(external_lines) + "\n"
    text = _complete_all_remediation(text)
    text = _with_control_pointer(
        text,
        state="COMPLETE",
        package="PKG-09",
        checkpoint="W4-04B",
    )
    assert _errors(text) == []


def test_external_only_terminal_complete_state_is_rejected() -> None:
    text = _queue_all_remediation(
        _progress().replace(
            "| 10 | **PKG-10 — admitted Cardvert audit remediation** | **IN PROGRESS** |",
            "| 10 | **PKG-10 — admitted Cardvert audit remediation** | QUEUED |",
        )
    )
    text = _with_control_pointer(
        text,
        state="COMPLETE",
        package="PKG-09",
        checkpoint="W4-04B",
    )
    assert "| 9 | **PKG-09 — controlled pilot, training and handover** | **BLOCKED** |" in text
    assert any(
        "COMPLETE controller requires every package and owned item to be DONE"
        in error
        for error in _errors(text)
    )


def test_rejects_canonical_identity_or_dependency_erasure() -> None:
    renamed = _progress().replace("**FND-07 —", "**MOVED-RM7 —").replace(
        "#### FND-07 —", "#### MOVED-RM7 —"
    )
    erased = _progress().replace(
        "leaf: FND-02A; external: EXT-RM2-POLICY",
        "leaf: FND-02A",
        1,
    )
    assert any(
        "checklist 6 identity/package/prerequisites changed" in error
        for error in _errors(renamed)
    )
    assert any(
        "checklist 5 identity/package/prerequisites changed" in error
        for error in _errors(erased)
    )


def test_live_only_inputs_gate_pilot_not_synthetic_build_items() -> None:
    text = _progress()
    pilot_row = next(line for line in text.splitlines() if line.startswith("| 68 |"))
    for external_id in (
        "EXT-Q28-COMPANY",
        "EXT-COMMERCIAL-VALUES",
        "EXT-LEGAL-PRIVACY",
        "EXT-REPORT-METHOD",
        "EXT-DISBURSEMENT-PROVIDER",
        "EXT-PILOT-PERMITS",
    ):
        assert external_id in pilot_row
    pwa_release_row = next(
        line for line in text.splitlines() if line.startswith("| 64 |")
    )
    assert "EXT-STORE-ASSETS" not in pwa_release_row
    assert next(
        line
        for line in text.splitlines()
        if line.startswith("| 19 |") and "| PKG-03 |" in line
    ).endswith(
        "| leaf: MNY-11A |"
    )
    assert next(
        line
        for line in text.splitlines()
        if line.startswith("| 44 |") and "| PKG-05 |" in line
    ).endswith(
        "| none |"
    )


def test_valid_pause_requires_no_runnable_work_and_real_blocker() -> None:
    text = _paused_at_final_gate()
    assert _errors(text) == []

    runnable = text.replace(
        "| 10 | **MNY-08A — current fraud assessments** | PKG-02 | DONE |",
        "| 10 | **MNY-08A — current fraud assessments** | PKG-02 | TODO |",
    ).replace(
        "| 2 | **PKG-02 — money integrity and payout operations** | DONE |",
        "| 2 | **PKG-02 — money integrity and payout operations** | QUEUED |",
    )
    assert any("runnable TODO work exists" in error for error in _errors(runnable))

    unknown = text.replace(
        "PAUSED — EXT-LEGAL-PRIVACY", "PAUSED — EXT-DOES-NOT-EXIST", 1
    )
    assert any("external id is not registered" in error for error in _errors(unknown))

    stale = text.replace("PKG-08 / W4-03B", "PKG-08 / W4-03A", 1)
    assert any("paused controller external id does not block" in error for error in _errors(stale))


def test_ci_runs_for_master_pushes_and_every_pull_request() -> None:
    workflow = (ROOT / ".github" / "workflows" / "ci.yml").read_text()
    push_block = workflow.split("  push:\n", 1)[1].split("  pull_request:\n", 1)[0]
    pull_request_block = workflow.split("  pull_request:\n", 1)[1].split(
        "\nconcurrency:\n", 1
    )[0]

    assert push_block.strip() == "branches: [master]"
    assert pull_request_block.strip() == ""
    assert "github.event.pull_request.number || github.ref" in workflow
    assert "paths:" not in push_block + pull_request_block
    assert "cancel-in-progress: ${{ github.ref != 'refs/heads/master' }}" in workflow


# --- Control-plane hardening regressions (task-master correction, 16 Aug 2026) ---


def test_rejects_hidden_controller_pointer_decoy() -> None:
    decoy = (
        "<!--\n"
        "**Controller state:** `ACTIVE`\n"
        "**Control package:** `PKG-01`\n"
        "**Current checkpoint:** `PKG-01 / FND-02A`\n"
        "-->\n"
    )
    text = _pkg01_active().replace(
        "### Current control pointer", "### Current control pointer\n\n" + decoy
    )
    prefix, marker, suffix = text.rpartition("**Control package:** `PKG-01`")
    assert marker
    text = prefix + "**Control package:** `PKG-09`" + suffix
    errors = _errors(text)
    assert any("control package pointer does not match" in error for error in errors)


def test_rejects_fenced_decoy_package_queue() -> None:
    fence = (
        "```md\n"
        "## Executable package queue\n\n"
        "| # | Package | Status | Outcome | Package prerequisites |\n"
        "| ---: | --- | --- | --- | --- |\n"
        "```\n\n"
    )
    text = _pkg01_active().replace(
        "## Executable package queue", fence + "## Executable package queue", 1
    ).replace(
        "| 1 | **PKG-01 — foundations and empirical risk proof** | **IN PROGRESS** |",
        "| 1 | **PKG-01 — foundations and empirical risk proof** | DONE |",
    )
    errors = _errors(text)
    assert any("DONE package contains unfinished" in error for error in errors)


def test_rejects_unterminated_comment() -> None:
    text = _pkg01_active().replace(
        "### Current control pointer", "<!--\n### Current control pointer", 1
    )
    assert any("unterminated HTML comment" in error for error in _errors(text))


def test_rejects_unclosed_fence() -> None:
    text = _progress().replace(
        "## Executable package queue", "```\n## Executable package queue", 1
    )
    assert any("unclosed code fence" in error for error in _errors(text))


def test_rejects_sublevel_heading_decoy_table() -> None:
    decoy = (
        "### Executable package queue (decoy)\n\n"
        "| # | Package | Status | Outcome | Package prerequisites |\n"
        "| ---: | --- | --- | --- | --- |\n\n"
    )
    text = _progress().replace(
        "| # | Package | Status | Outcome | Package prerequisites |",
        decoy + "| # | Package | Status | Outcome | Package prerequisites |",
        1,
    )
    errors = _errors(text)
    assert any("must appear exactly once at any heading level" in error for error in errors)
    assert any("must appear exactly once in its" in error for error in errors)


def test_review_cannot_avoid_pause_with_blocked_checkpoint() -> None:
    text = _pkg01_active().replace(
        "| 1 | **PKG-01 — foundations and empirical risk proof** | **IN PROGRESS** |",
        "| 1 | **PKG-01 — foundations and empirical risk proof** | REVIEW |",
    ).replace(
        "**Current checkpoint:** `PKG-01 / FND-02A`",
        "**Current checkpoint:** `PKG-01 / FND-07`",
    )
    errors = _errors(text)
    assert any(
        "current checkpoint is not a dependency-satisfied runnable TODO" in error
        for error in errors
    )


def test_review_valid_only_when_all_items_done_or_runnable() -> None:
    # Direction 1: REVIEW with unfinished work and a runnable checkpoint is valid.
    reviewing = _pkg01_active().replace(
        "| 1 | **PKG-01 — foundations and empirical risk proof** | **IN PROGRESS** |",
        "| 1 | **PKG-01 — foundations and empirical risk proof** | REVIEW |",
    )
    assert _queue_errors(reviewing) == []
    # Direction 2: REVIEW with every owned item DONE (consolidated closure
    # review) is valid even though nothing is runnable.
    lines = []
    for line in reviewing.splitlines():
        if re.match(r"\| [1-9] \| \*\*(?!PKG-).*\| PKG-01 \|", line):
            line = re.sub(
                r"\| (?:TODO|BLOCKED — [^|]+) \|", "| DONE |", line, count=1
            )
        if line.startswith("| **EXT-RM2-POLICY** |"):
            line = line.replace("| MISSING |", "| PRESENT |", 1).replace(
                "| — |", "| owner-recorded evidence |", 1
            )
        lines.append(line)
    assert _queue_errors("\n".join(lines) + "\n") == []


def test_later_unlocked_work_stays_queued_behind_active_frontier() -> None:
    text = _pkg01_active().replace(
        "| 10 | **MNY-08A — current fraud assessments** | PKG-02 | TODO |",
        "| 10 | **MNY-08A — current fraud assessments** | PKG-02 | DONE |",
    )
    assert _queue_errors(text) == []


def test_rejects_nonqueued_package_after_active_frontier() -> None:
    text = _pkg01_active().replace(
        "| 7 | **PKG-07 — production driver PWA** | QUEUED |",
        "| 7 | **PKG-07 — production driver PWA** | DONE |",
    )
    errors = _errors(text)
    assert any(
        "package after the active frontier must be QUEUED or BLOCKED" in error
        for error in errors
    )


def test_later_package_can_prepare_while_package_8_is_external_only() -> None:
    text = _progress()
    assert _errors(text) == []
    row_69 = next(line for line in text.splitlines() if line.startswith("| 69 |"))
    assert "leaf: W4-01D, W4-02B" in row_69
    assert "external-live: EXT-RELEASE-ENV" in row_69


def test_basemap_gates_live_release_not_w4_02a_build() -> None:
    text = _progress()
    row_65 = next(line for line in text.splitlines() if line.startswith("| 65 | **W4-02A"))
    basemap = next(
        line for line in text.splitlines() if line.startswith("| **EXT-BASEMAP**")
    )
    assert "EXT-BASEMAP" not in row_65
    assert "provider-neutral/local W4-02A build and tests remain runnable" in basemap
    assert _errors(text) == []


def test_rejects_package_contract_ownership_drift() -> None:
    text = _progress().replace(
        "- **Owns:** checklist 1–9.",
        "- **Owns:** checklist 1–71.",
    )
    errors = _errors(text)
    assert any(
        "PKG-01 Owns declaration does not match the canonical checklist membership" in error
        for error in errors
    )


def test_report_method_gates_pilot_not_w4_02b_build() -> None:
    text = _progress()
    row_66 = next(line for line in text.splitlines() if line.startswith("| 66 | **W4-02B"))
    row_68 = next(line for line in text.splitlines() if line.startswith("| 68 | **W4-03B"))
    assert "EXT-REPORT-METHOD" not in row_66
    assert row_66.rstrip().endswith("| leaf: W4-02A |")
    assert "EXT-REPORT-METHOD" in row_68
    assert "leaf: W4-02B" in row_68
    assert "all-prior" not in row_68
    assert "EXT-RELEASE-ENV" in row_68
    assert "EXT-STAGING-APPROVAL" in row_68
    assert _errors(text) == []
    regressed = text.replace(
        "| leaf: W4-02A |", "| leaf: W4-02A; external: EXT-REPORT-METHOD |", 1
    )
    assert any(
        "checklist 66 identity/package/prerequisites changed" in error
        for error in _errors(regressed)
    )


def test_live_external_gate_allows_preparation_but_prevents_done() -> None:
    text = _progress()
    assert _errors(text) == []
    completed = re.sub(
        r"^(\| 69 \| \*\*W4-04A — role-based onboarding and training\*\* "
        r"\| PKG-09 \| )[^|]+( \|)",
        r"\1DONE\2",
        text,
        count=1,
        flags=re.MULTILINE,
    )
    assert any(
        "DONE item W4-04A has missing external prerequisites: EXT-RELEASE-ENV, "
        "EXT-STAGING-APPROVAL, EXT-OPERATIONS-OWNER" in error
        for error in _errors(completed)
    )


def test_package_9_preparation_gate_cannot_be_silently_made_build_blocking() -> None:
    text = re.sub(
        r"^(\| 71 \| .*?; )external-live:",
        r"\1external:",
        _progress(),
        count=1,
        flags=re.MULTILINE,
    )
    errors = _errors(text)
    assert any(
        "checklist 71 identity/package/prerequisites changed" in error for error in errors
    )


@pytest.mark.parametrize("external_id", ["EXT-STORE-ASSETS", "EXT-REPORT-METHOD"])
def test_rejects_stable_external_id_erasure(external_id: str) -> None:
    text = _progress()
    row = next(line for line in text.splitlines() if line.startswith(f"| **{external_id}**"))
    errors = _errors(text.replace(row + "\n", ""))
    assert any("external register identities/order changed" in error for error in errors)


def test_blocked_item_names_all_direct_missing_inputs() -> None:
    text = re.sub(
        r"^(\| 68 \| \*\*W4-03B — Cardvert pilot gate and acceptance suite\*\* "
        r"\| PKG-08 \| )[^|]+( \|)",
        r"\1BLOCKED — EXT-Q28-COMPANY\2",
        _progress(),
        count=1,
        flags=re.MULTILINE,
    )
    errors = _errors(text)
    assert any(
        "W4-03B must name exactly its missing direct external inputs" in error
        for error in errors
    )


def test_rejects_stale_control_package_pointer() -> None:
    text = re.sub(
        r"^\*\*Control package:\*\* `PKG-\d{2}`",
        "**Control package:** `PKG-09`",
        _pkg01_active(),
        count=1,
        flags=re.MULTILINE,
    )
    errors = _errors(text)
    assert any("control package pointer does not match" in error for error in errors)


def test_ci_explicitly_runs_progress_validation() -> None:
    workflow = (ROOT / ".github" / "workflows" / "ci.yml").read_text()
    assert "scripts/validate_progress.py" in workflow


def test_rejects_h1_shadow_section_with_divergent_statuses() -> None:
    shadow = (
        "# Executable package queue\n\n"
        "| # | Package | Status | Outcome | Package prerequisites |\n"
        "| ---: | --- | --- | --- | --- |\n"
        "| 1 | **PKG-01 — foundations and empirical risk proof** | DONE | x | none |\n\n"
    )
    text = _progress().replace(
        "## Executable package queue", shadow + "## Executable package queue", 1
    )
    errors = _errors(text)
    assert any("must appear exactly once at any heading level" in error for error in errors)


def test_rejects_duplicate_contradictory_owns_declaration() -> None:
    text = _progress().replace(
        "- **Owns:** checklist 1–9.",
        "- **Owns:** checklist 1–9.\n- **Owns:** checklist 1–71.",
        1,
    )
    errors = _errors(text)
    assert any(
        "PKG-01 must declare exactly one Owns: checklist" in error for error in errors
    )


def test_rejects_full_shadow_duplicate_document() -> None:
    text = _progress()
    errors = _errors(text + "\n\n" + text)
    assert any("must appear exactly once" in error for error in errors)


def test_ci_e2e_boot_is_fail_closed() -> None:
    workflow = (ROOT / ".github" / "workflows" / "ci.yml").read_text()
    assert "pg_isready" in workflow
    assert workflow.count("never became ready") >= 2


def test_live_contract_reference_matches_package_and_checklist_ids() -> None:
    contracts = _contracts().replace("### PKG-03 —", "### PKG-XX —", 1)
    errors = VALIDATOR.validate_text(_progress(), contracts)
    assert any("live package contracts do not match" in error for error in errors)

    contracts = _contracts().replace("#### W2-01C —", "#### W2-XXC —", 1)
    errors = VALIDATOR.validate_text(_progress(), contracts)
    assert any("live checklist specifications do not match" in error for error in errors)


def _archive() -> str:
    return (ROOT / "docs" / "archive" / "delivery-contracts-closed.md").read_text()


def test_split_contracts_hold_every_card_and_spec_once() -> None:
    assert VALIDATOR.validate_text(_progress(), _contracts(), _archive()) == []

    missing = re.sub(r"#### MNY-06A —.*?(?=^#### )", "", _archive(), count=1, flags=re.S | re.M)
    errors = VALIDATOR.validate_text(_progress(), _contracts(), missing)
    assert any("exactly once" in error for error in errors)

    spec = re.search(r"^#### MNY-06A —.*?(?=^#### )", _archive(), re.S | re.M)
    assert spec
    duplicated = _contracts().replace("## Coverage proof", spec.group(0) + "## Coverage proof", 1)
    errors = VALIDATOR.validate_text(_progress(), duplicated, _archive())
    assert any("exactly once" in error for error in errors)

    missing_card = re.sub(
        r"### PKG-04 —.*?(?=^### PKG-)", "", _archive(), count=1, flags=re.S | re.M
    )
    errors = VALIDATOR.validate_text(_progress(), _contracts(), missing_card)
    assert any("package contracts together" in error for error in errors)


def test_split_contracts_keep_progress_order_in_each_file() -> None:
    archive = _archive()
    first = re.search(r"^#### R14-A —.*?(?=^#### )", archive, re.S | re.M)
    second = re.search(r"^#### R14-B —.*?(?=^#### )", archive, re.S | re.M)
    assert first and second
    swapped = (
        archive[: first.start()]
        + second.group(0)
        + first.group(0)
        + archive[second.end() :]
    )
    errors = VALIDATOR.validate_text(_progress(), _contracts(), swapped)
    assert "archived checklist specifications are out of progress order" in errors


def test_open_items_must_stay_in_the_live_contracts() -> None:
    reopened = _progress().replace(
        "| 1 | **R14-A — production-PWA direction and protocol ADR** | PKG-01 | DONE |",
        "| 1 | **R14-A — production-PWA direction and protocol ADR** | PKG-01 | TODO |",
        1,
    )
    assert reopened != _progress()
    errors = VALIDATOR.validate_text(reopened, _contracts(), _archive())
    assert "archived checklist specifications must be DONE; still open: R14-A" in errors


def test_live_contract_reference_keeps_substantive_acceptance() -> None:
    contracts = re.sub(
        r"(#### W2-01C —[^\n]+\n.*?)- \*\*Acceptance:\*\* [^\n]+",
        r"\1- **Acceptance:** [Detailed criterion](delivery-contracts.md)",
        _contracts(),
        count=1,
        flags=re.DOTALL,
    )
    errors = VALIDATOR.validate_text(_progress(), contracts)
    assert any("live checklist specification W2-01C lacks Acceptance" in error for error in errors)
