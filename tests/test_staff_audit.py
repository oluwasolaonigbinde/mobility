"""REQ-346 B8: audit records the departments the actor acted with."""

import asyncio

from conftest import auth_headers, create_test_user

from app.models.user import User, UserRole
from app.services.audit import create_audit_event

PASSWORD = "long-secure-password"


def test_audit_records_actor_departments_and_filters_by_department(db_client, db_sessionmaker):
    owner = create_test_user(db_sessionmaker, email="owner@example.com", password=PASSWORD)
    finance = create_test_user(
        db_sessionmaker,
        email="fin@example.com",
        password=PASSWORD,
        staff_departments=["compliance", "finance"],
    )
    driver = create_test_user(db_sessionmaker, email="driver@example.com", role=UserRole.DRIVER)

    async def record() -> dict[str, list[str] | None]:
        recorded = {}
        async with db_sessionmaker() as session:
            for name, actor in (("finance", finance), ("driver", driver), ("system", None)):
                event = await create_audit_event(
                    session,
                    actor_user_id=actor.id if actor else None,
                    action=f"test.{name}",
                    entity_type="test",
                    entity_id=name,
                )
                recorded[name] = event.actor_departments
            # Later department changes do not rewrite what was recorded.
            row = await session.get(User, finance.id)
            row.staff_departments = ["operations"]
            await session.commit()
        return recorded

    assert asyncio.run(record()) == {
        "finance": ["compliance", "finance"],
        "driver": None,
        "system": None,
    }

    headers = auth_headers(db_client, owner.email, PASSWORD)
    everything = db_client.get("/api/v1/admin/audit-events", headers=headers)
    by_action = {item["action"]: item for item in everything.json()["items"]}
    assert by_action["test.finance"]["actor_departments"] == ["compliance", "finance"]
    assert by_action["test.system"]["actor_departments"] is None

    for department, expected in (("finance", ["test.finance"]), ("operations", [])):
        narrowed = db_client.get(
            "/api/v1/admin/audit-events",
            headers=headers,
            params={"department": department, "entity_type": "test"},
        )
        assert narrowed.status_code == 200
        assert [item["action"] for item in narrowed.json()["items"]] == expected

    # Only Super Admin reads the whole audit history.
    refused = db_client.get(
        "/api/v1/admin/audit-events",
        headers=auth_headers(db_client, finance.email, PASSWORD),
    )
    assert refused.status_code == 403
    assert refused.json()["error"]["code"] == "FORBIDDEN_DEPARTMENT"
