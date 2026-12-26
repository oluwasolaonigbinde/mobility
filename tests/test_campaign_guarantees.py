"""A quotation's guarantee: its price, what was delivered, and free extra time (D238)."""

import asyncio
from datetime import date, datetime, time, timedelta
from decimal import Decimal
from types import SimpleNamespace
from uuid import uuid4

import pytest
from conftest import (
    auth_headers,
    create_test_campaign,
    create_test_campaign_assignment,
    create_test_driver_profile,
    create_test_organization,
    create_test_trip_analytics,
    create_test_trip_session,
    create_test_user,
    create_test_vehicle,
)
from database_guards import lift_guards
from extension_fixtures import API, WEEK, World, monday, together
from fleet_fixtures import code_of, staff
from sqlalchemy import func, select
from test_advertiser_reports import add_fraud_flag
from test_campaign_assignments import PASSWORD

from app.models.billing import (
    CampaignFinancialAuthorization,
    CommercialQuotationRevision,
    CommercialQuoteRequest,
    CommercialTerms,
    Invoice,
)
from app.models.campaign import Campaign, CampaignStatus
from app.models.campaign_assignment import CampaignAssignmentStatus
from app.models.campaign_change import CampaignChangeRequest
from app.models.driver import DriverOnboardingStatus
from app.models.trip import TripSessionStatus
from app.models.user import UserRole
from app.models.vehicle import VehicleStatus
from app.schemas.campaign_changes import FreeExtensionCreate
from app.services.campaign_changes import give_free_extension
from app.services.payout_eligibility import LAGOS_TZ

CARS, DAYS = 3, 4
PERIOD = {"campaign_start_date": "2026-12-01", "campaign_end_date": "2026-12-20"}
LONG_PERIOD = PERIOD | {"campaign_end_date": "2027-01-31"}
WHY = "Two cars broke down"


def today() -> date:
    return datetime.now(LAGOS_TZ).date()


# --- the price --------------------------------------------------------------------------


@pytest.fixture
def quote(db_client, db_sessionmaker) -> SimpleNamespace:
    """An approved campaign whose advertiser asked for a guarantee, and Finance's reply."""
    admin = create_test_user(db_sessionmaker, email="guarantee-admin@example.com")
    owner = create_test_user(
        db_sessionmaker,
        email="guarantee-owner@example.com",
        password=PASSWORD,
        role=UserRole.ADVERTISER,
    )
    organization, _ = create_test_organization(db_sessionmaker, owner_user_id=owner.id)
    campaign = create_test_campaign(
        db_sessionmaker,
        organization_id=organization.id,
        created_by_user_id=admin.id,
        campaign_status=CampaignStatus.APPROVED,
        start_at=monday(1),
        end_at=monday(5),
    )
    headers = auth_headers(db_client, owner.email, PASSWORD)
    asked = db_client.post(
        f"{API}/advertiser/campaigns/{campaign.id}/quote-request",
        headers=headers,
        json={"request_details": {"notes": "Soon"}, "guarantee": True},
    )
    assert asked.status_code == 201, asked.text
    assert asked.json()["request_details"] == {"notes": "Soon", "guarantee": True}
    finance = staff(db_client, db_sessionmaker, "finance")

    def send(guarantee, lines=None, **values):
        return db_client.post(
            f"{API}/admin/quote-requests/{asked.json()['id']}/revisions",
            headers=finance,
            json={
                "quote_reference": "GUARANTEE-Q",
                "currency": "NGN",
                "line_items": lines or [line("MEDIA", "100.00")],
                "production_scope": PERIOD,
                "tax_rate": "0.075",
                "guarantee": guarantee,
                **values,
            },
        )

    def accept(revision):
        url = f"{API}/advertiser/quotations/{revision['id']}/accept"
        return db_client.post(url, headers=headers, json={})

    def move(start_at, end_at):
        async def save():
            async with db_sessionmaker() as session:
                moved = await session.get(Campaign, campaign.id)
                moved.start_at, moved.end_at = start_at, end_at
                await session.commit()

        asyncio.run(save())

    def fits() -> bool:
        """What the advertiser's page and Finance's both read of the quotation to accept."""
        [answer] = {
            db_client.get(f"{API}/{who}/campaigns/{campaign.id}/commercial", headers=login).json()[
                "guarantee_fits"
            ]
            for who, login in (("advertiser", headers), ("admin", finance))
        }
        return answer

    return SimpleNamespace(send=send, accept=accept, move=move, fits=fits)


def line(code: str, amount: str, kind: str = "media", **values) -> dict:
    return {"code": code, "description": code.title(), "kind": kind, "amount": amount, **values}


def money(revision: dict) -> tuple[str, ...]:
    names = ("production_cost_amount", "net_amount", "tax_amount", "gross_amount")
    return tuple(revision[name] for name in names)


@pytest.mark.parametrize(
    ("lines", "plain", "doubled"),
    [
        (
            [line("MEDIA", "100.33"), line("PRINT", "50.10", "production"), line("OTHER", "0.02")],
            ("50.10", "150.45", "11.28", "161.73"),
            ("50.10", "300.90", "22.57", "323.47"),  # VAT on the doubled price, not twice 11.28
        ),
        (
            [line("MEDIA", "0.01")],
            ("0.00", "0.01", "0.00", "0.01"),
            ("0.00", "0.02", "0.00", "0.02"),
        ),
    ],
)
def test_the_guarantee_doubles_the_price_before_vat(quote, lines, plain, doubled) -> None:
    first = quote.send(None, lines).json()
    assert money(first) == plain and "guarantee" not in first["production_scope"]

    sent = quote.send({"cars": 10, "days": 20}, lines)
    assert sent.status_code == 201, sent.text
    guaranteed = sent.json()
    assert money(guaranteed) == doubled
    assert guaranteed["line_items"][:-1] == first["line_items"]
    assert guaranteed["line_items"][-1] == {
        "code": "GUARANTEE",
        "description": "Guarantee: 10 cars for 20 days",
        "kind": "other",
        "amount": plain[1],
        "metadata": {},
    }
    assert guaranteed["production_scope"] == PERIOD | {"guarantee": {"cars": 10, "days": 20}}

    # Without it and back again: always twice the same price, never four times.
    assert money(quote.send(None, lines).json()) == plain
    assert money(quote.send({"cars": 10, "days": 20}, lines).json()) == doubled


def test_an_accepted_guarantee_stays_as_it_was_accepted(quote) -> None:
    sent = quote.send({"cars": 3, "days": 1}).json()
    assert sent["line_items"][-1]["description"] == "Guarantee: 3 cars for 1 day"
    accepted = quote.accept(sent)
    assert accepted.status_code == 200, accepted.text
    for name in ("line_items", "production_scope", "net_amount", "gross_amount"):
        assert accepted.json()[name] == sent[name]
    assert code_of(quote.send(None)) == "QUOTATION_ALREADY_ACCEPTED"


@pytest.mark.parametrize("code", ["GUARANTEE", " guarantee ", "Guarantee"])
@pytest.mark.parametrize("guarantee", [None, {"cars": 3, "days": 3}])
def test_nobody_writes_the_guarantee_line(quote, code, guarantee) -> None:
    sent = quote.send(guarantee, [line("MEDIA", "100.00"), line(code, "1.00", "other")])
    assert (sent.status_code, code_of(sent)) == (400, "GUARANTEE_NOT_ALLOWED")


@pytest.mark.parametrize("guarantee", [None, {"cars": 3, "days": 3}])
def test_nobody_writes_the_guarantee_into_the_scope(quote, guarantee) -> None:
    scope = PERIOD | {"guarantee": {"cars": 500, "days": 20}}
    sent = quote.send(guarantee, production_scope=scope)
    assert (sent.status_code, code_of(sent)) == (400, "GUARANTEE_NOT_ALLOWED")


@pytest.mark.parametrize(
    ("guarantee", "scope", "status"),
    [
        ({"cars": 3, "days": 20}, PERIOD, 201),  # every day of the period
        ({"cars": 3, "days": 21}, PERIOD, 400),
        ({"cars": 3, "days": 1}, {"wrap": "full"}, 400),  # no period
        ({"cars": 2, "days": 1}, PERIOD, 422),
        ({"cars": 3, "days": 0}, PERIOD, 422),
        ({"cars": 3}, PERIOD, 422),
        ({"cars": 3, "days": 2}, PERIOD | {"wrap": "full"}, 201),
        # Longer than the campaign's own 28 days.
        ({"cars": 3, "days": 28}, LONG_PERIOD, 201),
        ({"cars": 3, "days": 29}, LONG_PERIOD, 400),
    ],
)
def test_what_can_be_guaranteed(quote, guarantee, scope, status) -> None:
    sent = quote.send(guarantee, production_scope=scope)
    assert sent.status_code == status, sent.text
    if status == 400:
        assert code_of(sent) == "INVALID_GUARANTEE_DAYS"


def _begun(days_left: int) -> tuple[datetime, datetime]:
    """Dates of a campaign that began ten days ago and has this many days left with today."""
    last = today() + timedelta(days=days_left - 1)
    return monday(0) - timedelta(days=10), datetime.combine(last, time(23, 59), LAGOS_TZ)


@pytest.mark.parametrize(
    "dates",
    [
        lambda days: (monday(1), monday(1) + timedelta(days=days)),  # not begun yet
        _begun,
    ],
)
def test_the_guaranteed_days_must_fit_in_the_days_left(quote, dates) -> None:
    assert quote.fits()  # nothing to accept yet
    quote.move(*dates(11))
    assert code_of(quote.send({"cars": 3, "days": 12})) == "INVALID_GUARANTEE_DAYS"
    sent = quote.send({"cars": 3, "days": 11}).json()
    assert quote.fits()

    quote.move(*dates(10))
    assert not quote.fits()
    refused = quote.accept(sent)
    assert (refused.status_code, code_of(refused)) == (409, "GUARANTEE_NO_LONGER_FITS")
    assert "fewer days left" in refused.text and "new quotation" in refused.text
    assert quote.send(None).status_code == 201 and quote.fits()
    accepted = quote.accept(quote.send({"cars": 3, "days": 10}).json())
    assert accepted.status_code == 200, accepted.text
    quote.move(*dates(9))
    assert quote.fits()  # accepted: nothing left to accept


# --- a running campaign with a guarantee -----------------------------------------------


class Guaranteed(World):
    """Three cars for four days on a running campaign that ends in four weeks, paid."""

    def __init__(self, client, maker, settings, *, days: int = DAYS, **values):
        first = datetime.now(LAGOS_TZ).date() - timedelta(days=10)
        super().__init__(
            client,
            maker,
            settings,
            quotation={
                "guarantee": {"cars": CARS, "days": days},
                "production_scope": {
                    "campaign_start_date": first.isoformat(),
                    "campaign_end_date": (first + timedelta(days=30)).isoformat(),
                },
            },
            **values,
        )
        self.cars = [self._car() for _ in range(CARS + 1)]

    def _car(self) -> SimpleNamespace:
        tag = uuid4().hex[:8]
        driver = create_test_user(self.maker, email=f"g-{tag}@example.com", role=UserRole.DRIVER)
        profile = create_test_driver_profile(
            self.maker, user_id=driver.id, onboarding_status=DriverOnboardingStatus.ACTIVE
        )
        vehicle = create_test_vehicle(
            self.maker,
            driver_profile_id=profile.id,
            plate_number=f"G-{tag}",
            vehicle_status=VehicleStatus.ACTIVE,
        )
        assignment = create_test_campaign_assignment(
            self.maker,
            campaign_id=self.campaign.id,
            driver_profile_id=profile.id,
            vehicle_id=vehicle.id,
            assigned_by_user_id=self.admin.id,
            assignment_status=CampaignAssignmentStatus.ACTIVE,
        )
        return SimpleNamespace(
            assignment_id=assignment.id,
            driver_profile_id=profile.id,
            vehicle_id=vehicle.id,
            user_id=driver.id,
        )

    def drove(self, days_ago: int, *cars: int, hour: int = 10, checked: bool = True, km=5):
        """These cars each made one trip that day; an unchecked one still waits for its result."""
        ended = datetime.combine(today() - timedelta(days=days_ago), time(hour), LAGOS_TZ)
        made = []
        for number in cars:
            ids = dict(vars(self.cars[number]))
            driver = ids.pop("user_id")
            trip = create_test_trip_session(
                self.maker,
                campaign_id=self.campaign.id,
                started_by_user_id=driver,
                trip_status=TripSessionStatus.SEALED,
                started_at=ended - timedelta(hours=1),
                ended_at=ended,
                **ids,
            )
            analytics = checked and create_test_trip_analytics(
                self.maker,
                trip_session_id=trip.id,
                campaign_id=self.campaign.id,
                started_at=trip.started_at,
                ended_at=ended,
                distance_m=km * 1000,
                **ids,
            )
            made.append((trip, analytics))
        return made

    def staff_count(self) -> dict:
        url = f"{API}/admin/campaigns/{self.campaign.id}/guarantee"
        return self.ok(self.client.get(url, headers=self.operations))

    def owner_count(self) -> dict:
        url = f"{API}/advertiser/campaigns/{self.campaign.id}/guarantee"
        return self.ok(self.client.get(url, headers=self.owner))

    def counts(self) -> tuple[int, int, bool]:
        """Delivered for staff, for the advertiser, and whether they are told days are hidden."""
        seen = self.owner_count()
        return (
            self.staff_count()["delivered_car_days"],
            seen["delivered_car_days"],
            seen["some_days_hidden"],
        )

    def promised(self) -> tuple[int, int]:
        count, seen = self.staff_count(), self.owner_count()
        assert (count["days"], count["promised_car_days"]) == (
            seen["days"],
            seen["promised_car_days"],
        )
        return count["days"], count["promised_car_days"]

    def free_body(self, end_date: date, **values) -> dict:
        return {
            "end_date": end_date.isoformat(),
            "reason": WHY,
            "client_request_id": str(uuid4()),
            **values,
        }

    def give(self, end_date: date, *, headers=None, body=None):
        return self.client.post(
            f"{API}/admin/campaigns/{self.campaign.id}/free-extension",
            headers=headers or self.operations,
            json=body or self.free_body(end_date),
        )

    def giving(self, body: dict):
        return lambda session: give_free_extension(
            session,
            actor_user_id=self.admin.id,
            campaign_id=self.campaign.id,
            payload=FreeExtensionCreate(**body),
            settings=self.settings,
        )

    def owner_changes(self) -> list[dict]:
        url = f"{API}/advertiser/campaigns/{self.campaign.id}/change-requests"
        return self.ok(self.client.get(url, headers=self.owner))["items"]

    def end_at(self) -> datetime:
        return self.run(lambda s: s.scalar(select(Campaign.end_at)))


@pytest.fixture
def world(db_client, db_sessionmaker, settings) -> Guaranteed:
    return Guaranteed(db_client, db_sessionmaker, settings)


def test_the_doubled_price_is_owed_and_driver_pay_stays_as_approved(world) -> None:
    async def read(session):
        terms = await session.scalar(select(CommercialTerms))
        invoice = await session.scalar(select(Invoice))
        limit = select(CampaignFinancialAuthorization.max_driver_liability)
        campaign = await session.get(Campaign, world.campaign.id)
        return terms, invoice, await session.scalar(limit), campaign.budget_amount

    terms, invoice, limit, budget = world.run(read)
    assert terms.gross_amount == invoice.gross_amount == budget == Decimal("2000000.00")
    assert (terms.production_cost_amount, limit) == (0, Decimal("900000.00"))


def test_a_new_design_carries_no_guarantee(world) -> None:
    change = world.approved()
    refused = world.price(change, guarantee={"cars": 3, "days": 1}, production_scope=PERIOD)
    assert (refused.status_code, code_of(refused)) == (400, "GUARANTEE_NOT_ALLOWED")
    # The campaign's own guarantee is still the one that counts beside a design's terms.
    world.ok(world.price(change), 201)
    world.ok(world.accept(world.admin_view(change["id"])))
    assert world.promised() == (DAYS, CARS * DAYS)


# --- counting ---------------------------------------------------------------------------


def test_each_car_counts_once_on_each_closed_day(world) -> None:
    assert world.staff_count() == {
        "cars": CARS,
        "days": DAYS,
        "promised_car_days": 12,
        "delivered_car_days": 0,
        "counted_to": None,
        "days_being_checked": 0,
        "company_sees_less": False,
    }
    world.drove(5, 0, 1, 2)
    world.drove(5, 0, hour=15)  # a second trip by the same car
    world.drove(0, 0, 1, 2)  # today isn't over
    world.drove(4, 3, km=0)  # a trip that went nowhere
    assert world.counts() == (3, 3, False)
    world.drove(3, 0, 1, 2, 3)  # a car more than promised counts too
    assert world.counts() == (7, 7, False)
    assert world.staff_count()["counted_to"] == (today() - timedelta(days=1)).isoformat()


def test_a_day_with_one_or_two_cars_is_hidden_from_the_company(world) -> None:
    world.drove(5, 0, 1, 2)
    world.drove(4, 0, 1)
    world.drove(3, 0)
    assert world.counts() == (6, 3, True)
    assert world.staff_count()["company_sees_less"] is True
    assert world.owner_count() == {
        "cars": CARS,
        "days": DAYS,
        "promised_car_days": 12,
        "delivered_car_days": 3,
        "some_days_hidden": True,
    }


def test_a_day_still_being_checked_is_not_counted(world) -> None:
    world.drove(5, 0, 1, 2)
    world.drove(4, 0, 1, 2)
    world.drove(4, 3, checked=False)
    count = world.staff_count()
    assert (count["days_being_checked"], count["company_sees_less"]) == (1, False)
    assert world.counts() == (3, 3, True)


def test_a_confirmed_fraud_trip_counts_for_nobody(world) -> None:
    trips = world.drove(5, 0, 1, 2, 3)
    [(trip, analytics)] = trips[:1]
    flag = {
        "severity": "high",
        "flag_type": "impossible_speed",
        "reviewed_by_user_id": world.admin.id,
    }
    add_fraud_flag(world.maker, trip=trip, analytics=analytics, flag_status="confirmed", **flag)
    assert world.counts() == (3, 3, False)


def test_only_the_company_and_staff_read_a_guarantee(world, db_sessionmaker) -> None:
    other = create_test_user(
        db_sessionmaker, email="other-co@example.com", password=PASSWORD, role=UserRole.ADVERTISER
    )
    create_test_organization(db_sessionmaker, name="Other company", owner_user_id=other.id)
    url = f"{API}/advertiser/campaigns/{world.campaign.id}/guarantee"
    for headers, status in (
        (auth_headers(world.client, other.email, PASSWORD), 404),
        (world.job.headers, 403),
        (world.operations, 403),
        ({}, 401),
    ):
        assert world.client.get(url, headers=headers).status_code == status
    staff_url = f"{API}/admin/campaigns/{world.campaign.id}/guarantee"
    assert world.client.get(staff_url, headers=world.owner).status_code == 403
    # Nothing about it reaches the driver.
    assert "guarantee" not in str(world.job_view(world.job)).lower()


def test_a_campaign_without_a_guarantee_has_nothing_to_count(
    db_client, db_sessionmaker, settings
) -> None:
    plain = World(db_client, db_sessionmaker, settings)
    root = f"campaigns/{plain.campaign.id}"
    for url, headers in (
        (f"{API}/admin/{root}", plain.operations),
        (f"{API}/advertiser/{root}", plain.owner),
    ):
        read = db_client.get(f"{url}/guarantee", headers=headers)
        assert (read.status_code, code_of(read)) == (404, "GUARANTEE_NOT_FOUND")
    given = db_client.post(
        f"{API}/admin/{root}/free-extension",
        headers=plain.operations,
        json={
            "end_date": monday(5).date().isoformat(),
            "reason": WHY,
            "client_request_id": str(uuid4()),
        },
    )
    assert (given.status_code, code_of(given)) == (404, "GUARANTEE_NOT_FOUND")


# --- a shorter campaign -----------------------------------------------------------------


def _last_day(world, days: int) -> datetime:
    """The end that leaves the campaign this many Nigeria days."""
    start = world.run(lambda s: s.scalar(select(Campaign.start_at))).astimezone(LAGOS_TZ)
    return datetime.combine(start.date() + timedelta(days=days - 1), time(23, 59), LAGOS_TZ)


def test_a_shorter_campaign_promises_fewer_days_for_good(world) -> None:
    world.move_end(_last_day(world, 20))
    assert world.promised() == (DAYS, 12)  # still longer than the days promised
    world.move_end(_last_day(world, 2))
    assert world.promised() == (2, 6)
    # Free time makes up that smaller promise and never raises it; nor does a longer campaign.
    world.ok(world.give(today() + timedelta(days=9)), 201)
    assert world.promised() == (2, 6)
    world.move_end(_last_day(world, 25))
    assert world.promised() == (2, 6)


def test_a_change_says_what_the_guarantee_becomes(world) -> None:
    shorter, longer = _last_day(world, 2), _last_day(world, 25)

    def previewed(end_at: datetime):
        url = f"{API}/advertiser/campaigns/{world.campaign.id}/change-preview"
        body = {"end_at": end_at.isoformat(), "reason": "New dates"}
        sent = world.client.post(url, headers=world.owner, json=body)
        return world.ok(sent)["guarantee_after"]

    two_days = {"cars": CARS, "days": 2}
    assert [previewed(end) for end in (shorter, _last_day(world, 20), longer)] == [
        two_days,
        None,
        None,
    ]
    own = world.ask_end(shorter)
    [row] = _waiting(world)
    assert row["guarantee_after"] == two_days and world.promised() == (DAYS, 12)
    assert "guarantee_after" not in world.owner_changes()[0]
    world.approve(own)
    assert world.promised() == (2, 6) and previewed(longer) is None


def test_dates_changed_before_the_quotation_was_accepted_promise_nothing_less(
    world,
) -> None:
    world.move_end(_last_day(world, 2))
    world.move_end(_last_day(world, 25))

    async def before_acceptance(session):
        await lift_guards(session, CampaignChangeRequest)
        accepted = await session.scalar(select(CommercialTerms.accepted_at))
        for change in await session.scalars(select(CampaignChangeRequest)):
            change.applied_at = accepted - timedelta(minutes=1)

    world.run(before_acceptance)
    assert world.promised() == (DAYS, 12)


def test_a_change_that_leaves_the_dates_alone_leaves_the_promise_alone(
    db_client, db_sessionmaker, settings
) -> None:
    world = Guaranteed(db_client, db_sessionmaker, settings, days=20)

    async def end_early(session):
        campaign = await session.get(Campaign, world.campaign.id)
        campaign.end_at = datetime.now(LAGOS_TZ) + timedelta(days=10)

    world.run(end_early)  # the campaign now has fewer days than were promised
    _, sent = _budget_change(world)
    assert sent.json()["status"] == "applied", sent.text
    assert world.promised() == (20, 60)


def _budget_change(world):
    from test_campaign_changes import _preview_and_confirm

    payload = {"client_request_id": str(uuid4()), "budget_amount": "3000000", "reason": "More"}
    return _preview_and_confirm(
        world.client, campaign_id=world.campaign.id, headers=world.owner, payload=payload
    )


# --- free extra time --------------------------------------------------------------------


def test_free_time_applies_at_once_and_carries_the_jobs_on(world) -> None:
    last_day = monday(5).astimezone(LAGOS_TZ).date()
    before = world.run(_money)
    given = world.ok(world.give(last_day), 201)
    assert (given["status"], given["classifications"]) == ("applied", ["free_extension"])
    assert (given["review_reason"], given["reviewed_by_user_id"]) == (
        WHY,
        given["requested_by_user_id"],
    )
    end = datetime.combine(last_day, time(23, 59), LAGOS_TZ)
    assert world.end_at() == end == world.ends(world.job)
    [row] = world.rows(world.job)
    assert (row.held_amount, str(row.change_request_id)) == (2 * WEEK, given["id"])
    assert world.option(world.job) == monday(4)
    assert len(world.notices("job_end_changed")) == 1
    # No invoice, price or budget moved.
    assert world.run(_money) == before

    [seen] = world.owner_changes()
    assert (seen["classifications"], seen["review_reason"]) == (["free_extension"], None)
    text = str(seen)
    assert WHY not in text and given["requested_by_user_id"] not in text
    assert not {"requested_by_user_id", "reviewed_by_user_id", "impact_preview"} & set(seen)


async def _money(session) -> list:
    return [
        await session.scalar(select(func.count()).select_from(Invoice)),
        await session.scalar(select(func.sum(Invoice.gross_amount))),
        await session.scalar(select(Campaign.budget_amount)),
        await session.scalar(select(CommercialTerms.gross_amount)),
        await session.scalar(select(func.count()).select_from(CommercialQuoteRequest)),
        await session.scalar(select(func.count()).select_from(CommercialQuotationRevision)),
    ]


def test_free_time_waits_for_driver_pay_and_then_applies_itself(world) -> None:
    world.leave_driver_pay(WEEK)
    before, last_day = world.end_at(), monday(5).astimezone(LAGOS_TZ).date()
    given = world.ok(world.give(last_day), 201)
    assert given["status"] == "pending_funding"
    assert (given["reviewed_by_user_id"], given["review_reason"]) == (
        given["requested_by_user_id"],
        WHY,
    )
    assert world.end_at() == before and world.rows(world.job) == []
    assert world.badge("changes_funding", world.finance) == 1
    # The advertiser learns nothing until it is given.
    assert world.owner_changes() == []

    world.run(world.raising_driver_pay(str(2 * WEEK)))
    assert world.end_at().astimezone(LAGOS_TZ).date() == last_day
    [row] = world.rows(world.job)
    assert row.held_amount == 2 * WEEK
    [seen] = world.owner_changes()
    assert (seen["status"], seen["review_reason"]) == ("applied", None)


def _waiting(world) -> list[dict]:
    """What staff read on the campaign's Changes tab."""
    page = f"{API}/admin/campaign-change-requests/pending?campaign_id={world.campaign.id}"
    return world.ok(world.client.get(page, headers=world.finance))["items"]


# Everything an advertiser is told about a change.
SHOWN = {
    "id",
    "campaign_id",
    "campaign_name",
    "organization_id",
    "client_request_id",
    "proposed_changes",
    "classifications",
    "status",
    "authorization_id",
    "reviewed_at",
    "review_reason",
    "applied_at",
    "created_at",
    "campaign_ended_first",
}


def test_the_advertiser_reads_only_their_own_changes_while_free_time_waits(world) -> None:
    world.leave_driver_pay(WEEK)
    limit = world.held() + WEEK
    free = world.ok(world.give(monday(7).astimezone(LAGOS_TZ).date()), 201)
    own = world.ask_end(monday(6))
    # Staff see the advertiser's own first, by when, and what Finance must add.
    first, second = _waiting(world)
    assert [first["id"], second["id"]] == [own, free["id"]]
    assert datetime.fromisoformat(second["campaign_end_at"]) == monday(4)
    need = dict(second["driver_pay"])
    assert need.pop("owing") is None
    need = {name: Decimal(value) for name, value in need.items()}
    weeks = Decimal(free["requested_liability_amount"])
    assert weeks > 2 * WEEK
    assert need == {
        "short_amount": weeks - WEEK,
        "limit_amount": limit,
        # With the four weeks the accepted job holds once it starts.
        "limit_needed_amount": limit + weeks - WEEK + 4 * WEEK,
    }

    [seen] = world.owner_changes()
    assert (seen["id"], set(seen)) == (own, SHOWN)
    assert WHY not in str(seen) and str(world.admin.id) not in str(seen)

    # Covered now, but free time stays behind the advertiser's own change of dates.
    world.run(world.raising_driver_pay(str(limit + weeks - WEEK)))
    assert [row["id"] for row in _waiting(world)] == [own, free["id"]]
    url = f"{API}/admin/campaign-change-requests/{free['id']}/approve"
    early = world.client.post(url, headers=world.operations, json={"reason": "Now"})
    assert (early.status_code, code_of(early)) == (409, "ADVERTISER_DATE_CHANGE_OPEN")
    _take_back(world, {"id": own})
    assert world.approve(free["id"])["status"] == "applied"
    later = world.ask_end(monday(8))
    seen = world.owner_changes()
    # Free time is dated the moment it applied, so nothing tells how long it waited.
    assert [row["id"] for row in seen] == [later, free["id"], own]
    assert [set(row) for row in seen] == [SHOWN] * 3
    applied = seen[1]
    assert applied["created_at"] == applied["reviewed_at"] == applied["applied_at"] is not None
    assert (applied["review_reason"], applied["authorization_id"]) == (None, None)
    for hidden in (WHY, str(world.admin.id), free["created_at"], free["reviewed_at"]):
        assert hidden not in str(seen)


@pytest.mark.parametrize("cancelled", [False, True])
def test_free_time_the_campaign_ended_before_stays_with_staff(world, cancelled) -> None:
    world.leave_driver_pay(WEEK)
    given = world.ok(world.give(monday(6).date()), 201)
    if cancelled:
        world.cancel_campaign()
    else:
        world.later(timedelta(weeks=4))
        world.run(world.raising_driver_pay(str(8 * WEEK)))  # too late: it changes nothing
    [row] = _waiting(world)
    assert (row["id"], row["status"]) == (given["id"], "pending_funding")
    assert (row["campaign_ended_first"], row["driver_pay"]) == (True, None)
    assert world.rows(world.job) == [] and world.badge("changes_funding", world.finance) == 0
    assert world.owner_changes() == []


def test_free_time_still_applies_after_the_budget_changed(world) -> None:
    world.leave_driver_pay(WEEK)
    last_day = monday(6).date()
    given = world.ok(world.give(last_day), 201)
    _, raised = _budget_change(world)
    assert raised.json()["status"] == "applied", raised.text
    [row] = _waiting(world)
    assert (row["id"], row["out_of_date"]) == (given["id"], False)
    assert Decimal(row["driver_pay"]["short_amount"]) == WEEK
    assert code_of(world.give(last_day)) == "FREE_EXTENSION_WAITING"

    world.run(world.raising_driver_pay(str(world.held() + 2 * WEEK)))
    assert _waiting(world) == []
    assert world.end_at() == datetime.combine(last_day, time(23, 59), LAGOS_TZ)
    assert world.run(lambda s: s.scalar(select(Campaign.budget_amount))) == 3_000_000


def test_free_time_can_be_given_again_once_the_dates_changed(world) -> None:
    world.leave_driver_pay(WEEK)
    given = world.ok(world.give(monday(6).date()), 201)
    [row] = _waiting(world)
    assert (row["out_of_date"], row["driver_pay"] is not None) == (False, True)
    own = world.move_end(monday(5))  # fits, so it applies first
    [row] = _waiting(world)
    assert (row["id"], row["out_of_date"], row["driver_pay"]) == (given["id"], True, None)
    assert [change["id"] for change in world.owner_changes()] == [own["id"]]

    again = world.ok(world.give(monday(7).date()), 201)
    assert [row["out_of_date"] for row in _waiting(world)] == [True, False]
    # Now one does wait, so a third is refused.
    assert code_of(world.give(monday(8).date())) == "FREE_EXTENSION_WAITING"
    world.run(world.raising_driver_pay(str(world.held() + 2 * WEEK)))
    assert world.end_at() == datetime.combine(monday(7).date(), time(23, 59), LAGOS_TZ)
    assert [change["id"] for change in world.owner_changes()] == [again["id"], own["id"]]


def test_the_advertisers_own_longer_time_goes_before_free_time(world) -> None:
    world.leave_driver_pay(Decimal("0.01"))
    free = world.ok(world.give(monday(5).date()), 201)
    own = world.move_end(monday(7))  # asked and approved later
    assert own["status"] == "pending_funding"
    assert [row["id"] for row in _waiting(world)] == [own["id"], free["id"]]
    world.run(world.raising_driver_pay(str(world.held() + 9 * WEEK)))
    assert world.end_at() == monday(7) and _waiting(world) == []
    assert [change["id"] for change in world.owner_changes()] == [own["id"]]


@pytest.mark.parametrize("approved", [False, True])
def test_no_free_time_while_the_advertisers_change_of_dates_is_open(world, approved) -> None:
    world.leave_driver_pay(Decimal("0.01"))
    _budget_change(world)  # moves no dates
    own = world.ask_end(monday(6))
    if approved:
        assert world.approve(own)["status"] == "pending_funding"
    refused = world.give(monday(5).date())
    assert (refused.status_code, code_of(refused)) == (409, "ADVERTISER_DATE_CHANGE_OPEN")
    assert "Finish that change" in refused.text
    _take_back(world, {"id": own})
    world.ok(world.give(monday(5).date()), 201)


def test_a_change_of_dates_that_can_no_longer_apply_holds_nothing_up(world) -> None:
    world.ask_end(monday(7))
    world.move_end(monday(5))
    assert [row["out_of_date"] for row in _waiting(world)] == [True]
    world.ok(world.give(monday(6).date()), 201)


def _take_back(world, given: dict) -> None:
    url = f"{API}/admin/campaign-change-requests/{given['id']}/reject"
    world.ok(world.client.post(url, headers=world.operations, json={"reason": "Not needed"}))


def test_free_time_is_not_given_twice_while_one_waits(world) -> None:
    world.leave_driver_pay(Decimal("0.01"))
    body = world.free_body(monday(5).date())
    first = world.ok(world.give(monday(5).date(), body=body), 201)
    second = world.give(monday(6).date())
    assert (second.status_code, code_of(second)) == (409, "FREE_EXTENSION_WAITING")
    assert "reject that one first" in second.text
    # The same request sent again is still answered with the one that waits.
    assert world.ok(world.give(monday(5).date(), body=body), 201)["id"] == first["id"]
    assert world.count(CampaignChangeRequest) == 1


def test_two_people_giving_free_time_at_once_leave_one_waiting(world) -> None:
    world.leave_driver_pay(Decimal("0.01"))
    works = [world.giving(world.free_body(monday(weeks).date())) for weeks in (5, 6)]
    assert together(world, *works) == ["done", "FREE_EXTENSION_WAITING"]
    assert world.count(CampaignChangeRequest) == 1


def test_free_time_operations_takes_back_is_never_shown(world) -> None:
    world.leave_driver_pay(Decimal("0.01"))
    _take_back(world, world.ok(world.give(monday(5).date()), 201))
    assert world.owner_changes() == []


def test_when_free_time_is_refused(world) -> None:
    later = today() + timedelta(days=60)
    for headers in (world.finance, world.compliance, world.owner, world.job.headers):
        assert world.give(later, headers=headers).status_code == 403
    ends = world.end_at().astimezone(LAGOS_TZ).date()  # Monday 00:00
    early = world.give(ends - timedelta(days=1))
    assert (early.status_code, code_of(early)) == (400, "FREE_EXTENSION_NOT_LATER")
    assert world.give(later, body=world.free_body(later, reason="  ")).status_code == 422

    world.drove(6, 0, 1, 2, 3)
    world.drove(5, 0, 1, 2, 3)
    world.drove(4, 0, 1, 2)
    world.ok(world.give(later), 201)  # 11 of 12
    world.drove(3, 0)
    enough = world.give(later + timedelta(days=1))
    assert (enough.status_code, code_of(enough)) == (409, "GUARANTEE_NOT_SHORT")


@pytest.mark.parametrize(
    ("ending", "code"), [("finished", "CAMPAIGN_FINISHED"), ("cancelled", "CAMPAIGN_CANCELLED")]
)
def test_no_free_time_after_the_end(world, ending, code) -> None:
    if ending == "cancelled":
        world.cancel_campaign()
    else:
        world.later(timedelta(weeks=5))
    refused = world.give(today() + timedelta(days=60))
    assert (refused.status_code, code_of(refused)) == (409, code)


def test_asking_again_gives_the_time_once(world) -> None:
    last_day = monday(5).astimezone(LAGOS_TZ).date()
    body = world.free_body(last_day)
    first = world.ok(world.give(last_day, body=body), 201)
    assert world.ok(world.give(last_day, body=body), 201)["id"] == first["id"]
    changed = world.give(last_day, body=body | {"reason": "Another"})
    assert code_of(changed) == "CAMPAIGN_CHANGE_RETRY_CONFLICT"
    assert len(world.rows(world.job)) == 1


def test_two_taps_at_once_give_the_time_once(world) -> None:
    body = world.free_body(monday(5).astimezone(LAGOS_TZ).date())
    assert together(world, world.giving(body), world.giving(body)) == ["done", "done"]
    assert world.count(CampaignChangeRequest) == 1
    assert len(world.rows(world.job)) == 1


def test_no_other_campaign_takes_a_car_while_free_time_is_given(world) -> None:
    rival = world.rival(world.job, monday(4), monday(6), accept=False)
    body = world.free_body(monday(5).astimezone(LAGOS_TZ).date())
    outcome = together(world, world.giving(body), world.accepting(rival))
    assert outcome == ["done", "VEHICLE_BOOKED_FOR_THESE_DATES"]
    assert len(world.rows(world.job)) == 1
