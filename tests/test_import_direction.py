"""Import direction inside app/ (REQ-360, item 7e).

- Only app/main.py imports app.api from outside the app/api package.
- app.jobs never imports app.api (covered by the rule above, kept explicit).
- app.services never imports app.api or app.jobs.
- app.adapters never imports app.services or app.models.
"""

from __future__ import annotations

import ast
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]

# (importing layer, forbidden target layers); "*" means every module outside
# the target's own package except app/main.py.
RULES: tuple[tuple[str, frozenset[str]], ...] = (
    ("*", frozenset({"api"})),
    ("jobs", frozenset({"api"})),
    ("services", frozenset({"api", "jobs"})),
    ("adapters", frozenset({"services", "models"})),
)


def _module_name(path: Path, package_root: Path) -> list[str]:
    parts = list(path.relative_to(package_root.parent).with_suffix("").parts)
    return parts[:-1] if parts[-1] == "__init__" else parts


def imported_modules(path: Path, package_root: Path) -> list[tuple[int, str]]:
    """Absolute module names imported by one file (relative imports resolved)."""
    module = _module_name(path, package_root)
    package = module if path.name == "__init__.py" else module[:-1]
    found: list[tuple[int, str]] = []
    for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"), str(path))):
        if isinstance(node, ast.Import):
            found.extend((node.lineno, alias.name) for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            if node.level:
                base = package[: len(package) - (node.level - 1)]
                name = ".".join(base + ([node.module] if node.module else []))
            else:
                name = node.module or ""
            found.append((node.lineno, name))
            if "." not in name:  # `from app import api` imports the app.api package
                found.extend((node.lineno, f"{name}.{alias.name}") for alias in node.names)
    return found


def violations(package_root: Path) -> list[str]:
    name = package_root.name
    problems = []
    for path in sorted(package_root.rglob("*.py")):
        module = _module_name(path, package_root)
        layer = module[1] if len(module) > 1 else ""
        dotted = ".".join(module)
        for line, imported in imported_modules(path, package_root):
            parts = imported.split(".")
            if len(parts) < 2 or parts[0] != name:
                continue
            target = parts[1]
            for importer, forbidden in RULES:
                if target not in forbidden or target == layer:
                    continue
                if importer == "*" and dotted == f"{name}.main":
                    continue
                if importer in ("*", layer):
                    rel = path.relative_to(package_root.parent).as_posix()
                    problems.append(f"{rel}:{line}: {dotted} imports {imported}")
                    break
    return sorted(set(problems))


def test_app_import_direction() -> None:
    assert violations(ROOT / "app") == []


def _write(root: Path, relative: str, source: str) -> None:
    path = root / relative
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(source, encoding="utf-8")


@pytest.mark.parametrize(
    ("relative", "source"),
    [
        ("app/services/pay.py", "from app.api.v1 import admin\n"),
        ("app/services/pay.py", "from ..jobs import worker\n"),
        ("app/services/pay.py", "import app.jobs.worker\n"),
        ("app/jobs/worker.py", "from app import api\n"),
        ("app/adapters/bank.py", "from app.models.payout import Line\n"),
        ("app/adapters/bank.py", "from ..services import pay\n"),
        ("app/core/config.py", "from app.api.deps import x\n"),
    ],
)
def test_broken_import_direction_is_reported(tmp_path: Path, relative: str, source: str) -> None:
    for package in ("api", "jobs", "services", "adapters", "models", "core"):
        _write(tmp_path, f"app/{package}/__init__.py", "")
    _write(tmp_path, relative, source)
    assert len(violations(tmp_path / "app")) == 1


def test_allowed_imports_are_not_reported(tmp_path: Path) -> None:
    _write(tmp_path, "app/main.py", "from app.api.v1 import router\n")
    _write(tmp_path, "app/api/v1/admin.py", "from app.api.deps import x\nfrom app.jobs import q\n")
    _write(tmp_path, "app/jobs/worker.py", "from app.services import pay\n")
    _write(
        tmp_path, "app/services/pay.py", "from app.adapters import bank\nfrom app.models import m\n"
    )
    _write(tmp_path, "app/adapters/bank.py", "from app.core.config import settings\n")
    assert violations(tmp_path / "app") == []
