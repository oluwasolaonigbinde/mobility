#!/usr/bin/env python3
"""Plan and verify deterministic pytest coverage shards.

A shard runs whole test files. A file recorded as slower than SPLIT_SECONDS is split
by test function instead, so one slow file cannot set the length of the whole run.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import platform
import re
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
from collections import defaultdict
from pathlib import Path
from statistics import median

import coverage

FULL_SHA = re.compile(r"[0-9a-f]{40}")
MANIFEST_VERSION = 1
SPLIT_SECONDS = 60.0


class ShardError(RuntimeError):
    pass


def _digest_lines(values: list[str]) -> str:
    return hashlib.sha256(("\n".join(values) + "\n").encode()).hexdigest()


def parse_collected_nodeids(output: str) -> list[str]:
    nodeids = sorted(
        line.strip()
        for line in output.splitlines()
        if line.strip().startswith("tests/") and "::" in line
    )
    if not nodeids:
        raise ShardError("pytest collection produced no test node IDs")
    if len(nodeids) != len(set(nodeids)):
        raise ShardError("pytest collection produced duplicate test node IDs")
    for nodeid in nodeids:
        test_file = nodeid.split("::", 1)[0]
        if not test_file.endswith(".py") or "\n" in test_file or "\r" in test_file:
            raise ShardError(f"invalid collected test file: {test_file!r}")
    return nodeids


def collect_nodeids(repo_root: Path) -> list[str]:
    result = subprocess.run(
        [
            sys.executable,
            "-m",
            "pytest",
            "--collect-only",
            "-q",
            "-p",
            "no:cacheprovider",
        ],
        cwd=repo_root,
        text=True,
        capture_output=True,
        check=False,
    )
    if result.returncode != 0:
        detail = (result.stdout + result.stderr).strip()
        raise ShardError(f"pytest collection failed ({result.returncode}): {detail}")
    return parse_collected_nodeids(result.stdout)


def _function_id(nodeid: str) -> str:
    return nodeid.partition("[")[0]


def _is_duration(value: object) -> bool:
    if not isinstance(value, float | int) or isinstance(value, bool):
        return False
    return math.isfinite(value) and value >= 0


def load_timings(path: Path) -> dict[str, dict]:
    try:
        value = json.loads(path.read_text())
        if value["version"] != 1 or not isinstance(value["files"], dict):
            raise ValueError("unsupported timings")
        for name, timing in value["files"].items():
            seconds, count = timing["seconds"], timing["test_count"]
            functions = timing.get("functions", {})
            if (
                not name.startswith("tests/")
                or not name.endswith(".py")
                or not _is_duration(seconds)
                or type(count) is not int
                or count <= 0
                or not isinstance(functions, dict)
                or not all(function.startswith(f"{name}::") for function in functions)
                or not all(_is_duration(value) for value in functions.values())
            ):
                raise ValueError("invalid file timing")
        return value["files"]
    except (OSError, ValueError, KeyError, TypeError) as error:
        raise ShardError("timing snapshot is missing or invalid") from error


def assign_targets(
    nodeids: list[str],
    shard_count: int,
    timings: dict[str, dict] | None = None,
) -> list[dict[str, list[str]]]:
    """Give each shard its pytest arguments, mapped to the node IDs each one runs."""
    if shard_count <= 0:
        raise ShardError("shard count must be positive")
    timings = timings or {}
    per_test = median(t["seconds"] / t["test_count"] for t in timings.values()) if timings else 1
    targets: dict[str, list[str]] = {}
    for nodeid in sorted(nodeids):
        test_file = nodeid.split("::", 1)[0]
        split = timings.get(test_file, {}).get("functions")
        targets.setdefault(_function_id(nodeid) if split else test_file, []).append(nodeid)
    if shard_count > len(targets):
        raise ShardError("shard count exceeds collected test-file count")

    def cost(target: str) -> float:
        test_file = target.split("::", 1)[0]
        timing = timings.get(test_file)
        if timing is None or (target != test_file and target not in timing["functions"]):
            return len(targets[target]) * per_test
        return timing["seconds"] if target == test_file else timing["functions"][target]

    costs = {target: cost(target) for target in targets}
    assignments: list[dict[str, list[str]]] = [{} for _ in range(shard_count)]
    weights = [0.0] * shard_count
    for target in sorted(targets, key=lambda name: (-costs[name], name)):
        shard_index = min(
            range(shard_count),
            key=lambda index: (weights[index], len(assignments[index]), index),
        )
        assignments[shard_index][target] = targets[target]
        weights[shard_index] += costs[target]
    return [dict(sorted(assignment.items())) for assignment in assignments]


def _runtime() -> dict[str, str]:
    return {
        "implementation": platform.python_implementation(),
        "major_minor": f"{sys.version_info.major}.{sys.version_info.minor}",
        "python_version": platform.python_version(),
        "coverage_version": coverage.__version__,
    }


def _validate_sha(value: str) -> str:
    if not FULL_SHA.fullmatch(value):
        raise ShardError("candidate SHA must be 40 lowercase hexadecimal characters")
    return value


def plan(args: argparse.Namespace) -> None:
    candidate_sha = _validate_sha(args.candidate_sha)
    if args.shard_count <= 0 or not all(
        0 <= index < args.shard_count for index in args.shard_index
    ):
        raise ShardError("shard index must be within the configured shard count")
    repo_root = Path(args.repo_root).resolve()
    nodeids = collect_nodeids(repo_root)
    timing_path = getattr(args, "timings", None)
    timings = load_timings(Path(timing_path)) if timing_path else None
    assignments = assign_targets(nodeids, args.shard_count, timings)
    for shard_index in args.shard_index:
        assignment = assignments[shard_index]
        if not assignment:
            raise ShardError(f"shard {shard_index} has no assigned tests")
        assigned_nodeids = sorted(nodeid for group in assignment.values() for nodeid in group)
        output = Path(args.output_dir) / f"shard-{shard_index}"
        output.mkdir(parents=True, exist_ok=True)
        (output / "targets.txt").write_text("\n".join(assignment) + "\n")
        manifest = {
            "version": MANIFEST_VERSION,
            "candidate_sha": candidate_sha,
            "shard_index": shard_index,
            "shard_count": args.shard_count,
            "runtime": _runtime(),
            "inventory_sha256": _digest_lines(nodeids),
            "inventory_nodeids": nodeids,
            "assigned_files": sorted({nodeid.split("::", 1)[0] for nodeid in assigned_nodeids}),
            "assigned_nodeids": assigned_nodeids,
        }
        (output / "manifest.json").write_text(
            json.dumps(manifest, indent=2, sort_keys=True) + "\n"
        )


def _load_manifest(path: Path) -> dict[str, object]:
    try:
        value = json.loads(path.read_text())
    except (OSError, json.JSONDecodeError) as error:
        raise ShardError(f"invalid shard manifest {path}") from error
    if not isinstance(value, dict) or value.get("version") != MANIFEST_VERSION:
        raise ShardError(f"unsupported shard manifest {path}")
    return value


def _execution_identity(nodeid: str) -> tuple[str, str]:
    # Match pytest JUnit's mangle_test_address, keeping parameter punctuation literal.
    address, bracket, parameters = nodeid.partition("[")
    parts = address.split("::")
    parts[0] = parts[0].removesuffix(".py").replace("/", ".")
    parts[-1] += bracket + parameters
    return ".".join(parts[:-1]), parts[-1]


def verify_execution(path: Path, assigned_nodeids: list[str]) -> int:
    expected = [_execution_identity(nodeid) for nodeid in assigned_nodeids]
    if not expected or len(expected) != len(set(expected)):
        raise ShardError("execution inventory is empty or has ambiguous JUnit identities")
    try:
        root = ET.parse(path).getroot()
    except (OSError, ET.ParseError) as error:
        raise ShardError("execution report is missing or malformed") from error
    if root.tag != "testsuites" or not root.findall("testsuite"):
        raise ShardError("execution report lacks pytest suite context")
    if any(list(root.iter(tag)) for tag in ("failure", "error", "skipped")):
        raise ShardError("execution report contains unsuccessful tests or collection errors")
    cases = root.findall("testsuite/testcase")
    actual = [(case.get("classname"), case.get("name")) for case in cases]
    if len(actual) != len(set(actual)) or set(actual) != set(expected):
        raise ShardError("execution testcase inventory differs from assigned node IDs")
    for suite in root.findall("testsuite"):
        try:
            if (
                suite.get("name") != "pytest"
                or int(suite.attrib["tests"]) != len(suite.findall("testcase"))
                or any(int(suite.attrib[key]) != 0 for key in ("failures", "errors", "skipped"))
            ):
                raise ValueError("inconsistent suite")
        except (KeyError, ValueError) as error:
            raise ShardError("execution report has inconsistent pytest suite counts") from error
    return len(actual)


def finalize(args: argparse.Namespace) -> None:
    manifest_path = Path(args.manifest).resolve()
    coverage_path = Path(args.coverage_file).resolve()
    manifest = _load_manifest(manifest_path)
    if not coverage_path.is_file() or coverage_path.stat().st_size == 0:
        raise ShardError("raw coverage file is missing or empty")
    if args.elapsed_seconds < 0:
        raise ShardError("elapsed seconds must be non-negative")
    execution_path = Path(args.execution_report).resolve()
    verify_execution(
        execution_path, _string_list(manifest.get("assigned_nodeids"), "assigned_nodeids")
    )
    if execution_path.parent != manifest_path.parent or execution_path.name != "execution.xml":
        raise ShardError("execution report must be execution.xml beside the manifest")
    manifest["execution_sha256"] = hashlib.sha256(execution_path.read_bytes()).hexdigest()
    manifest["coverage_file"] = coverage_path.name
    manifest["coverage_sha256"] = hashlib.sha256(coverage_path.read_bytes()).hexdigest()
    manifest["elapsed_seconds"] = args.elapsed_seconds
    manifest_path.write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\n")


def _string_list(value: object, label: str) -> list[str]:
    if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
        raise ShardError(f"{label} must be a string list")
    return value


def _shard_directories(artifacts_dir: Path) -> list[Path]:
    return sorted(path.parent for path in artifacts_dir.rglob("manifest.json"))


def verify(args: argparse.Namespace) -> None:
    candidate_sha = _validate_sha(args.candidate_sha)
    if args.shard_count <= 0:
        raise ShardError("shard count must be positive")
    artifacts_dir = Path(args.artifacts_dir).resolve()
    directories = _shard_directories(artifacts_dir)
    if len(directories) != args.shard_count:
        raise ShardError(
            f"expected {args.shard_count} shard artifact directories, found {len(directories)}"
        )

    manifests: dict[int, tuple[Path, dict[str, object]]] = {}
    for directory in directories:
        manifest_path = directory / "manifest.json"
        manifest = _load_manifest(manifest_path)
        index = manifest.get("shard_index")
        if type(index) is not int or index in manifests:
            raise ShardError("shard IDs must be unique integers")
        manifests[index] = (manifest_path, manifest)
    expected_ids = set(range(args.shard_count))
    if set(manifests) != expected_ids:
        raise ShardError(f"shard IDs differ from expected {sorted(expected_ids)}")

    first = manifests[0][1]
    inventory = _string_list(first.get("inventory_nodeids"), "inventory_nodeids")
    inventory_digest = first.get("inventory_sha256")
    if inventory != sorted(inventory) or len(inventory) != len(set(inventory)):
        raise ShardError("full test inventory must be sorted and unique")
    if inventory_digest != _digest_lines(inventory):
        raise ShardError("full test inventory digest differs")

    assigned_nodeids: set[str] = set()
    assigned_files: set[str] = set()
    receipt_shards: list[dict[str, object]] = []
    for index in range(args.shard_count):
        manifest_path, manifest = manifests[index]
        if manifest.get("candidate_sha") != candidate_sha:
            raise ShardError(f"shard {index} candidate SHA differs")
        if manifest.get("shard_count") != args.shard_count:
            raise ShardError(f"shard {index} count differs")
        if manifest.get("runtime") != first.get("runtime"):
            raise ShardError(f"shard {index} runtime differs")
        if manifest.get("inventory_sha256") != inventory_digest:
            raise ShardError(f"shard {index} inventory digest differs")
        if _string_list(manifest.get("inventory_nodeids"), "inventory_nodeids") != inventory:
            raise ShardError(f"shard {index} inventory differs")
        nodeids = _string_list(manifest.get("assigned_nodeids"), "assigned_nodeids")
        files = _string_list(manifest.get("assigned_files"), "assigned_files")
        if not nodeids or not files:
            raise ShardError(f"shard {index} assignment is empty")
        if nodeids != sorted(nodeids) or len(nodeids) != len(set(nodeids)):
            raise ShardError(f"shard {index} node IDs must be sorted and unique")
        if files != sorted(files) or len(files) != len(set(files)):
            raise ShardError(f"shard {index} files must be sorted and unique")
        if assigned_nodeids.intersection(nodeids):
            raise ShardError(f"shard {index} overlaps an earlier assignment")
        if {nodeid.split("::", 1)[0] for nodeid in nodeids} != set(files):
            raise ShardError(f"shard {index} node IDs do not match its files")
        assigned_nodeids.update(nodeids)
        assigned_files.update(files)

        coverage_name = manifest.get("coverage_file")
        coverage_sha256 = manifest.get("coverage_sha256")
        elapsed_seconds = manifest.get("elapsed_seconds")
        if coverage_name != f".coverage.{index}":
            raise ShardError(f"shard {index} coverage filename is invalid")
        if type(elapsed_seconds) is not int or elapsed_seconds < 0:
            raise ShardError(f"shard {index} elapsed seconds are invalid")
        coverage_path = manifest_path.parent / coverage_name
        if not coverage_path.is_file():
            raise ShardError(f"shard {index} raw coverage file is missing")
        actual_hash = hashlib.sha256(coverage_path.read_bytes()).hexdigest()
        if coverage_sha256 != actual_hash:
            raise ShardError(f"shard {index} raw coverage hash differs")
        data = coverage.CoverageData(basename=str(coverage_path))
        try:
            data.read()
            if not data.measured_files() or not data.has_arcs():
                raise ShardError(f"shard {index} coverage is empty or lacks branch data")
        except coverage.exceptions.CoverageException as error:
            raise ShardError(f"shard {index} unreadable coverage data") from error
        execution_path = manifest_path.parent / "execution.xml"
        if not execution_path.is_file():
            raise ShardError(f"shard {index} execution report is missing")
        execution_hash = hashlib.sha256(execution_path.read_bytes()).hexdigest()
        if manifest.get("execution_sha256") != execution_hash:
            raise ShardError(f"shard {index} execution report hash differs")
        executed_count = verify_execution(execution_path, nodeids)
        receipt_shards.append(
            {
                "index": index,
                "executed_nodeid_count": executed_count,
                "execution_sha256": execution_hash,
                "assigned_file_count": len(files),
                "assigned_nodeid_count": len(nodeids),
                "coverage_file": coverage_path.relative_to(artifacts_dir).as_posix(),
                "coverage_sha256": actual_hash,
                "elapsed_seconds": elapsed_seconds,
                "manifest_sha256": hashlib.sha256(manifest_path.read_bytes()).hexdigest(),
            }
        )

    if assigned_nodeids != set(inventory):
        raise ShardError("shard node-ID union is not the complete collected inventory")
    expected_files = {nodeid.split("::", 1)[0] for nodeid in inventory}
    if assigned_files != expected_files:
        raise ShardError("shard file union is not the complete collected inventory")

    receipt = {
        "version": 1,
        "candidate_sha": candidate_sha,
        "runtime": first.get("runtime"),
        "inventory_sha256": inventory_digest,
        "inventory_nodeid_count": len(inventory),
        "inventory_file_count": len(expected_files),
        "shards": receipt_shards,
    }
    receipt_output = Path(args.receipt_output)
    receipt_output.parent.mkdir(parents=True, exist_ok=True)
    receipt_output.write_text(json.dumps(receipt, indent=2, sort_keys=True) + "\n")


def _machine_speed(measured: dict[str, float], recorded: dict[str, dict]) -> float:
    """How slow this runner was against the last snapshot; hosted runners differ by 1.7x."""
    known: dict[str, float] = {}
    for test_file, timing in recorded.items():
        known |= timing.get("functions") or {test_file: timing["seconds"]}
    seconds: defaultdict[str, float] = defaultdict(float)
    for function, value in measured.items():
        test_file = function.split("::", 1)[0]
        seconds[test_file if test_file in known else function] += value
    shared = [name for name in seconds if name in known]
    expected = sum(known[name] for name in shared)
    actual = sum(seconds[name] for name in shared)
    return actual / expected if actual and expected else 1.0


def import_timings(args: argparse.Namespace) -> None:
    # Historical artifacts never authorize this candidate. Validate their own
    # complete execution/coverage provenance before using times as planning hints.
    with tempfile.TemporaryDirectory() as temporary:
        verify(
            argparse.Namespace(
                candidate_sha=args.candidate_sha,
                shard_count=args.shard_count,
                artifacts_dir=args.artifacts_dir,
                receipt_output=str(Path(temporary) / "receipt.json"),
            )
        )
    output = Path(args.output)
    recorded = load_timings(output) if output.exists() else {}
    files: dict[str, dict] = {}
    reports: dict[str, str] = {}
    runners: dict[Path, dict[str, float]] = {}
    for directory in _shard_directories(Path(args.artifacts_dir)):
        manifest = _load_manifest(directory / "manifest.json")
        identities = {
            _execution_identity(nodeid): nodeid
            for nodeid in _string_list(manifest["assigned_nodeids"], "assigned_nodeids")
        }
        report = directory / "execution.xml"
        reports[directory.name] = hashlib.sha256(report.read_bytes()).hexdigest()
        measured = runners.setdefault(directory.parent, {})
        for case in ET.parse(report).getroot().findall("testsuite/testcase"):
            try:
                seconds = float(case.attrib["time"])
                if not _is_duration(seconds):
                    raise ValueError("invalid time")
            except (ValueError, KeyError) as error:
                raise ShardError("execution report has invalid testcase duration") from error
            nodeid = identities[(case.attrib["classname"], case.attrib["name"])]
            function = _function_id(nodeid)
            measured[function] = measured.get(function, 0.0) + seconds
            timing = files.setdefault(
                nodeid.split("::", 1)[0], {"seconds": 0.0, "test_count": 0, "functions": {}}
            )
            timing["test_count"] += 1
    for measured in runners.values():
        speed = _machine_speed(measured, recorded)
        for function, seconds in measured.items():
            timing = files[function.split("::", 1)[0]]
            timing["seconds"] += seconds / speed
            timing["functions"][function] = round(seconds / speed, 3)
    for timing in files.values():
        timing["seconds"] = round(timing["seconds"], 3)
        if timing["seconds"] <= SPLIT_SECONDS:
            del timing["functions"]
    snapshot = {
        "version": 1,
        "source_run": args.source_run,
        "source_sha": args.candidate_sha,
        "execution_sha256": reports,
        "files": files,
    }
    output.write_text(json.dumps(snapshot, indent=2, sort_keys=True) + "\n")


def parser() -> argparse.ArgumentParser:
    result = argparse.ArgumentParser()
    subparsers = result.add_subparsers(dest="command", required=True)

    plan_parser = subparsers.add_parser("plan")
    plan_parser.add_argument("--repo-root", default=".")
    plan_parser.add_argument("--candidate-sha", required=True)
    plan_parser.add_argument("--shard-index", type=int, nargs="+", required=True)
    plan_parser.add_argument("--shard-count", type=int, required=True)
    plan_parser.add_argument("--output-dir", required=True)
    plan_parser.add_argument(
        "--timings", help="Recorded JUnit file durations; otherwise use counts"
    )
    plan_parser.set_defaults(handler=plan)

    finalize_parser = subparsers.add_parser("finalize")
    finalize_parser.add_argument("--manifest", required=True)
    finalize_parser.add_argument("--coverage-file", required=True)
    finalize_parser.add_argument("--execution-report", required=True)
    finalize_parser.add_argument("--elapsed-seconds", type=int, required=True)
    finalize_parser.set_defaults(handler=finalize)

    verify_parser = subparsers.add_parser("verify")
    verify_parser.add_argument("--candidate-sha", required=True)
    verify_parser.add_argument("--shard-count", type=int, required=True)
    verify_parser.add_argument("--artifacts-dir", required=True)
    verify_parser.add_argument("--receipt-output", required=True)
    verify_parser.set_defaults(handler=verify)
    timings_parser = subparsers.add_parser("import-timings")
    timings_parser.add_argument("--candidate-sha", required=True)
    timings_parser.add_argument("--shard-count", type=int, required=True)
    timings_parser.add_argument("--artifacts-dir", required=True)
    timings_parser.add_argument("--source-run", required=True)
    timings_parser.add_argument("--output", required=True)
    timings_parser.set_defaults(handler=import_timings)
    return result


def main() -> int:
    try:
        args = parser().parse_args()
        args.handler(args)
    except ShardError as error:
        print(f"pytest shard error: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
