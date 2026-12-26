"""REQ-413 (D233): the wrap is fitted within 72 hours of the driver accepting."""

import asyncio
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from conftest import auth_headers, create_test_user, fetch_user_by_email
from database_guards import lift_guards
from invoice_helpers import approve_funding, pay
from sqlalchemy import update
from test_campaign_assignments import (
    PASSWORD,
    create_assignment_ready_graph,
    create_postgres_offer,
)
from test_installation_evidence import evidence_payload
from test_receipt_allocations import _accepted_terms

from app.models.campaign import Campaign
from app.models.campaign_assignment import CampaignAssignment
from app.services.billing import authority
from app.services.billing.authority import (
    production_block,
    production_can_start,
    record_expedited_production_waiver,
    record_production_start,
)
from app.services.billing.common import (
    EXPEDITED_WAIVER_WORDING,
    EXPEDITED_WAIVER_WORDING_HASH,
    EXPEDITED_WAIVER_WORDING_VERSION,
)

JOBS = "/api/v1/admin/campaign-assignments"
DRIVER_JOBS = "/api/v1/driver/campaign-assignments"


def _staff(client, maker, department: str) -> dict[str, str]:
    user = create_test_user(
        maker,
        email=f"fit-{department}-{uuid4().hex[:6]}@example.com",
        password=PASSWORD,
        staff_departments=[department],
    )
    return auth_headers(client, user.email, PASSWORD)


def _accepted_job(client, maker, settings, *, tag: str = "a", accept: bool = True):
    admin, campaign, driver, profile, vehicle = create_assignment_ready_graph(
        maker,
        admin_email=f"fit-admin-{tag}@example.com",
        advertiser_email=f"fit-owner-{tag}@example.com",
        driver_email=f"fit-driver-{tag}@example.com",
        plate_number=f"FIT-{tag}",
    )
    job_id = create_postgres_offer(maker, settings, admin, campaign, profile, vehicle)
    headers = auth_headers(client, driver.email, PASSWORD)
    if accept:
        accepted = client.post(f"{DRIVER_JOBS}/{job_id}/accept", headers=headers, json={})
        assert accepted.status_code == 200, accepted.text
    return SimpleNamespace(
        id=job_id,
        admin=admin,
        owner=fetch_user_by_email(maker, f"fit-owner-{tag}@example.com"),
        campaign=campaign,
        driver=driver,
        headers=headers,
    )


def _set(maker, model, row_id: UUID, **values) -> None:
    async def write() -> None:
        async with maker() as session:
            await lift_guards(session, model)
            await session.execute(update(model).where(model.id == row_id).values(**values))
            await session.commit()

    asyncio.run(write())


def _run(maker, work):
    async def run():
        async with maker() as session:
            result = await work(session)
            await session.commit()
            return result

    return asyncio.run(run())


def _pay(maker, job):
    """The whole price, and an approval that covers the job."""

    async def work(session):
        terms = await _accepted_terms(
            session,
            campaign=job.campaign,
            admin=job.admin,
            owner=job.owner,
            reference=f"FIT-{uuid4().hex[:6]}",
            amount="1000000000.00",
        )
        await pay(session, terms=terms, admin=job.admin)
        await approve_funding(
            session, campaign_id=job.campaign.id, admin=job.admin, limit="900000000.00"
        )

    return _run(maker, work)


def _waive_the_window(maker, job):
    return _run(
        maker,
        lambda session: record_expedited_production_waiver(
            session,
            campaign_id=job.campaign.id,
            actor_user_id=job.owner.id,
            wording_version=EXPEDITED_WAIVER_WORDING_VERSION,
            accepted_wording=EXPEDITED_WAIVER_WORDING,
            accepted_wording_hash=EXPEDITED_WAIVER_WORDING_HASH,
        ),
    )


def _start_production(maker, job, waiver_id=None):
    return _run(
        maker,
        lambda session: record_production_start(
            session, campaign_id=job.campaign.id, actor_user_id=job.admin.id, waiver_id=waiver_id
        ),
    )


def _to_fit(client, headers) -> list[dict]:
    """The list, which always holds what the count counts."""
    response = client.get(JOBS, headers=headers, params={"attention": "jobs_to_fit"})
    assert response.status_code == 200, response.text
    badge = client.get("/api/v1/admin/badge-summary", headers=headers).json()
    assert response.json()["total"] == badge["source_counts"]["jobs_to_fit"]
    return response.json()["items"]


def _driver_view(client, job) -> dict | None:
    one = client.get(f"{DRIVER_JOBS}/{job.id}", headers=job.headers).json()["fitting"]
    (listed,) = client.get(DRIVER_JOBS, headers=job.headers).json()["items"]
    assert listed["fitting"] == one
    return one


def _send_photos(client, maker, job) -> str:
    sent = client.post(
        f"{DRIVER_JOBS}/{job.id}/installation-evidence",
        headers=job.headers,
        json=evidence_payload(maker, driver_id=job.driver.id),
    )
    assert sent.status_code == 201, sent.text
    return sent.json()["id"]


def test_the_time_is_fixed_and_the_block_is_shown_beside_it(
    db_client, db_sessionmaker, settings, monkeypatch
) -> None:
    client, maker = db_client, db_sessionmaker
    operations = _staff(client, maker, "operations")
    job = _accepted_job(client, maker, settings)
    accepted_at = datetime.now(UTC) - timedelta(hours=10)
    _set(maker, CampaignAssignment, job.id, accepted_at=accepted_at)
    fit_by = accepted_at + timedelta(hours=72)

    def staff_view() -> tuple[bool, str | None]:
        (row,) = _to_fit(client, operations)
        # Never moved by a payment, the window, production or a new end date.
        assert datetime.fromisoformat(row["fitting"]["fit_by"]) == fit_by
        return row["fitting"]["late"], row["held_up_by"] or row["fitting"]["block"]

    # Accepted before the advertiser paid: the driver hears nothing about money.
    assert staff_view() == (False, "payment")
    assert _driver_view(client, job) == {"state": "not_ready", "fit_by": None}

    _pay(maker, job)
    assert staff_view() == (False, "cancellation_window")
    assert _driver_view(client, job) == {"state": "not_ready", "fit_by": None}

    real_clock = authority.database_clock

    async def next_day(session):
        return await real_clock(session) + timedelta(hours=25)

    monkeypatch.setattr(authority, "database_clock", next_day)
    # Nothing but staff holds it up now, so the driver gets the time.
    assert staff_view() == (False, "not_started")
    ready = _driver_view(client, job)
    assert ready is not None and ready["state"] == "waiting"
    _start_production(maker, job)
    monkeypatch.undo()
    # Started production can't start again, and that is not a block.
    assert staff_view() == (False, None)
    waiting = _driver_view(client, job)
    assert waiting is not None and waiting["state"] == "waiting"
    assert datetime.fromisoformat(waiting["fit_by"]) == fit_by

    _set(maker, Campaign, job.campaign.id, end_at=datetime.now(UTC) + timedelta(days=400))
    assert staff_view() == (False, None)

    accepted_at = datetime.now(UTC) - timedelta(hours=73)
    fit_by = accepted_at + timedelta(hours=72)
    _set(maker, CampaignAssignment, job.id, accepted_at=accepted_at)
    assert staff_view() == (True, None)
    assert _driver_view(client, job) == {"state": "late", "fit_by": None}


def test_a_blocked_job_can_be_late_and_the_late_ones_come_first(
    db_client, db_sessionmaker, settings
) -> None:
    client, maker = db_client, db_sessionmaker
    operations = _staff(client, maker, "operations")
    # Paid before the driver accepted; the late one was never paid.
    paid = _accepted_job(client, maker, settings, tag="paid", accept=False)
    _pay(maker, paid)
    assert _to_fit(client, operations) == []  # an offer is not a job yet
    assert (
        client.post(f"{DRIVER_JOBS}/{paid.id}/accept", headers=paid.headers, json={}).status_code
        == 200
    )
    late = _accepted_job(client, maker, settings, tag="late")
    _set(
        maker,
        CampaignAssignment,
        late.id,
        accepted_at=datetime.now(UTC) - timedelta(hours=72, seconds=1),
    )
    rows = _to_fit(client, operations)
    assert [
        (row["id"], row["fitting"]["late"], row["held_up_by"], row["fitting"]["block"])
        for row in rows
    ] == [
        (str(late.id), True, "payment", None),
        (str(paid.id), False, None, "cancellation_window"),
    ]
    # Blocked and late: the driver is told only that the campaign isn't ready.
    assert _driver_view(client, late) == {"state": "not_ready", "fit_by": None}


def test_sent_photos_take_the_job_out_and_only_a_rejection_brings_it_back(
    db_client, db_sessionmaker, settings
) -> None:
    client, maker = db_client, db_sessionmaker
    operations = _staff(client, maker, "operations")
    compliance = _staff(client, maker, "compliance")
    job = _accepted_job(client, maker, settings)

    def review(photos: str, decision: str) -> None:
        response = client.post(
            f"/api/v1/admin/installation-evidence/{photos}/{decision}",
            headers=compliance,
            json={"reason": "Blurred"} if decision == "reject" else {},
        )
        assert response.status_code == 200, response.text

    (before,) = _to_fit(client, operations)
    first = _send_photos(client, maker, job)
    assert _to_fit(client, operations) == []
    assert _driver_view(client, job) is None

    review(first, "reject")
    (back,) = _to_fit(client, operations)
    assert back["fitting"] == before["fitting"]  # the payment comes first
    assert back["held_up_by"] == "payment"
    _pay(maker, job)
    waiver = _waive_the_window(maker, job)
    (back,) = _to_fit(client, operations)
    assert back["fitting"]["block"] == "not_started"  # the next step is theirs
    _start_production(maker, job, waiver_id=waiver.id)
    (back,) = _to_fit(client, operations)
    assert back["fitting"] == {**before["fitting"], "block": "photos_rejected"}
    # The job says the same outside the list, and nothing once it is fitted.
    (listed,) = client.get(JOBS, headers=operations, params={"scope": "current"}).json()["items"]
    assert listed["fitting"] == back["fitting"]
    assert _driver_view(client, job) is not None

    review(_send_photos(client, maker, job), "approve")
    assert _to_fit(client, operations) == []
    # A later rejected set leaves the earlier approval as it is.
    review(_send_photos(client, maker, job), "reject")
    assert _to_fit(client, operations) == []
    assert _driver_view(client, job) is None


@pytest.mark.parametrize("ending", ["withdrawn", "campaign_cancelled", "campaign_ended"])
def test_a_job_that_is_over_is_not_waiting_to_be_fitted(
    db_client, db_sessionmaker, settings, ending
) -> None:
    client, maker = db_client, db_sessionmaker
    operations = _staff(client, maker, "operations")
    job = _accepted_job(client, maker, settings)
    assert len(_to_fit(client, operations)) == 1
    if ending == "withdrawn":
        cancelled = client.post(
            f"{JOBS}/{job.id}/cancel", headers=operations, json={"reason": "Car sold"}
        )
        assert cancelled.status_code == 200, cancelled.text
    elif ending == "campaign_cancelled":
        _set(maker, Campaign, job.campaign.id, status="cancelled")
    else:
        _set(maker, Campaign, job.campaign.id, end_at=datetime.now(UTC) - timedelta(minutes=1))
    assert _to_fit(client, operations) == []
    assert _driver_view(client, job) is None


def test_only_operations_is_given_the_fitting_work(db_client, db_sessionmaker) -> None:
    client, maker = db_client, db_sessionmaker
    for department in ("operations", "super_admin", "compliance", "finance", "customer_service"):
        badge = client.get(
            "/api/v1/admin/badge-summary", headers=_staff(client, maker, department)
        ).json()
        assert ("jobs_to_fit" in badge["source_counts"]) == (
            department in {"operations", "super_admin"}
        ), department


def test_production_block_reads_the_start_rule(db_client, db_sessionmaker, settings) -> None:
    client, maker = db_client, db_sessionmaker

    def state(job) -> tuple[str | None, bool]:
        async def read(session):
            return (
                await production_block(session, campaign_id=job.campaign.id),
                await production_can_start(session, campaign_id=job.campaign.id),
            )

        return _run(maker, read)

    # Paid today, with the advertiser's waiver of the 24 hours: nothing blocks it.
    waived = _accepted_job(client, maker, settings, tag="waived")
    _pay(maker, waived)
    assert state(waived) == ("cancellation_window", False)
    waiver = _waive_the_window(maker, waived)
    assert state(waived) == ("not_started", True)

    _start_production(maker, waived, waiver_id=waiver.id)
    assert state(waived) == (None, False)
