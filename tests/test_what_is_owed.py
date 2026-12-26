"""What each person is told when money is owed, arrives, bounces or goes back (D239)."""

from datetime import UTC, datetime, timedelta
from decimal import Decimal
from uuid import UUID, uuid4

import pytest
from extension_fixtures import API, WEEK, monday, when
from fleet_fixtures import code_of, emails
from sqlalchemy import delete, func, select, update
from test_pay_in_full import KOBO, LIMIT, PRICE, Money

from app.main import app
from app.models.billing import (
    CommercialTerms,
    ExpeditedProductionWaiver,
    Invoice,
    InvoiceCorrection,
    InvoiceCorrectionType,
    PaymentReceipt,
    ReceiptAllocation,
)
from app.models.campaign import Campaign
from app.services.assignment_activity import evaluate_assignment_activity
from app.services.billing.common import (
    EXPEDITED_WAIVER_WORDING,
    EXPEDITED_WAIVER_WORDING_HASH,
    EXPEDITED_WAIVER_WORDING_VERSION,
)
from app.services.billing.queries import last_paid_in_full
from app.services.billing.settlements import record_invoice_correction
from app.services.email_templates import render_email_template
from app.services.money_notices import MONEY_NOTICES

CHARGE, RECEIVED = "Extra charge on your invoice", "Payment received"
BOUNCED, CANCELLED = "Payment didn't arrive", "Campaign cancelled"
REDUCED, REFUNDED = "Your invoice went down", "Refund sent"
STOPPED = "Cars can't start new trips until it is paid."
DAY = timedelta(hours=24)


class Owed(Money):
    def owner_commercial(self) -> dict:
        url = f"{API}/advertiser/campaigns/{self.campaign.id}/commercial"
        return self.ok(self.client.get(url, headers=self.owner))

    def driver_active(self, job):
        return self.client.get(f"{API}/driver/campaign-assignments/active", headers=job.headers)

    def listed(self, job) -> dict:
        page = self.client.get(
            f"{API}/admin/campaign-assignments",
            headers=self.operations,
            params={"campaign_id": str(self.campaign.id)},
        )
        return next(row for row in self.ok(page)["items"] if row["id"] == str(job.id))

    def emailed(self, title: str) -> list[str]:
        """The bodies of the emails with this subject, whoever they went to."""
        sent = [
            render_email_template(notice.type_key, notice.template_version, notice.payload)
            for notice in emails(self.maker, *MONEY_NOTICES)
        ]
        return [mail.text_body for mail in sent if mail.subject == title]

    def advertiser_read(self, title: str, *bodies: str) -> None:
        """Exactly these, in the app and by email, and nobody else reads any of it."""
        assert sorted(self.told(self.owner, title)) == sorted(bodies)
        assert len(self.emailed(title)) == len(bodies)
        for body in bodies:
            assert any(body in mail for mail in self.emailed(title))
        for headers in (self.job.headers, self.operations, self.finance):
            assert self.told(headers, title) == []

    def early_start(self):
        return self.client.post(
            f"{API}/advertiser/campaigns/{self.campaign.id}/expedited-waiver",
            headers=self.owner,
            json={
                "wording_version": EXPEDITED_WAIVER_WORDING_VERSION,
                "accepted_wording": EXPEDITED_WAIVER_WORDING,
                "accepted_wording_hash": EXPEDITED_WAIVER_WORDING_HASH,
            },
        )

    def not_agreed_early(self) -> None:
        self.rewrite(delete(ExpeditedProductionWaiver))

    def time_passes(self, passed: timedelta) -> None:
        """Every payment and note so far came that much earlier."""
        for at in (ReceiptAllocation.allocated_at, InvoiceCorrection.created_at):
            self.rewrite(update(at.class_).values({at.key: at - passed}))

    def driver_reads(self, job) -> list[dict]:
        """Everything the driver's app shows of the job and its campaign."""
        base = f"{API}/driver"
        paths = ("campaign-assignments", f"campaign-assignments/{job.id}", "current-job")
        others = [self.ok(self.client.get(f"{base}/{path}", headers=job.headers)) for path in paths]
        return [self.ok(self.driver_active(job)), *others]

    def reverse_for_refund(self) -> UUID:
        receipt = self.run(
            lambda session: session.scalar(
                select(PaymentReceipt.id).order_by(PaymentReceipt.created_at.desc()).limit(1)
            )
        )
        sent = {"kind": "refund", "reason": "Cancelled"}
        url = f"{API}/admin/receipts/{receipt}/reverse"
        self.ok(self.client.post(url, headers=self.finance, json=sent))
        return receipt

    async def paid_since(self, session) -> datetime:
        """The money rules' own answer, which the lists must give too."""
        terms = await session.get(CommercialTerms, self.campaign_terms)
        return (await last_paid_in_full(session, terms))[0]

    def refund_last_payment(self, amount) -> None:
        receipt = self.reverse_for_refund()
        refund = {
            "commercial_terms_id": str(self.campaign_terms),
            "receipt_id": str(receipt),
            "amount": str(amount),
            "settlement_provider": "bank_transfer",
            "external_reference": f"REFUND-{uuid4().hex[:8]}",
            "reason": "Cancelled",
        }
        self.ok(self.client.post(f"{API}/admin/refunds", headers=self.finance, json=refund))


@pytest.fixture
def unpaid(db_client, db_sessionmaker, settings) -> Owed:
    return Owed(db_client, db_sessionmaker, settings, paid=False)


@pytest.fixture
def approved(db_client, db_sessionmaker, settings) -> Owed:
    """Paid and approved, printing not started and no early start agreed."""
    world = Owed(db_client, db_sessionmaker, settings, produced=False)
    world.not_agreed_early()
    return world


@pytest.fixture
def running(db_client, db_sessionmaker, settings) -> Owed:
    world = Owed(db_client, db_sessionmaker, settings)
    world.fit(world.job)
    return world


STOPS = {
    # what happens: why trips stop for staff, and what the advertiser still owes
    "a debit note": ([("debit", KOBO)], "payment", KOBO),
    "a bounced payment": ([("bounce",)], "payment", PRICE),
    "paid again, not approved": ([("bounce",), ("paid", PRICE)], "approval", 0),
    "a price of zero": ([("bounce",), ("credit", PRICE)], "no_price", 0),
    "too little driver pay": ([("leave_driver_pay", -KOBO)], "driver_pay", 0),
}


@pytest.mark.parametrize("stop", STOPS)
def test_stopped_trips_are_said_wherever_a_trip_is_offered(running, stop) -> None:
    world = running
    steps, why, owed = STOPS[stop]

    def said(reason: str | None) -> None:
        assert world.commercial()["held_up_by"] == reason
        assert world.commercial()["trips_stopped"] is (reason is not None)
        assert world.listed(world.job)["held_up_by"] == reason
        assert world.owner_commercial()["trips_stopped"] is (reason is not None)
        assert world.ok(world.driver_active(world.job))["trips_paused"] is (reason is not None)

    said(None)
    world.drive(world.job)
    for name, *values in steps:
        getattr(world, name)(*values)
    said(why)
    assert Decimal(world.owner_commercial()["amount_owed"]) == owed

    refused = world.begin_trip(world.job)
    assert (refused.status_code, code_of(refused)) == (409, "TRIPS_PAUSED")
    assert refused.json()["error"]["message"] == "New trips are paused for now"
    # The advertiser is told that trips are stopped, never of a driver pay limit.
    assert "held_up_by" not in world.owner_commercial()
    assert "driver_pay_needed" not in world.owner_commercial()
    # The driver learns nothing of the reason, not even that there is one.
    shown = world.driver_active(world.job).text + refused.text
    for word in ("trips_stopped", "owed", "price", "approv", "dvertiser", str(why)):
        assert word not in shown.replace("approved_at", ""), word


def test_a_limit_too_low_for_the_next_job_holds_up_only_that_job(running) -> None:
    world = running
    second = world.another_job()
    world.leave_driver_pay(0)
    assert world.listed(second)["held_up_by"] == "driver_pay"
    assert world.listed(world.job)["held_up_by"] is None
    # The campaign's record names the held job too, and that its trips go on.
    state = world.commercial()
    assert (state["held_up_by"], state["trips_stopped"]) == ("driver_pay", False)
    world.drive(world.job)


def test_finance_is_told_once_that_the_accepted_jobs_need_a_higher_limit(approved) -> None:
    world, low = approved, "Driver pay limit too low"

    def told() -> list[str]:
        assert world.told(world.operations, low) == world.told(world.owner, low) == []
        assert world.told(world.job.headers, low) == []
        return world.told(world.finance, low)

    world.leave_driver_pay(8 * WEEK)
    world.another_job()
    assert told() == []
    world.leave_driver_pay(9 * WEEK)
    third = world.another_job()
    once = [
        f"Jobs need a driver pay limit of ₦{12 * WEEK:,.2f}. It is ₦{9 * WEEK:,.2f}. "
        "Raise it on the Money tab."
    ]
    assert told() == once
    # The same total again, whatever the limit is by then, is nothing new.
    cancel = f"{API}/admin/campaign-assignments/{third.id}/cancel"
    world.ok(world.client.post(cancel, headers=world.operations, json={"reason": "Car sold"}))
    world.leave_driver_pay(10 * WEEK)
    world.another_job()
    assert told() == once
    world.another_job()
    assert len(told()) == 2
    feed = world.ok(world.client.get(f"{API}/notifications", headers=world.finance))["items"]
    notice = next(item for item in feed if low in item["title"])
    assert notice["action_url"] == f"/admin/campaigns/{world.campaign.id}?tab=money"


def test_finance_hears_of_no_limit_before_there_is_an_approval(unpaid) -> None:
    unpaid.another_job()
    assert unpaid.told(unpaid.finance, "Driver pay limit too low") == []


@pytest.mark.parametrize("stop", ["a debit note", "a bounced payment", "paid again, not approved"])
def test_a_car_is_not_flagged_as_not_driving_while_money_stops_its_trips(running, stop) -> None:
    world = running

    def checked() -> tuple[str, int]:
        """The seven-day check, eight days from now."""
        result = world.run(
            lambda session: evaluate_assignment_activity(
                session,
                assignment_id=world.job.id,
                settings=world.settings,
                now=datetime.now(UTC) + timedelta(days=8),
            )
        )
        return result["inactivity"], len(world.told(world.operations, "No trips for 7 days"))

    def not_driving() -> int:
        params = {"attention": "inactive_car", "campaign_id": str(world.campaign.id)}
        url = f"{API}/admin/campaign-assignments"
        return world.ok(world.client.get(url, headers=world.operations, params=params))["total"]

    steps, _, _ = STOPS[stop]

    def stopped() -> None:
        for name, *values in steps:
            getattr(world, name)(*values)

    stopped()
    assert checked() == ("trips_stopped", 0)
    if world.owner_commercial()["amount_owed"] != "0.00":
        world.paid(world.owner_commercial()["amount_owed"])
    if not world.commercial()["funding_approved"]:
        world.ok(world.approve_limit())
    assert world.commercial()["trips_stopped"] is False
    assert checked() == ("opened", 1)
    assert not_driving() == 1
    # A flag raised earlier is not Operations' to follow up while the trips are stopped.
    stopped()
    assert not_driving() == 0


def test_a_limit_that_covers_either_of_two_jobs_holds_up_neither_car(approved) -> None:
    """The campaign can't start both, which its own line says."""
    world = approved
    jobs = [world.job, world.another_job()]
    for limit, campaign, car in (
        (8 * WEEK, None, None),
        (6 * WEEK, "driver_pay", None),
        (4 * WEEK - KOBO, "driver_pay", "driver_pay"),
    ):
        world.leave_driver_pay(limit)
        assert world.commercial()["held_up_by"] == campaign
        assert [world.listed(job)["held_up_by"] for job in jobs] == [car, car]


def test_a_paused_campaigns_cars_read_the_pause_before_the_money(running) -> None:
    world = running
    jobs = [world.job, world.another_job()]
    world.debit(100)
    assert [world.listed(job)["held_up_by"] for job in jobs] == ["payment"] * 2
    world.set(Campaign, world.campaign.id, status="paused")
    assert [world.listed(job)["held_up_by"] for job in jobs] == ["paused"] * 2
    assert world.commercial()["held_up_by"] is None


def test_only_staff_answers_say_why_trips_are_stopped() -> None:
    schema = app.openapi()

    def names(node, seen) -> set[str]:
        if isinstance(node, list):
            return set().union(*(names(item, seen) for item in node))
        if not isinstance(node, dict):
            return set()
        found = set(node.get("properties", {}))
        reference = node.get("$ref")
        if reference and reference not in seen:
            seen.add(reference)
            found |= names(schema["components"]["schemas"][reference.rsplit("/", 1)[1]], seen)
        return found.union(*(names(item, seen) for item in node.values()))

    told = {
        path
        for path, methods in schema["paths"].items()
        for method in methods.values()
        if names(method["responses"], set()) & {"held_up_by", "driver_pay_needed"}
    }
    assert told
    assert all(path.startswith("/api/v1/admin/") for path in told), told


def test_a_campaign_that_is_not_running_has_no_trips_to_stop(unpaid) -> None:
    world = unpaid
    assert world.commercial()["held_up_by"] == "payment"
    assert world.listed(world.job)["held_up_by"] == "payment"
    assert world.owner_commercial()["trips_stopped"] is False
    assert Decimal(world.owner_commercial()["amount_owed"]) == PRICE


@pytest.mark.parametrize("photos", ["to send", "approved"])
@pytest.mark.parametrize(
    "stop",
    [
        "a debit note",
        "a bounced payment",
        "paid again, not approved",
        "a price of zero",
        "a limit below what the jobs need",
    ],
)
def test_staff_read_what_holds_a_campaign_up_before_its_start_date(approved, stop, photos) -> None:
    """Printing has started and the campaign starts in a week."""
    world = approved
    world.set(Campaign, world.campaign.id, start_at=datetime.now(UTC) + timedelta(days=7))
    if stop not in STOPS:
        world.bounce()
        world.paid(PRICE)
        world.ok(world.approve_limit(4 * WEEK - KOBO))
    world.ok(world.start())
    if photos == "approved":
        world.fit(world.job)

    def said(reason: str | None) -> None:
        assert world.commercial()["held_up_by"] == reason
        listed = world.listed(world.job)
        assert (listed["status"], listed["held_up_by"]) == ("accepted", reason)
        # It has no trips to stop yet, and the driver learns nothing.
        assert world.owner_commercial()["trips_stopped"] is False
        assert world.driver_reads(world.job) == shown

    shown = world.driver_reads(world.job)
    if stop not in STOPS:
        said("driver_pay")
        world.ok(world.approve_limit(4 * WEEK))
        said(None)
        return
    steps, why, _ = STOPS[stop]
    said(None)
    for name, *values in steps:
        getattr(world, name)(*values)
    said(why)


def test_a_payment_notice_says_what_came_and_what_is_left(unpaid) -> None:
    world = unpaid
    world.paid(PRICE - 1250)
    short = "We received ₦998,750.00. ₦1,250.00 is still to pay."
    world.advertiser_read(RECEIVED, short)
    world.paid(1250)
    world.advertiser_read(
        RECEIVED, short, "We received ₦1,250.00. Your campaign is now paid in full."
    )


def test_a_debit_note_and_a_bounced_payment_are_told_with_what_is_now_owed(running) -> None:
    world = running
    world.debit(100)
    world.advertiser_read(
        CHARGE, f"Terrax Media added ₦100.00 to your invoice. ₦100.00 is now to pay. {STOPPED}"
    )
    world.credit(40)
    partly = "Terrax Media took ₦40.00 off your invoice. ₦60.00 is still to pay."
    world.advertiser_read(REDUCED, partly)
    world.credit(60)
    world.advertiser_read(
        REDUCED, partly, "Terrax Media took ₦60.00 off your invoice. Nothing is left to pay."
    )
    world.bounce()
    world.advertiser_read(
        BOUNCED,
        "Your payment of ₦1,000,000.00 didn't reach us. ₦1,000,000.00 is now to pay. " + STOPPED,
    )


def test_a_notice_speaks_of_trips_only_while_the_campaign_runs(approved) -> None:
    world = approved
    world.debit(100)
    world.advertiser_read(
        CHARGE, "Terrax Media added ₦100.00 to your invoice. ₦100.00 is now to pay."
    )
    world.bounce()
    world.advertiser_read(
        BOUNCED, "Your payment of ₦1,000,000.00 didn't reach us. ₦1,000,100.00 is now to pay."
    )


def test_a_note_that_changes_nothing_owed_is_not_told(approved) -> None:
    world = approved
    world.cancel_campaign()
    world.debit(100)
    world.credit(100)
    assert Decimal(world.owner_commercial()["amount_owed"]) == 0
    for title in (CHARGE, REDUCED):
        world.advertiser_read(title)


def test_a_payment_reversed_for_a_refund_is_not_said_to_have_bounced(running) -> None:
    running.reverse_for_refund()
    assert Decimal(running.owner_commercial()["amount_owed"]) == PRICE
    assert running.told(running.owner, BOUNCED) == running.emailed(BOUNCED) == []


def test_a_new_designs_invoice_is_judged_on_its_own(running) -> None:
    world = running
    change = world.accepted()
    # The unpaid design is not the campaign's debt and stops nothing.
    seen = world.owner_commercial()
    assert (Decimal(seen["amount_owed"]), seen["trips_stopped"]) == (0, False)
    world.debit(10)
    world.advertiser_read(
        CHARGE, f"Terrax Media added ₦10.00 to your invoice. ₦10.00 is now to pay. {STOPPED}"
    )

    async def charge_design(session):
        terms = UUID(change["commercial_terms_id"])
        await record_invoice_correction(
            session,
            invoice_id=await session.scalar(
                select(Invoice.id).where(Invoice.commercial_terms_id == terms)
            ),
            actor_user_id=world.admin.id,
            correction_reference="DESIGN-NOTE",
            correction_type=InvoiceCorrectionType.DEBIT_NOTE,
            net_amount="100.00",
            reason="Larger print",
        )

    world.run(charge_design)
    [design] = [body for body in world.told(world.owner, CHARGE) if "design" in body]
    assert design == (
        "Terrax Media added ₦107.50 to the invoice for your new design. ₦215.00 is now to pay."
    )


@pytest.mark.parametrize("waiting", [False, True])
def test_the_driver_pay_to_approve_covers_every_job_after_the_change(unpaid, waiting) -> None:
    """One accepted job of four weeks, not started, on a campaign that goes to five."""
    world = unpaid
    world.paid(PRICE / 2)
    assert Decimal(world.commercial()["driver_pay_needed"]) == 4 * WEEK
    needed = 4 * WEEK
    if waiting:
        assert world.move_end(monday(5))["status"] == "pending_funding"
        need = world.waiting_change()["driver_pay"]
        assert Decimal(need["limit_needed_amount"]) == 5 * WEEK
        needed = 5 * WEEK
    world.paid(PRICE / 2)
    applied = world.ok(world.approve_limit(needed))["applied_change_ids"]
    assert len(applied) == waiting
    # Exactly what was asked for is enough to start the job.
    assert Decimal(world.commercial()["driver_pay_needed"]) == needed
    world.ok(world.start())
    world.fit(world.job)
    assert world.job_view(world.job)["status"] == "active"
    assert world.held() == needed == Decimal(world.commercial()["driver_pay_needed"])


def test_running_and_accepted_jobs_both_count_towards_the_driver_pay_needed(running) -> None:
    world = running
    world.another_job()
    world.another_job(accept=False)
    assert Decimal(world.commercial()["driver_pay_needed"]) == 8 * WEEK
    assert world.move_end(monday(5))["status"] == "applied"
    assert Decimal(world.commercial()["driver_pay_needed"]) == 10 * WEEK


def test_a_job_held_back_by_the_driver_pay_limit_says_so(unpaid) -> None:
    world = unpaid
    world.paid(PRICE)
    world.ok(world.approve_limit(4 * WEEK - KOBO))
    world.ok(world.start())
    world.fit(world.job)
    assert world.job_view(world.job)["status"] == "accepted"
    blocked = world.readiness(world.job)
    assert (blocked["ready"], blocked["message"]) == (
        False,
        "The driver pay limit is too low for this job. Finance raises it on the Money tab.",
    )
    world.ok(world.approve_limit(4 * WEEK))
    assert world.readiness(world.job)["ready"] is True


@pytest.mark.parametrize("paid", [PRICE / 2, PRICE])
def test_a_refund_due_is_told_and_then_shown_as_returned(unpaid, paid) -> None:
    world = unpaid
    world.paid(paid)
    assert world.owner_commercial()["refund"] is None
    world.cancel_campaign()
    world.advertiser_read(
        CANCELLED,
        f"Your campaign has been cancelled. Terrax Media will return ₦{paid:,.2f} to you.",
    )
    seen = world.owner_commercial()
    assert seen["refund"] == {"still_due": f"{paid:.2f}", "returned": "0.00"}
    # Nothing is still to pay on a campaign that takes no more payment.
    assert Decimal(seen["amount_owed"]) == 0
    world.refund_last_payment(1000)
    first = (
        "Terrax Media returned ₦1,000.00 to you for your cancelled campaign. "
        f"₦{paid - 1000:,.2f} of your refund is still to come."
    )
    world.advertiser_read(REFUNDED, first)
    world.refund_last_payment(paid - 1000)
    world.advertiser_read(
        REFUNDED,
        first,
        f"Terrax Media returned ₦{paid - 1000:,.2f} to you for your cancelled campaign.",
    )
    refund = world.owner_commercial()["refund"]
    assert {name: Decimal(value) for name, value in refund.items()} == {
        "still_due": 0,
        "returned": paid,
    }


def test_a_cancellation_without_a_refund_promises_none(running) -> None:
    world = running
    world.cancel_campaign()
    world.advertiser_read(CANCELLED, "Your campaign has been cancelled.")
    assert world.owner_commercial()["refund"] is None


@pytest.mark.parametrize(
    "over", ["cancelled", "money is owed", "printing started", "the 24 hours are over"]
)
def test_an_early_start_is_offered_and_taken_only_while_it_changes_something(
    approved, over
) -> None:
    world = approved
    assert world.owner_commercial()["printing_from"] is not None
    code = "EARLY_START_NOT_NEEDED"
    if over == "cancelled":
        world.cancel_campaign()
        code = "CAMPAIGN_FINANCIAL_CUTOFF"
    elif over == "money is owed":
        world.debit(KOBO)
        code = "FULL_FUNDING_REQUIRED"
    elif over == "printing started":
        world.time_passes(DAY)
        world.ok(world.start(waiver_id=None))
        # A charge paid since then starts new 24 hours, but printing is not undone.
        world.debit(100)
        world.paid(100)
    else:
        world.time_passes(DAY)
    assert world.owner_commercial()["printing_from"] is None
    refused = world.early_start()
    assert (refused.status_code, code_of(refused)) == (409, code)
    count = select(func.count()).select_from(ExpeditedProductionWaiver)
    assert world.run(lambda session: session.scalar(count)) == 0


def test_the_wait_before_printing_is_shown_until_an_early_start_is_agreed(approved) -> None:
    world = approved
    world.time_passes(timedelta(hours=1))
    seen = world.owner_commercial()
    starts = when(seen["printing_from"])
    assert timedelta(hours=22) < starts - datetime.now(UTC) < timedelta(hours=23)
    assert world.commercial()["printing_from"] == seen["printing_from"]
    world.ok(world.early_start())
    assert world.owner_commercial()["printing_from"] is None


def test_an_early_start_waits_for_the_last_kobo(unpaid) -> None:
    world = unpaid
    world.paid(PRICE - KOBO)
    assert world.owner_commercial()["printing_from"] is None
    assert code_of(world.early_start()) == "FULL_FUNDING_REQUIRED"
    world.paid(KOBO)
    assert world.owner_commercial()["printing_from"] is not None
    world.ok(world.early_start())


def test_a_debit_note_moves_the_printing_time(approved) -> None:
    world = approved
    world.time_passes(timedelta(hours=10))
    first = when(world.owner_commercial()["printing_from"])
    world.debit(100)
    assert world.owner_commercial()["printing_from"] is None
    world.paid(100)
    seen = world.owner_commercial()
    assert when(seen["printing_from"]) > first
    world.ok(world.approve_limit(LIMIT))


# What happened three days ago and what happened today, on a price of PRICE; and the money
# held when it became paid in full today, none when it was paid in full three days ago.
STRETCHES = {
    "a transfer, then a credit note": ([("paid", PRICE - 100)], [("credit", 100)], PRICE - 100),
    "two transfers": ([("paid", PRICE - 100)], [("paid", 100)], PRICE),
    "a credit note, then a transfer": ([("credit", 100)], [("paid", PRICE - 100)], PRICE - 100),
    "a debit note, then its payment": (
        [("paid", PRICE)],
        [("debit", 100), ("paid", 100)],
        PRICE + 100,
    ),
    "a bounced payment, replaced": ([("paid", PRICE)], [("bounce",), ("paid", PRICE)], PRICE),
    "a transfer and a credit note, all earlier": (
        [("paid", PRICE - 100), ("credit", 100)],
        [],
        None,
    ),
    "a charge taken back": ([("paid", PRICE)], [("debit", 100), ("credit", 100)], None),
    "a charge taken back in part, then paid": (
        [("paid", PRICE)],
        [("debit", 100), ("credit", 60), ("paid", 40)],
        PRICE + 40,
    ),
    "a credit note, then a charge taken back": (
        [("paid", PRICE - 100)],
        [("credit", 100), ("debit", 50), ("credit", 50)],
        PRICE - 100,
    ),
    "a charge paid earlier": ([("paid", PRICE), ("debit", 100), ("paid", 100)], [], None),
}


@pytest.mark.parametrize("then", ["printing", "cancelled"])
@pytest.mark.parametrize("order", STRETCHES)
def test_the_24_hours_start_when_nothing_was_owing_any_more(unpaid, order, then) -> None:
    """Printing, the refund and Finance's list all count from the same moment."""
    world = unpaid
    earlier, today, held = STRETCHES[order]
    for name, *values in earlier:
        getattr(world, name)(*values)
    world.time_passes(3 * DAY)
    for name, *values in today:
        getattr(world, name)(*values)

    [waiting] = world.queued("to_fund")
    since = when(waiting["since"])
    assert since == world.run(world.paid_since)
    assert (datetime.now(UTC) - since < DAY) is (held is not None)
    starts = world.owner_commercial()["printing_from"]
    assert (starts and when(starts)) == (since + DAY if held else None)
    if then == "printing":
        world.ok(world.approve_limit())
        started = world.start(waiver_id=None)
        assert (started.status_code == 200) is (held is None), started.text
        assert held is None or code_of(started) == "PRODUCTION_WAIT_ACTIVE"
    else:
        world.cancel_campaign()
        refund = world.owner_commercial()["refund"]
        assert (refund and Decimal(refund["still_due"])) == held


def test_notes_of_one_moment_count_together(unpaid) -> None:
    """The price went from the whole to 10 less, never to 30 less."""
    world = unpaid
    world.paid(PRICE - 20)
    world.debit(20)
    world.credit(30)
    world.rewrite(update(InvoiceCorrection).values(created_at=datetime.now(UTC)))
    assert world.run(world.paid_since) is None
    assert world.queued("to_fund") == []
    world.paid(10)
    [waiting] = world.queued("to_fund")
    assert when(waiting["since"]) == world.run(world.paid_since)


@pytest.mark.parametrize("days", [0, 3])
def test_an_unpaid_charge_stops_printing_but_never_reopens_the_refund(unpaid, days) -> None:
    world = unpaid
    world.paid(PRICE)
    world.time_passes(days * DAY)
    world.debit(100)
    assert world.owner_commercial()["printing_from"] is None
    assert code_of(world.start(waiver_id=None)) == "FULL_FUNDING_REQUIRED"
    world.cancel_campaign()
    refund = world.owner_commercial()["refund"]
    assert (refund and Decimal(refund["still_due"])) == (None if days else PRICE)


def test_a_price_credited_to_zero_is_neither_owed_nor_paid(unpaid) -> None:
    world = unpaid
    world.paid(PRICE)
    world.bounce()
    world.credit(PRICE)
    [own] = world.owner_commercial()["invoices"]
    assert (own["payment_status"], own["state"]) == ("no_price", "no_price")
    assert world.commercial()["invoices"][0]["state"] == "no_price"
    assert world.invoice(world.campaign_terms)["state"] == "no_price"
    for state in ("paid", "owing"):
        page = world.client.get(
            f"{API}/admin/invoices", headers=world.finance, params={"state": state}
        )
        assert world.ok(page)["items"] == []
    world.debit(100)
    assert world.invoice(world.campaign_terms)["state"] == "owing"
    world.paid(100)
    assert world.invoice(world.campaign_terms)["state"] == "paid"


def test_a_driver_cannot_tell_a_pause_from_missing_money(running) -> None:
    world = running

    def read() -> tuple:
        refused = world.begin_trip(world.job)
        error = refused.json()["error"]
        return (
            world.driver_reads(world.job),
            refused.status_code,
            {key: error[key] for key in error if key != "request_id"},
        )

    world.debit(100)
    money = read()
    world.paid(100)
    world.set(Campaign, world.campaign.id, status="paused")
    assert read() == money
    assert (money[1], money[2]["code"]) == (409, "TRIPS_PAUSED")
    assert "paused" not in str(money[0]).replace("trips_paused", "")


def test_a_payment_for_a_new_design_is_told_with_that_designs_balance(running) -> None:
    world = running
    change = world.accepted()
    world.debit(10)
    world.transfer(change, "100.00")
    short = "We received ₦100.00 for your new design. ₦7.50 is still to pay."
    world.advertiser_read(RECEIVED, *world.told(world.owner, RECEIVED))
    assert short in world.told(world.owner, RECEIVED)
    world.transfer(change, "7.50")
    paid = "We received ₦7.50 for your new design. Your new design is now paid in full."
    assert paid in world.told(world.owner, RECEIVED)
    assert len(world.told(world.owner, RECEIVED)) == len(world.emailed(RECEIVED)) == 3
