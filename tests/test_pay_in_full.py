"""Nothing starts until the whole price is paid, for every campaign (D239)."""

from datetime import UTC, datetime
from decimal import Decimal
from uuid import uuid4

import pytest
from conftest import create_test_user
from extension_fixtures import API, World, monday, together
from fleet_fixtures import code_of, staff
from invoice_helpers import approve_funding
from sqlalchemy import select

from app.core.staff_access import StaffDepartment
from app.models.billing import (
    Invoice,
    InvoiceCorrectionType,
    PaymentReceipt,
    ReceiptReversalKind,
)
from app.services.billing.receipts import reverse_payment_receipt
from app.services.billing.settlements import record_invoice_correction

PRICE, KOBO = Decimal("1000000.00"), Decimal("0.01")
LIMIT = "900000.00"
UNPAID = "FULL_FUNDING_REQUIRED"


class Money(World):
    """A campaign priced at one million naira with one accepted job; `paid=False` leaves the
    price accepted and invoiced, with nothing paid."""

    @property
    def admin_url(self) -> str:
        return f"{API}/admin/campaigns/{self.campaign.id}"

    def pay(self, amount, **sent):
        """Finance records a bank transfer, all of it for this price unless told."""
        body = {
            "organization_id": str(self.organization.id),
            "commercial_terms_id": str(self.campaign_terms),
            "external_transaction_id": f"BANK-{uuid4().hex[:10]}",
            "observed_amount": str(amount),
            "expected_amount": str(amount),
            "currency": "NGN",
            "payer_name": "Advertiser",
            "evidence_reference": "Bank advice",
            "observed_at": datetime.now(UTC).isoformat(),
        }
        url = f"{API}/admin/billing/manual-transfers"
        return self.client.post(url, headers=self.finance, json=body | sent)

    def paid(self, amount) -> None:
        assert self.ok(self.pay(amount))["matched"] is True

    def noting(self, kind: InvoiceCorrectionType, amount):
        async def note(session):
            invoice = await session.scalar(
                select(Invoice.id).where(Invoice.commercial_terms_id == self.campaign_terms)
            )
            await record_invoice_correction(
                session,
                invoice_id=invoice,
                actor_user_id=self.admin.id,
                correction_reference=f"NOTE-{uuid4().hex[:8]}",
                correction_type=kind,
                net_amount=str(amount),
                reason="Agreed with the advertiser",
            )

        return note

    def credit(self, amount) -> None:
        self.run(self.noting(InvoiceCorrectionType.CREDIT_NOTE, amount))

    def debit(self, amount) -> None:
        self.run(self.noting(InvoiceCorrectionType.DEBIT_NOTE, amount))

    async def bouncing(self, session) -> None:
        """The bank takes the campaign's payment back."""
        await reverse_payment_receipt(
            session,
            receipt_id=await session.scalar(select(PaymentReceipt.id)),
            actor_user_id=self.admin.id,
            kind=ReceiptReversalKind.NOT_RECEIVED,
            reason="The bank took it back",
        )

    def approving_funding(self, limit=LIMIT):
        """Another Finance person's approval: only the campaign's lock makes it wait."""
        other = create_test_user(
            self.maker, email="other@finance.example", staff_departments=["finance"]
        )
        return lambda session: approve_funding(
            session, campaign_id=self.campaign.id, admin=other, limit=limit
        )

    def approve_limit(self, limit=LIMIT):
        return self.client.post(
            f"{self.admin_url}/financial-authority",
            headers=self.finance,
            json={"max_driver_liability": str(limit), "reason": "Paid in full"},
        )

    def start(self, *, headers=None, **body):
        return self.client.post(
            f"{self.admin_url}/production-start",
            headers=headers or self.operations,
            json={"waiver_id": str(self.waiver.id), **body},
        )

    def activate(self, job):
        url = f"{API}/admin/campaign-assignments/{job.id}/activate"
        return self.client.post(url, headers=self.operations, json={})

    def readiness(self, job) -> dict:
        url = f"{API}/admin/campaign-assignments/{job.id}/readiness"
        return self.ok(self.client.get(url, headers=self.operations))

    def begin_trip(self, job):
        return self.client.post(
            f"{API}/driver/trips/start",
            headers=job.headers,
            json={"assignment_id": str(job.id), "evidence_protocol_version": 2, "metadata": {}},
        )

    def queued(self, name: str) -> list[dict]:
        """How this campaign waits in one of Finance's lists."""
        page = self.client.get(
            f"{API}/admin/money-queues",
            headers=self.finance,
            params={"queue": name, "campaign_id": str(self.campaign.id)},
        )
        return self.ok(page)["items"]

    def queue(self, name: str) -> list[str]:
        return [row["amount"] for row in self.queued(name)]

    def owing(self) -> list[tuple[str, str]]:
        """What Finance's unpaid invoices say this campaign paid, and still owes."""
        page = self.client.get(
            f"{API}/admin/invoices", headers=self.finance, params={"state": "owing"}
        )
        return [(row["paid_amount"], row["outstanding_amount"]) for row in self.ok(page)["items"]]

    def waiting_change(self) -> dict:
        page = self.client.get(
            f"{API}/admin/campaign-change-requests/pending",
            headers=self.finance,
            params={"campaign_id": str(self.campaign.id), "status": "pending_funding"},
        )
        [change] = self.ok(page)["items"]
        return change


@pytest.fixture
def unpaid(db_client, db_sessionmaker, settings) -> Money:
    return Money(db_client, db_sessionmaker, settings, paid=False)


@pytest.fixture
def running(db_client, db_sessionmaker, settings) -> Money:
    """Paid, approved, in production, with its car on the road."""
    world = Money(db_client, db_sessionmaker, settings)
    world.fit(world.job)
    return world


def nothing_starts(world: Money) -> None:
    assert code_of(world.approve_limit()) == UNPAID
    assert code_of(world.start()) == UNPAID
    assert code_of(world.activate(world.job)) == UNPAID
    assert world.queue("to_fund") == []


@pytest.mark.parametrize("last", ["transfer", "credit note", "after a debit note", "overpayment"])
def test_a_kobo_short_starts_nothing_and_the_exact_price_starts_everything(unpaid, last) -> None:
    world = unpaid
    if last == "transfer":
        world.paid(PRICE - KOBO)
        finish, paid = (lambda: world.paid(KOBO)), PRICE
    elif last == "credit note":
        world.paid(PRICE - 100)
        world.credit(100 - KOBO)
        finish, paid = (lambda: world.credit(KOBO)), PRICE - 100
    elif last == "after a debit note":
        world.paid(PRICE)
        world.debit(KOBO)
        finish, paid = (lambda: world.paid(KOBO)), PRICE + KOBO
    else:
        world.paid(PRICE - 100)
        # More than is owed never counts by itself; Finance puts only what is owed on the price.
        assert world.pay(200).status_code == 409
        finish = lambda: world.ok(world.pay(200, allocation_amount="100.00"))  # noqa: E731
        paid = PRICE
    owed = Decimal(100) if last == "overpayment" else KOBO
    assert [Decimal(left) for _, left in world.owing()] == [owed]
    nothing_starts(world)

    finish()
    assert world.owing() == []
    assert world.queue("to_fund") == [f"{paid:.2f}"]
    world.ok(world.approve_limit())
    assert world.queue("to_fund") == []
    world.ok(world.start())
    world.fit(world.job)
    assert world.job_view(world.job)["status"] == "active"
    world.drive(world.job)


def test_a_debit_note_stops_a_running_campaign_until_it_is_paid(running) -> None:
    world = running
    world.drive(world.job)
    second = world.another_job()
    world.debit(KOBO)
    trip = world.begin_trip(world.job)
    assert code_of(trip) == "NEW_WORK_NOT_FINANCIALLY_AUTHORIZED"
    # The driver learns only that work can't go on now, never why.
    assert not any(word in trip.text for word in ("paid", "pay ", "price", "advertiser"))
    assert code_of(world.activate(second)) == UNPAID
    # Neither a higher limit nor the same approval again, which would apply waiting changes.
    for limit in ("950000.00", LIMIT):
        assert code_of(world.approve_limit(limit)) == UNPAID
    world.paid(KOBO)
    world.ok(world.approve_limit("950000.00"))
    world.drive(world.job)
    world.fit(second)
    assert world.job_view(second)["status"] == "active"


def test_an_approved_campaign_a_kobo_short_cannot_start_production(
    db_client, db_sessionmaker, settings
) -> None:
    world = Money(db_client, db_sessionmaker, settings, produced=False)
    world.debit(KOBO)
    assert code_of(world.start()) == UNPAID
    world.paid(KOBO)
    world.ok(world.start())


def test_a_bounced_payment_is_replaced_in_part_then_in_full(running) -> None:
    world = running
    world.run(world.bouncing)
    assert world.begin_trip(world.job).status_code == 409
    world.paid(PRICE - KOBO)
    assert world.begin_trip(world.job).status_code == 409
    assert code_of(world.approve_limit()) == UNPAID
    assert world.queue("to_fund") == []
    world.paid(KOBO)
    # Paid again, but the approval stood on the payment that bounced.
    assert world.begin_trip(world.job).status_code == 409
    assert world.queue("to_fund") == [f"{PRICE:.2f}"]
    world.ok(world.approve_limit())
    world.drive(world.job)


def test_an_invoice_credited_to_zero_is_never_approved_or_started(unpaid) -> None:
    unpaid.credit(PRICE)
    assert unpaid.queue("to_fund") == []
    refused = unpaid.approve_limit()
    assert code_of(refused) == "INVALID_FINANCIAL_AUTHORITY_AMOUNT"
    assert code_of(unpaid.start()) == "PRODUCTION_FINANCIAL_AUTHORITY_REQUIRED"


def test_a_part_paid_campaign_takes_jobs_but_says_what_it_waits_for(unpaid) -> None:
    world = unpaid
    world.paid(PRICE / 2)
    assert world.owing() == [("500000.00", "500000.00")]
    offered = world.another_job(accept=False)
    world.accept_job(offered)
    assert world.job_view(offered)["status"] == "accepted"
    page = world.client.get(
        f"{API}/admin/campaign-assignments",
        headers=world.operations,
        params={"attention": "jobs_to_fit"},
    )
    assert {row["fitting"]["block"] for row in world.ok(page)["items"]} == {"payment"}
    blocked = world.readiness(world.job)
    assert (blocked["ready"], blocked["blocker_code"]) == (False, UNPAID)
    assert blocked["message"] == "Waiting for the advertiser's payment."
    # The driver is shown nothing of the payment.
    shown = world.job_view(world.job)
    world.paid(PRICE / 2)
    assert world.job_view(world.job) == shown


def test_a_part_paid_campaigns_change_waits_and_shows_what_is_paid(unpaid) -> None:
    world = unpaid
    world.paid(PRICE / 2)
    assert world.move_end(monday(5))["status"] == "pending_funding"
    owing = world.waiting_change()["driver_pay"]["owing"]
    assert owing == {"paid_amount": "500000.00", "price_amount": "1000000.00"}
    assert code_of(world.approve_limit()) == UNPAID
    assert world.waiting_change()["status"] == "pending_funding"
    half_paid_until = datetime.now(UTC)
    world.paid(PRICE / 2)
    assert world.waiting_change()["driver_pay"]["owing"] is None
    # The approval waits from the payment that completed the price, not from the first.
    [waiting] = world.queued("to_fund")
    assert datetime.fromisoformat(waiting["since"]) > half_paid_until
    assert len(world.ok(world.approve_limit())["applied_change_ids"]) == 1


def test_spare_driver_pay_applies_no_change_while_a_debit_note_is_owed(running) -> None:
    world = running
    world.debit(100)
    change = world.move_end(monday(5))
    assert change["status"] == "pending_funding"
    owing = world.waiting_change()["driver_pay"]["owing"]
    assert owing == {"paid_amount": "1000000.00", "price_amount": "1000100.00"}
    assert world.approve(change["id"])["status"] == "pending_funding"
    world.paid(100)
    assert world.approve(change["id"])["status"] == "applied"


def test_no_request_field_route_or_login_starts_an_unpaid_campaign(unpaid) -> None:
    world = unpaid
    world.paid(PRICE - KOBO)
    request = world.ok(world.client.get(f"{world.admin_url}/commercial", headers=world.finance))[
        "quote_request"
    ]
    quotation = {
        "quote_reference": "CREDIT-ASKED",
        "currency": "NGN",
        "line_items": [{"code": "M", "description": "Media", "kind": "media", "amount": "1.00"}],
        "production_scope": {},
        "tax_rate": "0",
    }
    approval = {"max_driver_liability": "1.00", "reason": "Trusted company"}
    revise = f"quote-requests/{request['id']}/revisions"
    approve = f"campaigns/{world.campaign.id}/financial-authority"
    for path, body, field, value in (
        (revise, quotation, "payment_class", "standard_prepaid"),
        (revise, quotation, "payment_terms", {}),
        (approve, approval, "authority_type", "x"),
        (approve, approval, "credit_limit", "5.00"),
        (approve, approval, "due_at", "2030-01-01"),
        (approve, approval, "credit_terms", {}),
    ):
        sent = world.client.post(
            f"{API}/admin/{path}", headers=world.finance, json=body | {field: value}
        )
        assert sent.status_code == 422, (path, field, sent.text)
        assert field in sent.text
    gone = world.client.post(f"{API}/admin/credit-settlements", headers=world.finance, json={})
    assert gone.status_code == 404

    every_department = [department.value for department in StaffDepartment]
    logins = [
        world.owner,
        world.job.headers,
        *(staff(world.client, world.maker, name) for name in every_department),
        staff(world.client, world.maker, *every_department),
    ]
    for headers in logins:
        funding = f"{world.admin_url}/financial-authority"
        for refused in (
            world.client.post(funding, headers=headers, json=approval),
            world.start(headers=headers, override=True),
        ):
            assert refused.status_code in {403, 409}, refused.text
            assert refused.status_code == 403 or code_of(refused) == UNPAID


@pytest.mark.parametrize("change", ["bounce", "debit note"])
def test_an_approval_waits_for_a_change_to_what_is_paid(
    db_client, db_sessionmaker, settings, change
) -> None:
    world = Money(db_client, db_sessionmaker, settings, paid=False)
    world.paid(PRICE)
    work = (
        world.bouncing
        if change == "bounce"
        else world.noting(InvoiceCorrectionType.DEBIT_NOTE, KOBO)
    )
    assert together(world, work, world.approving_funding()) == ["done", UNPAID]
    assert world.queue("to_fund") == []


@pytest.mark.parametrize("change", ["bounce", "debit note"])
def test_an_approval_first_still_starts_nothing_once_money_is_owed(
    db_client, db_sessionmaker, settings, change
) -> None:
    world = Money(db_client, db_sessionmaker, settings, paid=False)
    world.paid(PRICE)
    work = (
        world.bouncing
        if change == "bounce"
        else world.noting(InvoiceCorrectionType.DEBIT_NOTE, KOBO)
    )
    assert together(world, world.approving_funding(), work) == ["done", "done"]
    assert code_of(world.start()) == UNPAID


@pytest.mark.parametrize(
    ("paid", "started", "disposition", "refundable"),
    [
        (Decimal(0), False, "no_settlement", "0.00"),
        (PRICE / 2, False, "cash_refund_due", "500000.00"),
        (PRICE, False, "cash_refund_due", "1000000.00"),
        (PRICE, True, "cash_refund_not_due", "0.00"),
    ],
)
def test_cancelling_settles_only_the_cash_that_was_paid(
    unpaid, paid, started, disposition, refundable
) -> None:
    if paid:
        unpaid.paid(paid)
    if started:
        unpaid.ok(unpaid.approve_limit())
        unpaid.ok(unpaid.start())
    cancelled = unpaid.cancel_campaign()
    assert (cancelled["disposition"], cancelled["refundable_amount"]) == (disposition, refundable)
    due = [refundable] if disposition == "cash_refund_due" else []
    assert unpaid.queue("refunds_due") == due
