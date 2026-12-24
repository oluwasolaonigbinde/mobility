"""REQ-346 round 3 A6, A13(6): a cancelled job keeps its full reservation while
any trip is open or unsettled (its pay not yet posted, or an insufficient-data
calculation); once every trip is settled it holds only what its
trips earned (net of corrections, voided entries excluded, never below zero
per trip), capped at what was reserved. No reservation row changes."""

import asyncio
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from uuid import uuid4

from conftest import create_test_impression_estimate
from sqlalchemy import select
from test_financial_authority import _funded_terms
from test_mny03a_earnings_release import build_graph
from test_payout_readiness import _freeze_window

from app.models.campaign_assignment import CampaignAssignment
from app.models.payout import CampaignPayoutRule, EarningsLedgerEntry, PayoutCalculation
from app.services.billing import authority as billing_authority
from app.services.payouts.ledger import ensure_ledger_entry


def test_cancelled_job_holds_only_what_its_priced_trips_earned(db_sessionmaker, monkeypatch):
    sessions = db_sessionmaker
    graph = build_graph(sessions, f"cancelled-job-{uuid4().hex[:8]}")
    _freeze_window(sessions, graph)

    async def reserve():
        async with sessions() as session:
            _, allocation, _ = await _funded_terms(
                session,
                admin=graph.admin,
                owner=graph.advertiser,
                organization=graph.organization,
                campaign=graph.campaign,
                reference=f"cancelled-job-{uuid4().hex[:8]}",
            )

            async def clock(_session):
                return allocation.allocated_at + timedelta(hours=24)

            monkeypatch.setattr(billing_authority, "database_clock", clock)
            await billing_authority.record_production_start(
                session, campaign_id=graph.campaign.id, actor_user_id=graph.admin.id
            )
            reservation = await billing_authority.reserve_assignment_liability(
                session, assignment_id=graph.assignment.id, actor_user_id=graph.admin.id
            )
            await session.commit()
            return Decimal(reservation.reserved_amount)

    full = asyncio.run(reserve())
    monkeypatch.undo()
    assert full > Decimal("1.00")

    async def total() -> Decimal:
        async with sessions() as session:
            return await billing_authority.reserved_campaign_liability_total(
                session, campaign_id=graph.campaign.id
            )

    live = asyncio.run(total())
    others = live - full  # anything else the campaign reserves stays as it is

    async def change(apply):
        async with sessions() as session:
            await apply(session)
            await session.commit()

    async def cancel(session):
        (await session.get(CampaignAssignment, graph.assignment.id)).status = "cancelled"

    asyncio.run(change(cancel))
    # Sealed but not yet priced: the whole reservation is still held.
    assert asyncio.run(total()) == live

    estimate = create_test_impression_estimate(
        sessions,
        trip_session_id=graph.trip.id,
        trip_analytics_id=graph.analytics.id,
        assignment_id=graph.assignment.id,
        campaign_id=graph.campaign.id,
        driver_profile_id=graph.profile.id,
        vehicle_id=graph.vehicle.id,
    )

    async def price(session, status, amount):
        rule_id = await session.scalar(
            select(CampaignPayoutRule.id).where(CampaignPayoutRule.campaign_id == graph.campaign.id)
        )
        session.add(
            PayoutCalculation(
                trip_session_id=graph.trip.id,
                trip_analytics_id=graph.analytics.id,
                impression_estimate_id=estimate.id,
                payout_rule_id=rule_id,
                assignment_id=graph.assignment.id,
                campaign_id=graph.campaign.id,
                driver_profile_id=graph.profile.id,
                vehicle_id=graph.vehicle.id,
                formula_version="payout_v5",
                eligible_seconds=0,
                excluded_seconds_by_reason={},
                inputs_fingerprint="synthetic-cancelled-job",
                distance_m_by_day={},
                amount_by_day={},
                status=status,
                currency="NGN",
                gross_payout=Decimal(amount),
                final_payout=Decimal(amount),
                calculated_at=graph.trip.ended_at,
                payout_metadata={},
            )
        )

    asyncio.run(change(lambda session: price(session, "insufficient_data", "0.00")))
    # An insufficient-data calculation is not a pay outcome: still in full.
    assert asyncio.run(total()) == live

    async def recalculate(session):
        calculation = await session.scalar(
            select(PayoutCalculation).where(PayoutCalculation.trip_session_id == graph.trip.id)
        )
        calculation.status = "calculated"
        calculation.gross_payout = calculation.final_payout = Decimal("1.00")

    asyncio.run(change(recalculate))
    # Priced at 1.00 but not yet posted to the ledger: still in full.
    assert asyncio.run(total()) == live

    async def post(session):
        calculation = await session.scalar(
            select(PayoutCalculation).where(PayoutCalculation.trip_session_id == graph.trip.id)
        )
        assert await ensure_ledger_entry(session, calculation) is not None

    asyncio.run(change(post))
    assert asyncio.run(total()) == others + Decimal("1.00")

    def entry(amount, *, entry_type="adjustment", status="available"):
        return EarningsLedgerEntry(
            driver_profile_id=graph.profile.id,
            driver_user_id=graph.driver.id,
            campaign_id=graph.campaign.id,
            trip_session_id=graph.trip.id,
            vehicle_id=graph.vehicle.id,
            entry_type=entry_type,
            status=status,
            amount=Decimal(amount),
            currency="NGN",
            occurred_at=graph.trip.ended_at,
            ledger_metadata={},
        )

    async def overcorrect(session):
        session.add(entry("1.50", entry_type="reversal"))
        session.add(entry("999.00", status="voided"))

    asyncio.run(change(overcorrect))
    # 1.00 - 1.50 floors at zero for the trip; the voided entry never counts.
    assert asyncio.run(total()) == others

    async def correct_up(session):
        session.add(entry("1.00"))

    asyncio.run(change(correct_up))
    assert asyncio.run(total()) == others + Decimal("0.50")

    async def earn_more_than_reserved(session):
        session.add(entry(str(full + 1000)))

    asyncio.run(change(earn_more_than_reserved))
    assert asyncio.run(total()) == live

    async def back_down(session):
        session.add(entry(str(full + 1000), entry_type="reversal"))

    asyncio.run(change(back_down))
    assert asyncio.run(total()) == others + Decimal("0.50")


def test_freed_headroom_is_reused_and_a_later_correction_blocks_new_work_not_pay(
    db_sessionmaker, monkeypatch
):
    """A6: once the cancelled job's trips are settled, the headroom it freed
    takes new work; a positive correction on the cancelled job then raises
    what it holds, so further new work waits for funding, while the driver's
    corrected pay is still paid."""
    _freed_headroom_then_correction(db_sessionmaker, monkeypatch)


def _freed_headroom_then_correction(db_sessionmaker, monkeypatch):
    """The A6 sequence; it leaves the campaign holding 1.00 more driver pay
    than its ₦80 approved driver limit (₦100 funded)."""
    from conftest import (
        create_test_campaign_assignment,
        create_test_driver_profile,
        create_test_user,
        create_test_vehicle,
    )
    from test_payout_batches import _seed_authority

    from app.adapters.disbursement import FakeDisbursementAdapter
    from app.models.campaign_assignment import CampaignAssignmentStatus
    from app.models.driver import DriverOnboardingStatus
    from app.models.payout import AssignmentRuleBinding
    from app.models.user import UserRole
    from app.models.vehicle import VehicleStatus
    from app.services.disbursements import pay_driver_entries

    sessions = db_sessionmaker
    graph = build_graph(sessions, f"freed-headroom-{uuid4().hex[:8]}")
    _freeze_window(sessions, graph)

    async def reserve():
        async with sessions() as session:
            _, allocation, _ = await _funded_terms(
                session,
                admin=graph.admin,
                owner=graph.advertiser,
                organization=graph.organization,
                campaign=graph.campaign,
                reference=f"freed-headroom-{uuid4().hex[:8]}",
            )

            async def clock(_session):
                return allocation.allocated_at + timedelta(hours=24)

            monkeypatch.setattr(billing_authority, "database_clock", clock)
            await billing_authority.record_production_start(
                session, campaign_id=graph.campaign.id, actor_user_id=graph.admin.id
            )
            reservation = await billing_authority.reserve_assignment_liability(
                session, assignment_id=graph.assignment.id, actor_user_id=graph.admin.id
            )
            await session.commit()
            return Decimal(reservation.reserved_amount)

    full = asyncio.run(reserve())
    monkeypatch.undo()
    assert full > Decimal("1.00")

    estimate = create_test_impression_estimate(
        sessions,
        trip_session_id=graph.trip.id,
        trip_analytics_id=graph.analytics.id,
        assignment_id=graph.assignment.id,
        campaign_id=graph.campaign.id,
        driver_profile_id=graph.profile.id,
        vehicle_id=graph.vehicle.id,
    )

    async def cancel_and_post(session):
        (await session.get(CampaignAssignment, graph.assignment.id)).status = "cancelled"
        rule_id = await session.scalar(
            select(CampaignPayoutRule.id).where(CampaignPayoutRule.campaign_id == graph.campaign.id)
        )
        calculation = PayoutCalculation(
            trip_session_id=graph.trip.id,
            trip_analytics_id=graph.analytics.id,
            impression_estimate_id=estimate.id,
            payout_rule_id=rule_id,
            assignment_id=graph.assignment.id,
            campaign_id=graph.campaign.id,
            driver_profile_id=graph.profile.id,
            vehicle_id=graph.vehicle.id,
            formula_version="payout_v5",
            eligible_seconds=0,
            excluded_seconds_by_reason={},
            inputs_fingerprint="synthetic-freed-headroom",
            distance_m_by_day={},
            amount_by_day={},
            status="calculated",
            currency="NGN",
            gross_payout=Decimal("1.00"),
            final_payout=Decimal("1.00"),
            calculated_at=graph.trip.ended_at,
            payout_metadata={},
        )
        session.add(calculation)
        await session.flush()
        assert await ensure_ledger_entry(session, calculation) is not None
        await session.commit()

    async def run(step):
        async with sessions() as session:
            return await step(session)

    asyncio.run(run(cancel_and_post))

    async def headroom(session) -> Decimal:
        now = await billing_authority.database_clock(session)
        authorization = await billing_authority.effective_financial_authorization(
            session, campaign_id=graph.campaign.id, effective_at=now
        )
        usable = await billing_authority._authorization_usable_liability(
            session, authorization, effective_at=now
        )
        return usable - await billing_authority.reserved_campaign_liability_total(
            session, campaign_id=graph.campaign.id
        )

    # Only what the trip earned (1.00) is still held, so the job freed full - 1.00.
    freed = asyncio.run(run(headroom))
    jobs = 0

    def new_job(weekly_amount: Decimal):
        nonlocal jobs
        jobs += 1
        tag = f"{graph.campaign.id.hex[:6]}-{jobs}"
        driver = create_test_user(
            sessions, email=f"freed-headroom-{tag}@example.com", role=UserRole.DRIVER
        )
        profile = create_test_driver_profile(
            sessions, user_id=driver.id, onboarding_status=DriverOnboardingStatus.ACTIVE
        )
        vehicle = create_test_vehicle(
            sessions,
            driver_profile_id=profile.id,
            plate_number=f"FRH-{jobs}{uuid4().hex[:4]}",
            vehicle_status=VehicleStatus.ACTIVE,
        )
        assignment = create_test_campaign_assignment(
            sessions,
            campaign_id=graph.campaign.id,
            driver_profile_id=profile.id,
            vehicle_id=vehicle.id,
            assigned_by_user_id=graph.admin.id,
            assignment_status=CampaignAssignmentStatus.ACCEPTED,
        )

        async def bind_and_reserve(session):
            template = await session.scalar(
                select(AssignmentRuleBinding).where(
                    AssignmentRuleBinding.assignment_id == graph.assignment.id
                )
            )
            copied = {
                column.key: getattr(template, column.key)
                for column in AssignmentRuleBinding.__mapper__.column_attrs
                if column.key not in {"id", "assignment_id", "created_at", "updated_at"}
            }
            copied["weekly_amount_naira"] = weekly_amount
            # One covered week, so the job asks for exactly its weekly amount.
            copied["campaign_window_end_at"] = copied["campaign_window_start_at"]
            session.add(AssignmentRuleBinding(assignment_id=assignment.id, **copied))
            await session.flush()
            reservation = await billing_authority.reserve_assignment_liability(
                session, assignment_id=assignment.id, actor_user_id=graph.admin.id
            )
            await session.commit()
            return reservation.status, Decimal(reservation.requested_amount)

        return asyncio.run(run(bind_and_reserve))

    # New work that fits only because the cancelled job freed its headroom.
    assert freed >= full - Decimal("1.00") > 0
    assert new_job(freed) == ("reserved", freed)
    assert asyncio.run(run(headroom)) == 0

    # A positive correction on the cancelled job's trip: it now holds more...
    async def correct(session):
        entry = await _seed_authority(session, graph, amount="1.00")
        await session.commit()
        return entry.id

    correction_id = asyncio.run(run(correct))
    assert asyncio.run(run(headroom)) == Decimal("-1.00")
    # ...so further new work waits for funding...
    assert new_job(Decimal("1.00")) == ("pending_funding", Decimal("1.00"))

    # ...while the driver's corrected pay is still paid.
    async def pay(session):
        result = await pay_driver_entries(
            session,
            request_id=uuid4(),
            ledger_entry_ids=(correction_id,),
            expected_total=Decimal("1.00"),
            currency="NGN",
            actor_user_id=graph.admin.id,
            adapter=FakeDisbursementAdapter(),
        )
        await session.commit()
        return result

    paid = asyncio.run(run(pay))
    assert (paid["queued"], paid["total_amount"]) == (True, Decimal("1.00"))
    return graph, run


def test_replacement_funding_never_covers_less_than_the_driver_pay_held(
    db_sessionmaker, monkeypatch
):
    """Money re-check correction B: the campaign holds ₦81 of driver pay over
    an ₦80 approved limit (₦100 funded). The ₦100 payment bounces and ₦80.50
    replacement cash arrives: approving it is refused (it would leave ₦0.50 of
    driver pay uncovered) and the campaign stays in Funding to record. Once
    ₦81 is in, approving ₦81 for drivers clears it."""
    import pytest

    from app.core.config import get_settings
    from app.core.errors import AppError
    from app.models.billing import (
        CommercialTerms,
        ReceiptAllocation,
        ReceiptMethod,
        ReceiptReversalKind,
    )
    from app.services.billing.receipts import (
        allocate_payment_receipt,
        confirm_payment_receipt,
        record_payment_receipt,
        reverse_payment_receipt,
    )
    from app.services.finance_reads import money_queue_rows

    graph, run = _freed_headroom_then_correction(db_sessionmaker, monkeypatch)

    async def held(session) -> Decimal:
        return await billing_authority.reserved_campaign_liability_total(
            session, campaign_id=graph.campaign.id
        )

    assert asyncio.run(run(held)) == Decimal("81.00")

    async def pay(session, amount: str, reference: str) -> None:
        terms = await session.scalar(
            select(CommercialTerms).where(CommercialTerms.campaign_id == graph.campaign.id)
        )
        receipt = await record_payment_receipt(
            session,
            organization_id=graph.organization.id,
            actor_user_id=graph.admin.id,
            method=ReceiptMethod.MANUAL_TRANSFER,
            provider="bank",
            external_transaction_id=reference,
            amount=amount,
            currency="NGN",
            payer_name="Advertiser",
            evidence_reference=f"{reference}-evidence",
            observed_at=datetime.now(UTC),
        )
        await confirm_payment_receipt(
            session,
            receipt_id=receipt.id,
            actor_user_id=graph.admin.id,
            expected_amount=amount,
            expected_currency="NGN",
        )
        await allocate_payment_receipt(
            session,
            receipt_id=receipt.id,
            commercial_terms_id=terms.id,
            actor_user_id=graph.admin.id,
            amount=amount,
        )

    async def bounce_and_replace(session) -> None:
        first = await session.scalar(
            select(ReceiptAllocation.receipt_id)
            .join(CommercialTerms, CommercialTerms.id == ReceiptAllocation.commercial_terms_id)
            .where(CommercialTerms.campaign_id == graph.campaign.id)
        )
        await reverse_payment_receipt(
            session,
            receipt_id=first,
            actor_user_id=graph.admin.id,
            kind=ReceiptReversalKind.NOT_RECEIVED,
            reason="The transfer bounced",
        )
        await pay(session, "80.50", f"REPLACE-{uuid4().hex[:8]}")
        await session.commit()

    asyncio.run(run(bounce_and_replace))

    async def approve(session, limit: str):
        authority = await billing_authority.record_prepaid_cash_authorization(
            session,
            campaign_id=graph.campaign.id,
            actor_user_id=graph.admin.id,
            max_driver_liability=limit,
            reason="Replacement cash",
        )
        await session.commit()
        return authority.authorized_amount, authority.max_driver_liability

    async def to_fund(session) -> int:
        rows = await money_queue_rows(
            session, queue="to_fund", settings=get_settings(), campaign_id=graph.campaign.id
        )
        return rows["total"]

    with pytest.raises(AppError) as refused:
        asyncio.run(run(lambda session: approve(session, "80.00")))
    assert refused.value.code == "FINANCIAL_AUTHORITY_REDUCTION_REQUIRES_GOVERNANCE"
    assert asyncio.run(run(to_fund)) == 1

    async def top_up(session) -> None:
        await pay(session, "0.50", f"TOPUP-{uuid4().hex[:8]}")
        await session.commit()

    asyncio.run(run(top_up))
    assert asyncio.run(run(lambda session: approve(session, "81.00"))) == (
        Decimal("81.00"),
        Decimal("81.00"),
    )
    assert asyncio.run(run(to_fund)) == 0
