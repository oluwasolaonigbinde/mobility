"""Nothing starts until the whole price is paid, for every campaign (D239)."""

from datetime import UTC, datetime
from decimal import Decimal
from uuid import uuid4

import pytest
from conftest import create_test_user
from extension_fixtures import API, WEEK, World, monday, together
from fleet_fixtures import code_of, staff
from invoice_helpers import approve_funding, waive_wait
from sqlalchemy import select

from app.core.staff_access import StaffDepartment
from app.models.billing import (
    CommercialTerms,
    Invoice,
    InvoiceCorrectionType,
    PaymentReceipt,
    ReceiptReversalKind,
)
from app.services import work_sources
from app.services.billing.authority import effective_financial_authorization
from app.services.billing.queries import paid_in_full_since
from app.services.billing.receipts import reverse_payment_receipt
from app.services.billing.settlements import record_invoice_correction

PRICE, KOBO = Decimal("1000000.00"), Decimal("0.01")
LIMIT = "900000.00"
UNPAID = "FULL_FUNDING_REQUIRED"
UNAPPROVED = "FUNDING_APPROVAL_REQUIRED"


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
        """The bank takes the campaign's last payment back."""
        last = select(PaymentReceipt.id).order_by(PaymentReceipt.created_at.desc()).limit(1)
        await reverse_payment_receipt(
            session,
            receipt_id=await session.scalar(last),
            actor_user_id=self.admin.id,
            kind=ReceiptReversalKind.NOT_RECEIVED,
            reason="The bank took it back",
        )

    def bounce(self) -> None:
        self.run(self.bouncing)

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
        """Printing starts early: the advertiser agrees first, once they can."""
        if "waiver_id" not in body:
            if self.commercial()["printing_from"]:
                self.waiver = self.run(
                    lambda session: waive_wait(
                        session, campaign_id=self.campaign.id, owner_id=self.owner_id
                    )
                )
            body["waiver_id"] = self.waiver and str(self.waiver.id)
        return self.client.post(
            f"{self.admin_url}/production-start", headers=headers or self.operations, json=body
        )

    def activate(self, job):
        url = f"{API}/admin/campaign-assignments/{job.id}/activate"
        return self.client.post(url, headers=self.operations, json={})

    def funded(self) -> bool:
        """What the campaigns list says of the funding."""
        page = self.client.get(f"{API}/admin/campaigns", headers=self.finance)
        [campaign] = self.ok(page)["items"]
        return campaign["readiness"]["funded"]

    def commercial(self) -> dict:
        return self.ok(self.client.get(f"{self.admin_url}/commercial", headers=self.finance))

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
    assert code_of(trip) == "TRIPS_PAUSED"
    # The driver learns only that work can't go on now, never why.
    assert not any(word in trip.text for word in ("paid", "pay ", "price", "advertiser"))
    assert code_of(world.activate(second)) == UNPAID
    # Neither a higher limit nor the same approval again, which would apply waiting changes.
    for limit in ("950000.00", LIMIT):
        assert code_of(world.approve_limit(limit)) == UNPAID
    world.paid(KOBO)
    # The approval still stands on payments that arrived: the trips go on, and nothing is
    # asked of Finance.
    assert world.queue("to_fund") == []
    world.drive(world.job)
    world.ok(world.approve_limit("950000.00"))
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
    world.bounce()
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


def test_a_small_bounced_payment_ends_the_approval_of_a_running_campaign(unpaid) -> None:
    """The payment left alone covers every hold; still nothing new starts on it."""
    world = unpaid
    world.paid(PRICE - 100)
    world.paid(100)
    world.ok(world.approve_limit())
    world.ok(world.start())
    world.fit(world.job)
    world.drive(world.job)
    second = world.another_job()
    world.bounce()
    world.paid(100)

    assert world.queue("to_fund") == [f"{PRICE:.2f}"]
    trip = world.begin_trip(world.job)
    assert code_of(trip) == "TRIPS_PAUSED"
    assert code_of(world.activate(second)) == UNAPPROVED
    blocked = world.readiness(second)
    assert blocked["blocker_code"] == UNAPPROVED
    assert blocked["message"] == "Waiting for Finance to approve the campaign's funding."
    assert world.move_end(monday(5))["status"] == "pending_funding"
    need = world.waiting_change()["driver_pay"]
    # No limit is in force: the change needs the whole of what both jobs hold with it, the
    # second one once it starts.
    assert (need["limit_amount"], need["owing"]) == ("0.00", None)
    assert Decimal(need["limit_needed_amount"]) == 2 * 5 * WEEK

    enough = need["limit_needed_amount"]
    assert len(world.ok(world.approve_limit(enough))["applied_change_ids"]) == 1
    # The running job holds five weeks; the second one, for now, only its added week.
    assert world.held() == 6 * WEEK
    assert world.queue("to_fund") == []
    world.drive(world.job)
    world.fit(second)
    assert world.job_view(second)["status"] == "active"
    # Exactly enough: the jobs now hold all of it.
    assert world.held() == Decimal(enough) < Decimal(LIMIT)


def test_production_waits_for_a_new_approval_once_its_payment_bounced(
    db_client, db_sessionmaker, settings
) -> None:
    world = Money(db_client, db_sessionmaker, settings, produced=False)
    assert (world.funded(), world.commercial()["funding_approved"]) == (True, True)
    world.bounce()
    world.paid(PRICE)
    assert code_of(world.start()) == UNAPPROVED
    shown = world.commercial()
    assert (shown["funding_approved"], shown["production_can_start"]) == (False, False)
    # The last approval is still shown, with its limit.
    assert shown["financial_authority"]["max_driver_liability"] == LIMIT
    assert world.funded() is False
    assert world.queue("to_fund") == [f"{PRICE:.2f}"]
    world.ok(world.approve_limit())
    assert (world.funded(), world.commercial()["funding_approved"]) == (True, True)
    world.ok(world.start())


def test_a_bounced_payment_credited_away_still_needs_a_new_approval(unpaid) -> None:
    world = unpaid
    world.paid(PRICE - 100)
    world.paid(100)
    world.ok(world.approve_limit())
    world.bounce()
    bounced = datetime.now(UTC)
    world.credit(100)
    # No new payment came in, and Finance is still asked, from when the price became paid.
    [waiting] = world.queued("to_fund")
    assert waiting["amount"] == f"{PRICE - 100:.2f}"
    assert datetime.fromisoformat(waiting["since"]) > bounced
    assert code_of(world.start()) == UNAPPROVED
    world.ok(world.approve_limit())
    assert world.queue("to_fund") == []
    world.ok(world.start())


def test_a_limit_is_lowered_only_once_its_approval_is_no_longer_in_force(unpaid) -> None:
    """A credit note below the last limit leaves a way on: a lower limit, which still
    covers what the jobs hold and stays within the money paid."""
    world = unpaid
    world.paid(PRICE / 2)
    world.paid(PRICE / 2)
    world.ok(world.approve_limit())
    world.ok(world.start())
    world.fit(world.job)
    assert code_of(world.approve_limit(Decimal(LIMIT) - KOBO)) == "DRIVER_PAY_LIMIT_LOWERED"

    world.bounce()
    world.credit(PRICE / 2)
    assert world.begin_trip(world.job).status_code == 409
    assert code_of(world.approve_limit()) == "DRIVER_LIABILITY_EXCEEDS_AUTHORITY"
    holds = world.held()
    below = world.approve_limit(holds - KOBO)
    assert code_of(below) == "DRIVER_PAY_LIMIT_BELOW_HELD"
    assert below.json()["error"]["details"] == {"held_amount": f"{holds:.2f}"}

    world.ok(world.approve_limit(holds))
    world.drive(world.job)
    assert world.queue("to_fund") == []
    # The lower limit is now the one in force: it can rise, and not fall again.
    world.ok(world.approve_limit(holds + 1))
    assert code_of(world.approve_limit(holds)) == "DRIVER_PAY_LIMIT_LOWERED"


@pytest.mark.parametrize("way_out", ["the job is removed", "a debit note is paid"])
def test_jobs_that_hold_more_than_the_money_left_need_no_guessing(unpaid, way_out) -> None:
    world = unpaid
    world.paid(100)
    world.paid(PRICE - 100)
    world.ok(world.approve_limit())
    world.ok(world.start())
    world.fit(world.job)
    world.bounce()
    world.credit(PRICE - 100)
    holds = {"held_amount": f"{world.held():.2f}", "paid_amount": "100.00"}
    for limit in ("50.00", LIMIT):
        refused = world.approve_limit(limit)
        assert code_of(refused) == "JOBS_HOLD_MORE_THAN_PAID"
        assert refused.json()["error"]["details"] == holds
    # Finance is told of both ways out, and each one works.
    if way_out == "the job is removed":
        url = f"{API}/admin/campaign-assignments/{world.job.id}/cancel"
        world.ok(world.client.post(url, headers=world.operations, json={"reason": "No money"}))
        world.ok(world.approve_limit("50.00"))
    else:
        short = world.held() - 100
        world.debit(short)
        world.paid(short)
        world.ok(world.approve_limit(world.held()))
        world.drive(world.job)


@pytest.mark.parametrize("started", [False, True])
def test_a_price_of_zero_is_never_paid(db_client, db_sessionmaker, settings, started) -> None:
    world = Money(db_client, db_sessionmaker, settings, produced=started)
    if started:
        world.fit(world.job)
    second = world.another_job()
    world.bounce()
    world.credit(PRICE)
    assert world.queue("to_fund") == []
    assert code_of(world.approve_limit()) == "CAMPAIGN_PRICE_ZERO"
    if not started:
        assert code_of(world.start()) == "CAMPAIGN_PRICE_ZERO"
        assert world.commercial()["production_can_start"] is False
    assert code_of(world.activate(second)) == "CAMPAIGN_PRICE_ZERO"
    message = "The campaign's price is zero. Finance must add a debit note."
    assert world.readiness(second)["message"] == message
    assert world.begin_trip(world.job).status_code == (409 if started else 400)
    # A debit note gives it a price again, and that is paid and approved like any other.
    world.debit(PRICE)
    assert code_of(world.approve_limit()) == UNPAID
    world.paid(PRICE)
    world.ok(world.approve_limit())


STATES = {
    # what happens: whether the price is then paid, and whether an approval is in force
    "short": ([("paid", PRICE - KOBO)], False, False),
    "exact": ([("paid", PRICE)], True, False),
    "approved": ([("paid", PRICE), ("approve",)], True, True),
    "credit note": ([("paid", PRICE - 100), ("credit", 100), ("approve",)], True, True),
    "debit note": ([("paid", PRICE), ("approve",), ("debit", KOBO)], False, True),
    "debit note paid": (
        [("paid", PRICE), ("approve",), ("debit", KOBO), ("paid", KOBO)],
        True,
        True,
    ),
    "overpaid": ([("paid", PRICE - 100), ("overpay", 200, 100), ("approve",)], True, True),
    "bounced": ([("paid", PRICE), ("approve",), ("bounce",)], False, False),
    "replaced in part": (
        [("paid", PRICE), ("approve",), ("bounce",), ("paid", PRICE - KOBO)],
        False,
        False,
    ),
    "replaced in full": (
        [("paid", PRICE), ("approve",), ("bounce",), ("paid", PRICE)],
        True,
        False,
    ),
    "approved again": (
        [("paid", PRICE), ("approve",), ("bounce",), ("paid", PRICE), ("approve",)],
        True,
        True,
    ),
    "bounced after a second approval": (
        # The first approval, still whole, never takes over from the second.
        [("paid", PRICE), ("approve",), ("debit", 100), ("paid", 100), ("approve", "950000.00")]
        + [("bounce",), ("credit", 100)],
        True,
        False,
    ),
    "credited down": (
        [("paid", PRICE - 100), ("paid", 100), ("approve",), ("bounce",), ("credit", 100)],
        True,
        False,
    ),
    "zero": ([("credit", PRICE)], False, False),
    "bounced, then zero": (
        [("paid", PRICE), ("approve",), ("bounce",), ("credit", PRICE)],
        False,
        False,
    ),
}


@pytest.mark.parametrize("state", STATES)
def test_the_lists_and_the_money_rules_agree_on_what_is_paid_and_approved(unpaid, state) -> None:
    world = unpaid
    steps, paid, approved = STATES[state]
    do = {
        "paid": world.paid,
        "credit": world.credit,
        "debit": world.debit,
        "bounce": world.bounce,
        "approve": lambda limit=LIMIT: world.ok(world.approve_limit(limit)),
        "overpay": lambda sent, part: world.ok(world.pay(sent, allocation_amount=str(part))),
    }
    for name, *values in steps:
        do[name](*values)

    async def read(session):
        terms = await session.get(CommercialTerms, world.campaign_terms)
        listed = await session.execute(
            select(work_sources._paid_in_full(), work_sources._current_authorization_id()).where(
                CommercialTerms.id == terms.id
            )
        )
        by_rule = await effective_financial_authorization(session, campaign_id=world.campaign.id)
        by_list = listed.one()
        assert by_list[1] == (by_rule and by_rule.id)
        return await paid_in_full_since(session, terms) is not None, by_list[0], by_rule is not None

    assert world.run(read) == (paid, paid, approved)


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
    waiting = [(row["held_up_by"], row["fitting"]["block"]) for row in world.ok(page)["items"]]
    assert waiting == [("payment", None)] * 2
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
