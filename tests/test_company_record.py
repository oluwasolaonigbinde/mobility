"""REQ-346 round 3: a company's login state is one rule for the list filter,
the row and the record; the record's queues come from each queue's clause."""

from uuid import uuid4

from conftest import (
    auth_headers,
    create_test_campaign,
    create_test_organization,
    create_test_user,
)

from app.models.user import UserRole


def test_login_filter_row_and_record_agree(db_client, db_sessionmaker):
    admin = create_test_user(db_sessionmaker, email="company-record-admin@example.test")
    owner = create_test_user(
        db_sessionmaker, email="company-record-owner@example.test", role=UserRole.ADVERTISER
    )
    with_login, _ = create_test_organization(
        db_sessionmaker, name="Login Ltd", owner_user_id=owner.id
    )
    without_login, _ = create_test_organization(db_sessionmaker, name="No Login Ltd")
    create_test_campaign(
        db_sessionmaker, organization_id=with_login.id, created_by_user_id=admin.id
    )
    headers = auth_headers(db_client, admin.email)

    def listed(login):
        response = db_client.get(
            "/api/v1/admin/advertiser-organizations", headers=headers, params={"login": login}
        )
        assert response.status_code == 200, response.text
        return {item["name"]: item["login"] for item in response.json()["items"]}

    active = listed("active")
    assert active == {
        "Login Ltd": {
            "status": "active",
            "company_status": "active",
            "email": owner.email,
            "invite_expires_at": None,
        }
    }
    assert listed("needs_invite") == listed("none")
    assert listed("needs_invite") == {
        "No Login Ltd": {
            "status": "none",
            "company_status": "none",
            "email": None,
            "invite_expires_at": None,
        }
    }
    assert listed("invited") == listed("expired") == {}

    def record(organization_id):
        response = db_client.get(
            f"/api/v1/admin/advertiser-organizations/{organization_id}", headers=headers
        )
        assert response.status_code == 200, response.text
        return response.json()

    first = record(with_login.id)
    assert first["login"] == active["Login Ltd"]
    assert first["campaigns"]["draft"] == 1
    assert sum(first["campaigns"].values()) == 1
    assert first["owing"] == [] and first["open_conversations"] == 0
    assert first["queues"] == []
    second = record(without_login.id)
    assert second["login"]["status"] == "none"
    assert second["queues"] == ["invites"]
    assert sum(second["campaigns"].values()) == 0
    missing = db_client.get(f"/api/v1/admin/advertiser-organizations/{uuid4()}", headers=headers)
    assert missing.status_code == 404
