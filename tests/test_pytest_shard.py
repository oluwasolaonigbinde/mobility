from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

import pytest

from scripts import pytest_shard

SHA = "a" * 40


def _targets(*args) -> list[list[str]]:
    return [list(shard) for shard in pytest_shard.assign_targets(*args)]


def test_recorded_durations_balance_expensive_files_and_unknown_fallback():
    nodeids = [f"tests/test_{name}.py::test_{i}" for name in "abcd" for i in range(2)]
    timings = {
        f"tests/test_{name}.py": {"seconds": seconds, "test_count": 2}
        for name, seconds in zip("abc", (100, 90, 10), strict=True)
    }
    expected = [["tests/test_a.py", "tests/test_c.py"], ["tests/test_b.py", "tests/test_d.py"]]
    assert _targets(nodeids, 2, timings) == expected
    assert _targets(nodeids[::-1], 2, timings) == expected


def test_a_recorded_slow_file_is_split_by_function_and_loses_no_test():
    slow = "tests/test_slow.py"
    nodeids = [
        f"{slow}::test_a[one::x]",
        f"{slow}::test_a[two]",
        f"{slow}::test_b",
        f"{slow}::test_new",
        "tests/test_quick.py::test_one",
        "tests/test_quick.py::test_two",
    ]
    timings = {
        slow: {
            "seconds": 190,
            "test_count": 3,
            "functions": {f"{slow}::test_a": 100, f"{slow}::test_b": 90},
        },
        "tests/test_quick.py": {"seconds": 2, "test_count": 2},
    }
    shards = pytest_shard.assign_targets(nodeids, 2, timings)
    # A parametrized function stays whole; a quick file stays whole; an unrecorded test runs.
    assert sorted(target for shard in shards for target in shard) == [
        "tests/test_quick.py",
        f"{slow}::test_a",
        f"{slow}::test_b",
        f"{slow}::test_new",
    ]
    assert sorted(n for shard in shards for group in shard.values() for n in group) == sorted(
        nodeids
    )
    assert not any({f"{slow}::test_a", f"{slow}::test_b"} <= set(shard) for shard in shards)


def test_zero_duration_history_and_median_never_leave_empty_shards():
    nodeids = [f"tests/test_{name}.py::test_one" for name in "abcd"]
    timings = {f"tests/test_{name}.py": {"seconds": 0, "test_count": 1} for name in "abc"}
    assert _targets(nodeids, 3, timings) == [
        ["tests/test_a.py", "tests/test_d.py"],
        ["tests/test_b.py"],
        ["tests/test_c.py"],
    ]


@pytest.mark.parametrize("seconds", [-1, float("inf"), float("nan"), "1", True])
def test_load_timings_rejects_invalid_seconds(tmp_path, seconds):
    path = tmp_path / "times.json"
    path.write_text(
        json.dumps(
            {
                "version": 1,
                "files": {
                    "tests/test_a.py": {"seconds": seconds, "test_count": 1},
                },
            }
        )
    )
    with pytest.raises(pytest_shard.ShardError, match="timing snapshot"):
        pytest_shard.load_timings(path)


@pytest.mark.parametrize(
    "files",
    [
        [],
        {"wrong.py": {"seconds": 1, "test_count": 1}},
        {"tests/test_a.py": {"seconds": 1, "test_count": 0}},
        {"tests/test_a.py": {"seconds": 1, "test_count": True}},
        {"tests/a.py": {"seconds": 1, "test_count": 1, "functions": {"tests/b.py::t": 1}}},
        {"tests/a.py": {"seconds": 1, "test_count": 1, "functions": {"tests/a.py::t": -1}}},
    ],
)
def test_load_timings_rejects_invalid_file_inventory(tmp_path, files):
    path = tmp_path / "times.json"
    path.write_text(json.dumps({"version": 1, "files": files}))
    with pytest.raises(pytest_shard.ShardError, match="timing snapshot"):
        pytest_shard.load_timings(path)


def test_plan_uses_timing_snapshot_without_changing_inventory_authority(tmp_path, monkeypatch):
    inventory = [f"tests/test_{name}.py::test_one" for name in "abc"]
    monkeypatch.setattr(pytest_shard, "collect_nodeids", lambda root: inventory)
    timings = tmp_path / "timings.json"
    timings.write_text(
        json.dumps(
            {
                "version": 1,
                "files": {
                    "tests/test_c.py": {"seconds": 100, "test_count": 1},
                },
            }
        )
    )
    args = argparse.Namespace(
        candidate_sha=SHA,
        shard_count=2,
        shard_index=[0, 1],
        repo_root=str(tmp_path),
        timings=str(timings),
        output_dir=str(tmp_path),
    )
    pytest_shard.plan(args)
    assert (tmp_path / "shard-1/targets.txt").read_text() == "tests/test_b.py\n"
    manifest = json.loads((tmp_path / "shard-0/manifest.json").read_text())
    assert manifest["assigned_files"] == ["tests/test_a.py", "tests/test_c.py"]
    assert manifest["assigned_nodeids"] == [inventory[0], inventory[2]]
    assert manifest["inventory_nodeids"] == inventory
    assert manifest["inventory_sha256"] == pytest_shard._digest_lines(inventory)
    assert manifest["candidate_sha"] == SHA


def test_import_timings_uses_verified_manifest_identities_and_hashes(tmp_path):
    inventory = ["tests/test_a.py::TestGroup::test_one[x.y]", "tests/test_b.py::test_two"]
    for index in range(2):
        manifest_path = _write_shard(
            tmp_path,
            index=index,
            inventory=inventory,
            assigned=inventory[index : index + 1],
        )
        report = manifest_path.parent / "execution.xml"
        tree = ET.parse(report)
        tree.getroot().find("testsuite/testcase").set("time", str(10 + 90 * index))
        tree.write(report)
        manifest = json.loads(manifest_path.read_text())
        manifest["execution_sha256"] = hashlib.sha256(report.read_bytes()).hexdigest()
        manifest_path.write_text(json.dumps(manifest))
    args = argparse.Namespace(
        candidate_sha=SHA,
        shard_count=2,
        artifacts_dir=str(tmp_path),
        source_run="https://github.com/example/repo/actions/runs/1",
        output=str(tmp_path / "times.json"),
    )
    pytest_shard.import_timings(args)
    assert pytest_shard.load_timings(Path(args.output)) == {
        "tests/test_a.py": {"seconds": 10.0, "test_count": 1},
        "tests/test_b.py": {
            "seconds": 100.0,
            "test_count": 1,
            "functions": {"tests/test_b.py::test_two": 100.0},
        },
    }
    # A report mutation cannot become a new scheduling hint without provenance.
    report.write_text(report.read_text().replace('time="100"', 'time="101"'))
    with pytest.raises(pytest_shard.ShardError, match="execution report hash"):
        pytest_shard.import_timings(args)


def test_import_timings_removes_the_difference_between_fast_and_slow_runners(tmp_path):
    recorded = {
        "tests/test_a.py": {"seconds": 50, "test_count": 1},
        "tests/test_b.py": {
            "seconds": 100,
            "test_count": 1,
            "functions": {"tests/test_b.py::test_two": 100},
        },
    }
    assert pytest_shard._machine_speed({"tests/test_a.py::test_one": 100.0}, recorded) == 2
    slow = {"tests/test_b.py::test_two": 150.0, "tests/test_new.py::test_new": 900.0}
    assert pytest_shard._machine_speed(slow, recorded) == 1.5
    assert pytest_shard._machine_speed({"tests/test_new.py::test_new": 9.0}, recorded) == 1


def test_parse_collected_nodeids_ignores_summary_and_warning_output() -> None:
    output = """
tests/test_beta.py::test_two
warning: plugin emitted a message
tests/test_alpha.py::test_one[param]

2 tests collected in 0.10s
"""

    assert pytest_shard.parse_collected_nodeids(output) == [
        "tests/test_alpha.py::test_one[param]",
        "tests/test_beta.py::test_two",
    ]


@pytest.mark.parametrize(
    "output, message",
    [
        ("no tests collected", "no test node IDs"),
        ("tests/test_a.py::test_one\ntests/test_a.py::test_one\n", "duplicate"),
    ],
)
def test_parse_collected_nodeids_fails_closed(output: str, message: str) -> None:
    with pytest.raises(pytest_shard.ShardError, match=message):
        pytest_shard.parse_collected_nodeids(output)


def test_collect_nodeids_propagates_collection_failure(monkeypatch, tmp_path: Path) -> None:
    result = argparse.Namespace(returncode=3, stdout="", stderr="collection exploded")
    monkeypatch.setattr(pytest_shard.subprocess, "run", lambda *args, **kwargs: result)

    with pytest.raises(pytest_shard.ShardError, match="collection exploded"):
        pytest_shard.collect_nodeids(tmp_path)


def test_assign_targets_is_deterministic_balanced_and_preserves_quoted_paths() -> None:
    nodeids = [
        "tests/test large.py::test_one",
        "tests/test large.py::test_two",
        "tests/test_small.py::test_one",
        "tests/test_other.py::test_one",
    ]

    first = _targets(nodeids, 2)
    second = _targets(list(reversed(nodeids)), 2)

    assert first == second
    assert sorted(path for shard in first for path in shard) == [
        "tests/test large.py",
        "tests/test_other.py",
        "tests/test_small.py",
    ]


@pytest.mark.parametrize("shard_count", [0, 3])
def test_assign_targets_rejects_invalid_or_empty_shards(shard_count: int) -> None:
    with pytest.raises(pytest_shard.ShardError):
        _targets(["tests/test_one.py::test_one"], shard_count)


def test_plan_rejects_an_invalid_shard_index(tmp_path: Path) -> None:
    args = argparse.Namespace(
        candidate_sha=SHA,
        shard_count=2,
        shard_index=[0, 2],
        repo_root=str(tmp_path),
        output_dir=str(tmp_path),
    )

    with pytest.raises(pytest_shard.ShardError, match="shard index"):
        pytest_shard.plan(args)


def _write_shard(
    root: Path,
    *,
    index: int,
    inventory: list[str],
    assigned: list[str],
) -> Path:
    directory = root / f"r17-backend-runner-0/shard-{index}"
    directory.mkdir(parents=True)
    coverage_path = directory / f".coverage.{index}"
    data = pytest_shard.coverage.CoverageData(basename=str(coverage_path))
    data.add_arcs({f"/repo/tests/test_{index}.py": {(1, 2), (2, -1)}})
    data.write()
    runtime = {
        "implementation": "CPython",
        "major_minor": "3.12",
        "python_version": "3.12.1",
        "coverage_version": "7.16.0",
    }
    execution = ET.Element("testsuites")
    suite = ET.SubElement(
        execution,
        "testsuite",
        name="pytest",
        tests=str(len(assigned)),
        failures="0",
        errors="0",
        skipped="0",
    )
    for nodeid in assigned:
        classname, name = pytest_shard._execution_identity(nodeid)
        ET.SubElement(suite, "testcase", classname=classname, name=name)
    report = directory / "execution.xml"
    ET.ElementTree(execution).write(report)
    manifest = {
        "execution_sha256": hashlib.sha256(report.read_bytes()).hexdigest(),
        "version": 1,
        "candidate_sha": SHA,
        "shard_index": index,
        "shard_count": 2,
        "runtime": runtime,
        "inventory_nodeids": inventory,
        "inventory_sha256": pytest_shard._digest_lines(inventory),
        "assigned_files": sorted({nodeid.split("::", 1)[0] for nodeid in assigned}),
        "assigned_nodeids": assigned,
        "coverage_file": coverage_path.name,
        "coverage_sha256": hashlib.sha256(coverage_path.read_bytes()).hexdigest(),
        "elapsed_seconds": 10 + index,
    }
    manifest_path = directory / "manifest.json"
    manifest_path.write_text(json.dumps(manifest))
    return manifest_path


def test_verify_proves_exact_exhaustive_disjoint_shards(tmp_path: Path) -> None:
    inventory = ["tests/test_a.py::test_one", "tests/test_b.py::test_two"]
    _write_shard(tmp_path, index=0, inventory=inventory, assigned=inventory[:1])
    _write_shard(tmp_path, index=1, inventory=inventory, assigned=inventory[1:])
    receipt = tmp_path / "receipt.json"

    pytest_shard.verify(
        argparse.Namespace(
            candidate_sha=SHA,
            shard_count=2,
            artifacts_dir=str(tmp_path),
            receipt_output=str(receipt),
        )
    )

    value = json.loads(receipt.read_text())
    assert value["candidate_sha"] == SHA
    assert value["inventory_nodeid_count"] == 2
    assert [shard["index"] for shard in value["shards"]] == [0, 1]
    assert [shard["elapsed_seconds"] for shard in value["shards"]] == [10, 11]


def test_verify_rejects_overlap_and_raw_coverage_tampering(tmp_path: Path) -> None:
    inventory = ["tests/test_a.py::test_one", "tests/test_b.py::test_two"]
    _write_shard(tmp_path, index=0, inventory=inventory, assigned=inventory[:1])
    second = _write_shard(tmp_path, index=1, inventory=inventory, assigned=inventory[:1])
    args = argparse.Namespace(
        candidate_sha=SHA,
        shard_count=2,
        artifacts_dir=str(tmp_path),
        receipt_output=str(tmp_path / "receipt.json"),
    )

    with pytest.raises(pytest_shard.ShardError, match="overlaps"):
        pytest_shard.verify(args)

    manifest = json.loads(second.read_text())
    manifest["assigned_files"] = ["tests/test_b.py"]
    manifest["assigned_nodeids"] = inventory[1:]
    second.write_text(json.dumps(manifest))
    (second.parent / ".coverage.1").write_bytes(b"tampered")
    with pytest.raises(pytest_shard.ShardError, match="raw coverage hash differs"):
        pytest_shard.verify(args)


def test_verify_rejects_missing_shard(tmp_path: Path) -> None:
    inventory = ["tests/test_a.py::test_one"]
    _write_shard(tmp_path, index=0, inventory=inventory, assigned=inventory)

    with pytest.raises(pytest_shard.ShardError, match="expected 2"):
        pytest_shard.verify(
            argparse.Namespace(
                candidate_sha=SHA,
                shard_count=2,
                artifacts_dir=str(tmp_path),
                receipt_output=str(tmp_path / "receipt.json"),
            )
        )


def test_verify_rejects_correctly_hashed_malformed_coverage(tmp_path: Path) -> None:
    inventory = ["tests/test_a.py::test_one", "tests/test_b.py::test_two"]
    _write_shard(tmp_path, index=0, inventory=inventory, assigned=inventory[:1])
    second = _write_shard(tmp_path, index=1, inventory=inventory, assigned=inventory[1:])
    raw = second.parent / ".coverage.1"
    raw.write_bytes(b"not a coverage database")
    manifest = json.loads(second.read_text())
    manifest["coverage_sha256"] = hashlib.sha256(raw.read_bytes()).hexdigest()
    second.write_text(json.dumps(manifest))

    with pytest.raises(pytest_shard.ShardError, match="unreadable coverage"):
        pytest_shard.verify(
            argparse.Namespace(
                candidate_sha=SHA,
                shard_count=2,
                artifacts_dir=str(tmp_path),
                receipt_output=str(tmp_path / "receipt.json"),
            )
        )


@pytest.mark.parametrize(
    "body",
    [
        "def test_one(): pass\ndef test_two(): pass",
        "def test_one(): pass\ndef test_two(): assert False",
        "import pytest\ndef test_one(): pass\n@pytest.mark.skip(reason='probe')\n"
        "def test_two(): pass",
        "import pytest\ndef test_one(): pass\n@pytest.mark.xfail(reason='probe')\n"
        "def test_two(): assert False",
        "import pytest\n@pytest.fixture\ndef broken(): raise RuntimeError('setup')\n"
        "def test_one(): pass\ndef test_two(broken): pass",
        "import pytest\n@pytest.fixture\ndef broken():\n yield\n raise RuntimeError('teardown')\n"
        "def test_one(): pass\ndef test_two(broken): pass",
    ],
)
def test_finalize_rejects_incomplete_or_unsuccessful_real_execution(tmp_path, body):
    suite = tmp_path / "tests"
    suite.mkdir()
    (suite / "test_probe.py").write_text(body)
    report = tmp_path / "execution.xml"
    subprocess.run(
        [
            sys.executable,
            "-m",
            "pytest",
            "-q",
            "--junitxml",
            str(report),
            *(
                ["-k", "test_one"]
                if body.startswith("def test_one(): pass\ndef") and "assert False" not in body
                else []
            ),
            "tests",
        ],
        cwd=tmp_path,
        capture_output=True,
        check=False,
    )
    manifest = tmp_path / "manifest.json"
    manifest.write_text(
        json.dumps(
            {
                "version": 1,
                "assigned_nodeids": [
                    "tests/test_probe.py::test_one",
                    "tests/test_probe.py::test_two",
                ],
            }
        )
    )
    raw = tmp_path / ".coverage.0"
    raw.write_bytes(b"coverage")
    with pytest.raises(pytest_shard.ShardError, match="execution"):
        pytest_shard.finalize(
            argparse.Namespace(
                manifest=str(manifest),
                coverage_file=str(raw),
                elapsed_seconds=1,
                execution_report=str(report),
            )
        )


def test_real_junit_preserves_class_and_parameter_identity(tmp_path):
    suite = tmp_path / "tests"
    suite.mkdir()
    (suite / "test_probe.py").write_text(
        "import pytest\ndef test_plain(): pass\nclass TestGroup:\n"
        " @pytest.mark.parametrize('value', [1], ids=['a.b::c[quoted]'])\n"
        " def test_parameter(self, value): assert value == 1\n"
    )
    report = tmp_path / "execution.xml"
    result = subprocess.run(
        [sys.executable, "-m", "pytest", "-q", "--junitxml", str(report), "tests"],
        cwd=tmp_path,
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert (
        pytest_shard.verify_execution(
            report,
            [
                "tests/test_probe.py::test_plain",
                "tests/test_probe.py::TestGroup::test_parameter[a.b::c[quoted]]",
            ],
        )
        == 2
    )


@pytest.mark.parametrize(
    "change", ["missing", "duplicate", "unexpected", "skipped", "error", "malformed"]
)
def test_aggregate_rejects_rehashed_invalid_execution(tmp_path, change):
    inventory = ["tests/test_a.py::test_one", "tests/test_b.py::test_two"]
    _write_shard(tmp_path, index=0, inventory=inventory, assigned=inventory[:1])
    manifest_path = _write_shard(tmp_path, index=1, inventory=inventory, assigned=inventory[1:])
    report = manifest_path.parent / "execution.xml"
    tree = ET.parse(report)
    suite = tree.getroot().find("testsuite")
    case = suite.find("testcase")
    if change == "missing":
        suite.remove(case)
        suite.set("tests", "0")
    elif change == "duplicate":
        suite.append(ET.fromstring(ET.tostring(case)))
        suite.set("tests", "2")
    elif change == "unexpected":
        case.set("name", "test_wrong")
    elif change in ("skipped", "error"):
        ET.SubElement(case, change)
    tree.write(report)
    if change == "malformed":
        report.write_text("broken XML")
    manifest = json.loads(manifest_path.read_text())
    manifest["execution_sha256"] = hashlib.sha256(report.read_bytes()).hexdigest()
    manifest_path.write_text(json.dumps(manifest))
    with pytest.raises(pytest_shard.ShardError, match="execution"):
        pytest_shard.verify(
            argparse.Namespace(
                candidate_sha=SHA,
                shard_count=2,
                artifacts_dir=str(tmp_path),
                receipt_output=str(tmp_path / "receipt.json"),
            )
        )


def test_execution_rejects_real_collection_error(tmp_path):
    (tmp_path / "test_broken.py").write_text("raise RuntimeError('collection probe')")
    report = tmp_path / "execution.xml"
    result = subprocess.run(
        [sys.executable, "-m", "pytest", "--junitxml", str(report)],
        cwd=tmp_path,
        capture_output=True,
    )
    assert result.returncode != 0
    with pytest.raises(pytest_shard.ShardError, match="execution"):
        pytest_shard.verify_execution(report, ["test_broken.py::test_one"])
