"""Finance's Pay over the API: one step, one transfer per driver, one request id."""

from decimal import Decimal
from uuid import uuid4

import pytest
from conftest import auth_headers, create_test_user
from payout_fixtures import (
    fetch,
    in_session,
    lines,
    look_up_says,
    pay_row,
    seed_debt,
    seed_released_pay,
    send_due,
)
from test_mny03a_earnings_release import build_graph

from app.adapters.disbursement import FakeDisbursementAdapter
from app.api.v1.disbursements import get_disbursement_adapter
from app.core.config import get_settings
from app.models.audit import AuditEvent
from app.models.disbursement import PayoutBatch, PayoutBatchLine, PayoutRecoveryOffset
from app.models.user import UserRole

PAY = "/api/v1/admin/payout-batches/pay"
LINES = "/api/v1/admin/payout-lines"


def new_graph(db, tag):
    return build_graph(db, f"{tag}-{uuid4().hex[:8]}")


def body(db, *drivers) -> dict:
    """Pay these (graph, amount)s."""

    async def rows(session):
        return [await pay_row(session, graph, amount) for graph, amount in drivers]

    return {
        "request_id": str(uuid4()),
        "rows": [row.model_dump(mode="json") for row in in_session(db, rows)],
        "currency": "NGN",
    }


def answer(transfers, total) -> dict:
    return {
        "transfer_count": transfers,
        "total_amount": total,
        "currency": "NGN",
        "queued": transfers > 0,
    }


@pytest.fixture
def fake(db_client) -> FakeDisbursementAdapter:
    adapter = FakeDisbursementAdapter()
    db_client.app.dependency_overrides[get_disbursement_adapter] = lambda: adapter
    return adapter


def test_pay_queues_in_one_step_and_fails_closed_without_a_provider(
    db_client, db_sessionmaker
) -> None:
    """REQ-346 round 3 A1: Pay reserves, approves and queues in one transaction; with
    payments not connected, or a row that is not as read, it refuses and saves nothing."""
    db, client = db_sessionmaker, db_client
    graph = new_graph(db, "api")
    in_session(db, lambda s: seed_released_pay(s, graph))
    headers = auth_headers(client, graph.admin.email)

    request = body(db, (graph, "100.00"))
    [row] = request["rows"]

    def refused(**changes):
        response = client.post(PAY, headers=headers, json={**request, **changes})
        return response.status_code, response.json()["error"]["code"]

    assert refused() == (503, "DISBURSEMENT_PROVIDER_UNAVAILABLE")
    adapter = FakeDisbursementAdapter()
    client.app.dependency_overrides[get_disbursement_adapter] = lambda: adapter
    assert refused(rows=[row, row]) == (422, "PAYOUT_ROWS_INVALID")
    for field, value in (
        ("amount", "99.00"),
        ("driver_profile_id", str(uuid4())),
        ("payee_id", str(uuid4())),
        ("bank_account_version_id", str(uuid4())),
    ):
        assert refused(rows=[{**row, field: value}]) == (409, "PAYOUT_AMOUNT_CHANGED"), field
    assert refused(rows=[row, {**row, "driver_profile_id": str(uuid4())}])[0] == 409
    assert fetch(db, PayoutBatch) == []

    paid = client.post(PAY, headers=headers, json=request)
    assert paid.status_code == 200 and paid.json() == answer(1, "100.00")
    assert adapter.calls == []
    [row] = client.get(LINES, headers=headers, params={"state": "sending"}).json()["items"]
    assert (row["status"], row["by_name"]) == ("sending", graph.admin.full_name)
    assert send_due(db, get_settings(), adapter) == ["resolved"]
    assert len(adapter.calls) == 1


def test_pay_is_staff_only(db_client, db_sessionmaker) -> None:
    graph = new_graph(db_sessionmaker, "denied")
    in_session(db_sessionmaker, lambda s: seed_released_pay(s, graph))
    driver = create_test_user(
        db_sessionmaker, email=f"driver-{uuid4().hex}@example.com", role=UserRole.DRIVER
    )
    denied = db_client.post(
        PAY,
        headers=auth_headers(db_client, driver.email),
        json=body(db_sessionmaker, (graph, "100.00")),
    )
    assert denied.status_code == 403


def test_a_repeat_after_the_money_arrived_gives_the_first_answer(
    db_client, db_sessionmaker, fake
) -> None:
    """REQ-346 round 3 A1: a request id is one payment decision; used for any other, it
    is refused. "Check now" may be asked twice, by any Finance login."""
    db, client = db_sessionmaker, db_client
    graph, other = new_graph(db, "replay"), new_graph(db, "other")

    async def seed(session):
        await seed_released_pay(session, graph)
        await seed_released_pay(session, other, amount="5.00")

    in_session(db, seed)
    headers = auth_headers(client, graph.admin.email)
    request = body(db, (graph, "100.00"))
    paid = client.post(PAY, headers=headers, json=request)
    assert paid.status_code == 200, paid.text
    send_due(db, get_settings(), fake)
    [line] = fetch(db, PayoutBatchLine)
    look_up_says(fake, line, "succeeded")
    for admin in (graph.admin, other.admin):
        checked = client.post(
            f"/api/v1/admin/payout-batches/lines/{line.id}/poll",
            headers=auth_headers(client, admin.email),
        )
        assert checked.status_code == 200, checked.text
        assert checked.json()["status"] == "paid" and checked.json()["paid_at"] is not None

    again = client.post(PAY, headers=headers, json=request)
    assert again.status_code == 200 and again.json() == paid.json()
    for changed in (
        body(db, (graph, "100.00"), (other, "5.00")),
        body(db, (other, "5.00")),
        body(db, (graph, "99.00")),
        {"currency": "USD"},
    ):
        refused = client.post(
            PAY,
            headers=headers,
            json={**request, **changed, "request_id": request["request_id"]},
        )
        assert refused.status_code == 409, changed
        assert refused.json()["error"]["code"] == "PAYOUT_REQUEST_REUSED"
    assert len(fetch(db, PayoutBatch)) == 1

    earnings = client.get(
        "/api/v1/driver/earnings/summary", headers=auth_headers(client, graph.driver.email)
    ).json()["totals_by_currency"][0]
    assert (earnings["available_amount"], earnings["paid_amount"]) == ("0.00", "100.00")
    assert earnings["lifetime_earned_amount"] == "100.00"


def test_a_driver_who_owes_more_than_the_pay_is_chosen_but_sent_nothing(
    db_client, db_sessionmaker, fake
) -> None:
    """The To pay row shows ₦0; with others chosen, only they are counted. Alone, the
    pay settles the debt and nothing is queued. A repeat changes nothing."""
    db, client = db_sessionmaker, db_client
    paid_driver, owing, alone = (new_graph(db, tag) for tag in ("paid", "owing", "alone"))

    async def seed(session):
        await seed_released_pay(session, paid_driver, amount="60.00")
        await seed_released_pay(session, paid_driver, amount="40.00")
        for graph in (owing, alone):
            await seed_debt(session, graph, payable="40.00")

    in_session(db, seed)
    headers = auth_headers(client, paid_driver.admin.email)
    listed = client.get("/api/v1/admin/payout-batches/eligible?manual=false", headers=headers)
    assert {row["driver_profile_id"]: row["amount"] for row in listed.json()["items"]} == {
        str(paid_driver.profile.id): "100.00",
        str(owing.profile.id): "0.00",
        str(alone.profile.id): "0.00",
    }
    before = len(lines(db))
    for request, expected in (
        (body(db, (paid_driver, "100.00"), (owing, "0.00")), answer(1, "100.00")),
        (body(db, (alone, "0.00")), answer(0, "0.00")),
    ):
        for _ in range(2):
            paid = client.post(PAY, headers=headers, json=request)
            assert paid.status_code == 200 and paid.json() == expected
    [line] = lines(db)[before:]
    assert (line.driver, line.amount) == (paid_driver.profile.id, Decimal("100.00"))
    assert [offset.amount for offset in fetch(db, PayoutRecoveryOffset)] == [Decimal("40.00")] * 2
    assert len(fetch(db, AuditEvent, AuditEvent.action == "admin.payout.recovery_offset")) == 2
