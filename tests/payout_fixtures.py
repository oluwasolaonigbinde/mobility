"""Shared signed-evidence and weekly-pay test setup."""

import asyncio
import hashlib
import json
import secrets
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from types import SimpleNamespace
from uuid import uuid4

from conftest import (
    create_test_campaign,
    create_test_campaign_assignment,
    create_test_campaign_creative,
    create_test_campaign_zone,
    create_test_driver_profile,
    create_test_organization,
    create_test_trip_session,
    create_test_user,
    create_test_vehicle,
    fetch_earnings_ledger_entries,
    fetch_payout_calculations,
)
from database_guards import guards_lifted, lift_guards
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import async_sessionmaker
from test_trip_processing import FUTURE, PASSWORD, PAST, add_pings, build_graph, run_pipeline

from app.adapters.crypto import EnvelopeCryptoProvider
from app.adapters.disbursement import FakeDisbursementAdapter
from app.core import clock
from app.core.config import get_settings
from app.core.security import hash_password
from app.models.campaign import Campaign, CampaignStatus, CreativeStatus
from app.models.campaign_assignment import CampaignAssignment, CampaignAssignmentStatus
from app.models.campaign_zone import CampaignZone, CampaignZoneType
from app.models.disbursement import (
    CARDVERT_AUTOMATIC_PAYOUT_ACTOR_EMAIL,
    CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID,
    CARDVERT_AUTOMATIC_PAYOUT_ACTOR_NAME,
    PayoutAutomaticControl,
    PayoutBatch,
    PayoutBatchLine,
    PayoutLineEntry,
    PayoutSubmissionIntent,
)
from app.models.driver import DriverOnboardingStatus, DriverProfile
from app.models.fraud_dispute import FraudDispute
from app.models.impression import ImpressionEstimate
from app.models.payee import Payee, PayeeBankAccount, PayeeBankAccountVersion
from app.models.payout import (
    AssignmentRuleBinding,
    CampaignPayoutRule,
    CampaignPayoutRuleRevision,
    EarningsLedgerEntry,
    PayoutCalculation,
)
from app.models.route_replay import RouteReplaySignature, RouteReplayStatus
from app.models.trip import TripSession, TripSessionStatus
from app.models.trip_analytics import FraudFlag, TripAnalytics
from app.models.user import User, UserRole
from app.models.vehicle import VehicleStatus
from app.schemas.campaign_assignments import CampaignAssignmentTransition
from app.schemas.disbursements import PayRow
from app.seeds.demo_authority import DEMO_WEEKLY_AMOUNT_NAIRA
from app.services.automatic_payouts import run_automatic_payouts, set_automatic_payouts_paused
from app.services.campaign_assignments import (
    accept_driver_assignment,
    build_offer_terms,
    canonical_offer_terms_sha256,
    frozen_zone_geometry_hash,
    resolved_eligibility_snapshot,
)
from app.services.campaign_zones import geometry_expression
from app.services.disbursements import (
    find_due_payout_submission_intent_ids,
    ingest_payout_provider_webhook,
    pay_drivers,
    process_payout_provider_event,
    process_payout_submission_intent,
    queue_driver_payments,
)
from app.services.fraud_assessments import (
    assess_trip_fraud,
    load_current_detection_flags,
    load_current_successful_assessment,
    route_replay_assessment_facts,
)
from app.services.payees import (
    VerifiedBankAccountDetails,
    add_verified_bank_account_version,
    create_driver_payee,
)
from app.services.payout_adjustments import record_negative_adjustment
from app.services.payout_balances import TripMoneyPosition, trip_money_positions
from app.services.payout_eligibility import (
    D39_STOP_OVERLAY,
    PAYOUT_V5,
    STATIONARY_POLICY_D39,
)
from app.services.payout_rule_serialization import (
    database_clock,
)
from app.services.payout_selection import (
    DriverPay,
    ReadyEntry,
    payout_accounts,
    ready_driver_pay,
)
from app.services.payouts.common import lagos_day_for
from app.services.payouts.engine import calculate_trip_payout
from app.services.payouts.read import driver_earnings_summary
from app.services.route_replay import route_replay_config_fingerprint
from app.services.trip_analytics import analytics_output_fingerprint
from app.services.trip_evidence import sign_manifest_receipt
from app.services.trip_processing import find_unprocessed_trips

TRIP_START = datetime(2026, 7, 20, 8, 0, tzinfo=UTC)
TRIP_END = TRIP_START + timedelta(minutes=30)
WEEK = TRIP_START.date()  # A Monday: it starts the pay week.
# 02:00 in Lagos on the Monday after that week, when its pay is due.
PAY_DAY = datetime(2026, 7, 27, 1, 0, tzinfo=UTC)
SUNDAY_NIGHT = datetime(2026, 7, 26, 22, 45, tzinfo=UTC)  # 23:45 in Lagos
PAST_EFFECTIVE = datetime(2026, 1, 1, tzinfo=UTC)
BASE_LAT = 6.45
BASE_LON = 3.40


def moving_points(
    start: datetime,
    *,
    minutes: int = 30,
    step_seconds: int = 30,
    accuracy: float = 10.0,
    lon: float = BASE_LON,
) -> list[tuple[datetime, float, float, float]]:
    # ~90 m per 30 s (~11 km/h): moving under the stay-point rule.
    return [
        (
            start + timedelta(seconds=second),
            BASE_LAT + (second // step_seconds) * 0.00081,
            lon,
            accuracy,
        )
        for second in range(0, minutes * 60 + 1, step_seconds)
    ]


def deactivate_rules(db_sessionmaker, campaign_id) -> None:
    async def deactivate() -> None:
        async with db_sessionmaker() as session:
            rules = (
                await session.execute(
                    select(CampaignPayoutRule).where(CampaignPayoutRule.campaign_id == campaign_id)
                )
            ).scalars()
            for rule in rules:
                rule.status = "inactive"
            await session.commit()

    asyncio.run(deactivate())


def calculate(db_sessionmaker, trip_id, settings, **kwargs):
    async def run():
        async with db_sessionmaker() as session:
            result = await calculate_trip_payout(
                session,
                trip_id=trip_id,
                payout_rule_id=kwargs.get("payout_rule_id"),
                metadata={"source": "test"},
                settings=settings,
                now=kwargs.get("now"),
                strict_staleness=kwargs.get("strict_staleness", True),
            )
            await session.commit()
            return result

    return asyncio.run(run())


def resign_signed_v2_manifest_receipt(db_sessionmaker, settings, trip_id) -> None:
    async def resign() -> None:
        async with db_sessionmaker() as session:
            await lift_guards(session, TripSession)
            trip = await session.get(TripSession, trip_id)
            sign_manifest_receipt(trip, settings)
            await session.commit()

    asyncio.run(resign())


def driver_totals(db_sessionmaker, settings, user_id):
    async def run():
        async with db_sessionmaker() as session:
            summary = await driver_earnings_summary(
                session, user_id=user_id, currency=None, settings=settings
            )
            return summary.totals_by_currency[0]

    return asyncio.run(run())


def build_offered_graph(db_sessionmaker, tag: str) -> SimpleNamespace:
    """build_graph twin with an OFFERED assignment and no trip yet, so the
    accept service (the binding writer) can be exercised end-to-end."""
    admin = create_test_user(db_sessionmaker, email=f"admin-{tag}@example.com", password=PASSWORD)
    advertiser = create_test_user(
        db_sessionmaker,
        email=f"advertiser-{tag}@example.com",
        password=PASSWORD,
        role=UserRole.ADVERTISER,
    )
    organization, _ = create_test_organization(
        db_sessionmaker, name=f"Org {tag}", owner_user_id=advertiser.id
    )
    campaign = create_test_campaign(
        db_sessionmaker,
        organization_id=organization.id,
        created_by_user_id=advertiser.id,
        campaign_status=CampaignStatus.ACTIVE,
        start_at=PAST,
        end_at=FUTURE,
    )
    creative = create_test_campaign_creative(
        db_sessionmaker,
        campaign_id=campaign.id,
        creative_status=CreativeStatus.APPROVED,
    )
    target_zone = create_test_campaign_zone(
        db_sessionmaker,
        campaign_id=campaign.id,
        created_by_user_id=admin.id,
    )
    driver = create_test_user(
        db_sessionmaker, email=f"driver-{tag}@example.com", password=PASSWORD, role=UserRole.DRIVER
    )
    profile = create_test_driver_profile(
        db_sessionmaker,
        user_id=driver.id,
        onboarding_status=DriverOnboardingStatus.ACTIVE,
        license_number=f"DRV-{tag}",
    )
    vehicle = create_test_vehicle(
        db_sessionmaker,
        driver_profile_id=profile.id,
        plate_number=f"V3-{tag[:10].upper()}",
        vehicle_status=VehicleStatus.ACTIVE,
    )
    assignment = create_test_campaign_assignment(
        db_sessionmaker,
        campaign_id=campaign.id,
        driver_profile_id=profile.id,
        vehicle_id=vehicle.id,
        assigned_by_user_id=admin.id,
        assignment_status=CampaignAssignmentStatus.OFFERED,
    )
    return SimpleNamespace(
        admin=admin,
        driver=driver,
        campaign=campaign,
        profile=profile,
        vehicle=vehicle,
        assignment=assignment,
        creative=creative,
        target_zone=target_zone,
    )


def add_target_zone(
    db_sessionmaker,
    *,
    campaign_id,
    created_by_user_id,
    name: str,
    lat_min: float,
    lat_max: float,
    lon_min: float = 3.30,
    lon_max: float = 3.50,
    zone_type: str = CampaignZoneType.TARGET.value,
) -> CampaignZone:
    async def create() -> CampaignZone:
        async with db_sessionmaker() as session:
            zone = CampaignZone(
                campaign_id=campaign_id,
                created_by_user_id=created_by_user_id,
                name=name,
                zone_type=zone_type,
                geom=geometry_expression(
                    json.dumps(
                        {
                            "type": "Polygon",
                            "coordinates": [
                                [
                                    [lon_min, lat_min],
                                    [lon_max, lat_min],
                                    [lon_max, lat_max],
                                    [lon_min, lat_max],
                                    [lon_min, lat_min],
                                ]
                            ],
                        }
                    )
                ),
                zone_metadata={},
            )
            session.add(zone)
            await session.commit()
            await session.refresh(zone)
            return zone

    return asyncio.run(create())


def fetch_bindings(db_sessionmaker) -> list[AssignmentRuleBinding]:
    async def fetch() -> list[AssignmentRuleBinding]:
        async with db_sessionmaker() as session:
            result = await session.execute(
                select(AssignmentRuleBinding).order_by(AssignmentRuleBinding.bound_at)
            )
            return list(result.scalars().all())

    return asyncio.run(fetch())


def accept_assignment(db_sessionmaker, settings, *, user_id, assignment_id):
    async def run():
        async with db_sessionmaker() as session:
            assignment = await accept_driver_assignment(
                session,
                user_id=user_id,
                assignment_id=assignment_id,
                payload=CampaignAssignmentTransition(),
                settings=settings,
            )
            await session.commit()
            return assignment

    return asyncio.run(run())


def materialize_offer(
    db_sessionmaker,
    settings,
    graph,
    *,
    legacy_top_level_currency_only: bool = False,
    null_payout_currency: bool = False,
    nested_payout_currency: str | None = None,
) -> None:
    """Populate the new immutable offer snapshot after test revisions exist."""

    async def run() -> None:
        async with db_sessionmaker() as session:
            assignment = await session.get(CampaignAssignment, graph.assignment.id)
            campaign = await session.get(Campaign, graph.campaign.id)
            profile = await session.get(DriverProfile, graph.profile.id)
            now = await database_clock(session)
            terms, fingerprint = await build_offer_terms(
                session,
                campaign=campaign,
                driver_profile=profile,
                now=now,
                creative_id=graph.creative.id,
                settings=settings,
            )
            if legacy_top_level_currency_only:
                terms["payout"].pop("currency")
            elif null_payout_currency:
                terms["payout"]["currency"] = None
            elif nested_payout_currency is not None:
                terms["payout"]["currency"] = nested_payout_currency
            if (
                legacy_top_level_currency_only
                or null_payout_currency
                or nested_payout_currency is not None
            ):
                fingerprint = canonical_offer_terms_sha256(terms)
            await lift_guards(session, CampaignAssignment)
            assignment.offer_terms = terms
            assignment.offer_terms_sha256 = fingerprint
            assignment.expires_at = FUTURE - timedelta(days=1)
            await session.commit()

    asyncio.run(run())


def delete_money_rows(db_sessionmaker, trip_id) -> None:
    """Test-only reset so the deterministic computation can be re-run
    (calculations are write-once in production)."""

    async def run() -> None:
        async with db_sessionmaker() as session:
            await lift_guards(session, EarningsLedgerEntry)
            await session.execute(
                delete(EarningsLedgerEntry).where(EarningsLedgerEntry.trip_session_id == trip_id)
            )
            await lift_guards(session, PayoutCalculation)
            await session.execute(
                delete(PayoutCalculation).where(PayoutCalculation.trip_session_id == trip_id)
            )
            await session.commit()

    asyncio.run(run())


def create_payout_rule(db, *, campaign_id, admin_id, rule_status="active") -> CampaignPayoutRule:
    async def create():
        async with db() as session:
            rule = CampaignPayoutRule(
                campaign_id=campaign_id,
                created_by_user_id=admin_id,
                formula_version=PAYOUT_V5,
                status=rule_status,
                currency="NGN",
                rule_metadata={},
            )
            session.add(rule)
            await session.commit()
            await session.refresh(rule)
            return rule

    return asyncio.run(create())


def create_payout_revision(
    db,
    *,
    campaign_id,
    rule_id,
    admin_id,
    number=1,
    effective_from=None,
    weekly_amount_naira=DEMO_WEEKLY_AMOUNT_NAIRA,
):
    async def create():
        async with db() as session:
            revision = CampaignPayoutRuleRevision(
                campaign_id=campaign_id,
                payout_rule_id=rule_id,
                revision_number=number,
                effective_from=effective_from or PAST_EFFECTIVE + timedelta(days=number),
                weekly_amount_naira=Decimal(weekly_amount_naira),
                currency="NGN",
                eligibility_params=dict(D39_STOP_OVERLAY),
                formula_version=PAYOUT_V5,
                reason="synthetic test revision",
                created_by_user_id=admin_id,
            )
            session.add(revision)
            await session.commit()
            await session.refresh(revision)
            return revision

    return asyncio.run(create())


def insert_payout_binding(db, settings, *, assignment_id, revision, zone_ids=()):
    async def create():
        async with db() as session:
            binding = await add_payout_binding(
                session, assignment_id=assignment_id, revision=revision, zone_ids=zone_ids
            )
            await session.commit()
            await session.refresh(binding)
            return binding

    return asyncio.run(create())


async def add_payout_binding(session, *, assignment_id, revision, zone_ids=()):
    campaign = await session.get(Campaign, revision.campaign_id)
    target_rows = (
        await session.execute(
            select(CampaignZone.id, func.ST_AsText(CampaignZone.geom))
            .where(CampaignZone.id.in_(list(zone_ids)))
            .order_by(CampaignZone.id)
        )
    ).all()
    exclusion_rows = (
        await session.execute(
            select(CampaignZone.id, func.ST_AsText(CampaignZone.geom)).where(
                CampaignZone.campaign_id == revision.campaign_id,
                CampaignZone.zone_type == CampaignZoneType.EXCLUSION.value,
            )
        )
    ).all()
    binding = AssignmentRuleBinding(
        assignment_id=assignment_id,
        revision_id=revision.id,
        currency=revision.currency,
        weekly_amount_naira=revision.weekly_amount_naira,
        eligibility_params=revision.eligibility_params,
        resolved_eligibility_params=resolved_eligibility_snapshot(revision.eligibility_params),
        formula_version=PAYOUT_V5,
        premium_zone_ids=[str(row[0]) for row in target_rows],
        premium_zone_geometry_hash=frozen_zone_geometry_hash(target_rows),
        premium_zone_geometry_wkts=[str(row[1]) for row in target_rows],
        exclusion_zone_ids=[str(row[0]) for row in exclusion_rows],
        exclusion_zone_geometry_hash=frozen_zone_geometry_hash(exclusion_rows),
        exclusion_zone_geometry_wkts=[str(row[1]) for row in exclusion_rows],
        stationary_policy_marker=STATIONARY_POLICY_D39,
        campaign_window_start_at=campaign.start_at,
        campaign_window_end_at=campaign.end_at,
        campaign_window_frozen=True,
        bound_at=datetime.now(UTC),
    )
    session.add(binding)
    await session.flush()
    return binding


async def record_job_terms(session, graph) -> None:
    """The accepted terms of the graph's job: pay is sent only for a job that has them."""
    if await session.scalar(
        select(AssignmentRuleBinding.id).where(
            AssignmentRuleBinding.assignment_id == graph.assignment.id
        )
    ):
        return
    of_campaign = {"campaign_id": graph.campaign.id, "created_by_user_id": graph.admin.id}
    rule = CampaignPayoutRule(
        **of_campaign, formula_version=PAYOUT_V5, status="inactive", currency="NGN"
    )
    session.add(rule)
    await session.flush()
    revision = CampaignPayoutRuleRevision(
        **of_campaign,
        payout_rule_id=rule.id,
        revision_number=1,
        effective_from=PAST_EFFECTIVE,
        weekly_amount_naira=DEMO_WEEKLY_AMOUNT_NAIRA,
        currency="NGN",
        eligibility_params=dict(D39_STOP_OVERLAY),
        formula_version=PAYOUT_V5,
        reason="synthetic test revision",
    )
    session.add(revision)
    await session.flush()
    await add_payout_binding(session, assignment_id=graph.assignment.id, revision=revision)


def build_payout_graph(db, settings, tag, *, started_at=TRIP_START, ended_at=TRIP_END, **overrides):
    graph = build_graph(db, tag, started_at=started_at, ended_at=ended_at)
    graph.rule = create_payout_rule(db, campaign_id=graph.campaign.id, admin_id=graph.admin.id)
    graph.zone = add_target_zone(
        db,
        campaign_id=graph.campaign.id,
        created_by_user_id=graph.admin.id,
        name="Target",
        lat_min=6.40,
        lat_max=6.60,
    )
    graph.revision = create_payout_revision(
        db,
        campaign_id=graph.campaign.id,
        rule_id=graph.rule.id,
        admin_id=graph.admin.id,
        **overrides,
    )
    graph.binding = insert_payout_binding(
        db,
        settings,
        assignment_id=graph.assignment.id,
        revision=graph.revision,
        zone_ids=[graph.zone.id],
    )
    return graph


def build_job(db, settings, tag, **overrides):
    """A running job whose tests drive their own trips; the graph's one is weeks old."""
    earlier = TRIP_START - timedelta(days=28)
    graph = build_payout_graph(
        db, settings, tag, started_at=earlier, ended_at=earlier + timedelta(minutes=30), **overrides
    )
    graph.trip = None
    return graph


def add_trip(db, settings, graph, *, started_at, minutes=30, assignment=None, vehicle=None):
    return create_test_trip_session(
        db,
        assignment_id=(assignment or graph.assignment).id,
        campaign_id=graph.campaign.id,
        driver_profile_id=graph.profile.id,
        vehicle_id=(vehicle or graph.vehicle).id,
        started_by_user_id=graph.driver.id,
        trip_status=TripSessionStatus.SEALED,
        started_at=started_at,
        ended_at=started_at + timedelta(minutes=minutes),
    )


def drive(db, settings, trip, *, minutes=30, key=None, lon=BASE_LON):
    points = moving_points(trip.started_at, minutes=minutes, lon=lon)
    add_pings(db, trip_id=trip.id, points=points, idempotency_key=key or f"drive-{trip.id}")
    result = run_pipeline(db, trip.id, settings)
    assert result.overall == "completed"
    return [(p[0], p[1], p[2]) for p in points]


def calculations_by_trip(db) -> dict:
    return {calc.trip_session_id: calc for calc in fetch_payout_calculations(db)}


def ledger_total(db) -> Decimal:
    """Every pay entry not voided, reversals taken off."""
    return sum(
        (
            -entry.amount if entry.entry_type == "reversal" else entry.amount
            for entry in fetch_earnings_ledger_entries(db)
            if entry.status != "voided"
        ),
        Decimal("0.00"),
    )


def second_campaign(db, settings, graph, **overrides) -> SimpleNamespace:
    """The same driver's job on another campaign, with another car."""
    campaign = create_test_campaign(
        db,
        organization_id=graph.campaign.organization_id,
        created_by_user_id=graph.campaign.created_by_user_id,
        name=f"Second {graph.campaign.id}",
        campaign_status=CampaignStatus.ACTIVE,
        start_at=PAST,
        end_at=FUTURE,
    )
    vehicle = create_test_vehicle(
        db,
        driver_profile_id=graph.profile.id,
        plate_number=f"S{uuid4().hex[:8].upper()}",
        vehicle_status=VehicleStatus.ACTIVE,
    )
    assignment = create_test_campaign_assignment(
        db,
        campaign_id=campaign.id,
        driver_profile_id=graph.profile.id,
        vehicle_id=vehicle.id,
        assigned_by_user_id=graph.admin.id,
        assignment_status=CampaignAssignmentStatus.ACTIVE,
        activated_at=graph.assignment.activated_at,
    )
    zone = create_test_campaign_zone(db, campaign_id=campaign.id, created_by_user_id=graph.admin.id)
    rule = create_payout_rule(db, campaign_id=campaign.id, admin_id=graph.admin.id)
    revision = create_payout_revision(
        db, campaign_id=campaign.id, rule_id=rule.id, admin_id=graph.admin.id, **overrides
    )
    binding = insert_payout_binding(
        db, settings, assignment_id=assignment.id, revision=revision, zone_ids=[zone.id]
    )
    return SimpleNamespace(
        **{
            **vars(graph),
            "campaign": campaign,
            "vehicle": vehicle,
            "assignment": assignment,
            "zone": zone,
            "rule": rule,
            "revision": revision,
            "binding": binding,
            "trip": None,
        }
    )


def area_points(started_at: datetime, seconds: int) -> list[tuple[datetime, float, float, float]]:
    """Steady driving up and down the test area for the whole time, one point
    every two minutes: every second counts."""
    points = []
    for offset in [*range(0, seconds, 120), seconds]:
        step = round(offset / 120) % 80
        lat = 6.42 + 0.004 * min(step, 80 - step)
        points.append((started_at + timedelta(seconds=offset), lat, BASE_LON, 10.0))
    return points


def work(db, settings, graph, started_at, seconds, *, overall="completed") -> SimpleNamespace:
    """A sealed trip of exactly this much time in the area, run through the worker."""
    trip = create_test_trip_session(
        db,
        assignment_id=graph.assignment.id,
        campaign_id=graph.campaign.id,
        driver_profile_id=graph.profile.id,
        vehicle_id=graph.vehicle.id,
        started_by_user_id=graph.driver.id,
        trip_status=TripSessionStatus.SEALED,
        started_at=started_at,
        ended_at=started_at + timedelta(seconds=seconds),
    )
    add_pings(
        db,
        trip_id=trip.id,
        points=area_points(started_at, seconds),
        idempotency_key=f"work-{trip.id}",
    )
    result = run_pipeline(db, trip.id, settings)
    assert result.overall == overall, result
    return SimpleNamespace(id=trip.id, trip=trip, result=result)


def set_trip(db, trip_id, **values) -> None:
    async def run() -> None:
        async with db() as session:
            await lift_guards(session, TripSession)
            await session.execute(
                update(TripSession).where(TripSession.id == trip_id).values(**values)
            )
            await session.commit()

    asyncio.run(run())


def sweep(db, settings) -> None:
    """One pass of the worker's sweep: every unfinished trip, in its own order."""

    async def due():
        async with db() as session:
            return await find_unprocessed_trips(session, limit=100, settings=settings)

    for trip_id in asyncio.run(due()):
        run_pipeline(db, trip_id, settings)


# --- paying ---------------------------------------------------------------------


def in_session(db, work, *, now=None):
    """Run `await work(session)`, commit and return its result, on a clock set to `now`."""

    async def go():
        async with db() as session:
            result = await work(session)
            await session.commit()
            return result

    if now is None:
        return asyncio.run(go())
    with clock.use_clock(lambda: now):
        return asyncio.run(go())


def fetch(db, model, *where):
    async def read(session):
        return list(await session.scalars(select(model).where(*where)))

    return in_session(db, read)


def execute(db, statement) -> None:
    async def run(session):
        await lift_guards(session, statement.table)
        await session.execute(statement)

    in_session(db, run)


def entry_for(db, trip_id) -> EarningsLedgerEntry:
    """The trip's own pay, not its corrections."""
    [entry] = fetch(
        db,
        EarningsLedgerEntry,
        EarningsLedgerEntry.trip_session_id == trip_id,
        EarningsLedgerEntry.entry_type == "trip_payout",
    )
    return entry


def install_automatic(db, *, actor_status: str = "disabled") -> None:
    async def create(session):
        password_hash = hash_password(secrets.token_urlsafe(48))
        session.add(
            User(
                id=CARDVERT_AUTOMATIC_PAYOUT_ACTOR_ID,
                email=CARDVERT_AUTOMATIC_PAYOUT_ACTOR_EMAIL,
                password_hash=password_hash,
                full_name=CARDVERT_AUTOMATIC_PAYOUT_ACTOR_NAME,
                role="admin",
                status=actor_status,
            )
        )
        await session.flush()
        session.add(
            PayoutAutomaticControl(
                id=1,
                paused=False,
                actor_password_fingerprint=hashlib.sha256(password_hash.encode()).hexdigest(),
            )
        )

    in_session(db, create)


def pause(db, graph, *, paused=True, reason="Bank holiday check") -> None:
    in_session(
        db,
        lambda session: set_automatic_payouts_paused(
            session, paused=paused, reason=reason, actor_user_id=graph.admin.id
        ),
    )


async def add_bank_account(session, graph, *, account_number="0123456789") -> None:
    """A checked bank account for the driver; a later call replaces it."""
    payee, _ = await create_driver_payee(
        session, driver_profile_id=graph.profile.id, actor_user_id=graph.admin.id
    )
    await add_verified_bank_account_version(
        session,
        payee_id=payee.id,
        details=VerifiedBankAccountDetails(
            account_name="Ada Batch", account_number=account_number, bank_code="058"
        ),
        verification_reference=f"synthetic-provider-evidence-{uuid4().hex}",
        actor_user_id=graph.admin.id,
        crypto=EnvelopeCryptoProvider(keys={1: b"e" * 32}, active_key_version=1),
    )


def add_payee(db, graph, **account) -> None:
    in_session(db, lambda session: add_bank_account(session, graph, **account))


def release_all(db) -> None:
    execute(
        db,
        update(EarningsLedgerEntry)
        .where(EarningsLedgerEntry.status == "pending")
        .values(status="available"),
    )


def clean_graph(db, settings, tag, *, payee=True, **terms):
    """A driver with one driven, priced and released trip and a checked bank account."""
    graph = build_payout_graph(db, settings, tag, **terms)
    # Its own road: two drivers on one route at one time are flagged as a replay.
    drive(db, settings, graph.trip, lon=BASE_LON + 0.001 * len(fetch(db, TripSession)))
    release_all(db)
    if payee:
        add_payee(db, graph)
    return graph


def _copy(row, **changes):
    values = {
        attribute.key: getattr(row, attribute.key)
        for attribute in row.__mapper__.column_attrs
        if attribute.key not in {"id", "created_at", "updated_at"}
    }
    return type(row)(id=uuid4(), **{**values, **changes})


async def _of_trip(session, model, trip_id):
    return await session.scalar(select(model).where(model.trip_session_id == trip_id))


async def copy_check(session, checked, trip) -> TripAnalytics:
    """The checked trip's analytics and passed fraud check, for this trip."""
    analytics = _copy(
        await _of_trip(session, TripAnalytics, checked.id),
        trip_session_id=trip.id,
        started_at=trip.started_at,
        ended_at=trip.ended_at,
        computed_at=trip.ended_at,
    )
    session.add(analytics)
    await session.flush()
    signature = _copy(
        await _of_trip(session, RouteReplaySignature, checked.id),
        trip_session_id=trip.id,
        trip_analytics_id=analytics.id,
        computed_at=trip.ended_at,
        source_analytics_fingerprint=analytics_output_fingerprint(analytics),
    )
    session.add(signature)
    await session.flush()
    await assess_trip_fraud(
        session,
        analytics=analytics,
        flags=[],
        settings=get_settings(),
        now=trip.ended_at,
        upstream_facts={"route_replay": route_replay_assessment_facts(signature)},
    )
    return analytics


def copy_trips(db, graph, starts, *, amount="1000.00") -> list:
    """The graph's priced and released trip again at each of these times, with this pay."""
    day_values = {"distance_m_by_day": 10000, "amount_by_day": amount}

    async def create(session):
        source = await session.get(TripSession, graph.trip.id)
        views = await _of_trip(session, ImpressionEstimate, source.id)
        calculation = await _of_trip(session, PayoutCalculation, source.id)
        entry = await session.scalar(
            select(EarningsLedgerEntry).where(
                EarningsLedgerEntry.payout_calculation_id == calculation.id
            )
        )
        trips = []
        for start in starts:
            end = start + (source.ended_at - source.started_at)
            trip = _copy(source, started_at=start, ended_at=end, sealed_at=end)
            session.add(trip)
            await session.flush()
            analytics = await copy_check(session, source, trip)
            scope = {"trip_session_id": trip.id, "trip_analytics_id": analytics.id}
            estimate = _copy(views, **scope)
            session.add(estimate)
            await session.flush()
            day = lagos_day_for(start).isoformat()
            priced = _copy(
                calculation,
                **scope,
                **{key: {day: value} for key, value in day_values.items()},
                impression_estimate_id=estimate.id,
                gross_payout=Decimal(amount),
                final_payout=Decimal(amount),
                payout_metadata={**calculation.payout_metadata, "seconds_by_day": {day: 1800}},
            )
            session.add(priced)
            await session.flush()
            session.add(
                _copy(
                    entry,
                    trip_session_id=trip.id,
                    payout_calculation_id=priced.id,
                    amount=Decimal(amount),
                    occurred_at=end,
                    status="available",
                )
            )
            trips.append(trip)
        return trips

    return in_session(db, create)


def add_adjustment(
    db, graph, amount, *, trip=None, entry_type="adjustment", status="available"
) -> EarningsLedgerEntry:
    """More pay for the trip, or less with `entry_type="reversal"`, already released."""
    trip = trip or graph.trip

    async def create(session):
        entry = EarningsLedgerEntry(
            driver_profile_id=graph.profile.id,
            driver_user_id=graph.driver.id,
            campaign_id=trip.campaign_id,
            trip_session_id=trip.id,
            vehicle_id=trip.vehicle_id,
            entry_type=entry_type,
            status=status,
            amount=Decimal(amount),
            currency="NGN",
            occurred_at=trip.ended_at,
            ledger_metadata={
                "amount_by_day": {lagos_day_for(trip.started_at).isoformat(): str(amount)}
            },
        )
        session.add(entry)
        await session.flush()
        return entry

    return in_session(db, create)


def deduct(db, graph, amount, *, trip=None) -> EarningsLedgerEntry:
    """Finance's deduction from the trip's pay."""
    trip = trip or graph.trip
    credits = fetch(
        db,
        EarningsLedgerEntry,
        EarningsLedgerEntry.trip_session_id == trip.id,
        EarningsLedgerEntry.entry_type != "reversal",
    )
    source = min(credits, key=lambda entry: entry.entry_type != "trip_payout")
    return in_session(
        db,
        lambda session: record_negative_adjustment(
            session,
            source_entry_id=source.id,
            request_id=uuid4(),
            amount=Decimal(amount),
            currency="NGN",
            reason="Checked deduction",
            actor_user_id=graph.admin.id,
        ),
    )


def add_dispute(db, graph, flag) -> FraudDispute:
    async def create(session):
        dispute = FraudDispute(
            fraud_flag_id=flag.id,
            driver_profile_id=graph.profile.id,
            submitted_by_user_id=graph.driver.id,
            message="Synthetic dispute.",
        )
        session.add(dispute)
        await session.flush()
        return dispute

    return in_session(db, create)


async def raise_flag(session, trip) -> FraudFlag:
    """An open flag, on a session that may already hold the trip."""
    analytics_id = await session.scalar(
        select(TripAnalytics.id).where(TripAnalytics.trip_session_id == trip.id)
    )
    flag = FraudFlag(
        trip_session_id=trip.id,
        trip_analytics_id=analytics_id,
        assignment_id=trip.assignment_id,
        campaign_id=trip.campaign_id,
        driver_profile_id=trip.driver_profile_id,
        vehicle_id=trip.vehicle_id,
        flag_type="impossible_speed",
        severity="low",
        status="open",
        description="Synthetic review evidence.",
        evidence={"test": True},
        detected_at=TRIP_START,
    )
    session.add(flag)
    await session.flush()
    return flag


def add_flag(db, graph, *, trip=None, flag_status="dismissed") -> FraudFlag:
    flag = in_session(db, lambda session: raise_flag(session, trip or graph.trip))
    if flag_status != "open":
        review_flag(db, graph, flag, flag_status)
    return flag


def review_flag(db, graph, flag, flag_status="dismissed") -> None:
    execute(
        db,
        update(FraudFlag)
        .where(FraudFlag.id == flag.id)
        .values(
            status=flag_status,
            reviewed_by_user_id=graph.admin.id,
            reviewed_at=TRIP_START + timedelta(hours=2),
            resolution_note="Synthetic review.",
        ),
    )


def run_week(db, settings, *, adapter=None, now=PAY_DAY) -> dict:
    """The automatic run."""
    return asyncio.run(
        run_automatic_payouts(
            db, settings=settings, adapter=adapter or FakeDisbursementAdapter(), now=now
        )
    )


async def pay_rows(session, driver_ids) -> list[PayRow]:
    """Finance's To pay rows of these drivers, as Pay sends them back."""
    ready = await ready_driver_pay(
        session, now=clock.now(), settings=get_settings(), driver_ids=driver_ids
    )
    return [
        PayRow(
            driver_profile_id=pay.driver_profile_id,
            payee_id=pay.payee_version.payee_id,
            bank_account_version_id=pay.account_version.id,
            amount=pay.amount,
        )
        for pay in ready
    ]


async def ready_total(session, driver_ids) -> Decimal:
    """What Finance's To pay list shows for these drivers."""
    return sum((row.amount for row in await pay_rows(session, driver_ids)), Decimal("0.00"))


async def pay_row(session, graph, amount, *, payee_of=None) -> PayRow:
    """The row a person read: `amount` for the driver's jobs to the newest account of the
    driver, or of the fleet `payee_of`, whether or not it can be paid now."""
    payee_id, account_id = (
        await session.execute(
            select(PayeeBankAccount.payee_id, PayeeBankAccountVersion.id)
            .join(
                PayeeBankAccountVersion,
                PayeeBankAccountVersion.bank_account_id == PayeeBankAccount.id,
            )
            .join(Payee, Payee.id == PayeeBankAccount.payee_id)
            .where(Payee.subject_id == (payee_of or graph.profile.id))
            .order_by(PayeeBankAccountVersion.version.desc())
            .limit(1)
        )
    ).one()
    return PayRow(
        driver_profile_id=graph.profile.id,
        payee_id=payee_id,
        bank_account_version_id=account_id,
        amount=Decimal(amount),
    )


def sent_rows(listed) -> list[dict]:
    """Rows read from the To pay list, as the page sends them to Pay."""
    return [{field: row[field] for field in PayRow.model_fields} for row in listed]


async def pay_ready(
    session, *graphs, rows=None, request_id=None, expected=None, currency="NGN", adapter=None
) -> dict:
    """Finance's Pay by the first graph's admin: these `rows`, one driver's own pay of
    `expected`, or all these drivers can be sent."""
    if expected is not None:
        [graph] = graphs
        rows = [await pay_row(session, graph, expected)]
    elif rows is None:
        rows = await pay_rows(session, [graph.profile.id for graph in graphs])
    return await pay_drivers(
        session,
        request_id=request_id or uuid4(),
        rows=rows,
        currency=currency,
        actor_user_id=graphs[0].admin.id,
        adapter=adapter or FakeDisbursementAdapter(),
    )


def pay(db, *graphs, now=PAY_DAY, **request) -> dict:
    return in_session(db, lambda session: pay_ready(session, *graphs, **request), now=now)


def send_due(db, settings, fake) -> list[str]:
    """One pass of the sending sweep; the outcome of each payment that was due."""

    async def go():
        async with db() as session:
            due = await find_due_payout_submission_intent_ids(session, settings=settings)
        return [
            await process_payout_submission_intent(
                db, intent_id=intent_id, adapter=fake, settings=settings
            )
            for intent_id in due
        ]

    return asyncio.run(go())


def expire_claims(db) -> None:
    """The worker that claimed a payment to send died: its claim has run out."""
    execute(
        db,
        update(PayoutSubmissionIntent)
        .where(PayoutSubmissionIntent.state == "claimed")
        .values(claim_expires_at=datetime.now(UTC) - timedelta(seconds=1)),
    )


def webhook(fake, line, outcome, *, at=PAY_DAY, event_id=None, reason=None) -> dict:
    """A signed webhook about the payment: "succeeded", "failed" or "reversed"."""
    payload = json.dumps(
        {
            "provider_transfer_reference": line.provider_transfer_reference,
            "provider_event_id": event_id or f"evt-{uuid4().hex}",
            "outcome": "succeeded" if outcome == "succeeded" else "failed",
            "occurred_at": at.isoformat(),
            "provider_event_type": f"transfer.{outcome}",
            "provider_reference": f"ref-{line.id}",
            "amount": f"{line.amount:.2f}",
            "currency": line.currency,
            "failure_reason": reason,
        }
    ).encode()
    return {"payload": payload, "signature": fake.sign_webhook(payload), "adapter": fake}


def look_up_says(fake, line, outcome, *, event_id=None, at=PAY_DAY, reason=None) -> None:
    """What the provider answers when asked about the payment."""
    reference = line.provider_transfer_reference
    fake.set_poll_result(
        provider_transfer_reference=reference,
        provider_event_id=event_id or f"evt-{uuid4().hex}",
        outcome=outcome,
        occurred_at=at,
    )
    fake.poll_results[reference] = replace(fake.poll_results[reference], failure_reason=reason)


async def receive_webhook(session, *args, **kwargs):
    """The webhook, stored and applied: the attempt that processed it."""
    event, _ = await ingest_payout_provider_webhook(session, **webhook(*args, **kwargs))
    return await process_payout_provider_event(session, event_id=event.id)


def provider_says(db, fake, line_id, outcome, **kwargs):
    async def go(session):
        line = await session.get(PayoutBatchLine, line_id)
        return await receive_webhook(session, fake, line, outcome, **kwargs)

    return in_session(db, go)


def lines(db, *where) -> list[SimpleNamespace]:
    """The payments, oldest first, with what each holds: `paid` is {trip id: amount}."""

    async def read(session):
        result = []
        for line in await session.scalars(
            select(PayoutBatchLine).where(*where).order_by(PayoutBatchLine.created_at)
        ):
            paid: dict = {}
            for trip_id, amount in (
                await session.execute(
                    select(EarningsLedgerEntry.trip_session_id, PayoutLineEntry.amount)
                    .join(
                        PayoutLineEntry, PayoutLineEntry.ledger_entry_id == EarningsLedgerEntry.id
                    )
                    .where(PayoutLineEntry.line_id == line.id)
                )
            ).tuples():
                paid[trip_id] = paid.get(trip_id, Decimal("0")) + amount
            result.append(
                SimpleNamespace(
                    id=line.id,
                    status=line.status,
                    amount=line.amount,
                    void_reason=line.void_reason,
                    driver=line.driver_profile_id,
                    week=line.lagos_week_start,
                    batch_id=line.batch_id,
                    payee=line.payee_id,
                    paid=paid,
                )
            )
        return result

    return in_session(db, read)


def intent_of(db, line_id) -> PayoutSubmissionIntent:
    [intent] = fetch(
        db, PayoutSubmissionIntent, PayoutSubmissionIntent.payout_batch_line_id == line_id
    )
    return intent


# --- pay without a priced trip: a graph of test_mny03a_earnings_release --------------------


async def price_at_nothing(session, trip, analytics_id) -> None:
    """The trip's first pay is worked out, at ₦0, so any other pay on it is an adjustment.
    A trip still waiting for its first pay holds its driver back on Mondays (D231)."""
    if await _of_trip(session, PayoutCalculation, trip.id) is not None:
        return
    scope = {
        "trip_session_id": trip.id,
        "trip_analytics_id": analytics_id,
        "assignment_id": trip.assignment_id,
        "campaign_id": trip.campaign_id,
        "driver_profile_id": trip.driver_profile_id,
        "vehicle_id": trip.vehicle_id,
    }
    views = await _of_trip(session, ImpressionEstimate, trip.id)
    if views is None:
        views = ImpressionEstimate(
            **scope,
            formula_version=get_settings().impression_formula_version,
            status="insufficient_data",
            quality_multiplier=1,
            fraud_adjustment_multiplier=1,
            confidence_score=0,
            estimated_at=trip.ended_at,
        )
        session.add(views)
        await session.flush()
    rule_id = await session.scalar(
        select(CampaignPayoutRuleRevision.payout_rule_id)
        .join(
            AssignmentRuleBinding,
            AssignmentRuleBinding.revision_id == CampaignPayoutRuleRevision.id,
        )
        .where(AssignmentRuleBinding.assignment_id == trip.assignment_id)
    )
    session.add(
        PayoutCalculation(
            **scope,
            impression_estimate_id=views.id,
            payout_rule_id=rule_id,
            status="insufficient_data",
            currency="NGN",
            eligible_seconds=0,
            distance_m_by_day={},
            amount_by_day={},
            excluded_seconds_by_reason={},
            inputs_fingerprint="synthetic-zero-pay",
            calculated_at=trip.ended_at,
            payout_metadata={"seconds_by_day": {}},
        )
    )
    await session.flush()


async def seed_released_pay(session, graph, *, amount="100.00") -> EarningsLedgerEntry:
    """Released pay on the graph's trip, whose fraud check is current, to a driver with a
    checked bank account."""
    settings = get_settings()
    await record_job_terms(session, graph)
    await price_at_nothing(
        session, await session.get(TripSession, graph.trip.id), graph.analytics.id
    )
    current = await load_current_successful_assessment(
        session, trip_id=graph.trip.id, settings=settings
    )
    if not current.current:
        analytics = await session.get(TripAnalytics, graph.analytics.id)
        signature = await session.scalar(
            select(RouteReplaySignature).where(
                RouteReplaySignature.trip_session_id == graph.trip.id
            )
        )
        if signature is None:
            signature = RouteReplaySignature(
                trip_session_id=graph.trip.id,
                trip_analytics_id=analytics.id,
                status=RouteReplayStatus.COMPUTED.value,
                detector_version=settings.route_replay_detector_version,
                detector_config_fingerprint=route_replay_config_fingerprint(settings),
                source_analytics_fingerprint=analytics_output_fingerprint(analytics),
                payload_fingerprint="a" * 64,
                normalized_fingerprint="b" * 64,
                point_count=3,
                error_code=None,
                computed_at=graph.analytics.computed_at,
            )
            session.add(signature)
            await session.flush()
        await assess_trip_fraud(
            session,
            analytics=analytics,
            flags=await load_current_detection_flags(session, analytics=analytics),
            settings=settings,
            now=graph.analytics.computed_at,
            upstream_facts={"route_replay": route_replay_assessment_facts(signature)},
        )
    if await session.scalar(select(Payee.id).where(Payee.subject_id == graph.profile.id)) is None:
        await add_bank_account(session, graph)
    entry = EarningsLedgerEntry(
        driver_profile_id=graph.profile.id,
        driver_user_id=graph.driver.id,
        campaign_id=graph.campaign.id,
        trip_session_id=graph.trip.id,
        vehicle_id=graph.vehicle.id,
        entry_type="adjustment",
        status="available",
        amount=Decimal(amount),
        currency="NGN",
        occurred_at=graph.trip.ended_at,
        ledger_metadata={},
    )
    session.add(entry)
    await session.flush()
    return entry


async def earlier_pay(session, graph, entry, *, days, **values) -> EarningsLedgerEntry:
    """The entry again, on a trip of the driver this many days earlier."""
    trip = _copy(
        await session.get(TripSession, graph.trip.id),
        started_at=graph.trip.started_at - timedelta(days=days),
        ended_at=graph.trip.ended_at - timedelta(days=days),
    )
    session.add(trip)
    await session.flush()
    await price_at_nothing(session, trip, graph.analytics.id)
    earlier = _copy(entry, trip_session_id=trip.id, occurred_at=trip.ended_at, **values)
    session.add(earlier)
    await session.flush()
    return earlier


async def seed_debt(
    session, graph, *, payable="10000.00", cash="10000.00", deduction="100.00"
) -> tuple[EarningsLedgerEntry, EarningsLedgerEntry]:
    """Released pay, and an earlier trip of the driver that was paid ₦10,000 (`cash`
    arrived) and then lost `deduction`. Returns the pay and the earlier trip's pay."""
    funding = await seed_released_pay(session, graph, amount=payable)
    credit = await earlier_pay(
        session, graph, funding, days=2, status="paid", amount=Decimal("10000.00")
    )
    trip = await session.get(TripSession, credit.trip_session_id)
    version, account = (await payout_accounts(session, {(graph.profile.id, graph.driver.id)}))[
        graph.profile.id
    ]
    batch = PayoutBatch(
        id=uuid4(),
        status="reserved",
        currency="NGN",
        created_by_user_id=graph.admin.id,
        approved_by_user_id=graph.admin.id,
        approved_at=trip.ended_at,
    )
    [line] = await queue_driver_payments(
        session,
        batch=batch,
        pays=[
            DriverPay(
                driver_profile_id=graph.profile.id,
                payee_subject_id=graph.profile.id,
                currency="NGN",
                fleet_name=None,
                payee_version=version,
                account_version=account,
                new_bank_account=False,
                refused_account=False,
                entries=(ReadyEntry(credit, trip, Decimal(cash)),),
                debts=(),
            )
        ],
        provider_name="fake",
    )
    async with guards_lifted(session, PayoutBatchLine, PayoutSubmissionIntent):
        line.status = "succeeded"
        line.reservation_active = False
        line.provider_transfer_reference = f"paid-{line.id}"
        line.reconciled_at = trip.ended_at
        batch.status = "completed"
        await session.flush()
        await session.execute(
            update(PayoutSubmissionIntent)
            .where(PayoutSubmissionIntent.payout_batch_line_id == line.id)
            .values(
                state="resolved",
                provider_transfer_reference=line.provider_transfer_reference,
                provider_submission_reference=f"batch-{batch.id}",
                resolved_at=trip.ended_at,
            )
        )
    if Decimal(deduction):
        session.add(
            _copy(
                credit,
                entry_type="reversal",
                status="available",
                amount=Decimal(deduction),
                ledger_metadata={"source_entry_id": str(credit.id)},
            )
        )
    await session.flush()
    return funding, credit


def queued_payments(db, *graphs, amounts=()) -> SimpleNamespace:
    """One Pay by Finance for released pay of each driver (₦100, or `amounts`), waiting
    to be sent. The lines and intents are in the order of the graphs."""

    async def go(session):
        for graph, amount in zip(graphs, amounts or ["100.00"] * len(graphs), strict=True):
            await seed_released_pay(session, graph, amount=amount)
        request_id = uuid4()
        await pay_ready(session, *graphs, request_id=request_id)
        rows = {
            line.driver_profile_id: (line.id, intent_id)
            for line, intent_id in (
                await session.execute(
                    select(PayoutBatchLine, PayoutSubmissionIntent.id)
                    .join(
                        PayoutSubmissionIntent,
                        PayoutSubmissionIntent.payout_batch_line_id == PayoutBatchLine.id,
                    )
                    .where(PayoutBatchLine.batch_id == request_id)
                )
            ).tuples()
        }
        line_ids, intent_ids = zip(*(rows[graph.profile.id] for graph in graphs), strict=True)
        return SimpleNamespace(batch_id=request_id, line_ids=line_ids, intent_ids=intent_ids)

    return in_session(db, go)


async def sent_payment(session, graph, fake, *, amount="100.00"):
    """Released pay, paid by Finance and accepted by the provider: (batch, line, entry)."""
    entry = await seed_released_pay(session, graph, amount=amount)
    request_id = uuid4()
    await pay_ready(session, graph, request_id=request_id, adapter=fake)
    line = await session.scalar(
        select(PayoutBatchLine).where(PayoutBatchLine.batch_id == request_id)
    )
    intent_id = await session.scalar(
        select(PayoutSubmissionIntent.id).where(
            PayoutSubmissionIntent.payout_batch_line_id == line.id
        )
    )
    await session.commit()
    await process_payout_submission_intent(
        async_sessionmaker(session.bind, expire_on_commit=False), intent_id=intent_id, adapter=fake
    )
    for row in (line, entry):
        await session.refresh(row)
    return await session.get(PayoutBatch, request_id, populate_existing=True), line, entry


async def trip_money_position(session, *, trip_session_id, currency) -> TripMoneyPosition:
    entries = list(
        await session.scalars(
            select(EarningsLedgerEntry).where(
                EarningsLedgerEntry.trip_session_id == trip_session_id,
                EarningsLedgerEntry.currency == currency,
            )
        )
    )
    return (await trip_money_positions(session, entries)).get(
        (trip_session_id, currency), TripMoneyPosition()
    )
