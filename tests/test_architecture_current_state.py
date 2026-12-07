"""Repository facts that docs/architecture.md states as rules (section 9 and 24).

The generated inventory block was dropped from the architecture doc (REQ-360);
these plain checks keep the two facts it guarded.
"""

from alembic.config import Config
from alembic.script import ScriptDirectory

from app.main import create_app

REQUIRED_ONBOARDING_ROUTES = frozenset(
    {
        "/api/v1/auth/driver-onboarding/files/uploads",
        "/api/v1/auth/driver-onboarding/files/uploads/{upload_id}/confirm",
        "/api/v1/auth/driver-onboarding/files/{file_id}/status",
        "/api/v1/auth/driver-onboarding/person-payee",
        "/api/v1/auth/driver-onboarding/vehicle",
        "/api/v1/auth/register-driver",
    }
)


def test_alembic_has_one_linear_head_from_the_development_baseline() -> None:
    scripts = ScriptDirectory.from_config(Config("alembic.ini"))
    revisions = tuple(scripts.walk_revisions())

    assert scripts.get_bases() == ["0106_development_baseline"]
    assert len(scripts.get_heads()) == 1
    assert not any(revision.is_branch_point or revision.is_merge_point for revision in revisions)


def test_required_onboarding_routes_are_present() -> None:
    paths = set(create_app().openapi()["paths"])

    assert REQUIRED_ONBOARDING_ROUTES <= paths
