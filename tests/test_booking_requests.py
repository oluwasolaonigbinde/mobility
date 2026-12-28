# ruff: noqa: F811
"""Booking a campaign in one go (D241): sent with its artwork, and approval asks for the price."""

import asyncio
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from conftest import (
    auth_headers,
    create_test_campaign,
    create_test_organization,
    create_test_user,
    fetch_audit_events,
    make_test_campaign_reviewable,
)
from sqlalchemy import select, update
from test_campaign_creatives import PASSWORD, creative_payload
from test_file_scanning import confirm_png, file_boundaries, scan_file  # noqa: F401

from app.models.billing import CommercialQuoteRequest, CommercialTerms
from app.models.campaign import (
    Campaign,
    CampaignCreative,
    CampaignReviewEvent,
    CampaignStatus,
    CreativeReviewEvent,
)
from app.models.notification import Notification, NotificationType
from app.models.stored_file import StoredFile
from app.models.user import UserRole

API = "/api/v1"
QUOTE = {
    "quote_reference": "D241-Q",
    "currency": "NGN",
    "line_items": [{"code": "MEDIA", "description": "Media", "kind": "media", "amount": "100.00"}],
    "production_scope": {"wrap": "full"},
    "tax_rate": "0",
}


class Booking:
    def __init__(self, client, maker, status=CampaignStatus.DRAFT, **values):
        self.client, self.maker = client, maker
        self.admin = create_test_user(maker, email="booking-staff@example.com", password=PASSWORD)
        self.owner = create_test_user(
            maker, email="booking-owner@example.com", password=PASSWORD, role=UserRole.ADVERTISER
        )
        organization, _ = create_test_organization(maker, owner_user_id=self.owner.id)
        now = datetime.now(UTC)
        self.campaign = create_test_campaign(
            maker,
            organization_id=organization.id,
            created_by_user_id=self.owner.id,
            campaign_status=status,
            **({"start_at": now, "end_at": now + timedelta(days=20)} | values),
        )
        make_test_campaign_reviewable(
            maker, campaign_id=self.campaign.id, created_by_user_id=self.owner.id
        )
        self.owner_headers = auth_headers(client, self.owner.email, PASSWORD)
        self.staff_headers = auth_headers(client, self.admin.email, PASSWORD)
        self.own = f"{API}/advertiser/campaigns/{self.campaign.id}"
        self.staffs = f"{API}/admin/campaigns/{self.campaign.id}"

    def post(self, url, headers=None, **body):
        return self.client.post(url, headers=headers or self.staff_headers, json=body)

    def submit(self):
        return self.post(f"{self.own}/submit", self.owner_headers)

    def change(self, **values):
        return self.client.patch(self.own, headers=self.owner_headers, json=values)

    def read(self, statement):
        async def run():
            async with self.maker() as session:
                return list(await session.scalars(statement))

        return asyncio.run(run())

    def write(self, statement):
        async def run():
            async with self.maker() as session:
                await session.execute(statement)
                await session.commit()

        asyncio.run(run())

    def requests(self):
        return self.read(select(CommercialQuoteRequest))

    def artwork(self, boundaries, name):
        storage, scanner = boundaries
        stored = confirm_png(self.client, storage, self.owner.email, client_request_id=str(uuid4()))
        scan_file(self.maker, stored["id"], storage, scanner)
        payload = creative_payload(stored["id"]) | {"name": name}
        created = self.post(f"{self.own}/creatives", self.owner_headers, **payload)
        assert created.status_code == 201, created.text
        return created.json()


def code(response) -> str:
    return response.json()["error"]["code"]


def test_approval_asks_finance_for_the_quotation_the_advertiser_described(
    db_client, db_sessionmaker
):
    booking = Booking(db_client, db_sessionmaker, cars_wanted=4, guarantee_wanted=True)
    assert booking.submit().status_code == 200
    assert booking.requests() == []

    assert booking.post(f"{booking.staffs}/approve").status_code == 200
    [request] = booking.requests()
    assert (request.source, request.requested_by_user_id, request.request_details) == (
        "in_platform",
        booking.owner.id,
        {"cars": 4, "guarantee": True},
    )
    [event] = [
        row
        for row in fetch_audit_events(db_sessionmaker)
        if row.action == "commercial.quote_request.created"
    ]
    assert (event.actor_user_id, event.entity_id) == (booking.admin.id, str(request.id))
    [waiting] = db_client.get(
        f"{API}/admin/quote-requests/open", headers=booking.staff_headers
    ).json()["items"]
    assert (waiting["id"], waiting["cars_wanted"], waiting["guarantee_wanted"]) == (
        str(request.id),
        4,
        True,
    )
    notices = booking.read(
        select(Notification).where(Notification.type_key == NotificationType.CAMPAIGN_APPROVED)
    )
    assert notices and all(notice.payload["quotation_requested"] is True for notice in notices)
    feed = db_client.get(f"{API}/notifications", headers=booking.owner_headers).json()["items"]
    assert "Your campaign has been approved. We're preparing your quotation." in {
        item["body"] for item in feed
    }


def test_no_request_when_sent_back_or_when_the_dates_have_passed(db_client, db_sessionmaker):
    booking = Booking(db_client, db_sessionmaker)
    booking.submit()
    assert booking.post(f"{booking.staffs}/reject", reason="Pick later dates").status_code == 200
    assert booking.requests() == []

    now = datetime.now(UTC)
    past = {"start_at": now - timedelta(days=9), "end_at": now - timedelta(days=1)}
    booking.write(update(Campaign).values(**past))
    assert booking.submit().status_code == 200
    assert booking.post(f"{booking.staffs}/approve").status_code == 200
    assert booking.requests() == []
    [payload] = {
        notice.payload["quotation_requested"]
        for notice in booking.read(
            select(Notification).where(Notification.type_key == NotificationType.CAMPAIGN_APPROVED)
        )
    }
    assert payload is False


def test_staff_take_over_an_unanswered_request_but_never_a_quoted_one(db_client, db_sessionmaker):
    booking = Booking(db_client, db_sessionmaker, cars_wanted=3, guarantee_wanted=True)
    booking.submit()
    booking.post(f"{booking.staffs}/approve")
    [asked] = booking.requests()

    agreed = {"cars": 90, "guarantee": False, "notes": "Signed on paper"}
    taken = booking.post(f"{booking.staffs}/quote-request", request_details=agreed)
    assert taken.status_code == 201, taken.text
    [request] = booking.requests()
    assert (request.id, request.source, request.requested_by_user_id) == (
        asked.id,
        "external_recorded",
        booking.owner.id,
    )
    # What the advertiser asked for stays theirs.
    assert request.request_details == {"cars": 3, "guarantee": True, "notes": "Signed on paper"}
    [event] = [
        row
        for row in fetch_audit_events(db_sessionmaker)
        if row.action == "commercial.quote_request.recorded_external"
    ]
    assert event.actor_user_id == booking.admin.id
    again = booking.post(f"{booking.staffs}/quote-request", request_details={})
    assert (again.status_code, code(again)) == (409, "QUOTE_REQUEST_ALREADY_EXISTS")


def test_a_quoted_request_stays_with_the_advertiser(db_client, db_sessionmaker):
    booking = Booking(db_client, db_sessionmaker)
    booking.submit()
    booking.post(f"{booking.staffs}/approve")
    [asked] = booking.requests()
    sent = booking.post(f"{API}/admin/quote-requests/{asked.id}/revisions", **QUOTE)
    assert sent.status_code == 201, sent.text
    refused = booking.post(f"{booking.staffs}/quote-request", request_details={})
    assert (refused.status_code, code(refused)) == (409, "QUOTE_REQUEST_ALREADY_EXISTS")
    assert booking.requests()[0].source == "in_platform"


def test_staff_can_only_take_over_a_request_that_exists(db_client, db_sessionmaker):
    booking = Booking(db_client, db_sessionmaker, CampaignStatus.APPROVED)
    refused = booking.post(f"{booking.staffs}/quote-request", request_details={})
    assert (refused.status_code, code(refused)) == (404, "QUOTE_REQUEST_NOT_FOUND")
    assert booking.requests() == []


def test_an_outside_agreement_is_never_dated_ahead(db_client, db_sessionmaker):
    booking = Booking(db_client, db_sessionmaker)
    booking.submit()
    booking.post(f"{booking.staffs}/approve")
    taken = booking.post(f"{booking.staffs}/quote-request", request_details={}).json()
    quoted = booking.post(f"{API}/admin/quote-requests/{taken['id']}/revisions", **QUOTE).json()
    refused = booking.post(
        f"{API}/admin/quotations/{quoted['id']}/accept-external",
        acceptance_method="external_recorded",
        external_accepted_at=(datetime.now(UTC) + timedelta(days=1)).isoformat(),
        external_acceptance_reference="Signed order",
    )
    assert (refused.status_code, code(refused)) == (400, "INVALID_ACCEPTED_AT")
    assert booking.read(select(CommercialTerms)) == []


def test_sending_a_campaign_sends_its_draft_artwork(db_client, db_sessionmaker, file_boundaries):
    booking = Booking(db_client, db_sessionmaker)
    first = booking.artwork(file_boundaries, "First")
    second = booking.artwork(file_boundaries, "Second")
    booking.write(
        update(CampaignCreative).where(CampaignCreative.name == "Second").values(status="rejected")
    )

    assert booking.submit().status_code == 200
    states = {str(row.id): row.status for row in booking.read(select(CampaignCreative))}
    # Artwork sent back waits for the advertiser to replace or resend it.
    assert states == {first["id"]: "pending_review", second["id"]: "rejected"}
    [event] = booking.read(select(CreativeReviewEvent))
    assert (str(event.creative_id), event.actor_user_id) == (first["id"], booking.owner.id)
    again = booking.submit()
    assert (again.status_code, code(again)) == (409, "CAMPAIGN_REVIEW_STATE_CONFLICT")
    assert len(booking.read(select(CreativeReviewEvent))) == 1


def test_nothing_is_sent_when_one_artwork_cannot_be(db_client, db_sessionmaker, file_boundaries):
    booking = Booking(db_client, db_sessionmaker)
    artworks = [booking.artwork(file_boundaries, name) for name in ("First", "Second")]
    # Sent in id order, so the failing one comes last.
    last = max(artworks, key=lambda artwork: artwork["id"])
    booking.write(
        update(StoredFile)
        .where(StoredFile.id == last["stored_file_id"])
        .values(scan_status="infected")
    )

    assert booking.submit().status_code in {409, 422}
    assert [row.status for row in booking.read(select(CampaignCreative))] == ["draft", "draft"]
    assert booking.read(select(Campaign))[0].status == "draft"
    assert booking.read(select(CreativeReviewEvent)) == []
    assert booking.read(select(CampaignReviewEvent)) == []


def test_a_campaign_says_how_many_cars_before_it_is_sent(db_client, db_sessionmaker):
    booking = Booking(db_client, db_sessionmaker, cars_wanted=None)
    refused = booking.submit()
    assert (refused.status_code, code(refused)) == (409, "CAMPAIGN_INCOMPLETE_FOR_REVIEW")
    assert refused.json()["error"]["details"]["missing"] == ["cars_wanted"]
    for bad in (0, 2**31):
        assert booking.change(cars_wanted=bad).status_code == 422
    changed = booking.change(cars_wanted=2)
    assert (changed.json()["cars_wanted"], changed.json()["guarantee_wanted"]) == (2, False)
    now = datetime.now(UTC)
    backwards = {"start_at": now.isoformat(), "end_at": (now - timedelta(days=1)).isoformat()}
    assert booking.change(**backwards).status_code == 422
    assert booking.submit().status_code == 200
    [event] = booking.read(select(CampaignReviewEvent))
    assert event.reviewed_snapshot["cars_wanted"] == 2
    assert event.reviewed_snapshot["guarantee_wanted"] is False


def test_a_guarantee_needs_three_cars(db_client, db_sessionmaker):
    booking = Booking(db_client, db_sessionmaker, cars_wanted=2)
    refused = booking.change(guarantee_wanted=True)
    assert (refused.status_code, code(refused)) == (400, "INVALID_CAMPAIGN_GUARANTEE")
    assert booking.change(guarantee_wanted=None).status_code == 400
    both = booking.change(guarantee_wanted=True, cars_wanted=3)
    assert both.status_code == 200, both.text
    fewer = booking.change(cars_wanted=2)
    assert (fewer.status_code, code(fewer)) == (400, "INVALID_CAMPAIGN_GUARANTEE")


@pytest.mark.parametrize(("cars", "status"), [(2, 422), (3, 201), (None, 201)])
def test_a_new_campaign_keeps_the_cars_and_guarantee(db_client, db_sessionmaker, cars, status):
    booking = Booking(db_client, db_sessionmaker)
    body = {"name": "Launch", "cars_wanted": cars, "guarantee_wanted": True}
    created = booking.post(f"{API}/advertiser/campaigns", booking.owner_headers, **body)
    assert created.status_code == status, created.text
    if status == 201:
        saved = created.json()
        assert (saved["cars_wanted"], saved["guarantee_wanted"]) == (cars, True)
