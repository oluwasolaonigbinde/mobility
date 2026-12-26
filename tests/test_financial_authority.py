import asyncio
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from uuid import uuid4

import pytest
from conftest import (
    create_test_campaign,
    create_test_campaign_assignment,
    create_test_driver_profile,
    create_test_frozen_payout_binding,
    create_test_organization,
    create_test_user,
    create_test_vehicle,
)
from payout_fixtures import create_payout_revision, create_payout_rule, insert_payout_binding
from sqlalchemy import func, select
from test_campaign_assignments import create_assignment_ready_graph, create_postgres_offer
from test_receipt_allocations import _accepted_terms
from test_trips import create_trip_ready_graph, start_trip

from app.core.errors import AppError
from app.models.audit import AuditEvent
from app.models.billing import (
    CampaignLiabilityReservation,
    ExpeditedProductionWaiver,
    ProductionAuthorityBasis,
    ReceiptMethod,
    ReceiptReversalKind,
)
from app.models.campaign_assignment import CampaignAssignmentStatus
from app.models.driver import DriverOnboardingStatus
from app.models.payout import AssignmentRuleBinding
from app.models.user import User, UserRole
from app.models.vehicle import VehicleStatus
from app.schemas.campaign_assignments import CampaignAssignmentTransition
from app.services import assignment_extensions
from app.services.billing import authority as billing_authority
from app.services.billing.authority import (
    assert_campaign_production_authorized,
    record_expedited_production_waiver,
    record_prepaid_cash_authorization,
    record_production_start,
    reserve_assignment_liability,
)
from app.services.billing.common import (
    EXPEDITED_WAIVER_WORDING,
    EXPEDITED_WAIVER_WORDING_HASH,
    EXPEDITED_WAIVER_WORDING_VERSION,
)
from app.services.billing.quotes import (
    record_quotation_revision,
)
from app.services.billing.receipts import (
    allocate_payment_receipt,
    confirm_payment_receipt,
    record_payment_receipt,
    reverse_payment_receipt,
)
from app.services.campaign_assignments import accept_driver_assignment
from app.services.payout_eligibility import LAGOS_TZ, lagos_week_start, lagos_week_utc_range


def _fixture(db_sessionmaker, suffix: str):
    admin = create_test_user(db_sessionmaker, email=f"authority-admin-{suffix}@example.com")
    owner = create_test_user(
        db_sessionmaker,
        email=f"authority-owner-{suffix}@example.com",
        role=UserRole.ADVERTISER,
    )
    organization, _ = create_test_organization(db_sessionmaker, owner_user_id=owner.id)
    campaign = create_test_campaign(
        db_sessionmaker,
        organization_id=organization.id,
        created_by_user_id=admin.id,
    )
    return admin, owner, organization, campaign


async def _funded_terms(session, *, admin, owner, organization, campaign, reference: str):
    terms = await _accepted_terms(
        session,
        campaign=campaign,
        admin=admin,
        owner=owner,
        reference=reference,
        amount="100.00",
        issued=True,
    )
    receipt = await record_payment_receipt(
        session,
        organization_id=organization.id,
        actor_user_id=admin.id,
        method=ReceiptMethod.MANUAL_TRANSFER,
        provider="bank-transfer",
        external_transaction_id=f"{reference}-PAYMENT",
        amount="100.00",
        currency="NGN",
        payer_name="Advertiser",
        evidence_reference=f"{reference}-EVIDENCE",
        observed_at=datetime.now(UTC),
    )
    await confirm_payment_receipt(
        session,
        receipt_id=receipt.id,
        actor_user_id=admin.id,
        expected_amount="100.00",
        expected_currency="NGN",
    )
    allocation = await allocate_payment_receipt(
        session,
        receipt_id=receipt.id,
        commercial_terms_id=terms.id,
        actor_user_id=admin.id,
        amount="100.00",
    )
    authorization = await record_prepaid_cash_authorization(
        session,
        campaign_id=campaign.id,
        actor_user_id=admin.id,
        max_driver_liability="80.00",
        reason="fund bounded driver work",
    )
    return terms, allocation, authorization


def test_cash_authority_uses_confirmed_allocations_and_standard_boundary(
    db_sessionmaker, monkeypatch
) -> None:
    admin, owner, organization, campaign = _fixture(db_sessionmaker, "standard")

    async def scenario() -> None:
        async with db_sessionmaker() as session:
            _, allocation, authorization = await _funded_terms(
                session,
                admin=admin,
                owner=owner,
                organization=organization,
                campaign=campaign,
                reference="AUTH-STANDARD",
            )
            assert str(authorization.authorized_amount) == "100.00"
            assert str(authorization.max_driver_liability) == "80.00"

            async def before_boundary(_session):
                return allocation.allocated_at + timedelta(hours=24) - timedelta(microseconds=1)

            monkeypatch.setattr(billing_authority, "database_clock", before_boundary)
            with pytest.raises(AppError) as error:
                await record_production_start(
                    session, campaign_id=campaign.id, actor_user_id=admin.id
                )
            assert error.value.code == "PRODUCTION_WAIT_ACTIVE"

            async def at_boundary(_session):
                return allocation.allocated_at + timedelta(hours=24)

            monkeypatch.setattr(billing_authority, "database_clock", at_boundary)
            production = await record_production_start(
                session, campaign_id=campaign.id, actor_user_id=admin.id
            )
            assert production.authority_basis == ProductionAuthorityBasis.STANDARD_WINDOW_ELAPSED
            assert production.started_at == allocation.allocated_at + timedelta(hours=24)
            await session.commit()

    asyncio.run(scenario())


def test_prepaid_authority_distinguishes_missing_campaign_from_missing_terms(
    db_sessionmaker,
) -> None:
    admin, _, _, campaign = _fixture(db_sessionmaker, "missing-campaign")

    async def scenario() -> None:
        async with db_sessionmaker() as session:
            with pytest.raises(AppError) as missing_campaign:
                await record_prepaid_cash_authorization(
                    session,
                    campaign_id=uuid4(),
                    actor_user_id=admin.id,
                    max_driver_liability="80.00",
                    reason="matrix guessed campaign",
                )
            assert missing_campaign.value.code == "CAMPAIGN_NOT_FOUND"
            assert missing_campaign.value.status_code == 404

            with pytest.raises(AppError) as missing_terms:
                await record_prepaid_cash_authorization(
                    session,
                    campaign_id=campaign.id,
                    actor_user_id=admin.id,
                    max_driver_liability="80.00",
                    reason="existing campaign without terms",
                )
            assert missing_terms.value.code == "COMMERCIAL_TERMS_REQUIRED"
            assert missing_terms.value.status_code == 409

    asyncio.run(scenario())


def test_concurrent_liability_reservations_never_overbook(
    postgis_db_sessionmaker, settings
) -> None:
    admin, owner, organization, _ = _fixture(postgis_db_sessionmaker, "reserve-seed")
    _, next_monday = lagos_week_utc_range(lagos_week_start(datetime.now(LAGOS_TZ).date()))
    campaign = create_test_campaign(
        postgis_db_sessionmaker,
        organization_id=organization.id,
        created_by_user_id=admin.id,
        name="Reservation campaign",
        start_at=next_monday - timedelta(minutes=30),
        end_at=next_monday + timedelta(minutes=30),
    )
    assignments = []
    for index in (1, 2):
        driver = create_test_user(
            postgis_db_sessionmaker,
            email=f"reserve-driver-{index}@example.com",
            role=UserRole.DRIVER,
        )
        profile = create_test_driver_profile(
            postgis_db_sessionmaker,
            user_id=driver.id,
            onboarding_status=DriverOnboardingStatus.ACTIVE,
            license_number=f"RESERVE-{index}",
        )
        vehicle = create_test_vehicle(
            postgis_db_sessionmaker,
            driver_profile_id=profile.id,
            plate_number=f"RSV-{index}",
            vehicle_status=VehicleStatus.ACTIVE,
        )
        assignments.append(
            create_test_campaign_assignment(
                postgis_db_sessionmaker,
                campaign_id=campaign.id,
                driver_profile_id=profile.id,
                vehicle_id=vehicle.id,
                assigned_by_user_id=admin.id,
                assignment_status=CampaignAssignmentStatus.ACCEPTED,
                accepted_at=datetime.now(UTC),
            )
        )
    rule = create_payout_rule(
        postgis_db_sessionmaker,
        campaign_id=campaign.id,
        admin_id=admin.id,
    )
    revision = create_payout_revision(
        postgis_db_sessionmaker,
        campaign_id=campaign.id,
        rule_id=rule.id,
        admin_id=admin.id,
        weekly_amount_naira="40.00",
    )
    for assignment in assignments:
        insert_payout_binding(
            postgis_db_sessionmaker,
            settings,
            assignment_id=assignment.id,
            revision=revision,
        )

    async def setup_funding() -> None:
        async with postgis_db_sessionmaker() as session:
            await _funded_terms(
                session,
                admin=admin,
                owner=owner,
                organization=organization,
                campaign=campaign,
                reference="AUTH-RESERVE",
            )
            await session.commit()

    asyncio.run(setup_funding())

    async def reserve(assignment_id):
        async with postgis_db_sessionmaker() as session:
            reservation = await reserve_assignment_liability(
                session,
                assignment_id=assignment_id,
                actor_user_id=admin.id,
            )
            await session.commit()
            return reservation.status

    async def overlap():
        return await asyncio.gather(*(reserve(row.id) for row in assignments))

    assert sorted(asyncio.run(overlap())) == ["pending_funding", "reserved"]

    async def assert_both_lagos_weeks_counted() -> None:
        async with postgis_db_sessionmaker() as session:
            reservation = await session.scalar(
                select(CampaignLiabilityReservation).where(
                    CampaignLiabilityReservation.status == "reserved"
                )
            )
            assert reservation is not None
            assert reservation.covered_weeks == 2
            assert str(reservation.requested_amount) == "80.00"

    asyncio.run(assert_both_lagos_weeks_counted())


def test_assignment_acceptance_creates_frozen_binding_without_reservation(
    postgis_db_sessionmaker, settings
) -> None:
    admin, campaign, driver, profile, vehicle = create_assignment_ready_graph(
        postgis_db_sessionmaker,
        admin_email="accept-reservation-admin@example.com",
        advertiser_email="accept-reservation-owner@example.com",
        driver_email="accept-reservation-driver@example.com",
        plate_number="ACR-001",
    )
    assignment_id = create_postgres_offer(
        postgis_db_sessionmaker, settings, admin, campaign, profile, vehicle
    )

    async def scenario() -> None:
        async with postgis_db_sessionmaker() as session:
            await accept_driver_assignment(
                session,
                user_id=driver.id,
                assignment_id=assignment_id,
                payload=CampaignAssignmentTransition(metadata={}),
                settings=settings,
            )
            reservation = await session.scalar(
                select(CampaignLiabilityReservation).where(
                    CampaignLiabilityReservation.assignment_id == assignment_id
                )
            )
            binding = await session.scalar(
                select(AssignmentRuleBinding).where(
                    AssignmentRuleBinding.assignment_id == assignment_id
                )
            )
            assert binding is not None
            assert binding.offer_terms_sha256 is not None
            assert reservation is None
            await session.commit()

    asyncio.run(scenario())


def test_expedited_waiver_is_immutable_and_start_is_separate(db_sessionmaker) -> None:
    admin, owner, organization, campaign = _fixture(db_sessionmaker, "waiver")

    async def scenario() -> None:
        async with db_sessionmaker() as session:
            await _funded_terms(
                session,
                admin=admin,
                owner=owner,
                organization=organization,
                campaign=campaign,
                reference="AUTH-WAIVER",
            )
            waiver = await record_expedited_production_waiver(
                session,
                campaign_id=campaign.id,
                actor_user_id=owner.id,
                wording_version=EXPEDITED_WAIVER_WORDING_VERSION,
                accepted_wording=EXPEDITED_WAIVER_WORDING,
                accepted_wording_hash=EXPEDITED_WAIVER_WORDING_HASH,
            )
            assert len(waiver.accepted_wording_hash) == 64
            retried = await record_expedited_production_waiver(
                session,
                campaign_id=campaign.id,
                actor_user_id=owner.id,
                wording_version=EXPEDITED_WAIVER_WORDING_VERSION,
                accepted_wording=EXPEDITED_WAIVER_WORDING,
                accepted_wording_hash=EXPEDITED_WAIVER_WORDING_HASH,
            )
            assert retried.id == waiver.id
            production = await record_production_start(
                session,
                campaign_id=campaign.id,
                actor_user_id=admin.id,
                waiver_id=waiver.id,
            )
            assert (
                production.authority_basis == ProductionAuthorityBasis.ADVERTISER_EXPEDITED_WAIVER
            )
            assert production.started_at >= waiver.accepted_at
            await session.commit()

    asyncio.run(scenario())


def test_expedited_waiver_rejects_noncanonical_copy(db_sessionmaker) -> None:
    admin, owner, organization, campaign = _fixture(db_sessionmaker, "waiver-copy")

    async def scenario() -> None:
        async with db_sessionmaker() as session:
            await _funded_terms(
                session,
                admin=admin,
                owner=owner,
                organization=organization,
                campaign=campaign,
                reference="AUTH-WAIVER-COPY",
            )
            altered_copies = (
                (
                    f"{EXPEDITED_WAIVER_WORDING_VERSION}-altered",
                    EXPEDITED_WAIVER_WORDING,
                    EXPEDITED_WAIVER_WORDING_HASH,
                ),
                (
                    EXPEDITED_WAIVER_WORDING_VERSION,
                    "Caller-mutated waiver text",
                    EXPEDITED_WAIVER_WORDING_HASH,
                ),
                (
                    EXPEDITED_WAIVER_WORDING_VERSION,
                    EXPEDITED_WAIVER_WORDING,
                    "0" * 64,
                ),
            )
            for version, wording, wording_hash in altered_copies:
                with pytest.raises(AppError) as altered:
                    await record_expedited_production_waiver(
                        session,
                        campaign_id=campaign.id,
                        actor_user_id=owner.id,
                        wording_version=version,
                        accepted_wording=wording,
                        accepted_wording_hash=wording_hash,
                    )
                assert altered.value.code == "EXPEDITED_WAIVER_COPY_MISMATCH"

    asyncio.run(scenario())


def test_concurrent_canonical_waiver_retry_converges_on_postgresql(
    postgis_db_sessionmaker,
) -> None:
    admin, owner, organization, campaign = _fixture(postgis_db_sessionmaker, "waiver-race")

    async def setup() -> None:
        async with postgis_db_sessionmaker() as session:
            await _funded_terms(
                session,
                admin=admin,
                owner=owner,
                organization=organization,
                campaign=campaign,
                reference="AUTH-WAIVER-RACE",
            )
            await session.commit()

    asyncio.run(setup())

    async def accept_waiver():
        async with postgis_db_sessionmaker() as session:
            waiver = await record_expedited_production_waiver(
                session,
                campaign_id=campaign.id,
                actor_user_id=owner.id,
                wording_version=EXPEDITED_WAIVER_WORDING_VERSION,
                accepted_wording=EXPEDITED_WAIVER_WORDING,
                accepted_wording_hash=EXPEDITED_WAIVER_WORDING_HASH,
            )
            await session.commit()
            return waiver.id

    async def concurrent_acceptances():
        first_id, second_id = await asyncio.gather(accept_waiver(), accept_waiver())
        return first_id, second_id

    first_id, second_id = asyncio.run(concurrent_acceptances())
    assert first_id == second_id

    async def effect_counts() -> tuple[int, int]:
        async with postgis_db_sessionmaker() as session:
            waiver_count = await session.scalar(
                select(func.count())
                .select_from(ExpeditedProductionWaiver)
                .where(ExpeditedProductionWaiver.campaign_id == campaign.id)
            )
            audit_count = await session.scalar(
                select(func.count())
                .select_from(AuditEvent)
                .where(AuditEvent.action == "billing.expedited_waiver.accepted")
            )
            return int(waiver_count or 0), int(audit_count or 0)

    assert asyncio.run(effect_counts()) == (1, 1)


def test_new_work_revalidates_reversed_cash(db_sessionmaker) -> None:
    cash_admin, cash_owner, cash_org, cash_campaign = _fixture(
        db_sessionmaker, "reversed-after-start"
    )

    async def cash_scenario() -> None:
        async with db_sessionmaker() as session:
            _, allocation, _ = await _funded_terms(
                session,
                admin=cash_admin,
                owner=cash_owner,
                organization=cash_org,
                campaign=cash_campaign,
                reference="AUTH-REVERSED-AFTER-START",
            )
            waiver = await record_expedited_production_waiver(
                session,
                campaign_id=cash_campaign.id,
                actor_user_id=cash_owner.id,
                wording_version=EXPEDITED_WAIVER_WORDING_VERSION,
                accepted_wording=EXPEDITED_WAIVER_WORDING,
                accepted_wording_hash=EXPEDITED_WAIVER_WORDING_HASH,
            )
            await record_production_start(
                session,
                campaign_id=cash_campaign.id,
                actor_user_id=cash_admin.id,
                waiver_id=waiver.id,
            )
            await reverse_payment_receipt(
                session,
                receipt_id=allocation.receipt_id,
                actor_user_id=cash_admin.id,
                kind=ReceiptReversalKind.REFUND,
                reason="bank reversal after production",
            )
            with pytest.raises(AppError) as reversed_error:
                await assert_campaign_production_authorized(session, campaign_id=cash_campaign.id)
            assert reversed_error.value.code == "FULL_FUNDING_REQUIRED"

    asyncio.run(cash_scenario())


def test_trip_start_fails_closed_for_commercial_campaign_without_authority(
    db_client, db_sessionmaker
) -> None:
    admin, campaign, _, _, _, assignment = create_trip_ready_graph(
        db_sessionmaker,
        admin_email="commercial-guard-admin@example.com",
        advertiser_email="commercial-guard-owner@example.com",
        driver_email="commercial-guard-driver@example.com",
        plate_number="CG-001",
        with_financial_authority=False,
    )

    create_test_frozen_payout_binding(
        db_sessionmaker, campaign=campaign, assignment=assignment, admin=admin
    )

    async def add_terms() -> None:
        async with db_sessionmaker() as session:
            owner = await session.scalar(
                select(User).where(User.email == "commercial-guard-owner@example.com")
            )
            assert owner is not None
            await _accepted_terms(
                session,
                campaign=campaign,
                admin=admin,
                owner=owner,
                reference="COMMERCIAL-GUARD",
            )
            await session.commit()

    asyncio.run(add_terms())
    response = start_trip(db_client, assignment.id, email="commercial-guard-driver@example.com")
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "NEW_WORK_NOT_FINANCIALLY_AUTHORIZED"


@pytest.mark.parametrize(
    "case,code,message",
    [
        ("missing_terms", "COMMERCIAL_TERMS_REQUIRED", "Accepted commercial terms are required"),
        ("currency", "FINANCIAL_AUTHORITY_CURRENCY_MISMATCH", "currency must match"),
        ("part_paid", "FULL_FUNDING_REQUIRED", "must pay the full price first"),
        ("reason", "FINANCIAL_AUTHORITY_REASON_REQUIRED", "reason is required"),
        ("zero", "INVALID_FINANCIAL_AUTHORITY_AMOUNT", "must be positive"),
        ("liability", "DRIVER_LIABILITY_EXCEEDS_AUTHORITY", "cannot exceed"),
        (
            "reduction",
            "DRIVER_PAY_LIMIT_LOWERED",
            "cannot be lowered while its approval is in force",
        ),
    ],
)
def test_financial_authority_refusals_do_not_write(case, code, message, monkeypatch):
    from types import SimpleNamespace
    from unittest.mock import AsyncMock, MagicMock

    session = MagicMock()
    terms = SimpleNamespace(id=uuid4(), currency="USD" if case == "currency" else "NGN")
    monkeypatch.setattr(billing_authority, "acquire_campaign_terms_lock", AsyncMock())
    monkeypatch.setattr(billing_authority, "require_active_admin", AsyncMock())
    monkeypatch.setattr(assignment_extensions, "lock_campaign_jobs", AsyncMock())
    monkeypatch.setattr(
        billing_authority, "_campaign", AsyncMock(return_value=SimpleNamespace(currency="NGN"))
    )
    monkeypatch.setattr(
        billing_authority,
        "_commercial_terms_for_campaign",
        AsyncMock(return_value=None if case == "missing_terms" else terms),
    )
    monkeypatch.setattr(
        billing_authority,
        "_fully_funded_at",
        AsyncMock(return_value=None if case == "part_paid" else datetime.now(UTC)),
    )
    monkeypatch.setattr(
        billing_authority, "effective_invoice_obligation", AsyncMock(return_value=Decimal("100"))
    )
    paid = [SimpleNamespace(amount=Decimal("100"))]
    monkeypatch.setattr(billing_authority, "_active_cash_allocations", AsyncMock(return_value=paid))
    latest = SimpleNamespace(max_driver_liability=Decimal("100"))
    monkeypatch.setattr(
        billing_authority,
        "_latest_financial_authorization",
        AsyncMock(return_value=latest if case == "reduction" else None),
    )
    monkeypatch.setattr(
        billing_authority,
        "effective_financial_authorization",
        AsyncMock(return_value=latest if case == "reduction" else None),
    )
    monkeypatch.setattr(
        billing_authority,
        "reserved_campaign_liability_total",
        AsyncMock(return_value=Decimal("0")),
    )
    audit = AsyncMock()
    monkeypatch.setattr(billing_authority, "create_audit_event", audit)
    with pytest.raises(AppError) as refused:
        asyncio.run(
            record_prepaid_cash_authorization(
                session,
                campaign_id=uuid4(),
                actor_user_id=uuid4(),
                max_driver_liability={"liability": "101", "zero": "0"}.get(case, "50"),
                reason=" " if case == "reason" else "Paid in full",
            )
        )
    assert refused.value.code == code
    assert message in refused.value.message
    session.add.assert_not_called()
    session.flush.assert_not_called()
    audit.assert_not_awaited()


def test_quote_unrelated_database_failure_is_not_reported_as_duplicate(monkeypatch):
    from types import SimpleNamespace
    from unittest.mock import AsyncMock, MagicMock

    from sqlalchemy.exc import IntegrityError

    from app.services.billing import quotes

    campaign_id, request_id = uuid4(), uuid4()
    session = MagicMock()
    session.scalar = AsyncMock(side_effect=[campaign_id, 0])
    session.get = AsyncMock(
        return_value=SimpleNamespace(id=request_id, campaign_id=campaign_id, design_change_id=None)
    )
    failure = IntegrityError("insert", {}, RuntimeError("different database constraint"))
    session.flush = AsyncMock(side_effect=failure)
    monkeypatch.setattr(quotes, "acquire_campaign_terms_lock", AsyncMock())
    monkeypatch.setattr(quotes, "require_active_admin", AsyncMock())
    # D220: recording checks the campaign is approved and open at the database clock.
    monkeypatch.setattr(
        quotes, "database_clock", AsyncMock(return_value=datetime(2026, 11, 1, tzinfo=UTC))
    )
    monkeypatch.setattr(
        quotes,
        "_campaign",
        AsyncMock(
            return_value=SimpleNamespace(
                id=campaign_id,
                organization_id=uuid4(),
                currency="NGN",
                status="approved",
                end_at=None,
            )
        ),
    )
    monkeypatch.setattr(quotes, "_commercial_terms_for_campaign", AsyncMock(return_value=None))
    audit = AsyncMock()
    monkeypatch.setattr(quotes, "create_audit_event", audit)
    with pytest.raises(IntegrityError) as refused:
        asyncio.run(
            record_quotation_revision(
                session,
                quote_request_id=request_id,
                actor_user_id=uuid4(),
                quote_reference="SAFE-Q",
                currency="NGN",
                line_items=[
                    {
                        "code": "MEDIA",
                        "description": "Campaign media",
                        "kind": "media",
                        "amount": "100.00",
                    }
                ],
                production_scope={
                    "campaign_start_date": "2026-11-03",
                    "campaign_end_date": "2026-11-04",
                },
                tax_rate=Decimal("0"),
            )
        )
    assert refused.value is failure
    audit.assert_not_awaited()
    session.commit.assert_not_called()
