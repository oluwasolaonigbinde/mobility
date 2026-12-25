import asyncio
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from uuid import UUID, uuid4

import pytest
from conftest import (
    approve_campaign_for_quotation,
    auth_headers,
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
    AcceptanceMethod,
    CampaignFinancialAuthorization,
    CampaignLiabilityReservation,
    CommercialTerms,
    ExpeditedProductionWaiver,
    PaymentClass,
    ProductionAuthorityBasis,
    QuoteRequestSource,
    ReceiptMethod,
    ReceiptReversalKind,
)
from app.models.campaign import Campaign
from app.models.campaign_assignment import CampaignAssignmentStatus
from app.models.driver import DriverOnboardingStatus
from app.models.payout import AssignmentRuleBinding
from app.models.user import User, UserRole
from app.models.vehicle import VehicleStatus
from app.schemas.campaign_assignments import CampaignAssignmentTransition
from app.services.billing import authority as billing_authority
from app.services.billing.authority import (
    assert_campaign_production_authorized,
    record_approved_credit_authorization,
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
    accept_quotation_revision,
    record_quotation_revision,
    request_custom_quote,
)
from app.services.billing.receipts import (
    allocate_payment_receipt,
    confirm_payment_receipt,
    record_payment_receipt,
    reverse_payment_receipt,
)
from app.services.campaign_assignments import accept_driver_assignment
from app.services.work_sources import to_fund_clause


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
    campaign = create_test_campaign(
        postgis_db_sessionmaker,
        organization_id=organization.id,
        created_by_user_id=admin.id,
        name="Reservation campaign",
        start_at=datetime(2026, 1, 4, 22, 30, tzinfo=UTC),
        end_at=datetime(2026, 1, 4, 23, 30, tzinfo=UTC),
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
            # D220: terms are agreed while a campaign runs. This campaign's
            # one-hour window is long past, so it ends after its terms.
            stored = await session.get(Campaign, campaign.id)
            ended_at, stored.end_at = stored.end_at, None
            await session.flush()
            await _funded_terms(
                session,
                admin=admin,
                owner=owner,
                organization=organization,
                campaign=campaign,
                reference="AUTH-RESERVE",
            )
            stored.end_at = ended_at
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


def test_approved_credit_snapshots_limit_due_date_approver_and_terms(db_sessionmaker) -> None:
    admin, owner, _, campaign = _fixture(db_sessionmaker, "credit")

    async def scenario() -> None:
        async with db_sessionmaker() as session:
            await approve_campaign_for_quotation(session, campaign.id)
            request = await request_custom_quote(
                session,
                campaign_id=campaign.id,
                actor_user_id=owner.id,
                source=QuoteRequestSource.IN_PLATFORM,
                request_details={"credit_requested": True},
            )
            revision = await record_quotation_revision(
                session,
                quote_request_id=request.id,
                actor_user_id=admin.id,
                quote_reference="AUTH-CREDIT",
                currency="NGN",
                line_items=[
                    {
                        "code": "MEDIA",
                        "description": "Media",
                        "kind": "media",
                        "amount": "500.00",
                    }
                ],
                production_scope={"vehicle_count": 1},
                payment_class=PaymentClass.APPROVED_CORPORATE_CREDIT,
                payment_terms={"net_days": 30},
                tax_rate="0",
            )
            await accept_quotation_revision(
                session,
                quotation_revision_id=revision.id,
                actor_user_id=owner.id,
                acceptance_method=AcceptanceMethod.IN_PLATFORM,
            )
            due_at = datetime.now(UTC) + timedelta(days=30)
            authorization = await record_approved_credit_authorization(
                session,
                campaign_id=campaign.id,
                actor_user_id=admin.id,
                credit_limit="500.00",
                max_driver_liability="300.00",
                due_at=due_at,
                credit_terms={"net_days": 30, "approval_reference": "SYNTHETIC-CREDIT"},
                reason="record approved corporate credit",
            )
            assert str(authorization.credit_limit) == "500.00"
            assert authorization.credit_due_at == due_at
            assert authorization.credit_approved_by_user_id == admin.id
            assert authorization.credit_terms["net_days"] == 30
            production = await record_production_start(
                session, campaign_id=campaign.id, actor_user_id=admin.id
            )
            assert production.authority_basis == ProductionAuthorityBasis.APPROVED_CREDIT
            assert production.fully_funded_at is None
            await session.commit()

    asyncio.run(scenario())


def test_credit_approver_is_always_the_signed_in_person(db_client, db_sessionmaker) -> None:
    admin, owner, _, campaign = _fixture(db_sessionmaker, "credit-actor")
    colleague = create_test_user(
        db_sessionmaker, email="authority-colleague-credit-actor@example.com"
    )

    async def accept_credit_terms() -> None:
        async with db_sessionmaker() as session:
            await approve_campaign_for_quotation(session, campaign.id)
            request = await request_custom_quote(
                session,
                campaign_id=campaign.id,
                actor_user_id=owner.id,
                source=QuoteRequestSource.IN_PLATFORM,
                request_details={"credit_requested": True},
            )
            revision = await record_quotation_revision(
                session,
                quote_request_id=request.id,
                actor_user_id=admin.id,
                quote_reference="AUTH-CREDIT-ACTOR",
                currency="NGN",
                line_items=[
                    {"code": "MEDIA", "description": "Media", "kind": "media", "amount": "500.00"}
                ],
                production_scope={"vehicle_count": 1},
                payment_class=PaymentClass.APPROVED_CORPORATE_CREDIT,
                payment_terms={"net_days": 30},
                tax_rate="0",
            )
            await accept_quotation_revision(
                session,
                quotation_revision_id=revision.id,
                actor_user_id=owner.id,
                acceptance_method=AcceptanceMethod.IN_PLATFORM,
            )
            await session.commit()

    asyncio.run(accept_credit_terms())
    headers = auth_headers(db_client, admin.email)
    body = {
        "authority_type": "approved_credit",
        "credit_limit": "500.00",
        "max_driver_liability": "300.00",
        "due_at": (datetime.now(UTC) + timedelta(days=30)).isoformat(),
        "credit_terms": {"net_days": 30},
        "reason": "record approved corporate credit",
    }
    url = f"/api/v1/admin/campaigns/{campaign.id}/financial-authority"

    named = db_client.post(
        url, headers=headers, json={**body, "approved_by_user_id": str(colleague.id)}
    )
    assert named.status_code == 422
    assert named.json()["error"]["code"] == "VALIDATION_ERROR"

    recorded = db_client.post(url, headers=headers, json=body)
    assert recorded.status_code == 200, recorded.text

    async def stored_approver():
        async with db_sessionmaker() as session:
            return await session.scalar(
                select(CampaignFinancialAuthorization.credit_approved_by_user_id).where(
                    CampaignFinancialAuthorization.id == UUID(recorded.json()["id"])
                )
            )

    assert asyncio.run(stored_approver()) == admin.id


def test_new_work_revalidates_reversed_cash_and_expired_credit(
    db_sessionmaker, monkeypatch
) -> None:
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
            assert reversed_error.value.code == "NEW_WORK_NOT_FINANCIALLY_AUTHORIZED"

    asyncio.run(cash_scenario())

    credit_admin, credit_owner, _, credit_campaign = _fixture(
        db_sessionmaker, "expired-credit-after-start"
    )

    async def credit_scenario() -> None:
        async with db_sessionmaker() as session:
            await approve_campaign_for_quotation(session, credit_campaign.id)
            request = await request_custom_quote(
                session,
                campaign_id=credit_campaign.id,
                actor_user_id=credit_owner.id,
                source=QuoteRequestSource.IN_PLATFORM,
                request_details={"credit_requested": True},
            )
            revision = await record_quotation_revision(
                session,
                quote_request_id=request.id,
                actor_user_id=credit_admin.id,
                quote_reference="AUTH-EXPIRING-CREDIT",
                currency="NGN",
                line_items=[
                    {
                        "code": "MEDIA",
                        "description": "Media",
                        "kind": "media",
                        "amount": "100.00",
                    }
                ],
                production_scope={"vehicle_count": 1},
                payment_class=PaymentClass.APPROVED_CORPORATE_CREDIT,
                payment_terms={"net_days": 1},
                tax_rate="0",
            )
            await accept_quotation_revision(
                session,
                quotation_revision_id=revision.id,
                actor_user_id=credit_owner.id,
                acceptance_method=AcceptanceMethod.IN_PLATFORM,
            )
            due_at = datetime.now(UTC) + timedelta(hours=1)
            await record_approved_credit_authorization(
                session,
                campaign_id=credit_campaign.id,
                actor_user_id=credit_admin.id,
                credit_limit="100.00",
                max_driver_liability="80.00",
                due_at=due_at,
                credit_terms={"approval_reference": "EXPIRING"},
                reason="short synthetic credit",
            )
            await record_production_start(
                session,
                campaign_id=credit_campaign.id,
                actor_user_id=credit_admin.id,
            )

            async def after_due(_session):
                return due_at + timedelta(microseconds=1)

            monkeypatch.setattr(billing_authority, "database_clock", after_due)
            with pytest.raises(AppError) as expired_error:
                await assert_campaign_production_authorized(session, campaign_id=credit_campaign.id)
            assert expired_error.value.code == "CREDIT_AUTHORITY_EXPIRED"

    asyncio.run(credit_scenario())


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
        ("lost_terms", "COMMERCIAL_TERMS_REQUIRED", "Accepted commercial terms are required"),
        ("reason", "FINANCIAL_AUTHORITY_REASON_REQUIRED", "reason is required"),
        ("zero", "INVALID_FINANCIAL_AUTHORITY_AMOUNT", "must be positive"),
        ("liability", "DRIVER_LIABILITY_EXCEEDS_AUTHORITY", "cannot exceed"),
        (
            "reduction",
            "FINANCIAL_AUTHORITY_REDUCTION_REQUIRES_GOVERNANCE",
            "reductions require governed revision",
        ),
    ],
)
def test_financial_authority_refusals_do_not_write(case, code, message, monkeypatch):
    from decimal import Decimal
    from types import SimpleNamespace
    from unittest.mock import AsyncMock, MagicMock

    from app.models.billing import FinancialAuthorityType

    session = MagicMock()
    terms = SimpleNamespace(id=uuid4(), currency="USD" if case == "currency" else "NGN")
    monkeypatch.setattr(billing_authority, "acquire_campaign_terms_lock", AsyncMock())
    monkeypatch.setattr(billing_authority, "require_active_admin", AsyncMock())
    monkeypatch.setattr(
        billing_authority, "_campaign", AsyncMock(return_value=SimpleNamespace(currency="NGN"))
    )
    monkeypatch.setattr(
        billing_authority,
        "_commercial_terms_for_campaign",
        AsyncMock(
            side_effect=[
                None if case == "missing_terms" else terms,
                None if case == "lost_terms" else terms,
            ]
        ),
    )
    latest = SimpleNamespace(authorized_amount=Decimal("200"), max_driver_liability=Decimal("100"))
    monkeypatch.setattr(
        billing_authority,
        "_latest_financial_authorization",
        AsyncMock(return_value=latest if case == "reduction" else None),
    )
    audit = AsyncMock()
    monkeypatch.setattr(billing_authority, "create_audit_event", audit)
    with pytest.raises(AppError) as refused:
        asyncio.run(
            billing_authority._append_financial_authorization(
                session,
                campaign_id=uuid4(),
                actor_user_id=uuid4(),
                authority_type=FinancialAuthorityType.APPROVED_CREDIT,
                authorized_amount=Decimal("0" if case == "zero" else "100"),
                max_driver_liability=Decimal("101" if case == "liability" else "50"),
                reason=" " if case == "reason" else "Approved company terms",
            )
        )
    assert refused.value.code == code
    assert message in refused.value.message
    session.add.assert_not_called()
    session.flush.assert_not_called()
    audit.assert_not_awaited()


def test_quote_unrelated_database_failure_is_not_reported_as_duplicate(monkeypatch):
    from decimal import Decimal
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
                    "vehicle_count": 1,
                    "campaign_start_date": "2026-11-03",
                    "campaign_end_date": "2026-11-04",
                },
                payment_class=PaymentClass.STANDARD_PREPAID,
                payment_terms={},
                tax_rate=Decimal("0"),
            )
        )
    assert refused.value is failure
    audit.assert_not_awaited()
    session.commit.assert_not_called()


# --- REQ-389 (D207): credit paid in full keeps covering work after its due date ---


async def _credit_terms_with_past_due_credit(
    session, *, admin, owner, campaign, reference: str, monkeypatch, approve: bool = True
):
    """Credit terms for ₦100 whose approved credit (₦80 driver pay) fell due an
    hour ago. The authority clock is set back two hours while credit is approved
    and production starts, so the due date is really past for SQL reads too."""
    terms = await _accepted_terms(
        session,
        campaign=campaign,
        admin=admin,
        owner=owner,
        reference=reference,
        payment_class=PaymentClass.APPROVED_CORPORATE_CREDIT,
        issued=True,
    )
    real_now = datetime.now(UTC)

    async def two_hours_ago(_session):
        return real_now - timedelta(hours=2)

    async def now(_session):
        return datetime.now(UTC)

    if approve:
        monkeypatch.setattr(billing_authority, "database_clock", two_hours_ago)
        await record_approved_credit_authorization(
            session,
            campaign_id=campaign.id,
            actor_user_id=admin.id,
            credit_limit="100.00",
            max_driver_liability="80.00",
            due_at=real_now - timedelta(hours=1),
            credit_terms={"approval_reference": reference},
            reason="credit that is now past due",
        )
        await record_production_start(session, campaign_id=campaign.id, actor_user_id=admin.id)
    monkeypatch.setattr(billing_authority, "database_clock", now)
    return terms


async def _pay_terms(session, *, admin, organization, terms, reference: str, amount: str):
    receipt = await record_payment_receipt(
        session,
        organization_id=organization.id,
        actor_user_id=admin.id,
        method=ReceiptMethod.MANUAL_TRANSFER,
        provider="bank-transfer",
        external_transaction_id=reference,
        amount=amount,
        currency="NGN",
        payer_name="Advertiser",
        evidence_reference=f"{reference}-EVIDENCE",
        observed_at=datetime.now(UTC),
    )
    await confirm_payment_receipt(
        session,
        receipt_id=receipt.id,
        actor_user_id=admin.id,
        expected_amount=amount,
        expected_currency="NGN",
    )
    return await allocate_payment_receipt(
        session,
        receipt_id=receipt.id,
        commercial_terms_id=terms.id,
        actor_user_id=admin.id,
        amount=amount,
    )


async def _waiting_for_funding(session, terms) -> bool:
    return (
        await session.scalar(
            select(CommercialTerms.id).where(CommercialTerms.id == terms.id, to_fund_clause())
        )
        is not None
    )


def test_paid_credit_campaign_keeps_running_past_its_due_date(db_sessionmaker, monkeypatch):
    """Paid in full: new work is still authorised after the due date, with the
    same ₦80 driver-pay ceiling, and Finance has nothing to approve. Reversing
    the payment after the due date stops new work and lists it again."""
    admin, owner, organization, campaign = _fixture(db_sessionmaker, "r389-a2-paid")

    async def scenario():
        async with db_sessionmaker() as session:
            terms = await _credit_terms_with_past_due_credit(
                session,
                admin=admin,
                owner=owner,
                campaign=campaign,
                reference="R389-A2-PAID",
                monkeypatch=monkeypatch,
            )
            allocation = await _pay_terms(
                session,
                admin=admin,
                organization=organization,
                terms=terms,
                reference="R389-A2-PAID-TRANSFER",
                amount="100.00",
            )
            authorization = await assert_campaign_production_authorized(
                session, campaign_id=campaign.id
            )
            assert await billing_authority._authorization_usable_liability(
                session, authorization
            ) == Decimal("80.00")
            assert not await _waiting_for_funding(session, terms)

            await reverse_payment_receipt(
                session,
                receipt_id=allocation.receipt_id,
                actor_user_id=admin.id,
                kind=ReceiptReversalKind.NOT_RECEIVED,
                reason="transfer bounced after the due date",
            )
            with pytest.raises(AppError) as refused:
                await assert_campaign_production_authorized(session, campaign_id=campaign.id)
            assert refused.value.code == "CREDIT_AUTHORITY_EXPIRED"
            assert await _waiting_for_funding(session, terms)

    asyncio.run(scenario())


def test_part_paid_credit_campaign_stops_at_its_due_date(db_sessionmaker, monkeypatch):
    admin, owner, organization, campaign = _fixture(db_sessionmaker, "r389-a2-part")

    async def scenario():
        async with db_sessionmaker() as session:
            terms = await _credit_terms_with_past_due_credit(
                session,
                admin=admin,
                owner=owner,
                campaign=campaign,
                reference="R389-A2-PART",
                monkeypatch=monkeypatch,
            )
            await _pay_terms(
                session,
                admin=admin,
                organization=organization,
                terms=terms,
                reference="R389-A2-PART-TRANSFER",
                amount="99.99",
            )
            with pytest.raises(AppError) as refused:
                await assert_campaign_production_authorized(session, campaign_id=campaign.id)
            assert refused.value.code == "CREDIT_AUTHORITY_EXPIRED"
            assert await _waiting_for_funding(session, terms)

    asyncio.run(scenario())


def test_paid_credit_campaign_starts_production_after_its_due_date(db_sessionmaker, monkeypatch):
    """Production may start after the due date when the invoice is paid in full."""
    admin, owner, organization, campaign = _fixture(db_sessionmaker, "r389-a2-start")

    async def scenario():
        async with db_sessionmaker() as session:
            terms = await _credit_terms_with_past_due_credit(
                session,
                admin=admin,
                owner=owner,
                campaign=campaign,
                reference="R389-A2-START",
                monkeypatch=monkeypatch,
                approve=False,
            )
            real_now = datetime.now(UTC)

            async def two_hours_ago(_session):
                return real_now - timedelta(hours=2)

            monkeypatch.setattr(billing_authority, "database_clock", two_hours_ago)
            await record_approved_credit_authorization(
                session,
                campaign_id=campaign.id,
                actor_user_id=admin.id,
                credit_limit="100.00",
                max_driver_liability="80.00",
                due_at=real_now - timedelta(hours=1),
                credit_terms={"approval_reference": "R389-A2-START"},
                reason="credit that is now past due",
            )

            async def now(_session):
                return datetime.now(UTC)

            monkeypatch.setattr(billing_authority, "database_clock", now)
            with pytest.raises(AppError) as unpaid:
                await record_production_start(
                    session, campaign_id=campaign.id, actor_user_id=admin.id
                )
            assert unpaid.value.code == "CREDIT_AUTHORITY_EXPIRED"
            await _pay_terms(
                session,
                admin=admin,
                organization=organization,
                terms=terms,
                reference="R389-A2-START-TRANSFER",
                amount="100.00",
            )
            production = await record_production_start(
                session, campaign_id=campaign.id, actor_user_id=admin.id
            )
            assert production.authority_basis == ProductionAuthorityBasis.APPROVED_CREDIT

    asyncio.run(scenario())


def test_paid_credit_campaign_without_credit_authority_still_needs_finance(
    db_sessionmaker, monkeypatch
):
    """Paid in full but Finance never approved credit: still waiting for
    funding, and production cannot start."""
    admin, owner, organization, campaign = _fixture(db_sessionmaker, "r389-a2-none")

    async def scenario():
        async with db_sessionmaker() as session:
            terms = await _credit_terms_with_past_due_credit(
                session,
                admin=admin,
                owner=owner,
                campaign=campaign,
                reference="R389-A2-NONE",
                monkeypatch=monkeypatch,
                approve=False,
            )
            await _pay_terms(
                session,
                admin=admin,
                organization=organization,
                terms=terms,
                reference="R389-A2-NONE-TRANSFER",
                amount="100.00",
            )
            assert await _waiting_for_funding(session, terms)
            with pytest.raises(AppError) as refused:
                await record_production_start(
                    session, campaign_id=campaign.id, actor_user_id=admin.id
                )
            assert refused.value.code == "PRODUCTION_FINANCIAL_AUTHORITY_REQUIRED"

    asyncio.run(scenario())
