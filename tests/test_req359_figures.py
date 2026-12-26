"""REQ-359: each linked figure reads the same rule as the list it opens, and the
server half of the staff portal's targeted improvements (K, N, V, T)."""

import asyncio
import hashlib
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from uuid import uuid4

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
from database_guards import lift_guards
from sqlalchemy import update
from sqlalchemy.exc import SQLAlchemyError
from test_mny03a_earnings_release import build_graph, create_flag
from test_trip_analytics import add_pings

from app.models.billing import PaymentReceipt, ReceiptLifecycleEvent
from app.models.campaign import CampaignStatus
from app.models.campaign_assignment import CampaignAssignment, CampaignAssignmentStatus
from app.models.campaign_change import CampaignChangeRequest
from app.models.contact import PasswordResetToken
from app.models.disbursement import PayoutAutomaticAlert
from app.models.driver import DriverOnboardingStatus
from app.models.organization import (
    AdvertiserOrganization,
    MembershipStatus,
    OrganizationStatus,
)
from app.models.trip import TripSessionStatus
from app.models.user import UserRole, UserStatus
from app.services import staff_overview
from app.services.campaign_changes import campaign_change_snapshot
from app.services.finance_reads import receipt_rows
from app.services.staff_overview import lagos_month_utc_range

PASSWORD = "long-secure-password"


def _get(client, headers, path, **params):
    response = client.get(path, headers=headers, params=params)
    assert response.status_code == 200, response.text
    return response.json()


def _staff(maker, client, name, departments=None):
    user = create_test_user(
        maker, email=f"{name}@example.com", password=PASSWORD, staff_departments=departments
    )
    return user, auth_headers(client, user.email, PASSWORD)


def _car(maker, name):
    user = create_test_user(maker, email=f"{name}@example.com", role=UserRole.DRIVER)
    profile = create_test_driver_profile(
        maker, user_id=user.id, onboarding_status=DriverOnboardingStatus.ACTIVE
    )
    vehicle = create_test_vehicle(maker, driver_profile_id=profile.id, plate_number=f"LAG-{name}")
    return user, profile, vehicle


def test_running_jobs_and_open_offers_read_one_rule_for_figure_and_list(
    postgis_db_client, postgis_db_sessionmaker, monkeypatch
):
    """K3, K4, T: a car on a paused or ended campaign is on no running job and
    its trip is not counted as driven today; the figure never exceeds the cars
    on running jobs. Offers waiting equals Jobs > Offer sent, which leaves out an
    unexpired offer on an ended campaign. A campaign record's Current cars
    leave out declined, expired and cancelled jobs and keep a paused one."""
    maker, client = postgis_db_sessionmaker, postgis_db_client
    owner, headers = _staff(maker, client, "owner")
    _, operations = _staff(maker, client, "ops", ["operations"])
    organization, _ = create_test_organization(maker, name="Running Ads")
    now = datetime.now(UTC)
    campaigns = {
        name: create_test_campaign(
            maker,
            organization_id=organization.id,
            created_by_user_id=owner.id,
            name=name,
            campaign_status=status,
            end_at=end_at,
        )
        for name, status, end_at in (
            ("running", CampaignStatus.ACTIVE, None),
            ("paused", CampaignStatus.PAUSED, None),
            ("ended", CampaignStatus.ACTIVE, now - timedelta(days=1)),
        )
    }

    def job(campaign, car, status, **values):
        user, profile, vehicle = car
        return create_test_campaign_assignment(
            maker,
            campaign_id=campaigns[campaign].id,
            driver_profile_id=profile.id,
            vehicle_id=vehicle.id,
            assigned_by_user_id=owner.id,
            assignment_status=status,
            **values,
        )

    A = CampaignAssignmentStatus
    drivers = {}
    for index, (campaign, status) in enumerate(
        (("running", A.ACTIVE), ("paused", A.ACTIVE), ("ended", A.ACTIVE))
    ):
        car = _car(maker, f"driver-{campaign}")
        assignment = job(campaign, car, status, accepted_at=now, activated_at=now)
        trip = create_test_trip_session(
            maker,
            assignment_id=assignment.id,
            campaign_id=campaigns[campaign].id,
            driver_profile_id=car[1].id,
            vehicle_id=car[2].id,
            started_by_user_id=car[0].id,
            trip_status=TripSessionStatus.ACTIVE,
            started_at=now - timedelta(minutes=10),
        )
        add_pings(maker, trip_id=trip.id, points=[(now, 9.0 + index / 10, 7.0, 5.0)])
        drivers[campaign] = car
    job("running", _car(maker, "booked"), A.ACCEPTED, accepted_at=now)
    offered = job("running", _car(maker, "offered"), A.OFFERED)
    job("ended", _car(maker, "offered-ended"), A.OFFERED)
    lapsed = job("running", _car(maker, "lapsed"), A.OFFERED)
    declined = job("running", _car(maker, "declined"), A.OFFERED)
    job("running", _car(maker, "cancelled"), A.CANCELLED, cancelled_at=now)

    async def lapse() -> None:
        async with maker() as session:
            await lift_guards(session, CampaignAssignment)
            await session.execute(
                update(CampaignAssignment)
                .where(CampaignAssignment.id == lapsed.id)
                .values(expires_at=now - timedelta(minutes=1))
            )
            await lift_guards(session, CampaignAssignment)
            await session.execute(
                update(CampaignAssignment)
                .where(CampaignAssignment.id == declined.id)
                .values(status=A.DECLINED, declined_at=now)
            )
            await session.commit()

    asyncio.run(lapse())

    figures = _get(client, operations, "/api/v1/admin/operations-summary")["figures"]
    assert figures["cars_on_jobs"] == 1
    assert figures["cars_drove_today"] == 1
    assert figures["cars_drove_today"] <= figures["cars_on_jobs"]
    overview = _get(client, headers, "/api/v1/admin/overview-summary")["figures"]
    assert (overview["cars_on_jobs"], overview["cars_drove_today"]) == (1, 1)

    jobs = "/api/v1/admin/campaign-assignments"
    offers = _get(client, operations, jobs, scope="open_offers")
    assert figures["offers_waiting"] == offers["total"] == 1
    assert [item["id"] for item in offers["items"]] == [str(offered.id)]
    paused_id = str(campaigns["paused"].id)
    assert _get(client, operations, jobs, scope="open_offers", campaign_id=paused_id)["total"] == 0

    # The campaign record's "Cars on jobs" and the campaign list's running cars.
    running_id = str(campaigns["running"].id)
    for campaign, expected in (("running", 1), ("paused", 0), ("ended", 0)):
        total = _get(
            client, operations, jobs, scope="running", campaign_id=str(campaigns[campaign].id)
        )["total"]
        assert total == expected, campaign
    listed = {
        item["name"]: item["job_counts"]
        for item in _get(client, operations, "/api/v1/admin/campaigns", limit=100)["items"]
    }
    assert (listed["running"]["running"], listed["running"]["accepted"]) == (1, 1)
    assert (listed["paused"]["running"], listed["paused"]["active"]) == (0, 1)
    assert listed["ended"]["running"] == 0

    # Current: offered (unexpired), accepted and active only; a paused job is current.
    current = _get(client, operations, jobs, scope="current", campaign_id=running_id)
    assert current["total"] == 3
    assert {item["status"] for item in current["items"]} == {"active", "accepted", "offered"}
    one = _get(client, operations, jobs, scope="current", campaign_id=running_id, limit=1)
    assert (one["total"], len(one["items"])) == (3, 1)
    assert _get(client, operations, jobs, scope="current", campaign_id=paused_id)["total"] == 1
    ended_id = str(campaigns["ended"].id)
    assert _get(client, operations, jobs, scope="current", campaign_id=ended_id)["total"] == 0
    assert _get(client, operations, jobs, campaign_id=running_id)["total"] >= 5

    # A figure that cannot be read is unavailable, never 0.
    async def broken(_session):
        raise SQLAlchemyError("simulated read failure")

    monkeypatch.setattr(staff_overview, "_offers_waiting", broken)
    monkeypatch.setattr(staff_overview, "_cars_on_jobs", broken)
    degraded = _get(client, operations, "/api/v1/admin/operations-summary")["figures"]
    assert (degraded["offers_waiting"], degraded["cars_on_jobs"]) == (None, None)
    assert degraded["cars_drove_today"] == 1


def test_late_trips_active_campaigns_and_in_review_equal_their_lists(db_client, db_sessionmaker):
    """K1: "past the 7-day review" equals Reviews > Trips with Late (grouped by
    trip, across pages); Active campaigns equals Campaigns > Active; the
    pipeline's In review equals the Operations work list's campaigns."""
    maker, client = db_sessionmaker, db_client
    owner, headers = _staff(maker, client, "owner")
    _, compliance = _staff(maker, client, "compliance", ["compliance"])
    _, operations = _staff(maker, client, "ops", ["operations"])
    flags = "/api/v1/admin/fraud-flags"
    late = {"unresolved_only": True, "group_by_trip": True, "late": True}
    assert _get(client, compliance, flags, **late)["total"] == 0

    now = datetime.now(UTC)
    graphs = [build_graph(maker, f"late-{index}-{uuid4().hex[:8]}") for index in range(3)]
    create_flag(maker, graphs[0], detected_at=now - timedelta(days=8))
    create_flag(maker, graphs[0], flag_type="stationary_trip", detected_at=now - timedelta(days=9))
    create_flag(maker, graphs[1], detected_at=now - timedelta(days=7, minutes=5))
    create_flag(maker, graphs[2], detected_at=now - timedelta(days=2))

    attention = {
        item["kind"]: item["count"]
        for item in _get(client, headers, "/api/v1/admin/overview-summary")["attention"]
    }
    assert attention["suspicious_trips_past_review"] == 2
    pages = [_get(client, compliance, flags, **late, limit=1, offset=at) for at in (0, 1, 2)]
    assert [page["total"] for page in pages] == [2, 2, 2]
    late_trips = {page["items"][0]["trip_session_id"] for page in pages[:2]}
    assert late_trips == {str(graphs[0].trip.id), str(graphs[1].trip.id)}
    assert pages[2]["items"] == []
    every = _get(client, compliance, flags, unresolved_only=True, group_by_trip=True)
    assert every["total"] == 3

    organization, _ = create_test_organization(maker, name="Pipeline Ads")
    for name, status, end_at in (
        ("live", CampaignStatus.ACTIVE, None),
        ("live-dated", CampaignStatus.ACTIVE, now + timedelta(days=30)),
        ("past-end", CampaignStatus.ACTIVE, now - timedelta(minutes=1)),
        ("in-review", CampaignStatus.PENDING_REVIEW, None),
        ("paused", CampaignStatus.PAUSED, None),
    ):
        create_test_campaign(
            maker,
            organization_id=organization.id,
            created_by_user_id=owner.id,
            name=name,
            campaign_status=status,
            end_at=end_at,
        )
    figures = _get(client, operations, "/api/v1/admin/operations-summary")["figures"]
    active = _get(client, operations, "/api/v1/admin/campaigns", status="active", limit=1)
    assert figures["active_campaigns"] == active["total"] == 2
    pipeline = _get(client, headers, "/api/v1/admin/overview-summary")["pipelines"]["campaigns"]
    in_review = _get(client, operations, "/api/v1/admin/campaigns/pending-review", limit=1)
    assert pipeline["in_review"] == in_review["total"] == 1


def _receipt(maker, *, organization_id, actor_id, amount, observed_at, confirmed_at):
    async def create() -> PaymentReceipt:
        async with maker() as session:
            receipt = PaymentReceipt(
                organization_id=organization_id,
                method="manual_transfer",
                provider="bank_transfer",
                external_transaction_id=uuid4().hex,
                amount=Decimal(amount),
                currency="NGN",
                payer_name="Month Ads",
                evidence_reference=uuid4().hex,
                observed_at=observed_at,
            )
            session.add(receipt)
            await session.flush()
            for status, sequence, occurred_at in (
                ("recorded", 1, observed_at),
                ("confirmed", 2, confirmed_at),
            ):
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
            return receipt

    return asyncio.run(create())


def test_received_rows_show_the_time_the_month_filter_reads(db_sessionmaker):
    """K7 and K1: a payment that arrived on 30 November (Lagos) and was counted on
    1 December is December's; the row carries both times. The month's figure
    equals the sum across every page of Received > This month."""
    maker = db_sessionmaker
    owner = create_test_user(maker, email="owner@example.com")
    organization, _ = create_test_organization(maker, name="Month Ads")
    december, _ = lagos_month_utc_range(datetime(2026, 12, 2, tzinfo=UTC).date())
    now = december + timedelta(days=1)
    late = _receipt(
        maker,
        organization_id=organization.id,
        actor_id=owner.id,
        amount="150.00",
        observed_at=december - timedelta(hours=2),
        confirmed_at=december + timedelta(hours=1),
    )
    for amount in ("100.00", "25.50"):
        _receipt(
            maker,
            organization_id=organization.id,
            actor_id=owner.id,
            amount=amount,
            observed_at=december + timedelta(hours=3),
            confirmed_at=december + timedelta(hours=4),
        )

    async def read():
        async with maker() as session:
            pages = [
                await receipt_rows(session, month="this", limit=1, offset=at, now=now)
                for at in range(4)
            ]
            last = await receipt_rows(session, month="last", now=now)
            figure = await staff_overview._received_this_month(session, now)
            return pages, last, figure

    pages, last, figure = asyncio.run(read())
    assert [page["total"] for page in pages] == [3, 3, 3, 3]
    rows = [item for page in pages for item in page["items"]]
    assert len(rows) == 3
    assert (
        Decimal(figure) == sum((row["amount"] for row in rows), Decimal("0")) == Decimal("275.50")
    )
    [row] = [row for row in rows if row["id"] == late.id]
    assert row["observed_at"] < december <= row["confirmed_at"]
    assert row["confirmed_at"] == december + timedelta(hours=1)
    assert last["total"] == 0


def test_invoice_amount_after_notes_owed_across_pages_and_payment_by_id(
    db_client, db_sessionmaker, settings
):
    """K6: an invoice row carries its amount after a credit note and a debit
    note beside the issued total; "owed by advertisers" (naira only) equals the
    outstanding sum across every page of Invoices > Owing in naira, which leaves
    out an owing dollar invoice. F: the Money tab reads a payment by id only when
    it is allocated to that campaign, also one past its page; a payment allocated
    to another campaign is found there and not here."""
    from sqlalchemy import select
    from test_commercial_terms import _commercial_fixture
    from test_receipt_allocations import _accepted_terms

    from app.models.billing import Invoice, InvoiceCorrectionType, ReceiptMethod
    from app.services.billing.receipts import (
        allocate_payment_receipt,
        confirm_payment_receipt,
        record_payment_receipt,
    )
    from app.services.billing.settlements import record_invoice_correction

    admin, owner, organization, campaign = _commercial_fixture(db_sessionmaker)
    second, dollars = (
        create_test_campaign(
            db_sessionmaker,
            organization_id=organization.id,
            created_by_user_id=admin.id,
            name=name,
        )
        for name in ("Second Campaign", "Dollar Campaign")
    )

    async def setup():
        async with db_sessionmaker() as session:
            second_terms = await _accepted_terms(
                session,
                campaign=second,
                admin=admin,
                owner=owner,
                reference="REQ359-SECOND",
                amount="100.00",
                issued=True,
            )
            await _accepted_terms(
                session,
                campaign=dollars,
                admin=admin,
                owner=owner,
                reference="REQ359-DOLLARS",
                amount="70.00",
                issued=True,
            )
            # An owing invoice in another currency: the naira figure leaves it out.
            await lift_guards(session, Invoice)
            await session.execute(
                update(Invoice).where(Invoice.campaign_id == dollars.id).values(currency="USD")
            )
            terms = await _accepted_terms(
                session,
                campaign=campaign,
                admin=admin,
                owner=owner,
                reference="REQ359-NOTES",
                amount="100.00",
                issued=True,
            )
            invoice_id = await session.scalar(
                select(Invoice.id).where(Invoice.campaign_id == campaign.id)
            )
            for reference, kind, amount in (
                ("REQ359-CREDIT", InvoiceCorrectionType.CREDIT_NOTE, "30.00"),
                ("REQ359-DEBIT", InvoiceCorrectionType.DEBIT_NOTE, "10.00"),
            ):
                await record_invoice_correction(
                    session,
                    invoice_id=invoice_id,
                    actor_user_id=admin.id,
                    correction_reference=reference,
                    correction_type=kind,
                    net_amount=amount,
                    reason="Agreed change",
                )
            receipts = []
            for index, (amount, here) in enumerate(
                (("20.00", True), ("15.00", True), ("5.00", False))
            ):
                receipt = await record_payment_receipt(
                    session,
                    organization_id=organization.id,
                    actor_user_id=admin.id,
                    method=ReceiptMethod.MANUAL_TRANSFER,
                    provider="bank",
                    external_transaction_id=f"REQ359-PAY-{index}",
                    amount=amount,
                    currency="NGN",
                    payer_name="Advertiser",
                    evidence_reference=f"REQ359-PAY-{index}-evidence",
                    observed_at=datetime.now(UTC) - timedelta(days=3 - index),
                )
                await confirm_payment_receipt(
                    session,
                    receipt_id=receipt.id,
                    actor_user_id=admin.id,
                    expected_amount=amount,
                    expected_currency="NGN",
                )
                # The last payment goes to the second campaign, not this one.
                await allocate_payment_receipt(
                    session,
                    receipt_id=receipt.id,
                    commercial_terms_id=terms.id if here else second_terms.id,
                    actor_user_id=admin.id,
                    amount=amount,
                )
                receipts.append(receipt.id)
            await session.commit()
            return receipts

    receipts = asyncio.run(setup())
    headers = auth_headers(db_client, admin.email)
    [row] = _get(db_client, headers, "/api/v1/admin/invoices", campaign_id=str(campaign.id))[
        "items"
    ]
    assert (row["gross_amount"], row["amount_after_notes"]) == ("100.00", "80.00")
    assert (row["paid_amount"], row["outstanding_amount"]) == ("35.00", "45.00")

    path = "/api/v1/admin/invoices"
    every_currency = _get(db_client, headers, path, state="owing")
    assert every_currency["total"] == 3
    assert {item["currency"] for item in every_currency["items"]} == {"NGN", "USD"}
    pages = [
        _get(db_client, headers, path, state="owing", currency="NGN", limit=1, offset=at)
        for at in (0, 1, 2)
    ]
    assert [page["total"] for page in pages] == [2, 2, 2]
    assert [len(page["items"]) for page in pages] == [1, 1, 0]
    rows = [item for page in pages for item in page["items"]]
    assert {item["campaign_id"] for item in rows} == {str(campaign.id), str(second.id)}
    assert {item["currency"] for item in rows} == {"NGN"}
    owed = sum((Decimal(item["outstanding_amount"]) for item in rows), Decimal("0"))
    figures = _get(db_client, headers, "/api/v1/admin/finance-summary")["figures"]
    # 45.00 owing here and 95.00 on the second campaign; the dollar invoice is not counted.
    assert Decimal(figures["owed_by_advertisers"]) == owed == Decimal("140.00")
    refused = db_client.get(path, headers=headers, params={"currency": "naira"})
    assert refused.status_code == 422

    path, campaign_id = "/api/v1/admin/receipts", str(campaign.id)
    first_page = _get(db_client, headers, path, campaign_id=campaign_id, limit=1)
    assert first_page["total"] == 2
    assert [item["id"] for item in first_page["items"]] == [str(receipts[1])]
    older = _get(db_client, headers, path, campaign_id=campaign_id, receipt_id=str(receipts[0]))
    assert [item["id"] for item in older["items"]] == [str(receipts[0])]
    assert older["items"][0]["confirmed_at"] is not None
    other = _get(db_client, headers, path, campaign_id=campaign_id, receipt_id=str(receipts[2]))
    assert other["total"] == 0 and other["items"] == []
    theirs = _get(db_client, headers, path, campaign_id=str(second.id), receipt_id=str(receipts[2]))
    assert [item["id"] for item in theirs["items"]] == [str(receipts[2])]


def test_changes_waiting_for_a_decision_are_counted_apart_from_funding(db_client, db_sessionmaker):
    """K8: one change waiting for a decision and one waiting for funding."""
    maker, client = db_sessionmaker, db_client
    owner, headers = _staff(maker, client, "owner")
    organization, _ = create_test_organization(maker, name="Change Ads")
    campaign = create_test_campaign(
        maker,
        organization_id=organization.id,
        created_by_user_id=owner.id,
        campaign_status=CampaignStatus.ACTIVE,
    )

    async def changes() -> None:
        async with maker() as session:
            for status in ("pending_admin", "pending_funding"):
                session.add(
                    CampaignChangeRequest(
                        campaign_id=campaign.id,
                        organization_id=organization.id,
                        requested_by_user_id=owner.id,
                        client_request_id=uuid4(),
                        request_fingerprint=hashlib.sha256(status.encode()).hexdigest(),
                        proposed_changes={},
                        classifications=[],
                        impact_preview={"before": campaign_change_snapshot(campaign)},
                        status=status,
                        requested_liability_amount=Decimal("0"),
                    )
                )
            await session.commit()

    path = "/api/v1/admin/campaign-change-requests/pending"
    assert _get(client, headers, path, campaign_id=str(campaign.id))["total"] == 0
    asyncio.run(changes())
    for status in ("pending_admin", "pending_funding"):
        listed = _get(client, headers, path, campaign_id=str(campaign.id), status=status, limit=1)
        assert listed["total"] == 1, status
        assert listed["items"][0]["status"] == status
    assert _get(client, headers, path, campaign_id=str(campaign.id))["total"] == 2


def _invite(maker, organization_id, user_id, *, expires_at):
    async def create() -> None:
        async with maker() as session:
            session.add(
                PasswordResetToken(
                    purpose="advertiser_invite",
                    organization_id=organization_id,
                    user_id=user_id,
                    token_hash=hashlib.sha256(uuid4().bytes).hexdigest(),
                    session_version=1,
                    created_at=expires_at - timedelta(days=7),
                    expires_at=expires_at,
                )
            )
            await session.commit()

    asyncio.run(create())


def test_company_statuses_invite_filter_search_sort_and_running_campaigns(
    db_client, db_sessionmaker
):
    """V: the company's own state first, then its login; the needs-an-invite
    filter equals the menu's count for a Customer Service login; search finds a
    contact; sort is allow-listed; Active campaigns counts running ones only."""
    maker, client = db_sessionmaker, db_client
    owner, _ = _staff(maker, client, "owner")
    _, service = _staff(maker, client, "service", ["customer_service"])
    now = datetime.now(UTC)

    def company(name, *, login=None, user_status=UserStatus.ACTIVE, **values):
        user = None
        if login is not None:
            user = create_test_user(
                maker,
                email=f"{name.lower().replace(' ', '-')}@client.test",
                full_name=f"{name} Person",
                role=UserRole.ADVERTISER,
                user_status=user_status,
            )
        organization, _ = create_test_organization(
            maker,
            name=name,
            owner_user_id=user.id if user else None,
            membership_status=login or MembershipStatus.ACTIVE,
            **values,
        )
        return organization, user

    none, _ = company("Alpha None")
    live, live_user = company(
        "Bravo Live", login=MembershipStatus.INVITED, user_status=UserStatus.INVITED
    )
    _invite(maker, live.id, live_user.id, expires_at=now + timedelta(days=3))
    lapsed, lapsed_user = company(
        "Charlie Lapsed", login=MembershipStatus.INVITED, user_status=UserStatus.INVITED
    )
    _invite(maker, lapsed.id, lapsed_user.id, expires_at=now - timedelta(days=1))
    active, _ = company("Delta Active", login=MembershipStatus.ACTIVE)
    held, _ = company("Echo Held", login=MembershipStatus.ACTIVE, user_status=UserStatus.SUSPENDED)
    suspended, _ = company(
        "Foxtrot Suspended",
        login=MembershipStatus.ACTIVE,
        organization_status=OrganizationStatus.SUSPENDED,
    )
    disabled, _ = company("Golf Disabled", organization_status=OrganizationStatus.DISABLED)

    async def contact() -> None:
        async with maker() as session:
            await session.execute(
                update(AdvertiserOrganization)
                .where(AdvertiserOrganization.id == none.id)
                .values(operational_contact_name="Ngozi Okafor")
            )
            await session.commit()

    asyncio.run(contact())
    for name, status in (
        ("running", CampaignStatus.ACTIVE),
        ("paused", CampaignStatus.PAUSED),
        ("ended", CampaignStatus.ACTIVE),
    ):
        create_test_campaign(
            maker,
            organization_id=active.id,
            created_by_user_id=owner.id,
            name=name,
            campaign_status=status,
            end_at=now - timedelta(days=1) if name == "ended" else None,
        )

    path = "/api/v1/admin/advertiser-organizations"
    rows = {item["name"]: item for item in _get(client, service, path, limit=100)["items"]}
    # The status word staff see: the company's own state first, then the login.
    assert {name: row["login"]["company_status"] for name, row in rows.items()} == {
        "Alpha None": "none",
        "Bravo Live": "invited",
        "Charlie Lapsed": "expired",
        "Delta Active": "active",
        "Echo Held": "suspended",
        "Foxtrot Suspended": "suspended",
        "Golf Disabled": "disabled",
    }
    # The login's own state is unchanged: the record's login actions read it.
    assert rows["Foxtrot Suspended"]["login"]["status"] == "active"
    assert rows["Golf Disabled"]["login"]["status"] == "none"
    assert rows["Echo Held"]["login"]["status"] == "suspended"
    assert rows["Bravo Live"]["login"]["invite_expires_at"] is not None
    assert rows["Bravo Live"]["login"]["email"] == "bravo-live@client.test"
    assert rows["Foxtrot Suspended"]["login"]["email"] == "foxtrot-suspended@client.test"
    assert rows["Delta Active"]["live_campaign_count"] == 1

    waiting = _get(client, service, path, login="needs_invite", limit=1)
    badges = _get(client, service, "/api/v1/admin/badge-summary")
    assert waiting["total"] == badges["source_counts"]["invites"] == 2
    assert set(badges["source_counts"]) == {
        "complaints",
        "contacts",
        "disputes",
        "enquiries",
        "invites",
    }
    assert badges["total"] == sum(badges["source_counts"].values())
    both = _get(client, service, path, login="needs_invite", limit=1, offset=1)
    assert {waiting["items"][0]["name"], both["items"][0]["name"]} == {
        "Alpha None",
        "Charlie Lapsed",
    }
    for status, name in (("disabled", "Golf Disabled"), ("expired", "Charlie Lapsed")):
        assert [i["name"] for i in _get(client, service, path, login=status)["items"]] == [name]

    def names(**params):
        return [item["name"] for item in _get(client, service, path, **params)["items"]]

    assert names(q="okafor") == ["Alpha None"]
    assert names(q="charlie-lapsed@client") == ["Charlie Lapsed"]
    assert names(q="delta") == ["Delta Active"]
    assert names(sort="active_campaigns", limit=1) == ["Delta Active"]
    assert names(sort="newest", limit=1) == ["Golf Disabled"]
    assert names(limit=1) == ["Alpha None"]
    assert client.get(path, headers=service, params={"sort": "owing"}).status_code == 422


def test_problems_lists_page_apart_and_their_totals_equal_the_counts(db_client, db_sessionmaker):
    """N and T: Failed payments and Other problems page on their own and the
    Problems number is the sum of both totals; System alerts page with
    limit and offset; each for a login holding only that department."""
    maker, client = db_sessionmaker, db_client
    _, finance = _staff(maker, client, "finance", ["finance"])
    _, admin = _staff(maker, client, "admin", ["super_admin"])

    async def alerts() -> None:
        async with maker() as session:
            session.add_all(
                [
                    PayoutAutomaticAlert(kind=kind, dedupe_key=f"{kind}-{i}", detail={})
                    for kind in ("weekly_limit", "business_health")
                    for i in range(3)
                ]
            )
            await session.commit()

    alerts_path = "/api/v1/admin/payouts/automatic/alerts"
    lines_path = "/api/v1/admin/payout-lines"
    empty = _get(client, finance, alerts_path, department="finance", alert_status="open")
    assert empty["total"] == 0
    asyncio.run(alerts())
    counts = _get(client, finance, "/api/v1/admin/badge-summary")["source_counts"]
    other = [
        _get(
            client,
            finance,
            alerts_path,
            department="finance",
            alert_status="open",
            oldest_first=True,
            limit=2,
            offset=at,
        )
        for at in (0, 2)
    ]
    failed = _get(client, finance, lines_path, state="failed", limit=2, offset=0)
    assert [page["total"] for page in other] == [counts["payment_alerts"]] * 2 == [3, 3]
    assert [len(page["items"]) for page in other] == [2, 1]
    assert failed["total"] == counts["failed_payments"] == 0
    assert counts["payment_alerts"] + counts["failed_payments"] == 3

    system = [
        _get(client, admin, alerts_path, department="super_admin", limit=2, offset=at)
        for at in (0, 2)
    ]
    admin_counts = _get(client, admin, "/api/v1/admin/badge-summary")["source_counts"]
    assert [page["total"] for page in system] == [admin_counts["system_alerts"]] * 2 == [3, 3]
    ids = {item["id"] for page in system for item in page["items"]}
    assert len(ids) == 3
