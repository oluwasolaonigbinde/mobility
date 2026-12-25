"""A new design on a running campaign: the steps, its own price, and each car (D236)."""

import asyncio
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from conftest import auth_headers, create_test_organization, create_test_user
from design_change_fixtures import API, PRICE, World
from fleet_fixtures import staff
from sqlalchemy import select, update

from app.api.v1.dependencies import get_storage_provider
from app.core.errors import AppError
from app.models.billing import AcceptanceMethod, CommercialTerms, PaymentReceipt
from app.models.campaign import Campaign, CampaignCreative, CreativeStatus
from app.models.campaign_assignment import CampaignActivationEvent, CampaignAssignment
from app.models.campaign_design_change import CampaignDesignChange
from app.models.installation_evidence import InstallationEvidenceSubmission
from app.models.notification import Notification
from app.models.organization import OrganizationMembership
from app.models.stored_file import StoredFile
from app.models.user import UserRole
from app.services import design_changes
from app.services.billing.budget import campaign_budget_check
from app.services.billing.settlements import _refund_window
from app.services.email_templates import render_email_template
from app.services.payout_rule_serialization import acquire_campaign_terms_lock


@pytest.fixture
def world(db_client, db_sessionmaker, settings) -> World:
    return World(db_client, db_sessionmaker, settings)


def _now() -> datetime:
    return datetime.now(UTC)


# --- asking, reviewing and pricing ----------------------------------------------


def test_one_request_goes_from_asking_to_finish(world) -> None:
    world.fit(world.job)
    assert world.owner_view() == {"items": [], "replaceable_creative_ids": [str(world.design_a)]}
    body = world.request_body()
    change = world.ok(world.ask(body=body), 201)
    assert change["step"] == "in_review"
    assert world.ok(world.ask(body=body), 201) == change  # a repeat changes nothing
    world.refused(world.ask(), "DESIGN_CHANGE_NOT_FINISHED")
    assert world.owner_view()["replaceable_creative_ids"] == []

    world.refused(world.act(change, "start-printing"), "DESIGN_NOT_APPROVED")
    world.ok(world.decide(change["creative_id"]))
    change = world.admin_view(change["id"])
    assert change["step"] == "to_price"
    world.ok(world.price(change), 201)
    world.ok(world.price(change), 201)  # Finance can send a better price until it is accepted
    change = world.admin_view(change["id"])
    assert (change["step"], change["quotation"]["revision_number"]) == ("priced", 2)
    assert change["quotation"]["gross_amount"] == "107.50"
    world.ok(world.accept(change))
    change = world.admin_view(change["id"])
    assert change["step"] == "awaiting_payment"
    assert world.invoice(change["commercial_terms_id"])["design_change_id"] == change["id"]
    world.refused(world.price(change), "QUOTATION_ALREADY_ACCEPTED")
    world.refused(world.withdraw(change), "DESIGN_CHANGE_ACCEPTED")
    world.refused(world.act(change, "start-printing"), "DESIGN_CHANGE_NOT_PAID")

    assert world.badge("designs_to_print", world.operations) == 0
    world.transfer(change)
    assert world.admin_view(change["id"])["step"] == "paid"
    assert world.badge("designs_to_print", world.operations) == 1
    listed = world.client.get(
        f"{API}/admin/campaigns", headers=world.operations, params={"design_to_print": True}
    ).json()
    assert [row["id"] for row in listed["items"]] == [str(world.campaign.id)]

    world.refused(world.act(change, "finish"), "DESIGN_CHANGE_NOT_PRINTED")
    printing = world.ok(world.act(change, "start-printing"))
    assert (printing["step"], printing["jobs_left"]) == ("changing_cars", 1)
    assert world.ok(world.act(change, "start-printing")) == printing
    assert world.badge("designs_to_print", world.operations) == 0
    world.refused(world.act(change, "close"), "DESIGN_CHANGE_PRINTING_STARTED")
    world.refused(world.act(change, "finish"), "DESIGN_CHANGE_CARS_LEFT")
    world.refused(world.ask(change["creative_id"]), "DESIGN_CHANGE_NOT_FINISHED")

    world.fit(world.job, change["creative_id"])
    finished = world.ok(world.act(change, "finish"))
    assert (finished["step"], finished["jobs_left"]) == ("finished", 0)
    assert world.ok(world.act(change, "finish")) == finished
    # Only the new design can be replaced now, and by a new request.
    assert world.owner_view()["replaceable_creative_ids"] == [change["creative_id"]]
    world.refused(world.ask(), "DESIGN_NOT_IN_USE")
    world.requested(change["creative_id"])


def test_only_a_running_campaign_takes_a_new_design(db_client, db_sessionmaker, settings) -> None:
    world = World(db_client, db_sessionmaker, settings, produced=False)
    world.refused(world.ask(), "DESIGN_CHANGE_BEFORE_PRODUCTION")
    world.start_production()
    for ending in ({"status": "cancelled"}, {"end_at": _now() - timedelta(minutes=1)}):
        world.set(Campaign, world.campaign.id, **ending)
        world.refused(world.ask(), "CAMPAIGN_NOT_RUNNING")
        assert world.owner_view()["replaceable_creative_ids"] == []
        world.set(
            Campaign, world.campaign.id, status="approved", end_at=_now() + timedelta(days=30)
        )
    missing = world.request_body(stored_file_id=str(uuid4()))
    assert world.ask(body=missing).status_code == 404
    unsafe = world.request_body(stored_file_id=str(world.file(scan_status="infected")))
    assert world.ask(body=unsafe).status_code == 409
    world.refused(world.ask(uuid4()), "DESIGN_NOT_IN_USE")
    assert world.count(CampaignDesignChange) == 0


def test_a_design_sent_back_closes_its_request_with_the_reason(world) -> None:
    change = world.requested()
    world.ok(world.decide(change["creative_id"], "reject"))
    (closed,) = world.owner_view()["items"]
    assert (closed["step"], closed["closed_as"]) == ("closed", "sent_back")
    assert closed["close_reason"] == "The logo is cut off"
    assert _told(world, "design_request_closed") == []  # the review's own notice says it
    world.refused(world.act(change, "start-printing"), "DESIGN_CHANGE_CLOSED")
    again = world.approved()
    assert again["step"] == "to_price"


@pytest.mark.parametrize("step", ["requested", "approved", "priced"])
@pytest.mark.parametrize("by", ["advertiser", "operations"])
def test_a_request_can_be_dropped_until_its_price_is_accepted(world, step, by) -> None:
    change = getattr(world, step)()
    drop = world.withdraw if by == "advertiser" else lambda row: world.act(row, "close")
    closed = world.ok(drop(change))
    assert closed["step"] == "closed"
    assert closed["close_reason"] == (
        "Withdrawn by the advertiser" if by == "advertiser" else "No longer needed"
    )
    assert closed["closed_as"] == ("withdrawn" if by == "advertiser" else "closed_by_terrax")
    assert world.ok(drop(change)) == closed
    assert _told(world, "design_request_closed") == (
        []
        if by == "advertiser"
        else ["Terrax Media closed your request for a new design. Open the campaign to read why."]
    )
    # It leaves every queue, and nothing of it can go on.
    assert world.badge("quotes", world.finance) == 0
    assert world.badge("artwork", world.compliance) == 0
    if step == "requested":
        assert world.decide(change["creative_id"]).status_code == 409
    else:
        world.refused(world.price(world.admin_view(change["id"])), "DESIGN_CHANGE_CLOSED")
    if step == "priced":
        world.refused(world.accept(change), "DESIGN_CHANGE_CLOSED")
    assert world.owner_view()["replaceable_creative_ids"] == [str(world.design_a)]


@pytest.mark.parametrize(
    "values",
    [
        {"payment_class": "approved_corporate_credit", "payment_terms": {"net_days": 30}},
        {"line_items": [{**PRICE[0], "amount": "0.00"}]},
        {"line_items": [*PRICE, {**PRICE[0], "code": "MEDIA"}]},
        {"line_items": [{**PRICE[0], "kind": "media"}]},
    ],
    ids=["credit", "zero", "other-line", "not-production"],
)
def test_a_new_design_is_priced_for_printing_and_fitting_only(world, values) -> None:
    change = world.approved()
    world.refused(world.price(change, **values), "INVALID_DESIGN_CHANGE_PRICE", 400)
    assert world.admin_view(change["id"])["step"] == "to_price"


def test_two_requests_never_share_a_price(world) -> None:
    """A second request is priced and accepted on its own, whatever became of the first."""
    first = world.priced()
    world.ok(world.withdraw(first))
    used = first["quotation"]["quote_reference"]
    second = world.approved()
    world.refused(world.price(second, quote_reference=used), "QUOTE_REFERENCE_CONFLICT")
    world.ok(world.price(second), 201)
    second = world.admin_view(second["id"])
    world.ok(world.accept(second))
    assert second["quotation"]["id"] != first["quotation"]["id"]
    assert world.admin_view(first["id"])["commercial_terms_id"] is None


def test_ordinary_artwork_is_locked_once_production_has_started(
    db_client, db_sessionmaker, settings
) -> None:
    world = World(db_client, db_sessionmaker, settings, produced=False)
    base = f"{API}/advertiser/campaigns/{world.campaign.id}/creatives"

    def draft() -> str:
        created = world.client.post(
            base,
            headers=world.owner,
            json={
                "name": "Draft",
                "creative_type": "image",
                "placement": "vehicle_exterior",
                "stored_file_id": str(world.file()),
            },
        )
        return world.ok(created, 201)["id"]

    waiting, unsent, sent_back = draft(), draft(), draft()
    for creative in (waiting, sent_back):
        world.ok(world.client.post(f"{base}/{creative}/submit", headers=world.owner))
    world.start_production()
    world.refused(
        world.client.post(f"{base}/{unsent}/submit", headers=world.owner), "CAMPAIGN_ARTWORK_LOCKED"
    )
    world.refused(world.decide(waiting), "CAMPAIGN_ARTWORK_LOCKED")
    world.ok(world.decide(sent_back, "reject"))


# --- the money -------------------------------------------------------------------


@pytest.mark.parametrize("credit", [False, True], ids=["prepaid", "company-credit"])
def test_the_design_charge_never_touches_the_campaigns_own_money(
    db_client, db_sessionmaker, settings, credit
) -> None:
    world = World(db_client, db_sessionmaker, settings, credit=credit)
    world.fit(world.job)
    commercial = f"{API}/advertiser/campaigns/{world.campaign.id}/commercial"

    def own_money() -> dict:
        async def read(session):
            campaign = await session.get_one(Campaign, world.campaign.id)
            check = await campaign_budget_check(session, campaign=campaign)
            terms = await session.get_one(CommercialTerms, world.campaign_terms)
            window = [str(part) for part in (await _refund_window(session, terms))[:2]]
            return campaign.budget_amount, replace(check, evaluated_at=None), window

        view = world.ok(world.client.get(commercial, headers=world.owner))
        own_invoices = [row for row in view["invoices"] if row["design_change_id"] is None]
        return {
            **{key: value for key, value in view.items() if key != "budget_check"},
            "budget and refund window": world.run(read),
            "invoices": own_invoices,
            "funding to approve": world.badge("to_fund", world.finance),
            "invoice": world.invoice(world.campaign_terms),
        }

    before = own_money()
    assert before["funding to approve"] == 0
    funding_notices = _notices(world, "funding_confirmed")
    change = world.accepted()

    def untouched() -> None:
        now = own_money()
        assert [key for key in before if now[key] != before[key]] == []
        assert _notices(world, "funding_confirmed") == funding_notices
        world.drive(world.job)

    untouched()  # unpaid
    world.transfer(change, "40.00")
    assert world.admin_view(change["id"])["step"] == "awaiting_payment"
    world.refused(world.act(change, "start-printing"), "DESIGN_CHANGE_NOT_PAID")
    untouched()  # part paid
    world.transfer(change, "67.50")
    untouched()  # paid
    world.ok(world.correct(change, "debit_note", "10.00"))
    world.refused(world.act(change, "start-printing"), "DESIGN_CHANGE_NOT_PAID")
    untouched()  # with a debit note
    world.ok(world.reverse_last_payment())
    untouched()  # with a payment taken back


def _notices(world, type_key: str) -> int:
    async def read(session):
        rows = await session.scalars(select(Notification).where(Notification.type_key == type_key))
        return len(rows.all())

    return world.run(read)


def _told(world, type_key: str) -> list[str]:
    """What the advertiser's notices of this type say, each opening the campaign and each
    with its email."""
    feed = world.ok(world.client.get(f"{API}/notifications", headers=world.owner))["items"]
    told = [item for item in feed if item["type_key"] == type_key]
    assert all(item["action_url"] == f"/advertiser/campaigns/{world.campaign.id}" for item in told)

    async def emails(session):
        rows = await session.scalars(
            select(Notification).where(
                Notification.type_key == type_key,
                Notification.channel == "transactional_email",
            )
        )
        return [
            render_email_template(row.type_key, row.template_version, row.payload) for row in rows
        ]

    assert len(world.run(emails)) == len(told)
    return [item["body"] for item in told]


def test_the_advertiser_is_told_of_the_price_and_the_printing_once_each(world) -> None:
    quotations = _notices(world, "quotation_ready")
    change = world.priced()
    assert _notices(world, "quotation_ready") == quotations
    assert _told(world, "design_price_ready") == [
        "The price for printing and fitting your new design is ready. Open the campaign to "
        "accept it."
    ]
    world.ok(world.accept(change))
    change = world.admin_view(change["id"])
    world.transfer(change)
    assert _told(world, "design_printing") == []
    for _ in range(2):
        world.ok(world.act(change, "start-printing"))
    assert _told(world, "design_printing") == [
        "Printing has started. Cars keep showing the old design until each one is changed."
    ]


def test_each_payment_reaches_only_the_invoice_it_was_made_for(world) -> None:
    """Bank first, then an online payment for the whole price: it is applied once, and
    what was too much is listed for Finance to return."""
    change = world.accepted()
    world.transfer(change, "40.00")
    world.pay_online(change["commercial_terms_id"], "107.50")
    assert world.admin_view(change["id"])["step"] == "paid"
    assert world.invoice(change["commercial_terms_id"])["paid_amount"] == "107.50"
    assert world.invoice(world.campaign_terms)["paid_amount"] == "1000000.00"
    (excess,) = _unapplied(world)
    assert (excess["amount"], excess["partly_applied"]) == ("40.00", True)
    received = world.ok(world.client.get(f"{API}/admin/receipts", headers=world.finance))["items"]
    campaign = {"id": str(world.campaign.id), "name": world.campaign.name}
    assert {row["amount"]: row["campaigns"] for row in received} == {
        "1000000.00": [campaign | {"design_change_id": None}],
        "40.00": [campaign | {"design_change_id": change["id"]}],
        "107.50": [campaign | {"design_change_id": change["id"]}],
    }

    # The same money sent by bank after the online payment is refused and not stored.
    receipts = world.count(PaymentReceipt)
    with pytest.raises(AppError) as refused:
        world.transfer(change, "1.00")
    assert refused.value.code == "OBLIGATION_OVERFUNDING"
    assert world.count(PaymentReceipt) == receipts

    # A second online payment has nothing left to pay, so all of it is listed.
    world.pay_online(change["commercial_terms_id"], "107.50")
    listed = {(row["amount"], row["partly_applied"]) for row in _unapplied(world)}
    assert listed == {("40.00", True), ("107.50", False)}


def _unapplied(world) -> list[dict]:
    view = world.client.get(
        f"{API}/admin/campaigns/{world.campaign.id}/commercial", headers=world.finance
    )
    return world.ok(view)["unapplied_receipts"]


def test_an_accepted_design_closes_only_when_nothing_is_owed_or_held(world) -> None:
    def close_block():
        return world.admin_view(change["id"])["close_block"]

    change = world.priced()
    assert close_block() is None
    world.ok(world.accept(change))
    change = world.admin_view(change["id"])
    assert close_block() == "not_credited"
    world.refused(world.act(change, "close"), "DESIGN_CHANGE_STILL_OWED")
    # Money held comes first, part paid or in full: the credit note is refused until it is back.
    for amount in ("40.00", "107.50"):
        world.transfer(change, amount)
        assert close_block() == "money_held"
        world.refused(world.act(change, "close"), "DESIGN_CHANGE_MONEY_HELD")
        world.refused(world.correct(change, "credit_note", "100.00"), "INVOICE_CREDIT_BELOW_FUNDED")
        world.ok(world.reverse_last_payment())
        assert close_block() == "not_credited"
        world.refused(world.act(change, "close"), "DESIGN_CHANGE_STILL_OWED")
    world.ok(world.correct(change, "credit_note", "100.00"))
    assert (world.admin_view(change["id"])["step"], close_block()) == ("awaiting_payment", None)
    world.refused(world.act(change, "start-printing"), "DESIGN_CHANGE_NOT_PAID")

    # An online payment that comes after the credit note is held until it goes back.
    world.pay_online(change["commercial_terms_id"], "107.50")
    assert close_block() == "money_held"
    world.refused(world.act(change, "close"), "DESIGN_CHANGE_MONEY_HELD")
    world.ok(world.reverse_last_payment())
    assert world.ok(world.act(change, "close"))["step"] == "closed"
    # A design that can never be printed is never charged for again.
    world.refused(world.correct(change, "debit_note", "10.00"), "DESIGN_CHANGE_CLOSED")
    world.requested()


@pytest.mark.parametrize("ending", ["cancelled", "finished"])
def test_an_accepted_price_that_was_never_invoiced_closes_once_it_cannot_be(world, ending) -> None:
    world.settings.invoice_issuer_external_input_reference = ""
    change = world.accepted()
    world.refused(world.act(change, "close"), "DESIGN_CHANGE_STILL_OWED")
    if ending == "finished":
        # Finance can still issue this invoice, so it is credited first.
        world.set(Campaign, world.campaign.id, end_at=_now() - timedelta(minutes=1))
        assert world.admin_view(change["id"])["close_block"] == "not_credited"
        world.refused(world.act(change, "close"), "DESIGN_CHANGE_STILL_OWED")
        return
    world.cancel_campaign()
    assert world.admin_view(change["id"])["close_block"] is None
    assert world.ok(world.act(change, "close"))["step"] == "closed"


def test_a_payment_taken_back_before_and_after_printing(world) -> None:
    change = world.paid()
    world.ok(world.reverse_last_payment())
    world.refused(world.act(change, "start-printing"), "DESIGN_CHANGE_NOT_PAID")
    world.transfer(change)
    world.ok(world.act(change, "start-printing"))
    world.ok(world.reverse_last_payment())
    # After printing only the invoice is open again; the change goes on.
    assert world.invoice(change["commercial_terms_id"])["state"] == "owing"
    assert world.admin_view(change["id"])["step"] == "changing_cars"
    world.fit(world.job, change["creative_id"])
    world.ok(world.act(change, "finish"))


def _wont_print(world) -> list[bool]:
    """Each invoice's flag, as the advertiser reads it: the campaign's, then the design's."""
    read = world.ok(
        world.client.get(
            f"{API}/advertiser/campaigns/{world.campaign.id}/commercial", headers=world.owner
        )
    )
    return [invoice["design_wont_print"] for invoice in read["invoices"]]


def test_a_design_is_payable_until_the_campaign_ends_and_after_it_is_printed(world) -> None:
    change = world.accepted()
    assert _wont_print(world) == [False, False]
    world.transfer(change, "107.50")
    assert world.badge("designs_not_printed", world.finance) == 0
    world.ok(world.act(change, "start-printing"))
    world.set(Campaign, world.campaign.id, end_at=_now() - timedelta(minutes=1))
    assert _wont_print(world) == [False, False]


@pytest.mark.parametrize("ending", ["cancelled", "finished"])
@pytest.mark.parametrize("step", ["approved", "priced", "accepted", "part_paid", "paid"])
def test_a_campaign_that_ends_before_printing_keeps_the_design_money_as_it_is(
    world, step, ending
) -> None:
    change = getattr(world, "accepted" if step == "part_paid" else step)()
    if step == "part_paid":
        world.transfer(change, "40.00")
    terms = change["commercial_terms_id"]
    before = world.invoice(terms) if terms else None
    if ending == "cancelled":
        world.cancel_campaign()
    else:
        world.set(Campaign, world.campaign.id, end_at=_now() - timedelta(minutes=1))
    world.refused(world.act(change, "start-printing"), "CAMPAIGN_NOT_RUNNING")
    if step == "approved":
        world.refused(world.price(change), "CAMPAIGN_NOT_OPEN_FOR_QUOTATION")
    if step == "priced":
        world.refused(world.accept(change), "CAMPAIGN_NOT_OPEN_FOR_QUOTATION")
    assert world.badge("quotes", world.finance) == 0
    if before:
        assert world.invoice(terms) == before
        world.refused(
            world.client.post(
                f"{API}/advertiser/invoices/{before['id']}/checkout", headers=world.owner
            ),
            "DESIGN_WONT_PRINT",
        )
    assert _wont_print(world) == ([False, True] if before else [False])
    held = world.ok(
        world.client.get(
            f"{API}/admin/invoices", headers=world.finance, params={"state": "design_not_printed"}
        )
    )
    expected = [before["id"]] if step in {"part_paid", "paid"} else []
    assert ([row["id"] for row in held["items"]], held["total"]) == (expected, len(expected))
    assert world.badge("designs_not_printed", world.finance) == len(expected)
    if expected:
        world.ok(world.reverse_last_payment())
        assert world.badge("designs_not_printed", world.finance) == 0


@pytest.mark.parametrize("with_design", [False, True])
def test_the_campaigns_own_refund_ignores_the_design(world, with_design) -> None:
    if with_design:
        world.paid()
    cancelled = world.cancel_campaign()
    assert cancelled["disposition"] == "cash_refund_not_due"
    figures = {key: value for key, value in cancelled.items() if key.endswith("_amount")}
    assert "107.50" not in figures.values()
    assert world.invoice(world.campaign_terms)["paid_amount"] == "1000000.00"


def test_the_staff_invoice_action_works_for_both_prices(world) -> None:
    """The automatic invoice could not be issued: Finance issues each from its own row."""
    reference = world.settings.invoice_issuer_external_input_reference
    world.settings.invoice_issuer_external_input_reference = ""
    change = world.accepted()
    world.settings.invoice_issuer_external_input_reference = reference
    queue = world.ok(
        world.client.get(
            f"{API}/admin/money-queues", headers=world.finance, params={"queue": "to_invoice"}
        )
    )
    (row,) = queue["items"]
    assert (row["commercial_terms_id"], row["design_change_id"]) == (
        change["commercial_terms_id"],
        change["id"],
    )

    def issue(terms_id):
        url = f"{API}/admin/commercial-terms/{terms_id}/invoice"
        return world.client.post(url, headers=world.finance)

    issued = world.ok(issue(change["commercial_terms_id"]))
    assert (issued["design_change_id"], issued["gross_amount"]) == (change["id"], "107.50")
    assert world.ok(issue(world.campaign_terms))["design_change_id"] is None
    world.refused(issue(uuid4()), "COMMERCIAL_TERMS_NOT_FOUND", 404)


# --- each car ----------------------------------------------------------------------


def test_each_car_changes_alone_and_drives_on_both_designs(world) -> None:
    world.fit(world.job)
    other = world.another_job()
    world.fit(other)
    change = world.printing()
    new = change["creative_id"]
    assert _notices(world, "design_changing") == 2
    assert world.job_designs(world.job) == (str(world.design_a), new)
    world.drive(world.job)

    def to_fit() -> list[tuple]:
        rows = world.ok(
            world.client.get(
                f"{API}/admin/campaign-assignments",
                headers=world.operations,
                params={"attention": "jobs_to_fit"},
            )
        )["items"]
        assert len(rows) == world.badge("jobs_to_fit", world.operations)
        return [
            (row["id"], *(row["fitting"][key] for key in ("new_design", "fit_by", "block")))
            for row in rows
        ]

    assert sorted(to_fit()) == sorted((str(job.id), True, None, None) for job in (world.job, other))
    # The old design's photos can still be renewed, and the car stays on the list.
    world.fit(world.job)
    assert len(to_fit()) == 2
    sent = world.send_photos(world.job, new)
    assert [row[0] for row in to_fit()] == [str(other.id)]
    world.ok(world.review_photos(sent, "reject"))
    assert (str(world.job.id), True, None, "photos_rejected") in to_fit()
    assert world.job_designs(world.job)[0] == str(world.design_a)

    world.fit(world.job, new)
    assert [row[0] for row in to_fit()] == [str(other.id)]
    assert world.job_designs(world.job) == (new, None)
    assert world.job_designs(other)[0] == str(world.design_a)
    world.drive(world.job)
    world.drive(other)
    assert world.admin_view(change["id"])["jobs_left"] == 1

    # A job that has ended keeps the design it had.
    world.set(Campaign, world.campaign.id, end_at=_now() - timedelta(minutes=1))
    assert world.job_designs(other) == (str(world.design_a), None)


def test_photos_must_show_a_design_the_car_can_wear(world) -> None:
    world.fit(world.job)
    change = world.paid()
    new = change["creative_id"]
    code = "INSTALLATION_EVIDENCE_DESIGN_INVALID"
    world.refused(world.send_photos(world.job, new), code)  # printing hasn't started
    world.refused(world.send_photos(world.job, uuid4()), code)
    world.ok(world.act(change, "start-printing"))

    retried = world.photos(world.job)
    old = world.send_photos(world.job, body=retried)
    world.ok(world.review_photos(old))
    # Renewed also after the photos ran out.
    world.set(
        InstallationEvidenceSubmission,
        UUID(old.json()["id"]),
        approved_until=_now() - timedelta(days=1),
    )
    world.fit(world.job)

    world.fit(world.job, new)
    world.refused(world.send_photos(world.job, world.design_a), code)
    # A retry of the first send still gets its own answer after the car changed.
    again = world.send_photos(world.job, body=retried)
    assert (world.ok(again, 201)["id"], again.json()["creative_id"]) == (
        old.json()["id"],
        str(world.design_a),
    )
    assert world.ok(world.send_photos(world.job), 201)["creative_id"] == new


def test_photos_of_a_design_replaced_twice_are_not_approved(world) -> None:
    """The rule holds at the review too, whatever was allowed when the photos were sent."""
    world.fit(world.job)
    change = world.printing()
    sent = world.send_photos(world.job)
    newer = {
        "assignment_id": world.job.id,
        "creative_id": UUID(change["creative_id"]),
        "revision": 99,
        "client_request_id": uuid4(),
        "status": "approved",
    }

    async def fitted_meanwhile(session):
        source = await session.scalar(select(InstallationEvidenceSubmission).limit(1))
        copied = {
            column.key: getattr(source, column.key)
            for column in InstallationEvidenceSubmission.__mapper__.column_attrs
            if column.key != "id"
        }
        session.add(InstallationEvidenceSubmission(**{**copied, **newer}))

    world.run(fitted_meanwhile)
    world.refused(world.review_photos(sent), "INSTALLATION_EVIDENCE_DESIGN_INVALID")
    pending = world.client.get(
        f"{API}/admin/installation-evidence/pending", headers=world.compliance
    )
    (row,) = world.ok(pending)["items"]
    assert row["creative_id"] == str(world.design_a)


def test_an_accepted_job_goes_straight_to_the_new_design_and_starts_on_it(world) -> None:
    change = world.printing()
    world.fit(world.job, change["creative_id"])
    assert world.job_view(world.job)["status"] == "active"

    async def snapshot(session):
        event = await session.scalar(
            select(CampaignActivationEvent).where(
                CampaignActivationEvent.assignment_id == world.job.id,
                CampaignActivationEvent.event_type == "activated",
            )
        )
        return event.event_metadata["activation_snapshot"]

    assert world.run(snapshot)["creative_id"] == change["creative_id"]
    world.drive(world.job)


def test_a_job_does_not_start_on_a_design_that_is_no_longer_approved(world) -> None:
    change = world.printing()
    sent = world.send_photos(world.job, change["creative_id"])
    world.set(CampaignCreative, UUID(change["creative_id"]), status="archived")
    answer = world.ok(world.review_photos(sent))
    assert answer["activation"]["ready"] is False
    assert world.job_view(world.job)["status"] == "accepted"


def test_offers_carry_the_new_design_only_while_it_is_in_use(world) -> None:
    def offerable() -> set[str]:
        rows = world.client.get(
            f"{API}/admin/campaigns/{world.campaign.id}/creatives",
            headers=world.operations,
            params={"offerable": True},
        )
        return {row["id"] for row in world.ok(rows)["items"]}

    change = world.paid()
    assert offerable() == {str(world.design_a)}
    with pytest.raises(AppError):
        world.another_job(creative=change["creative_id"])
    world.ok(world.act(change, "start-printing"))
    assert offerable() == {change["creative_id"]}
    with pytest.raises(AppError):
        world.another_job(creative=world.design_a)
    fresh = world.another_job(creative=change["creative_id"])
    assert world.job_designs(fresh)[0] == change["creative_id"]
    assert world.admin_view(change["id"])["jobs_left"] == 1


def test_finish_waits_for_every_offer_and_job_on_the_replaced_design(world) -> None:
    """Three designs in a row: no car is ever two designs behind."""
    offered = world.another_job(accept=False)
    expired = world.another_job(accept=False)
    change = world.printing()
    b = change["creative_id"]
    assert world.admin_view(change["id"])["jobs_left"] == 3
    world.set(CampaignAssignment, expired.id, expires_at=_now() - timedelta(minutes=1))
    assert world.admin_view(change["id"])["jobs_left"] == 2
    world.fit(world.job)  # accepted, now running on A
    world.fit(world.job, b)
    world.refused(world.act(change, "finish"), "DESIGN_CHANGE_CARS_LEFT")  # the open offer
    assert _notices(world, "design_changing") == 1  # the accepted job; an offer waits
    world.accept_job(offered)
    world.accept_job(offered)
    assert _notices(world, "design_changing") == 2
    world.refused(world.act(change, "finish"), "DESIGN_CHANGE_CARS_LEFT")  # an accepted job
    world.fit(offered)
    world.refused(world.act(change, "finish"), "DESIGN_CHANGE_CARS_LEFT")  # a running job
    world.fit(offered, b)
    world.ok(world.act(change, "finish"))

    c = world.printing(b)
    assert c["jobs_left"] == 2
    for job in (world.job, offered):
        assert world.job_designs(job)[1] == c["creative_id"]
        world.fit(job, c["creative_id"])
    world.ok(world.act(c, "finish"))


def test_only_the_replaced_design_changes_when_a_campaign_has_two(world) -> None:
    second = world.another_design()
    other = world.another_job(creative=second)
    change = world.printing()
    assert change["jobs_left"] == 1
    assert world.job_designs(other) == (str(second), None)
    world.refused(
        world.send_photos(other, change["creative_id"]), "INSTALLATION_EVIDENCE_DESIGN_INVALID"
    )
    world.fit(other)
    world.fit(world.job, change["creative_id"])
    world.ok(world.act(change, "finish"))
    assert set(world.owner_view()["replaceable_creative_ids"]) == {
        str(second),
        change["creative_id"],
    }


def test_printing_needs_the_design_still_approved_and_its_file_clean(world) -> None:
    change = world.paid()

    async def file_of(session):
        creative = await session.get_one(CampaignCreative, UUID(change["creative_id"]))
        return creative.stored_file_id

    file_id = world.run(file_of)
    world.set(StoredFile, file_id, scan_status="infected")
    world.refused(world.act(change, "start-printing"), "DESIGN_NOT_APPROVED")
    assert world.badge("designs_to_print", world.operations) == 0
    world.set(StoredFile, file_id, scan_status="clean")
    assert world.badge("designs_to_print", world.operations) == 1
    world.ok(world.act(change, "start-printing"))


def test_the_driver_downloads_only_the_designs_of_their_own_car(world) -> None:
    from test_stored_files import FakeStorageProvider

    from app.adapters.storage import ObjectMetadata

    storage = FakeStorageProvider()
    world.client.app.dependency_overrides[get_storage_provider] = lambda: storage

    async def publish(session):
        for file in await session.scalars(
            select(StoredFile).where(StoredFile.purpose == "creative")
        ):
            storage.objects[file.storage_key] = ObjectMetadata(
                object_key=file.storage_key,
                size_bytes=file.size_bytes,
                content_type=file.actual_content_type,
                checksum_sha256=file.checksum_sha256,
            )

    def download(job, creative=None, *, headers=None):
        return world.client.post(
            f"{API}/driver/campaign-assignments/{job.id}/artwork/download",
            headers=headers or job.headers,
            params={"creative_id": str(creative)} if creative else {},
        )

    change = world.paid()
    new = change["creative_id"]
    world.run(publish)
    assert download(world.job).status_code == 200
    assert download(world.job, new).status_code == 404  # printing hasn't started
    world.ok(world.act(change, "start-printing"))
    other = world.another_job(creative=new)

    def shown(job, creative=None) -> str:
        world.ok(download(job, creative))
        return storage.presigned_gets[-1]["object_key"]

    old_file, new_file = shown(world.job), shown(world.job, new)
    assert old_file != new_file
    assert download(world.job, new, headers=other.headers).status_code == 404
    world.fit(world.job, new)
    assert shown(world.job) == new_file
    assert download(world.job, world.design_a).status_code == 404

    # A file that changed since Compliance approved it is never shown.
    world.set(CampaignCreative, UUID(new), checksum="f" * 64)
    assert download(world.job).status_code == 409


# --- who sees and does what ----------------------------------------------------------


def test_the_advertiser_never_learns_when_a_single_car_changes(world, monkeypatch) -> None:
    world.fit(world.job)
    other = world.another_job()
    world.fit(other)
    change = world.printing()

    def answers() -> list:
        base = f"{API}/advertiser/campaigns/{world.campaign.id}"
        urls = [
            f"{base}/design-changes",
            base,
            f"{base}/creatives",
            f"{base}/commercial",
            f"{API}/advertiser/campaigns",
            f"{API}/notifications",
            f"{base}/creatives/{change['creative_id']}/review-history",
        ]
        read = [world.ok(world.client.get(url, headers=world.owner)) for url in urls]
        read[urls.index(f"{base}/commercial")]["budget_check"].pop("evaluated_at")
        refusals = [
            world.ask(change["creative_id"]).json()["error"]["message"],
            world.withdraw(change).json()["error"]["message"],
        ]
        return [*read, *refusals, _report_artwork(world)]

    before = answers()
    world.fit(world.job, change["creative_id"])
    assert answers() == before
    world.fit(other, change["creative_id"])
    assert answers() == before

    (shown,) = world.owner_view()["items"]
    assert set(shown) == {
        "id",
        "campaign_id",
        "step",
        "replaces_creative_id",
        "creative_id",
        "quotation",
        "created_at",
        "printing_started_at",
        "finished_at",
        "closed_at",
        "closed_as",
        "close_reason",
    }
    # Staff see how many are left, and who did what.
    row = world.admin_view(change["id"])
    assert row["jobs_left"] == 0 and row["printing_started_by_user_id"]


def _report_artwork(world, *, end=None) -> list[str]:
    from app.services.campaign_report_data import _creatives, preflight_artwork

    async def read(session):
        campaign = await session.get_one(Campaign, world.campaign.id)
        period_end = end or _now()
        budget = await preflight_artwork(session, [campaign], period_end)
        budget["source_bytes"] = 0  # names only: no file is read
        rows = await _creatives(
            session,
            campaign=campaign,
            end=period_end,
            storage=None,
            budget=budget,
            public_origin="",
        )
        return [row["label"] for row in rows]

    return world.run(read)


def test_reports_show_the_new_design_from_the_start_of_printing(world) -> None:
    plain = _report_artwork(world)
    assert len(plain) == 1
    change = world.paid()
    assert _report_artwork(world) == plain  # approved and paid is not in use yet
    before_printing = _now()
    change = world.ok(world.act(change, "start-printing"))
    started = datetime.fromisoformat(change["printing_started_at"])
    day = (started + timedelta(hours=1)).strftime("%d %b %Y")
    assert _report_artwork(world) == [
        "Design before the change",
        f"New design, printing started {day}",
    ]
    assert _report_artwork(world, end=before_printing) == plain

    async def picture(session):
        from app.services.list_counts import campaign_preview_files

        files = await campaign_preview_files(session, [world.campaign.id])
        creative = await session.scalar(
            select(CampaignCreative.id).where(
                CampaignCreative.stored_file_id == files[world.campaign.id]
            )
        )
        return str(creative)

    assert world.run(picture) == change["creative_id"]


def test_the_campaign_picture_waits_for_printing(world) -> None:
    """Also when the new design is the campaign's only image."""

    async def picture(session):
        from app.services.list_counts import campaign_preview_files

        files = await campaign_preview_files(session, [world.campaign.id])
        return await session.scalar(
            select(CampaignCreative.id).where(
                CampaignCreative.stored_file_id == files.get(world.campaign.id)
            )
        )

    change = world.paid()
    assert world.run(picture) == world.design_a
    world.set(CampaignCreative, world.design_a, creative_type="pdf")
    assert world.run(picture) is None
    world.ok(world.act(change, "start-printing"))
    assert str(world.run(picture)) == change["creative_id"]


def test_other_people_are_refused(world) -> None:
    change = world.priced()
    stranger = create_test_user(world.maker, email="stranger@example.com", role=UserRole.ADVERTISER)
    create_test_organization(world.maker, name="Other", owner_user_id=stranger.id)
    headers = auth_headers(world.client, "stranger@example.com")
    base = f"{API}/advertiser/campaigns/{world.campaign.id}/design-changes"
    assert world.ask(headers=headers).status_code == 404
    assert world.client.get(base, headers=headers).status_code == 404
    world.refused(world.withdraw(change, headers=headers), "DESIGN_CHANGE_NOT_FOUND", 404)
    accept = world.client.post(
        f"{API}/advertiser/quotations/{change['quotation']['id']}/accept",
        headers=headers,
        json={},
    )
    assert accept.status_code in {403, 404}

    for department in ("finance", "compliance", "customer_service"):
        wrong = staff(world.client, world.maker, department)
        for step in ("close", "start-printing", "finish"):
            assert world.act(change, step, headers=wrong).status_code == 403, department
    for headers in (world.owner, world.job.headers):
        assert world.act(change, "finish", headers=headers).status_code == 403
        assert (
            world.client.get(
                f"{API}/admin/campaigns/{world.campaign.id}/design-changes", headers=headers
            ).status_code
            == 403
        )
    gone = {"id": uuid4()}
    world.refused(world.act(gone, "finish"), "DESIGN_CHANGE_NOT_FOUND", 404)
    world.refused(world.withdraw(gone), "DESIGN_CHANGE_NOT_FOUND", 404)

    # A login whose place in the company isn't active.
    world.run(
        lambda session: session.execute(
            update(OrganizationMembership)
            .where(OrganizationMembership.user_id == world.owner_id)
            .values(status="invited")
        )
    )
    for answer in (world.ask(), world.withdraw(change)):
        world.refused(answer, "ADVERTISER_ORGANIZATION_NOT_FOUND", 404)


# --- two people at once ---------------------------------------------------------------


def _together(world, *works) -> list[str]:
    """Each in its own session at once: "done", or the refusal's code."""

    async def one(work):
        async with world.maker() as session:
            try:
                await work(session)
                await session.commit()
            except AppError as refusal:
                await session.rollback()
                return refusal.code
            return "done"

    async def go():
        return list(await asyncio.gather(*(one(work) for work in works)))

    return asyncio.run(go())


def _behind(world, first, second) -> list[str]:
    """`first` holds the campaign's terms lock when `second` starts: `second` waits for it."""

    async def go():
        async with world.maker() as holding, world.maker() as waiting:
            await acquire_campaign_terms_lock(holding, world.campaign.id)
            blocked = asyncio.create_task(outcome(waiting, second))
            await asyncio.wait({blocked}, timeout=1)
            assert not blocked.done(), "the second one didn't wait for the lock"
            return [await outcome(holding, first), await blocked]

    async def outcome(session, work) -> str:
        try:
            await work(session)
            await session.commit()
        except AppError as refusal:
            await session.rollback()
            return refusal.code
        return "done"

    return asyncio.run(go())


def test_two_requests_at_once_open_one(world) -> None:
    from app.schemas.design_changes import DesignChangeCreate

    bodies = [DesignChangeCreate.model_validate(world.request_body()) for _ in range(2)]
    outcome = _together(
        world,
        *(
            lambda session, body=body: design_changes.request_design_change(
                session, user_id=world.owner_id, campaign_id=world.campaign.id, payload=body
            )
            for body in bodies
        ),
    )
    assert sorted(outcome) == ["DESIGN_CHANGE_NOT_FINISHED", "done"]
    assert world.count(CampaignDesignChange) == 1


def _acting(world, change, name: str, **values):
    return lambda session: getattr(design_changes, name)(
        session, actor_user_id=world.admin.id, change_id=UUID(change["id"]), **values
    )


def test_accepting_and_closing_at_once_leave_one_answer(world) -> None:
    from app.services.billing.quotes import accept_quotation_revision

    change = world.priced()
    accept = lambda session: accept_quotation_revision(  # noqa: E731
        session,
        quotation_revision_id=UUID(change["quotation"]["id"]),
        actor_user_id=world.owner_id,
        acceptance_method=AcceptanceMethod.IN_PLATFORM,
        settings=world.settings,
    )
    outcome = _together(
        world, accept, _acting(world, change, "close_design_change", reason="Not needed")
    )
    assert outcome in (["done", "DESIGN_CHANGE_STILL_OWED"], ["DESIGN_CHANGE_CLOSED", "done"])
    assert world.admin_view(change["id"])["step"] == (
        "awaiting_payment" if outcome[0] == "done" else "closed"
    )


def test_printing_and_a_payment_taken_back_at_once(world) -> None:
    from app.services.billing.receipts import reverse_payment_receipt

    change = world.paid()

    async def last(session):
        return await session.scalar(
            select(PaymentReceipt.id).order_by(PaymentReceipt.created_at.desc()).limit(1)
        )

    receipt_id = world.run(last)
    printed, reversed_ = _together(
        world,
        _acting(world, change, "start_design_printing"),
        lambda session: reverse_payment_receipt(
            session,
            receipt_id=receipt_id,
            actor_user_id=world.admin.id,
            kind="not_received",
            reason="The bank took it back",
        ),
    )
    # The reversal is always recorded; printing starts only if it came first.
    assert reversed_ == "done"
    assert printed in {"done", "DESIGN_CHANGE_NOT_PAID"}
    assert world.invoice(change["commercial_terms_id"])["state"] == "owing"


def test_closing_and_an_online_payment_at_once_never_lose_the_money(world) -> None:
    from test_payment_checkout import _PAYSTACK

    from app.services.billing.gateway import ingest_verified_payment_event

    change = world.accepted()
    paid = world.checkout(change["commercial_terms_id"], "107.50")
    world.ok(world.correct(change, "credit_note", "100.00"))
    closed, arrived = _together(
        world,
        _acting(world, change, "close_design_change", reason="Not needed"),
        lambda session: ingest_verified_payment_event(session, adapter=_PAYSTACK, verified=paid),
    )
    assert arrived == "done"
    assert closed in {"done", "DESIGN_CHANGE_MONEY_HELD"}
    if closed != "done":
        # Received but not yet applied is held money too.
        world.refused(world.act(change, "close"), "DESIGN_CHANGE_MONEY_HELD")
    world.apply_payments()
    assert [row["amount"] for row in _unapplied(world)] == ["107.50"]


@pytest.mark.parametrize("approved_first", [False, True])
def test_production_start_and_an_old_draft_approved_at_once(
    db_client, db_sessionmaker, settings, approved_first
) -> None:
    from app.services.billing.authority import record_production_start
    from app.services.campaigns import decide_creative_review

    world = World(db_client, db_sessionmaker, settings, produced=False)
    base = f"{API}/advertiser/campaigns/{world.campaign.id}/creatives"
    created = world.client.post(
        base,
        headers=world.owner,
        json={
            "name": "Late",
            "creative_type": "image",
            "placement": "vehicle_exterior",
            "stored_file_id": str(world.file()),
        },
    )
    creative_id = UUID(world.ok(created, 201)["id"])
    world.ok(world.client.post(f"{base}/{creative_id}/submit", headers=world.owner))
    start = lambda session: record_production_start(  # noqa: E731
        session,
        campaign_id=world.campaign.id,
        actor_user_id=world.admin.id,
        waiver_id=world.waiver.id,
    )
    approve = lambda session: decide_creative_review(  # noqa: E731
        session,
        admin_user_id=world.admin.id,
        creative_id=creative_id,
        target_status=CreativeStatus.APPROVED,
    )
    if approved_first:
        assert _behind(world, approve, start) == ["done", "done"]
    else:
        assert _behind(world, start, approve) == ["done", "CAMPAIGN_ARTWORK_LOCKED"]


@pytest.mark.parametrize("accepted_first", [False, True])
def test_finish_and_an_offer_accepted_at_once(world, accepted_first) -> None:
    from app.schemas.campaign_assignments import CampaignAssignmentTransition
    from app.services.campaign_assignments import accept_driver_assignment

    offered = world.another_job(accept=False)
    change = world.printing()
    world.fit(world.job, change["creative_id"])
    finish = _acting(world, change, "finish_design_change")
    accept = lambda session: accept_driver_assignment(  # noqa: E731
        session,
        user_id=offered.driver.id,
        assignment_id=offered.id,
        payload=CampaignAssignmentTransition(),
        settings=world.settings,
    )
    # The offer, then the job, keeps the change open whichever came first.
    if accepted_first:
        assert _behind(world, accept, finish) == ["done", "DESIGN_CHANGE_CARS_LEFT"]
    else:
        assert _behind(world, finish, accept) == ["DESIGN_CHANGE_CARS_LEFT", "done"]


def test_photos_approved_and_the_campaign_cancelled_at_once(world) -> None:
    from test_campaign_cancellations import _staff_cancel

    from app.schemas.campaign_cancellations import CampaignCancellationCreate
    from app.services.installation_evidence import review_installation_evidence

    world.fit(world.job)
    change = world.printing()
    sent = UUID(world.ok(world.send_photos(world.job, change["creative_id"]), 201)["id"])
    reviewed, cancelled = _together(
        world,
        lambda session: review_installation_evidence(
            session,
            actor_user_id=world.admin.id,
            submission_id=sent,
            approve=True,
            reason=None,
            settings=world.settings,
        ),
        lambda session: _staff_cancel(
            session,
            campaign_id=world.campaign.id,
            payload=CampaignCancellationCreate(client_request_id=uuid4(), reason="Stop"),
        ),
    )
    assert cancelled == "done"
    # Nothing is left to change on an ended campaign, so Operations can finish.
    world.ok(world.act(change, "finish"))
    expected = change["creative_id"] if reviewed == "done" else str(world.design_a)
    assert world.job_designs(world.job)[0] == expected


def test_the_record_keeps_the_history(world) -> None:
    change = world.printing()
    history = world.client.get(
        f"{API}/admin/activity",
        headers=world.operations,
        params={"record_type": "campaign", "record_id": str(world.campaign.id)},
    )
    events = [row["action"] for row in world.ok(history)["items"]]
    for event in ("requested", "printing_started"):
        assert any(event in name for name in events), events
    assert change["requested_by_user_id"] == str(world.owner_id)
    assert world.count(CommercialTerms) == 2
