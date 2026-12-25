"""What Finance reads of drivers' payments over the API, and one failed payment from
the failure until it is paid again."""

from decimal import Decimal
from uuid import uuid4

import pytest
from conftest import auth_headers
from payout_fixtures import (
    add_adjustment,
    fetch,
    in_session,
    install_automatic,
    lines,
    provider_says,
    seed_released_pay,
    sent_payment,
)
from test_mny03a_earnings_release import build_graph

from app.adapters.disbursement import FakeDisbursementAdapter
from app.api.v1.disbursements import get_disbursement_adapter
from app.models.audit import AuditEvent
from app.models.disbursement import PayoutAutomaticAlert, PayoutBatch, PayoutBatchLine
from app.services.automatic_payouts import scan_automatic_payout_alerts

BATCHES = "/api/v1/admin/payout-batches"


def test_payout_reads_are_exact_bounded_and_read_only(postgis_db_client, postgis_db_sessionmaker):
    client, db = postgis_db_client, postgis_db_sessionmaker
    graphs = [build_graph(db, f"reads-{uuid4().hex[:8]}") for _ in range(2)]

    async def seed(session):
        await seed_released_pay(session, graphs[0], amount="100.07")
        await seed_released_pay(session, graphs[0], amount="25.03")
        await seed_released_pay(session, graphs[1], amount="7.00")

    in_session(db, seed)
    headers = auth_headers(client, graphs[0].admin.email)

    def counts():
        return [len(fetch(db, model)) for model in (AuditEvent, PayoutBatch, PayoutBatchLine)]

    before = counts()
    eligible = client.get(f"{BATCHES}/eligible?manual=false", headers=headers)
    assert eligible.status_code == 200
    page = eligible.json()
    assert page["total"] == len(page["items"]) == 2
    [row] = [
        item for item in page["items"] if item["driver_profile_id"] == str(graphs[0].profile.id)
    ]
    assert (row["driver_name"], row["amount"]) == (graphs[0].driver.full_name, "125.10")
    [week] = row["weeks"]
    [trip] = week["trips"]
    assert (week["week_start"], week["amount"], row["trip_count"]) == ("2026-08-17", "125.10", 1)
    assert (trip["trip_session_id"], trip["day"], trip["amount"], trip["campaign_name"]) == (
        str(graphs[0].trip.id),
        "2026-08-21",
        "125.10",
        graphs[0].campaign.name,
    )
    assert "account_number" not in eligible.text and "0123456789" not in eligible.text
    assert counts() == before
    for path in ("/payout-batches/eligible?limit=101", "/payout-lines?state=paid&offset=-1"):
        assert client.get(f"/api/v1/admin{path}", headers=headers).status_code == 422
    assert client.get("/api/v1/admin/payout-lines?state=void", headers=headers).status_code == 422

    client.app.dependency_overrides[get_disbursement_adapter] = lambda: FakeDisbursementAdapter()
    paid = client.post(
        f"{BATCHES}/pay",
        headers=headers,
        json={
            "request_id": str(uuid4()),
            "driver_profile_ids": [str(graph.profile.id) for graph in graphs],
            "expected_total": "132.10",
            "currency": "NGN",
        },
    )
    assert paid.status_code == 200, paid.text
    assert client.get(f"{BATCHES}/eligible?manual=false", headers=headers).json()["total"] == 0
    sending = client.get("/api/v1/admin/payout-lines?state=sending&limit=1", headers=headers).json()
    assert sending["total"] == 2 and len(sending["items"]) == 1
    assert sending["items"][0]["automatic"] is False
    assert sending["items"][0]["sent_at"] is not None
    mine = client.get(
        f"/api/v1/admin/payout-lines?state=sending&driver_profile_id={graphs[0].profile.id}",
        headers=headers,
    ).json()["items"]
    assert [(line["amount"], line["trip_count"], line["weeks"]) for line in mine] == [
        ("125.10", 1, row["weeks"])
    ]
    position = client.get(f"{BATCHES}/campaigns/{graphs[0].campaign.id}/position", headers=headers)
    assert position.status_code == 200
    [item] = position.json()["items"]
    assert (item["reserved"], item["cash_paid"]) == ("125.10", "0.00")
    assert position.json()["external_blockers"]

    driver_headers = auth_headers(client, graphs[0].driver.email)
    for path in (
        "/payout-batches/eligible",
        "/payout-lines?state=sending",
        f"/payout-batches/campaigns/{graphs[0].campaign.id}/position",
    ):
        assert client.get(f"/api/v1/admin{path}", headers=driver_headers).status_code == 403


@pytest.mark.parametrize("taken", ["0.00", "30.00", "100.00"])
def test_a_failed_payment_counts_everywhere_until_nothing_of_it_is_owed(
    db_client, db_sessionmaker, taken
) -> None:
    """REQ-346 round 3 A3: the badge, the Overview and the list agree. Its pay is in To
    pay again, less any correction since; paying it, or a correction that takes all of
    it, ends the failure and closes its alert."""
    db, client = db_sessionmaker, db_client
    install_automatic(db)
    graph = build_graph(db, f"failed-{uuid4().hex[:8]}")
    fake = FakeDisbursementAdapter()
    client.app.dependency_overrides[get_disbursement_adapter] = lambda: fake
    _, line, _ = in_session(db, lambda s: sent_payment(s, graph, fake))
    provider_says(db, fake, line.id, "failed")

    async def alert(session):
        # The scan raises this for an automatic run's failed payment.
        session.add(
            PayoutAutomaticAlert(
                kind="failed_payment",
                dedupe_key=uuid4().hex,
                detail={},
                line_id=line.id,
                batch_id=line.batch_id,
                driver_profile_id=graph.profile.id,
            )
        )

    in_session(db, alert)
    headers = auth_headers(client, graph.admin.email)

    def read(path, **params):
        response = client.get(f"/api/v1/admin{path}", headers=headers, params=params)
        assert response.status_code == 200, response.text
        return response.json()

    def counts():
        [source] = [
            row for row in read("/overview-summary")["sources"] if row["id"] == "failed_payments"
        ]
        return (
            read("/badge-summary")["source_counts"]["failed_payments"],
            source["count"],
            read("/payout-lines", state="failed")["total"],
        )

    assert counts() == (1, 1, 1)
    # The failed payment's own alert is never a second Problems row.
    assert read("/payouts/automatic/alerts")["items"] == []

    if Decimal(taken):
        add_adjustment(db, graph, taken, entry_type="reversal")
    left = f"{Decimal('100.00') - Decimal(taken):.2f}"
    if taken != "100.00":
        [failed] = read("/payout-lines", state="failed")["items"]
        assert (failed["amount"], failed["still_owed"]) == ("100.00", left)
        [row] = read("/payout-batches/eligible", manual="true")["items"]
        assert row["amount"] == left
        assert counts() == (1, 1, 1)
        sent = client.post(
            f"{BATCHES}/pay",
            headers=headers,
            json={
                "request_id": str(uuid4()),
                "driver_profile_ids": [str(graph.profile.id)],
                "expected_total": left,
                "currency": "NGN",
            },
        )
        assert sent.status_code == 200, sent.text
        assert [row.amount for row in lines(db)] == [Decimal("100.00"), Decimal(left)]
        [sending] = read("/payout-lines", state="sending")["items"]
        assert (sending["amount"], sending["still_owed"]) == (left, None)
    assert counts() == (0, 0, 0)
    in_session(db, scan_automatic_payout_alerts)
    [closed] = fetch(db, PayoutAutomaticAlert)
    assert closed.resolved_at is not None
