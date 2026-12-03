"""REQ-346 B7: staff notices go to the owning department and are rechecked on read."""

import asyncio
from uuid import UUID

import pytest
from conftest import auth_headers, create_test_user

from app.core.errors import AppError
from app.core.staff_access import StaffDepartment
from app.models.disbursement import PayoutAutomaticAlertKind
from app.models.notification import Notification, NotificationType
from app.models.user import User, UserRole, UserStatus
from app.services.automatic_payouts import raise_alert
from app.services.notifications import (
    create_active_admin_notices,
    create_notification,
    list_current_user_notifications,
    mark_notification_read,
    unread_notification_count,
)

PASSWORD = "long-secure-password"


def _logins(maker) -> dict[str, User]:
    users = {
        name: create_test_user(
            maker, email=f"{name}@example.com", password=PASSWORD, staff_departments=[name]
        )
        for name in ("super_admin", "operations", "compliance", "finance", "customer_service")
    }
    # Logins that must never receive staff notices.
    create_test_user(maker, email="nodept@example.com", staff_departments=[])
    create_test_user(
        maker,
        email="suspended@example.com",
        staff_departments=["finance"],
        user_status=UserStatus.SUSPENDED,
    )
    create_test_user(maker, email="driver@example.com", role=UserRole.DRIVER)
    return users


async def _recipients(session, type_key: NotificationType) -> dict[UUID, str | None]:
    from sqlalchemy import select

    rows = await session.execute(
        select(Notification.recipient_user_id, Notification.staff_department).where(
            Notification.type_key == type_key.value
        )
    )
    return dict(rows.all())


def test_alert_notices_go_to_the_department_that_owns_the_alert(
    postgis_db_client, postgis_db_sessionmaker
) -> None:
    maker, client = postgis_db_sessionmaker, postgis_db_client
    users = _logins(maker)

    async def raise_three() -> dict[str, dict[UUID, str | None]]:
        seen = {}
        for name, kind, detail in (
            ("money", PayoutAutomaticAlertKind.FAILED_PAYMENT, {"reason": "bank refused"}),
            ("tracking", PayoutAutomaticAlertKind.BUSINESS_HEALTH, {"check": "stale_trips"}),
            ("system", PayoutAutomaticAlertKind.BUSINESS_HEALTH, {"check": "email_unavailable"}),
        ):
            async with maker() as session:
                await raise_alert(session, kind=kind, dedupe=(name,), detail=detail)
                seen[name] = await _recipients(session, NotificationType.PAYOUT_AUTOMATIC_ALERT)
                await session.rollback()
        return seen

    seen = asyncio.run(raise_three())
    assert seen["money"] == {users["finance"].id: "finance"}
    assert seen["tracking"] == {users["operations"].id: "operations"}
    assert seen["system"] == {users["super_admin"].id: "super_admin"}

    async def keep_one(kind, check) -> None:
        async with maker() as session:
            await raise_alert(session, kind=kind, dedupe=(check,), detail={"check": check})
            await session.commit()

    asyncio.run(keep_one(PayoutAutomaticAlertKind.BUSINESS_HEALTH, "stale_trips"))
    asyncio.run(keep_one(PayoutAutomaticAlertKind.BUSINESS_HEALTH, "stuck_payouts"))
    links = {}
    for name in ("operations", "finance"):
        feed = client.get(
            "/api/v1/notifications",
            headers=auth_headers(client, users[name].email, PASSWORD),
        )
        assert feed.status_code == 200
        links[name] = [item["action_url"] for item in feed.json()["items"]]
    assert links == {
        "operations": ["/admin/operations"],
        "finance": ["/admin/finance/payouts?tab=problems"],
    }


def test_a_department_with_no_one_in_it_falls_back_to_super_admin(postgis_db_sessionmaker):
    maker = postgis_db_sessionmaker
    owner = create_test_user(maker, email="owner@example.com")
    create_test_user(maker, email="ops@example.com", staff_departments=["operations"])

    async def scenario() -> None:
        async with maker() as session:
            notices = await create_active_admin_notices(
                session,
                type_key=NotificationType.ASSIGNMENT_INACTIVE,
                event_key="fallback-check",
                payload={"activity_flag_id": "x", "assignment_id": "y"},
                department=StaffDepartment.COMPLIANCE,
            )
            assert [(n.recipient_user_id, n.staff_department) for n in notices] == [
                (owner.id, "compliance")
            ]

    asyncio.run(scenario())


def test_notices_are_rechecked_on_every_list_count_and_read(postgis_db_sessionmaker) -> None:
    maker = postgis_db_sessionmaker
    member = create_test_user(maker, email="fin@example.com", staff_departments=["finance"])
    owner = create_test_user(maker, email="owner@example.com")

    async def notice(recipient: User, type_key, department, key) -> UUID:
        async with maker() as session:
            row = await create_notification(
                session,
                recipient_user_id=recipient.id,
                type_key=type_key,
                payload={"key": key},
                dedupe_key=key,
                staff_department=department,
            )
            await session.commit()
            return row.id

    async def visible(recipient: User) -> tuple[set[UUID], int]:
        async with maker() as session:
            rows, total = await list_current_user_notifications(
                session, recipient_user_id=recipient.id, limit=50, offset=0
            )
            count = await unread_notification_count(session, recipient_user_id=recipient.id)
            assert total == len(rows) == count
            return {row.id for row in rows}, count

    async def scenario() -> None:
        alert = NotificationType.PAYOUT_AUTOMATIC_ALERT
        finance = await notice(member, alert, "finance", "finance-notice")
        everyone = await notice(member, NotificationType.BUDGET_ALERT, "all_staff", "all-notice")
        old_budget = await notice(member, NotificationType.BUDGET_ALERT, None, "old-budget")
        old_alert = await notice(member, alert, None, "old-alert")
        owner_old = await notice(owner, alert, None, "owner-old")

        ids, count = await visible(member)
        # Notices from before departments are Super Admin's, except budget warnings.
        assert ids == {finance, everyone, old_budget} and count == 3
        assert (await visible(owner))[0] == {owner_old}

        async with maker() as session:
            row = await session.get(User, member.id)
            row.staff_departments = ["customer_service"]
            await session.commit()

        ids, _ = await visible(member)
        assert ids == {everyone, old_budget}
        async with maker() as session:
            with pytest.raises(AppError) as hidden:
                await mark_notification_read(
                    session, recipient_user_id=member.id, notification_id=finance
                )
            assert hidden.value.status_code == 404
            with pytest.raises(AppError):
                await mark_notification_read(
                    session, recipient_user_id=member.id, notification_id=old_alert
                )

        async with maker() as session:
            row = await session.get(User, member.id)
            row.staff_departments = ["super_admin"]
            await session.commit()
        assert (await visible(member))[0] == {finance, everyone, old_budget, old_alert}

    asyncio.run(scenario())


def test_a_cancellation_request_notice_goes_to_operations_and_opens_the_campaign(
    db_client, db_sessionmaker, settings
) -> None:
    """Money review follow-up 7: a request to cancel a campaign that can still
    be cancelled is Operations' record; any other complaint stays with
    Customer Service."""
    from sqlalchemy import select
    from test_complaints import body, headers
    from test_req180_batch2_staff_cancel import graph_and_request

    operations = create_test_user(
        db_sessionmaker, email="ops-notice@example.com", staff_departments=["operations"]
    )
    service = create_test_user(
        db_sessionmaker, email="cs-notice@example.com", staff_departments=["customer_service"]
    )
    graph, request_id = graph_and_request(db_client, db_sessionmaker, settings)
    other = db_client.post(
        "/api/v1/advertiser/complaints",
        headers=headers(graph.advertiser, settings),
        json=body("other", reference_type="campaign", reference_id=str(graph.campaign.id)),
    )
    assert other.status_code == 200, other.text

    async def notices():
        async with db_sessionmaker() as session:
            rows = await session.scalars(
                select(Notification).where(
                    Notification.type_key == NotificationType.COMPLAINT_RECEIVED.value
                )
            )
            return {
                (row.payload["complaint_id"], row.recipient_user_id): (
                    row.staff_department,
                    row.payload.get("campaign_id"),
                )
                for row in rows
            }

    assert asyncio.run(notices()) == {
        (str(request_id), operations.id): ("operations", str(graph.campaign.id)),
        (other.json()["id"], service.id): ("customer_service", None),
    }

    def links(user) -> dict[str, tuple[str, str]]:
        response = db_client.get(
            "/api/v1/notifications", headers=auth_headers(db_client, user.email, PASSWORD)
        )
        assert response.status_code == 200, response.text
        return {
            item["type_key"]: (item["action_url"], item["title"])
            for item in response.json()["items"]
        }

    # Walk W3: the cancellation request's notice has its own plain title.
    assert links(operations) == {
        "complaint_received": (f"/admin/campaigns/{graph.campaign.id}", "Cancellation request")
    }
    assert links(service) == {
        "complaint_received": (
            f"/admin/customer-service?open={other.json()['id']}",
            "Message waiting",
        )
    }
