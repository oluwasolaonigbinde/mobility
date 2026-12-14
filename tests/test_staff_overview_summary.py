"""REQ-346 B9 (R5/R6): Super Admin overview figures from stored data."""

import asyncio
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from uuid import uuid4

import pytest
from conftest import (
    auth_headers,
    create_test_campaign,
    create_test_campaign_assignment,
    create_test_driver_profile,
    create_test_organization,
    create_test_trip_session,
    create_test_user,
    create_test_vehicle,
)
from sqlalchemy import event, select, update
from sqlalchemy.exc import SQLAlchemyError
from test_mny03a_earnings_release import build_graph
from test_payout_recoveries import seed_debt
from test_trip_analytics import add_pings

from app.models.billing import PaymentReceipt, ReceiptLifecycleEvent
from app.models.campaign import Campaign, CampaignStatus
from app.models.campaign_assignment import CampaignAssignment, CampaignAssignmentStatus
from app.models.disbursement import PayoutBatchLine, PayoutLineReconciliationEvent
from app.models.driver import DriverOnboardingStatus
from app.models.driver_application import DriverApplication
from app.models.payout import EarningsLedgerEntry
from app.models.trip import TripSessionStatus
from app.models.user import UserRole, UserStatus
from app.models.vehicle import VehicleStatus
from app.services import payout_balances, staff_overview
from app.services.admin_worklist_reads import applicants
from app.services.payout_balances import allocate_payout_recovery, lock_driver_money_scope
from app.services.staff_overview import lagos_month_utc_range, overview_summary

PASSWORD = "long-secure-password"
# 00:30 on 1 December in Lagos is still 30 November in UTC.
NOW = datetime(2026, 11, 30, 23, 30, tzinfo=UTC)
LAGOS_DECEMBER_START = datetime(2026, 11, 30, 23, 0, tzinfo=UTC)


@pytest.mark.parametrize(
    ("day", "start", "end"),
    [
        (
            date(2026, 12, 1),
            datetime(2026, 11, 30, 23, tzinfo=UTC),
            datetime(2026, 12, 31, 23, tzinfo=UTC),
        ),
        (
            date(2027, 1, 31),
            datetime(2026, 12, 31, 23, tzinfo=UTC),
            datetime(2027, 1, 31, 23, tzinfo=UTC),
        ),
        (
            date(2028, 2, 29),
            datetime(2028, 1, 31, 23, tzinfo=UTC),
            datetime(2028, 2, 29, 23, tzinfo=UTC),
        ),
    ],
)
def test_lagos_month_is_a_half_open_utc_range(day, start, end) -> None:
    assert lagos_month_utc_range(day) == (start, end)


def test_an_empty_platform_reads_zero_not_unavailable(db_client, db_sessionmaker) -> None:
    owner = create_test_user(db_sessionmaker, email="owner@example.com", password=PASSWORD)
    finance = create_test_user(
        db_sessionmaker, email="fin@example.com", password=PASSWORD, staff_departments=["finance"]
    )
    response = db_client.get(
        "/api/v1/admin/overview-summary", headers=auth_headers(db_client, owner.email, PASSWORD)
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["currency"] == "NGN"
    assert body["figures"] == {
        "active_campaigns": 0,
        "cars_drove_today": 0,
        "cars_on_jobs": 0,
        "received_this_month": "0.00",
        "paid_to_drivers_this_month": "0.00",
        "owed_by_advertisers": "0.00",
        "owed_to_drivers": "0.00",
        "owed_to_drivers_on_hold": "0.00",
    }
    assert len(body["sources"]) == 27
    assert {source["count"] for source in body["sources"]} == {0}
    assert body["attention"] == []
    assert body["pipelines"]["campaigns"] == dict.fromkeys(
        ("in_review", "approved", "active", "paused", "ended"), 0
    )
    assert body["pipelines"]["drivers"] == dict.fromkeys(
        ("applied", "approved", "available", "on_a_job"), 0
    )

    refused = db_client.get(
        "/api/v1/admin/overview-summary", headers=auth_headers(db_client, finance.email, PASSWORD)
    )
    assert refused.status_code == 403
    assert refused.json()["error"]["code"] == "FORBIDDEN_DEPARTMENT"


def _receipt(maker, *, organization_id, actor_id, amount, currency, confirmed_at, reversed_at=None):
    async def create() -> None:
        async with maker() as session:
            receipt = PaymentReceipt(
                organization_id=organization_id,
                method="manual_transfer",
                provider="bank_transfer",
                external_transaction_id=uuid4().hex,
                amount=Decimal(amount),
                currency=currency,
                payer_name="Acme Ads",
                evidence_reference=uuid4().hex,
                observed_at=confirmed_at - timedelta(hours=1),
            )
            session.add(receipt)
            await session.flush()
            events = [
                ("recorded", 1, confirmed_at - timedelta(hours=1)),
                ("confirmed", 2, confirmed_at),
            ]
            if reversed_at is not None:
                events.append(("reversed", 3, reversed_at))
            for status, sequence, occurred_at in events:
                session.add(
                    ReceiptLifecycleEvent(
                        receipt_id=receipt.id,
                        status=status,
                        sequence_number=sequence,
                        occurred_at=occurred_at,
                        actor_user_id=actor_id,
                    )
                )
                await session.flush()
            await session.commit()

    asyncio.run(create())


def _driver(maker, name, *, onboarding, user_status):
    user = create_test_user(
        maker, email=f"{name}@example.com", role=UserRole.DRIVER, user_status=user_status
    )
    profile = create_test_driver_profile(maker, user_id=user.id, onboarding_status=onboarding)
    # An Active car: with no application this staff-added driver can work on it
    # (D187). With only a pending car an Active driver needs renewal (D221).
    vehicle = create_test_vehicle(
        maker,
        driver_profile_id=profile.id,
        plate_number=f"LAG-{name}",
        vehicle_status=VehicleStatus.ACTIVE,
    )
    return profile, vehicle


def _summary(maker) -> dict:
    async def read() -> dict:
        async with maker() as session:
            return await overview_summary(session, now=NOW)

    return asyncio.run(read())


def test_figures_follow_their_definitions_at_the_lagos_boundaries(
    postgis_db_sessionmaker, monkeypatch
) -> None:
    maker = postgis_db_sessionmaker
    owner = create_test_user(maker, email="owner@example.com")
    organization, _ = create_test_organization(maker, name="Overview Ads")
    campaigns = {}
    for name, status, end_at in (
        ("open-ended", CampaignStatus.ACTIVE, None),
        # Far-future end: the driver-stage rule reads the real clock.
        ("running", CampaignStatus.ACTIVE, NOW + timedelta(days=36500)),
        ("past-end", CampaignStatus.ACTIVE, NOW),  # end_at <= now: ended, not active
        ("in-review", CampaignStatus.PENDING_REVIEW, None),
        ("paused", CampaignStatus.PAUSED, None),
        # Stored paused but past its end date: ended, not paused (D118).
        ("paused-past-end", CampaignStatus.PAUSED, NOW - timedelta(days=30)),
    ):
        campaigns[name] = create_test_campaign(
            maker,
            organization_id=organization.id,
            created_by_user_id=owner.id,
            name=name,
            campaign_status=status,
            end_at=end_at,
        )

    async def age_ended_pause() -> None:
        # Older than the real pause, so it would win "oldest waiting" if counted.
        async with maker() as session:
            await session.execute(
                update(Campaign)
                .where(Campaign.id == campaigns["paused-past-end"].id)
                .values(updated_at=NOW - timedelta(days=54))
            )
            await session.commit()

    asyncio.run(age_ended_pause())

    receipt = {"organization_id": organization.id, "actor_id": owner.id}
    _receipt(maker, **receipt, amount="1000.00", currency="NGN", confirmed_at=LAGOS_DECEMBER_START)
    _receipt(
        maker,
        **receipt,
        amount="500.00",
        currency="NGN",
        confirmed_at=LAGOS_DECEMBER_START - timedelta(seconds=1),  # still November in Lagos
    )
    _receipt(
        maker,
        **receipt,
        amount="200.00",
        currency="NGN",
        confirmed_at=LAGOS_DECEMBER_START + timedelta(minutes=5),
        reversed_at=LAGOS_DECEMBER_START + timedelta(minutes=10),
    )
    _receipt(maker, **receipt, amount="300.00", currency="USD", confirmed_at=NOW)

    working, working_car = _driver(
        maker, "working", onboarding=DriverOnboardingStatus.ACTIVE, user_status=UserStatus.ACTIVE
    )
    _driver(maker, "free", onboarding=DriverOnboardingStatus.ACTIVE, user_status=UserStatus.ACTIVE)
    setup, _ = _driver(
        maker, "setup", onboarding=DriverOnboardingStatus.ACTIVE, user_status=UserStatus.INVITED
    )
    # Staff-added, no application yet: on the applicants list, so "applied".
    _driver(maker, "new", onboarding=DriverOnboardingStatus.PENDING, user_status=UserStatus.INVITED)

    async def apply() -> None:
        # A pending application linked to an active profile keeps that person
        # in "applied" only, never in a later stage too.
        async with maker() as session:
            session.add(
                DriverApplication(
                    user_id=setup.user_id,
                    driver_profile_id=setup.id,
                    status="pending",
                    status_reference_sha256="a" * 64,
                    email="setup@example.com",
                    full_name="Setup Applicant",
                    service_city="Abuja",
                    country_code="NG",
                )
            )
            await session.commit()

    asyncio.run(apply())
    create_test_campaign_assignment(
        maker,
        campaign_id=campaigns["running"].id,
        driver_profile_id=working.id,
        vehicle_id=working_car.id,
        assigned_by_user_id=owner.id,
        assignment_status=CampaignAssignmentStatus.ACTIVE,
        accepted_at=NOW - timedelta(days=2),
        activated_at=NOW - timedelta(days=1),
    )

    summary = _summary(maker)
    figures = summary["figures"]
    assert figures["active_campaigns"] == 2
    assert figures["received_this_month"] == "1000.00"
    assert figures["cars_on_jobs"] == 1
    assert summary["pipelines"]["campaigns"] == {
        "in_review": 1,
        "approved": 0,
        "active": 2,
        "paused": 1,
        "ended": 2,
    }
    # Four people, each in exactly one stage; "applied" equals the applicants list.
    assert summary["pipelines"]["drivers"] == {
        "applied": 2,
        "approved": 0,
        "available": 1,
        "on_a_job": 1,
    }

    async def lists() -> int:
        async with maker() as session:
            _, applicant_total = await applicants(session, q=None, limit=50, offset=0)
            return applicant_total

    assert asyncio.run(lists()) == 2
    sources = {source["id"]: source for source in summary["sources"]}
    assert sources["campaigns"]["count"] == 1
    # REQ-346 round 2: no operational pause source; a paused campaign with no
    # budget pause is not Finance's work either.
    assert "paused" not in sources
    assert sources["budget_paused"]["count"] == 0

    # A figure that cannot be read is unavailable (null), never 0; the rest still read.
    async def broken(_session):
        raise SQLAlchemyError("simulated read failure")

    monkeypatch.setattr(staff_overview, "_cars_on_jobs", broken)
    degraded = _summary(maker)
    assert degraded["figures"]["cars_on_jobs"] is None
    assert degraded["figures"]["active_campaigns"] == 2
    assert degraded["figures"]["received_this_month"] == "1000.00"


def test_paid_to_drivers_counts_the_month_the_line_success_was_applied(db_sessionmaker) -> None:
    """R5: the line's recorded application time decides the month, not when the
    reconciliation event's transaction started."""
    graph = build_graph(db_sessionmaker, f"paid-month-{uuid4().hex[:8]}")

    async def exercise() -> None:
        async with db_sessionmaker() as session:
            funding, december_credit = await seed_debt(session, graph, deduction="0")
            _, november_credit = await seed_debt(
                session, graph, funding=funding, cash="2500.00", deduction="0"
            )
            _, second_december_credit = await seed_debt(
                session, graph, funding=funding, cash="1500.00", deduction="0"
            )
            minute = timedelta(minutes=1)
            for credit, event_created_at, applied_at in (
                # Event written just before Lagos midnight, success applied after it.
                (december_credit, LAGOS_DECEMBER_START - minute, LAGOS_DECEMBER_START),
                # A second December payment, so Paid > This month has two pages of rows.
                (second_december_credit, LAGOS_DECEMBER_START, LAGOS_DECEMBER_START + minute),
                # The reverse: applied in November, event row stamped in December.
                (november_credit, LAGOS_DECEMBER_START, LAGOS_DECEMBER_START - minute),
            ):
                line = await session.scalar(
                    select(PayoutBatchLine).where(PayoutBatchLine.ledger_entry_id == credit.id)
                )
                line.reconciled_at = applied_at
                session.add(
                    PayoutLineReconciliationEvent(
                        line_id=line.id,
                        provider_event_id=f"evt-{uuid4().hex}",
                        source="poll",
                        outcome="succeeded",
                        evidence_fingerprint="c" * 64,
                        provider_occurred_at=applied_at,
                        applied=True,
                        created_at=event_created_at,
                    )
                )
            await session.flush()
            paid = staff_overview._paid_to_drivers_this_month
            assert await paid(session, NOW) == "11500.00"
            assert await paid(session, NOW - timedelta(hours=1)) == "2500.00"  # 30 Nov in Lagos
            # REQ-359 K1: the figure equals Paid > This month summed across every page.
            from app.services.payout_operations import payout_line_rows

            pages = [
                await payout_line_rows(
                    session, state="paid", month="this", now=NOW, limit=1, offset=offset
                )
                for offset in (0, 1, 2)
            ]
            assert [page["total"] for page in pages] == [2, 2, 2]
            assert [len(page["items"]) for page in pages] == [1, 1, 0]
            items = [item for page in pages for item in page["items"]]
            assert {item["amount"] for item in items} == {Decimal("10000.00"), Decimal("1500.00")}
            listed = sum((item["amount"] for item in items), Decimal("0"))
            assert staff_overview._money(listed) == await paid(session, NOW) == "11500.00"

    asyncio.run(exercise())


def test_owed_to_drivers_reads_bounded_groups_of_whole_trips(db_sessionmaker, monkeypatch) -> None:
    """Grouping keeps each canonical balance read's bind parameters bounded and
    gives the same totals as one unbatched read, including a recovery offset
    funded by one trip for another."""
    graph = build_graph(db_sessionmaker, f"owed-groups-{uuid4().hex[:8]}")

    async def exercise() -> None:
        async with db_sessionmaker() as session:
            funding, source = await seed_debt(session, graph, payable="40.00")
            await lock_driver_money_scope(
                session, driver_profile_id=graph.profile.id, currency="NGN"
            )
            await allocate_payout_recovery(
                session,
                entry=funding,
                payable=Decimal("40.00"),
                request_id=uuid4(),
                actor_user_id=graph.admin.id,
            )
            await session.flush()

            entries = (
                await session.scalars(
                    select(EarningsLedgerEntry).where(EarningsLedgerEntry.currency == "NGN")
                )
            ).all()
            unbatched = await payout_balances.trip_money_positions(session, entries)
            assert funding.trip_session_id != source.trip_session_id
            assert unbatched[(source.trip_session_id, "NGN")].offsets_received == Decimal("40.00")
            assert unbatched[(funding.trip_session_id, "NGN")].offsets_funded == Decimal("40.00")
            expected = staff_overview._money(
                sum(
                    (p.not_released + p.unpaid_authority for p in unbatched.values()),
                    Decimal("0"),
                )
            )
            assert await staff_overview._owed_to_drivers(session) == (expected, "0.00")

            groups: list[set] = []
            real = payout_balances.trip_money_positions

            async def spy(session, group):
                groups.append({entry.trip_session_id for entry in group})
                return await real(session, group)

            parameter_counts: list[int] = []

            def count(_conn, _cursor, _statement, parameters, _context, _executemany):
                parameter_counts.append(len(parameters or ()))

            monkeypatch.setattr(payout_balances, "trip_money_positions", spy)
            monkeypatch.setattr(staff_overview, "OWED_TO_DRIVERS_GROUP_ENTRIES", 1)
            engine = session.bind.sync_engine
            event.listen(engine, "before_cursor_execute", count)
            try:
                assert await staff_overview._owed_to_drivers(session) == (expected, "0.00")
            finally:
                event.remove(engine, "before_cursor_execute", count)
            # One complete trip per read; the two sides of the offset are read apart.
            assert sorted(len(group) for group in groups) == [1] * len(unbatched)
            assert set().union(*groups) == {trip for trip, _ in unbatched}
            assert max(parameter_counts) <= 8

    asyncio.run(exercise())


def test_cars_that_drove_today_use_the_lagos_day(postgis_db_sessionmaker) -> None:
    """Real trips and pings: a car counts on the Lagos day it sent a ping, once
    however many trips it drove. Both cars are on running jobs (REQ-359 K3)."""
    maker = postgis_db_sessionmaker
    car_a = build_graph(maker, f"drove-a-{uuid4().hex[:8]}")
    car_b = build_graph(maker, f"drove-b-{uuid4().hex[:8]}")

    async def run_jobs() -> None:
        async with maker() as session:
            for car in (car_a, car_b):
                await session.execute(
                    update(Campaign)
                    .where(Campaign.id == car.campaign.id)
                    .values(status=CampaignStatus.ACTIVE)
                )
                await session.execute(
                    update(CampaignAssignment)
                    .where(CampaignAssignment.id == car.assignment.id)
                    .values(status=CampaignAssignmentStatus.ACTIVE)
                )
            await session.commit()

    asyncio.run(run_jobs())
    second_trip = create_test_trip_session(
        maker,
        assignment_id=car_a.assignment.id,
        campaign_id=car_a.campaign.id,
        driver_profile_id=car_a.profile.id,
        vehicle_id=car_a.vehicle.id,
        started_by_user_id=car_a.driver.id,
        trip_status=TripSessionStatus.SEALED,
        started_at=LAGOS_DECEMBER_START + timedelta(minutes=5),
        ended_at=LAGOS_DECEMBER_START + timedelta(minutes=20),
    )
    minute = timedelta(minutes=1)
    # Car A: two trips just after Lagos midnight (1 December).
    add_pings(maker, trip_id=car_a.trip.id, points=[(LAGOS_DECEMBER_START + minute, 9.0, 7.0, 5.0)])
    add_pings(
        maker,
        trip_id=second_trip.id,
        points=[(LAGOS_DECEMBER_START + 10 * minute, 9.1, 7.1, 5.0)],
        idempotency_key="second-trip",
    )
    # Car B: one trip just before Lagos midnight (30 November).
    add_pings(maker, trip_id=car_b.trip.id, points=[(LAGOS_DECEMBER_START - minute, 9.2, 7.2, 5.0)])

    async def drove(now: datetime) -> int:
        async with maker() as session:
            return await staff_overview._cars_drove_today(session, now)

    async def both() -> tuple[int, int]:
        return await drove(NOW), await drove(LAGOS_DECEMBER_START - 30 * minute)

    # 1 December: car A once (two trips); 30 November: car B only.
    assert asyncio.run(both()) == (1, 1)
    assert car_a.vehicle.id != car_b.vehicle.id
