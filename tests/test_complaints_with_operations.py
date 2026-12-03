"""REQ-346 round 3 A7: a request to cancel a running campaign belongs to
Operations until it is answered; Customer Service cannot resolve it, Operations
keeps the campaign running or cancels it, and cancelling answers every open
request on that campaign."""

import asyncio
from uuid import UUID, uuid4

from sqlalchemy import func, select
from test_complaints import body, headers
from test_req180_batch2_staff_cancel import cancel_body, cancel_path, graph_and_request

from app.models.audit import AuditEvent
from app.models.complaint import Complaint, ComplaintMessage
from app.services.complaints import KEEP_RUNNING_REPLY


def _admin_list(client, graph, settings, **params):
    response = client.get(
        "/api/v1/admin/complaints", headers=headers(graph.admin, settings), params=params
    )
    assert response.status_code == 200, response.text
    return response.json()


def test_cancellation_request_sits_with_operations_and_customer_service_cannot_resolve_it(
    db_client, db_sessionmaker, settings
):
    graph, complaint_id = graph_and_request(db_client, db_sessionmaker, settings)
    staff = headers(graph.admin, settings)

    held = _admin_list(db_client, graph, settings, queue="with_operations")
    assert [item["id"] for item in held["items"]] == [str(complaint_id)]
    assert held["items"][0]["with_operations"] is True
    assert held["items"][0]["campaign_id"] == str(graph.campaign.id)
    assert _admin_list(db_client, graph, settings, queue="needs_reply")["total"] == 0
    assert _admin_list(db_client, graph, settings, campaign_id=str(graph.campaign.id))["total"] == 1
    badges = db_client.get("/api/v1/admin/badge-summary", headers=staff).json()
    assert badges["source_counts"]["cancellation_requests"] == 1
    assert badges["source_counts"]["complaints"] == 0

    path = f"/api/v1/admin/complaints/{complaint_id}"
    resolve = db_client.post(
        f"{path}/messages",
        headers=staff,
        json={"message": "Done", "client_request_id": str(uuid4()), "resolve": True},
    )
    assert resolve.status_code == 409
    assert resolve.json()["error"]["code"] == "COMPLAINT_WITH_OPERATIONS"
    patched = db_client.patch(path, headers=staff, json={"status": "resolved"})
    assert patched.status_code == 409
    assert patched.json()["error"]["code"] == "COMPLAINT_WITH_OPERATIONS"
    # A plain reply is allowed and the request stays with Operations.
    reply = db_client.post(
        f"{path}/messages",
        headers=staff,
        json={"message": "Operations will look at this", "client_request_id": str(uuid4())},
    )
    assert reply.status_code == 200, reply.text
    held = _admin_list(db_client, graph, settings, queue="with_operations")
    assert held["total"] == 1
    assert _admin_list(db_client, graph, settings, queue="waiting")["total"] == 0


def test_keep_running_answers_resolves_audits_and_replays(db_client, db_sessionmaker, settings):
    graph, complaint_id = graph_and_request(db_client, db_sessionmaker, settings)
    staff = headers(graph.admin, settings)
    path = f"/api/v1/admin/complaints/{complaint_id}/keep-running"
    payload = {"client_request_id": str(uuid4())}

    kept = db_client.post(path, headers=staff, json=payload)
    assert kept.status_code == 200, kept.text
    assert kept.json()["status"] == "resolved"
    assert kept.json()["messages"][-1]["body"] == KEEP_RUNNING_REPLY
    replay = db_client.post(path, headers=staff, json=payload)
    assert replay.status_code == 200 and replay.json() == kept.json()
    again = db_client.post(path, headers=staff, json={"client_request_id": str(uuid4())})
    assert again.status_code == 409
    assert again.json()["error"]["code"] == "COMPLAINT_NOT_WITH_OPERATIONS"
    assert _admin_list(db_client, graph, settings, queue="with_operations")["total"] == 0
    # It is in Resolved, found by its category and by the company's name.
    [resolved] = _admin_list(db_client, graph, settings, queue="resolved")["items"]
    assert resolved["id"] == str(complaint_id)

    def resolved_total(**params):
        return _admin_list(db_client, graph, settings, queue="resolved", **params)["total"]

    assert resolved_total(category="campaign_cancellation") == 1
    assert resolved_total(category="account") == 0
    assert resolved_total(q=resolved["party_name"][:4].lower()) == 1
    assert resolved_total(q="%_") == 0

    other = db_client.post(
        "/api/v1/advertiser/complaints",
        headers=headers(graph.advertiser, settings),
        json=body("other", reference_type="campaign", reference_id=str(graph.campaign.id)),
    )
    assert other.status_code == 200, other.text
    refused = db_client.post(
        f"/api/v1/admin/complaints/{other.json()['id']}/keep-running",
        headers=staff,
        json={"client_request_id": str(uuid4())},
    )
    assert refused.status_code == 409
    assert refused.json()["error"]["code"] == "COMPLAINT_NOT_WITH_OPERATIONS"

    async def inspect():
        async with db_sessionmaker() as session:
            audits = list(
                await session.scalars(
                    select(AuditEvent).where(
                        AuditEvent.action == "admin.cancellation_request.kept_running"
                    )
                )
            )
            assert len(audits) == 1
            assert audits[0].entity_id == str(complaint_id)
            assert audits[0].event_metadata["campaign_id"] == str(graph.campaign.id)

    asyncio.run(inspect())


def test_cancelling_answers_every_open_request_and_resolves_a_full_one_without_reply(
    db_client, db_sessionmaker, settings
):
    graph, first = graph_and_request(db_client, db_sessionmaker, settings)
    second = db_client.post(
        "/api/v1/advertiser/complaints",
        headers=headers(graph.member, settings),
        json=body(
            "campaign_cancellation",
            message="Please cancel it, we have no stock",
            reference_type="campaign",
            reference_id=str(graph.campaign.id),
        ),
    )
    assert second.status_code == 200, second.text
    second_id = UUID(second.json()["id"])
    assert second_id != first

    async def fill_second():
        from app.services.complaints import MESSAGE_LIMIT

        async with db_sessionmaker() as session:
            count = await session.scalar(
                select(func.count(ComplaintMessage.id)).where(
                    ComplaintMessage.complaint_id == second_id
                )
            )
            for _ in range(MESSAGE_LIMIT - int(count or 0)):
                session.add(
                    ComplaintMessage(
                        complaint_id=second_id,
                        author_user_id=graph.member.id,
                        author_side="complainant",
                        body="Synthetic history",
                        status_after="open",
                        client_request_id=uuid4(),
                    )
                )
            await session.commit()

    asyncio.run(fill_second())
    cancelled = db_client.post(
        cancel_path(graph), headers=headers(graph.admin, settings), json=cancel_body()
    )
    assert cancelled.status_code == 201, cancelled.text

    async def inspect():
        async with db_sessionmaker() as session:
            rows = {
                row.id: row
                for row in await session.scalars(
                    select(Complaint).where(Complaint.id.in_((first, second_id)))
                )
            }
            assert {row.status for row in rows.values()} == {"resolved"}
            last = await session.scalar(
                select(ComplaintMessage.body)
                .where(ComplaintMessage.complaint_id == first)
                .order_by(ComplaintMessage.created_at.desc())
                .limit(1)
            )
            assert last == "The campaign has been cancelled."
            from app.services.complaints import MESSAGE_LIMIT

            assert (
                await session.scalar(
                    select(func.count(ComplaintMessage.id)).where(
                        ComplaintMessage.complaint_id == second_id
                    )
                )
                == MESSAGE_LIMIT
            )

    asyncio.run(inspect())
    assert _admin_list(db_client, graph, settings, queue="with_operations")["total"] == 0


def test_a_request_on_a_campaign_that_finishes_after_a_reply_becomes_customer_services(
    db_client, db_sessionmaker, settings
):
    """B6: Customer Service replies while the request is Operations'; once the
    campaign finishes it can no longer be cancelled, so the request moves to
    Customer Service (its Waiting list, as an answered complaint), who can
    now resolve it."""
    from datetime import UTC, datetime, timedelta

    from app.models.campaign import Campaign

    graph, complaint_id = graph_and_request(db_client, db_sessionmaker, settings)
    staff = headers(graph.admin, settings)
    path = f"/api/v1/admin/complaints/{complaint_id}"
    reply = db_client.post(
        f"{path}/messages",
        headers=staff,
        json={"message": "Operations will look at this", "client_request_id": str(uuid4())},
    )
    assert reply.status_code == 200, reply.text

    def owners() -> tuple[int, int, int, int]:
        badges = db_client.get("/api/v1/admin/badge-summary", headers=staff).json()
        return (
            badges["source_counts"]["cancellation_requests"],
            badges["source_counts"]["complaints"],
            _admin_list(db_client, graph, settings, queue="with_operations")["total"],
            _admin_list(db_client, graph, settings, queue="waiting")["total"],
        )

    assert owners() == (1, 0, 1, 0)

    async def finish():
        async with db_sessionmaker() as session:
            campaign = await session.get(Campaign, graph.campaign.id)
            now = datetime.now(UTC)
            campaign.start_at = now - timedelta(days=3)
            campaign.end_at = now - timedelta(hours=1)
            await session.commit()

    asyncio.run(finish())
    assert owners() == (0, 0, 0, 1)
    resolved = db_client.post(
        f"{path}/messages",
        headers=staff,
        json={
            "message": "The campaign has ended.",
            "client_request_id": str(uuid4()),
            "resolve": True,
        },
    )
    assert resolved.status_code == 200, resolved.text
    assert owners() == (0, 0, 0, 0)


def test_staff_rows_preview_the_latest_message_and_complainants_never_see_it(
    db_client, db_sessionmaker, settings
):
    """W5: the Inbox row's preview is the latest message as one short line;
    the advertiser's own reads have no such field."""
    graph, complaint_id = graph_and_request(db_client, db_sessionmaker, settings, category="other")
    staff = headers(graph.admin, settings)
    long_reply = "We are\n\n  looking   into it. " + "x" * 200
    reply = db_client.post(
        f"/api/v1/admin/complaints/{complaint_id}/messages",
        headers=staff,
        json={"message": long_reply, "client_request_id": str(uuid4())},
    )
    assert reply.status_code == 200, reply.text
    [row] = _admin_list(db_client, graph, settings, campaign_id=str(graph.campaign.id))["items"]
    preview = row["preview"]
    assert preview.startswith("We are looking into it. xxx") and preview.endswith("…")
    assert len(preview) == 120
    detail = db_client.get(f"/api/v1/admin/complaints/{complaint_id}", headers=staff).json()
    assert detail["preview"] == preview

    owner = headers(graph.advertiser, settings)
    listed = db_client.get("/api/v1/advertiser/complaints", headers=owner)
    assert listed.status_code == 200, listed.text
    assert all("preview" not in item for item in listed.json()["items"])
    own = db_client.get(f"/api/v1/advertiser/complaints/{complaint_id}", headers=owner).json()
    assert "preview" not in own
