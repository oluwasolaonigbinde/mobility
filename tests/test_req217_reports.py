"""D118: chosen periods, privacy slices, queue publication and immutable files."""

import asyncio
import base64
import copy
import csv
import hashlib
import io
import json
from datetime import UTC, datetime, timedelta
from uuid import uuid4
from zoneinfo import ZoneInfo

import pytest
from conftest import (
    auth_headers,
    create_test_campaign,
    create_test_campaign_assignment,
    create_test_driver_profile,
    create_test_impression_estimate,
    create_test_organization,
    create_test_trip_analytics,
    create_test_trip_session,
    create_test_user,
    create_test_vehicle,
)
from PIL import Image
from sqlalchemy import select
from test_stored_files import FakeStorageProvider

from app.adapters.storage import StorageUnavailable
from app.api.v1.dependencies import get_storage_provider
from app.models.campaign import CampaignStatus
from app.models.campaign_assignment import CampaignAssignmentStatus
from app.models.campaign_report import CampaignReport
from app.models.driver import DriverOnboardingStatus
from app.models.report_issuance import ReportArtifact
from app.models.trip import TripSessionStatus
from app.models.user import UserRole
from app.models.vehicle import VehicleStatus
from app.services.campaign_lifecycle import campaign_display_status
from app.services.campaign_report_delivery import publish_campaign_report
from app.services.campaign_report_rendering import (
    RENDERER_VERSION,
    render_campaign_csv,
    render_campaign_pdf,
)
from app.services.report_scheduling import WEEK, latest_due_window, next_due_window

PASSWORD = "long-secure-password"
START = datetime(2020, 1, 1, tzinfo=ZoneInfo("Africa/Lagos"))


def owner_graph(maker, suffix):
    owner = create_test_user(
        maker,
        email=f"report-owner-{suffix}@example.com",
        password=PASSWORD,
        role=UserRole.ADVERTISER,
    )
    organization, _ = create_test_organization(maker, owner_user_id=owner.id)
    campaign = create_test_campaign(
        maker,
        organization_id=organization.id,
        created_by_user_id=owner.id,
        name=f"Campaign {suffix}",
        campaign_status=CampaignStatus.ACTIVE,
        start_at=START,
        end_at=START + timedelta(days=30),
    )
    return owner, organization, campaign


def driving_trip(maker, *, campaign, suffix, ended_at, distance=1000):
    driver = create_test_user(
        maker, email=f"report-driver-{suffix}@example.com", password=PASSWORD, role=UserRole.DRIVER
    )
    profile = create_test_driver_profile(
        maker, user_id=driver.id, onboarding_status=DriverOnboardingStatus.ACTIVE
    )
    vehicle = create_test_vehicle(
        maker,
        driver_profile_id=profile.id,
        plate_number=f"REP-{suffix}",
        vehicle_status=VehicleStatus.ACTIVE,
    )
    assignment = create_test_campaign_assignment(
        maker,
        campaign_id=campaign.id,
        driver_profile_id=profile.id,
        vehicle_id=vehicle.id,
        assigned_by_user_id=campaign.created_by_user_id,
        assignment_status=CampaignAssignmentStatus.ACTIVE,
        activated_at=START,
    )
    trip = create_test_trip_session(
        maker,
        assignment_id=assignment.id,
        campaign_id=campaign.id,
        driver_profile_id=profile.id,
        vehicle_id=vehicle.id,
        started_by_user_id=driver.id,
        trip_status=TripSessionStatus.SEALED,
        started_at=ended_at - timedelta(hours=1),
        ended_at=ended_at,
    )
    analytics = create_test_trip_analytics(
        maker,
        trip_session_id=trip.id,
        assignment_id=assignment.id,
        campaign_id=campaign.id,
        driver_profile_id=profile.id,
        vehicle_id=vehicle.id,
        status="computed",
        started_at=trip.started_at,
        ended_at=ended_at,
        distance_m=distance,
        moving_seconds=600,
    )
    create_test_impression_estimate(
        maker,
        trip_session_id=trip.id,
        trip_analytics_id=analytics.id,
        assignment_id=assignment.id,
        campaign_id=campaign.id,
        driver_profile_id=profile.id,
        vehicle_id=vehicle.id,
        traffic_density_profile_id=None,
        estimated_impressions=25,
        estimated_at=datetime.now(UTC) + timedelta(seconds=1),
    )
    return trip


@pytest.fixture
def report_storage(db_client):
    storage = FakeStorageProvider()
    db_client.app.dependency_overrides[get_storage_provider] = lambda: storage
    yield storage
    db_client.app.dependency_overrides.pop(get_storage_provider, None)


def snapshot():
    image = io.BytesIO()
    Image.new("RGB", (660, 405), "#1d4ed8").save(image, "JPEG")
    return {
        "schema_version": RENDERER_VERSION,
        "generated_at": "2020-01-03T01:00:00+01:00",
        "start_date": "2020-01-01",
        "end_date": "2020-01-02",
        "timezone": "Africa/Lagos",
        "campaigns": [
            {
                "id": str(uuid4()),
                "name": "Lagos launch",
                "status": "finished",
                "start_at": "01 Jan 2020 00:00 WAT",
                "end_at": "03 Jan 2020 00:00 WAT",
                "measured": {
                    "cars_deployed": 3,
                    "average_cars_per_day": "3",
                    "distance_m": "3000.00",
                    "driving_days": 1,
                    "trips_checked": 4,
                    "trip_count": 3,
                    "driving_seconds": 1800,
                },
                "estimates": {"views": "75.00"},
                "daily": [
                    {
                        "date": "2020-01-01",
                        "distance_m": "0",
                        "vehicle_count": 0,
                        "trips_checked": 0,
                        "trip_count": 0,
                        "driving_seconds": 0,
                        "estimated_impressions": "0",
                    },
                    {
                        "date": "2020-01-02",
                        "distance_m": "3000",
                        "vehicle_count": 3,
                        "trips_checked": 4,
                        "trip_count": 3,
                        "driving_seconds": 1800,
                        "estimated_impressions": "75",
                    },
                ],
                "areas": [{"id": str(uuid4()), "name": "Wuse", "trip_count": 3}],
                "creatives": [
                    {
                        "label": "Blue wrap",
                        "content_type": "image/jpeg",
                        "preview_path": "/advertiser/campaigns/example",
                        "preview_base64": base64.b64encode(image.getvalue()).decode(),
                    },
                    {
                        "label": "Print-ready artwork",
                        "content_type": "application/pdf",
                        "preview_path": "/advertiser/campaigns/example",
                        "preview_base64": None,
                    },
                ],
                "note": "Available verified results. "
                "Estimates do not prove that anyone saw an advert.",
            }
        ],
    }


def test_renderer_is_deterministic_allowlisted_and_csv_is_safe():
    frozen = snapshot()
    frozen["campaigns"][0]["name"] = '  =HYPERLINK("unsafe")'
    frozen["campaigns"][0]["budget_amount"] = "999999"
    frozen["campaigns"][0]["measured"]["driver_name"] = "PRIVATE DRIVER"
    before = copy.deepcopy(frozen)
    first = render_campaign_pdf(frozen)
    assert first.startswith(b"%PDF-") and first == render_campaign_pdf(frozen)
    content = render_campaign_csv(frozen).decode("utf-8-sig")
    rows = list(csv.reader(io.StringIO(content)))
    assert rows[0] == [
        "Campaign",
        "Status",
        "Period start",
        "Period end",
        "Time zone",
        "Section",
        "Measure",
        "Value",
        "Unit",
        "Date",
        "Area",
        "Artwork",
    ]
    assert "campaign_id" not in content and "Nigeria time (WAT)" in content
    assert "Preview app path" not in content
    assert "Driving time (hours),0.50,hours" in content
    assert "Estimated views,75,views" in content
    assert "Measured results,Trips checked,4,trips" in content
    assert "Measured results,Trips passed,3,trips" in content
    assert "Daily chart data,Trips checked,4,trips,2020-01-02" in content
    assert "Campaign areas,Trips passed,3,trips" in content
    assert "verified trips" not in content.lower()
    assert rows[1][0].startswith("'  =")
    assert (
        "Estimated views" in content
        and "Measured results" in content
        and "Daily chart data" in content
    )
    assert "PDF" in content and "Artwork" in content
    assert any(row[6] == "Estimated views in area" and row[7] == "\u2014" for row in rows[1:])
    from app.services.campaign_report_rendering import _number

    assert _number(None) == "\u2014"
    assert not any(value in content for value in ("999999", "PRIVATE DRIVER", "UTC", "ROI", "CTR"))
    assert frozen == before


def test_pdf_headings_use_readable_calendar_dates(monkeypatch):
    from app.services import campaign_report_rendering as rendering

    frozen = snapshot()
    frozen["start_date"] = "2026-11-03"
    frozen["end_date"] = "2026-11-17"
    paragraphs = []
    original = rendering.Paragraph

    def capture(text, style):
        paragraphs.append(text)
        return original(text, style)

    monkeypatch.setattr(rendering, "Paragraph", capture)
    assert rendering.render_campaign_pdf(frozen).startswith(b"%PDF-")
    assert "3 Nov 2026 to 17 Nov 2026 | Nigeria time (WAT)" in paragraphs
    assert "Campaign dates: 01 Jan 2020 00:00 WAT to 03 Jan 2020 00:00 WAT" in paragraphs
    assert "Trips checked" in paragraphs and "Trips passed" in paragraphs
    assert "Wuse: Trips passed 3" in paragraphs


def test_artwork_without_a_picture_says_why(monkeypatch):
    """REQ-390 R-2 (D212): an image too large to preview says so; a PDF keeps its line."""
    from app.services import campaign_report_rendering as rendering

    frozen = snapshot()
    creatives = frozen["campaigns"][0]["creatives"]
    creatives[0]["preview_base64"] = None
    paragraphs = []
    original = rendering.Paragraph

    def capture(text, style):
        paragraphs.append(text)
        return original(text, style)

    monkeypatch.setattr(rendering, "Paragraph", capture)
    assert rendering.render_campaign_pdf(frozen).startswith(b"%PDF-")
    assert "Blue wrap - picture too large to show here" in paragraphs
    assert "Print-ready artwork - PDF artwork" in paragraphs


def test_weekly_final_boundaries_and_derived_finished():
    end = START + 2 * WEEK + timedelta(days=2)
    assert next_due_window(START, end, START + WEEK - timedelta(microseconds=1), set()) is None
    assert next_due_window(START, end, START + WEEK, set()) == (START + WEEK, "weekly")
    known = {START + WEEK, START + 2 * WEEK}
    assert next_due_window(START, end, end, known) == (end, "final")
    assert next_due_window(START, end, end, known | {end}) is None
    assert latest_due_window(START, end, START + WEEK) == (START + WEEK, "weekly")
    assert latest_due_window(START, end, end) == (end, "final")
    assert campaign_display_status("active", end, now=end) == "finished"
    assert campaign_display_status("paused", end, now=end - timedelta(microseconds=1)) == "paused"
    assert campaign_display_status("cancelled", end, now=end) == "cancelled"


def test_terminal_trip_after_campaign_end_uses_same_requested_period_everywhere(
    db_client, db_sessionmaker, report_storage
):
    owner, _, campaign = owner_graph(db_sessionmaker, "terminal-after-end")
    campaign_end = datetime(2020, 1, 2, tzinfo=UTC)

    async def shorten():
        from app.models.campaign import Campaign

        async with db_sessionmaker() as session:
            row = await session.get(Campaign, campaign.id)
            row.end_at = campaign_end
            await session.commit()

    asyncio.run(shorten())
    for index in range(3):
        driving_trip(
            db_sessionmaker,
            campaign=campaign,
            suffix=f"terminal-after-{index}",
            ended_at=campaign_end + timedelta(minutes=30),
        )
    headers = auth_headers(db_client, owner.email, PASSWORD)
    period = {"start_at": "2020-01-02T00:00:00+01:00", "end_at": "2020-01-03T00:00:00+01:00"}
    root = f"/api/v1/advertiser/campaigns/{campaign.id}"
    daily = db_client.get(f"{root}/daily-metrics", headers=headers, params=period)
    assert daily.status_code == 200, daily.text
    assert daily.json()["items"][0]["distance_m"] == "3000.00"
    coarse = db_client.get(f"{root}/report", headers=headers, params=period)
    assert coarse.status_code == 200, coarse.text
    assert "totals" not in coarse.json()
    requested = db_client.post(
        "/api/v1/advertiser/reports",
        headers=headers,
        json={
            "client_request_id": str(uuid4()),
            "campaign_id": str(campaign.id),
            "start_date": "2020-01-02",
            "end_date": "2020-01-02",
        },
    )
    assert requested.status_code == 202, requested.text

    async def inspect():
        async with db_sessionmaker() as session:
            report = await session.get(CampaignReport, requested.json()["id"])
            item = report.snapshot["campaigns"][0]
            assert item["measured"]["distance_m"] == "3000.00"
            assert item["measured"]["trip_count"] == 3
            assert item["daily"][0] == daily.json()["items"][0]
            csv_text = render_campaign_csv(report.snapshot).decode("utf-8-sig")
            assert "Verified driving distance (km),3.00,km" in csv_text
            assert "Trips checked,3,trips" in csv_text and "Trips passed,3,trips" in csv_text
            assert render_campaign_pdf(report.snapshot).startswith(b"%PDF-")

    asyncio.run(inspect())


def test_new_report_counts_trips_checked_and_holds_no_scan_number(
    db_client, db_sessionmaker, report_storage, monkeypatch
):
    """REQ-407 and REQ-414: the report and daily figures agree, and never mention scans."""
    from conftest import create_test_campaign_creative
    from test_req311_cells import _flag_trip

    from app.models.campaign import Campaign, CreativeStatus
    from app.models.campaign_engagement import ArtworkLink, ArtworkScanDay
    from app.models.trip import TripSession
    from app.models.trip_analytics import TripAnalytics
    from app.services import campaign_report_rendering as rendering

    owner, _, campaign = owner_graph(db_sessionmaker, "checked")
    creative = create_test_campaign_creative(
        db_sessionmaker,
        campaign_id=campaign.id,
        name="Full wrap",
        mime_type="application/pdf",
        creative_status=CreativeStatus.APPROVED,
    )
    noon = START + timedelta(days=1, hours=12)
    first_day = [
        driving_trip(db_sessionmaker, campaign=campaign, suffix=f"checked-{i}", ended_at=noon)
        for i in range(5)
    ]
    # One failed trip alone on its day, then two passing cars on theirs.
    alone = driving_trip(
        db_sessionmaker,
        campaign=campaign,
        suffix="checked-alone",
        ended_at=noon + timedelta(days=1),
    )
    for i in range(2):
        driving_trip(
            db_sessionmaker,
            campaign=campaign,
            suffix=f"checked-two-{i}",
            ended_at=noon + timedelta(days=2),
        )

    async def seed():
        async with db_sessionmaker() as session:
            row = await session.get(Campaign, campaign.id)
            row.name = "Ìkẹjà & Victoria Island dry-season launch for Adébáyọ̀ Foods " * 2
            session.add(
                ArtworkLink(creative_id=creative.id, code="c" * 32, destination="https://x")
            )
            await session.flush()
            session.add(ArtworkScanDay(creative_id=creative.id, day=noon.date(), scans=48613))
            await session.commit()
            # Two confirmed flags on one trip still make one checked trip.
            for trip, flag_type in (
                (first_day[0], "route_replay"),
                (first_day[0], "impossible_speed"),
                (alone, "route_replay"),
            ):
                row = await session.get(TripSession, trip.id)
                await _flag_trip(session, row, "confirmed", flag_type)
            unmeasured = await session.scalar(
                select(TripAnalytics).where(TripAnalytics.trip_session_id == first_day[1].id)
            )
            unmeasured.status = "insufficient_data"
            await session.commit()

    asyncio.run(seed())
    headers = auth_headers(db_client, owner.email, PASSWORD)
    daily = db_client.get(
        f"/api/v1/advertiser/campaigns/{campaign.id}/daily-metrics",
        headers=headers,
        params={"start_at": "2020-01-02T00:00:00+01:00", "end_at": "2020-01-05T00:00:00+01:00"},
    )
    assert daily.status_code == 200, daily.text
    assert [
        (row["status"], row["trips_checked"], row["trip_count"]) for row in daily.json()["items"]
    ] == [("released", 5, 3), ("released", 0, 0), ("not_enough_cars", None, None)]
    requested = db_client.post(
        "/api/v1/advertiser/reports",
        headers=headers,
        json={
            "client_request_id": str(uuid4()),
            "campaign_id": str(campaign.id),
            "start_date": "2020-01-02",
            "end_date": "2020-01-04",
        },
    )
    assert requested.status_code == 202, requested.text

    async def frozen():
        async with db_sessionmaker() as session:
            return (await session.get(CampaignReport, requested.json()["id"])).snapshot

    snapshot = asyncio.run(frozen())
    (item,) = snapshot["campaigns"]
    assert item["daily"] == daily.json()["items"]
    assert (item["measured"]["trips_checked"], item["measured"]["trip_count"]) == (5, 3)
    assert [row["label"] for row in item["creatives"]] == ["Full wrap"]
    printed = []
    original = rendering.Paragraph

    def capture(text, style):
        printed.append(text)
        return original(text, style)

    monkeypatch.setattr(rendering, "Paragraph", capture)
    assert render_campaign_pdf(snapshot).startswith(b"%PDF-")
    printed.append(render_campaign_csv(snapshot).decode("utf-8-sig"))
    assert "Trips checked,5,trips" in printed[-1] and "Trips passed,3,trips" in printed[-1]
    assert "scan" not in json.dumps(snapshot).lower()
    assert not any(word in "\n".join(printed).lower() for word in ("scan", "48613", "48,613"))


def test_chosen_period_one_or_all_campaigns_is_owned_frozen_and_has_wat_cells(
    db_client,
    db_sessionmaker,
    report_storage,
):
    owner, organization, campaign = owner_graph(db_sessionmaker, "period")
    headers = auth_headers(db_client, owner.email, PASSWORD)
    for index in range(3):
        driving_trip(
            db_sessionmaker,
            campaign=campaign,
            suffix=f"period-{index}",
            ended_at=datetime(2020, 1, 1, 23, 30, tzinfo=UTC),
        )
    second = create_test_campaign(
        db_sessionmaker,
        organization_id=organization.id,
        created_by_user_id=owner.id,
        name="Second empty campaign",
        start_at=START,
        end_at=START + timedelta(days=30),
        campaign_status=CampaignStatus.ACTIVE,
    )
    for index in range(2):
        driving_trip(
            db_sessionmaker,
            campaign=second,
            suffix=f"small-{index}",
            ended_at=datetime(2020, 1, 1, 23, 30, tzinfo=UTC),
        )
    other, _, foreign = owner_graph(db_sessionmaker, "foreign")
    payload = {
        "client_request_id": str(uuid4()),
        "start_date": "2020-01-02",
        "end_date": "2020-01-02",
        "campaign_id": str(campaign.id),
    }
    denied = db_client.post(
        "/api/v1/advertiser/reports",
        headers=headers,
        json={**payload, "campaign_id": str(foreign.id)},
    )
    assert denied.status_code == 404, denied.text
    response = db_client.post("/api/v1/advertiser/reports", headers=headers, json=payload)
    assert response.status_code == 202, response.text
    identity = response.json()["id"]
    replay = db_client.post("/api/v1/advertiser/reports", headers=headers, json=payload)
    assert replay.json()["id"] == identity
    conflict = db_client.post(
        "/api/v1/advertiser/reports", headers=headers, json={**payload, "start_date": "2020-01-01"}
    )
    assert conflict.status_code == 409
    assert (
        db_client.get(
            f"/api/v1/advertiser/reports/{identity}",
            headers=auth_headers(db_client, other.email, PASSWORD),
        ).status_code
        == 404
    )
    assert db_client.get("/api/v1/advertiser/reports", headers=headers).json()["total"] == 1

    async def verify():
        async with db_sessionmaker() as session:
            report = await session.get(CampaignReport, identity)
            item = report.snapshot["campaigns"][0]
            assert item["status"] == "finished"
            assert item["measured"] == {
                "cars_deployed": 3,
                "average_cars_per_day": "3",
                "distance_m": "3000.00",
                "trips_checked": 3,
                "trip_count": 3,
                "driving_days": 1,
                "driving_seconds": 1800,
            }
            assert item["daily"][0]["date"] == "2020-01-02"
            assert item["daily"][0]["distance_m"] == "3000.00"
            assert item["estimates"]["views"] == "75.00"
            return report.snapshot_sha256

    frozen_sha = asyncio.run(verify())
    all_response = db_client.post(
        "/api/v1/advertiser/reports",
        headers=headers,
        json={**payload, "client_request_id": str(uuid4()), "campaign_id": None},
    )
    assert all_response.status_code == 202, all_response.text
    assert {row["id"] for row in all_response.json()["campaigns"]} == {
        str(campaign.id),
        str(second.id),
    }
    assert asyncio.run(verify()) == frozen_sha

    async def small_is_still_withheld():
        async with db_sessionmaker() as session:
            report = await session.get(CampaignReport, all_response.json()["id"])
            small = next(row for row in report.snapshot["campaigns"] if row["id"] == str(second.id))
            assert small["measured"]["distance_m"] == "0.00"
            assert small["estimates"]["views"] == "0"
            assert small["daily"][0]["status"] == "not_enough_cars"

    asyncio.run(small_is_still_withheld())


def test_publication_retries_same_keys_and_ready_files_never_change(
    db_client,
    db_sessionmaker,
    report_storage,
):
    owner, _, campaign = owner_graph(db_sessionmaker, "publish")
    headers = auth_headers(db_client, owner.email, PASSWORD)
    payload = {
        "client_request_id": str(uuid4()),
        "start_date": "2020-01-02",
        "end_date": "2020-01-02",
        "campaign_id": str(campaign.id),
    }
    response = db_client.post("/api/v1/advertiser/reports", headers=headers, json=payload)
    assert response.status_code == 202, response.text
    identity = response.json()["id"]
    colleague = create_test_user(
        db_sessionmaker, email="report-colleague@example.test", role=UserRole.ADVERTISER
    )

    async def unrelated_membership():
        from app.models.organization import OrganizationMembership

        async with db_sessionmaker() as session:
            session.add(
                OrganizationMembership(
                    user_id=colleague.id,
                    organization_id=campaign.organization_id,
                    role="advertiser",
                    status="disabled",
                )
            )
            await session.commit()

    asyncio.run(unrelated_membership())

    class LostReply(FakeStorageProvider):
        failed = False

        async def put(self, **values):
            result = await super().put(**values)
            if not self.failed:
                self.failed = True
                raise StorageUnavailable("synthetic reply loss")
            return result

    storage = LostReply()

    async def publish():
        return await publish_campaign_report(db_sessionmaker, report_id=identity, storage=storage)

    assert asyncio.run(publish()) == "retry"
    assert (
        db_client.post(
            f"/api/v1/advertiser/reports/{identity}/artifacts/pdf/download",
            headers=headers,
            json={"reason": "View report"},
        ).status_code
        == 409
    )

    async def make_due():
        async with db_sessionmaker() as session:
            report = await session.get(CampaignReport, identity)
            report.next_attempt_at = datetime.now(UTC) - timedelta(seconds=1)
            await session.commit()

    asyncio.run(make_due())
    assert asyncio.run(publish()) == "ready"
    original = dict(storage.contents)
    assert len(original) == 2
    assert asyncio.run(publish()) == "skipped"
    assert storage.contents == original
    db_client.app.dependency_overrides[get_storage_provider] = lambda: storage
    for kind in ("csv", "pdf"):
        download = db_client.post(
            f"/api/v1/advertiser/reports/{identity}/artifacts/{kind}/download",
            headers=headers,
            json={"reason": "Download report"},
        )
        assert download.status_code == 200, download.text
        assert download.json()["checksum_sha256"] in {
            hashlib.sha256(data).hexdigest() for data in original.values()
        }

    async def assert_frozen():
        from app.models.audit import AuditEvent, AuditEventSubjectResolution

        async with db_sessionmaker() as session:
            events = list(
                await session.scalars(
                    select(AuditEvent).where(
                        AuditEvent.entity_type == "campaign_report",
                        AuditEvent.entity_id == identity,
                    )
                )
            )
            assert any(event.actor_user_id is None for event in events)
            for event in events:
                targets = set(
                    await session.scalars(
                        select(AuditEventSubjectResolution.subject_user_id).where(
                            AuditEventSubjectResolution.audit_event_id == event.id,
                            AuditEventSubjectResolution.role == "target",
                        )
                    )
                )
                assert targets == {owner.id}
        async with db_sessionmaker() as session:
            report = await session.get(CampaignReport, identity)
            report.snapshot = {"tampered": True}
            with pytest.raises(ValueError, match="immutable"):
                await session.flush()
            await session.rollback()
        async with db_sessionmaker() as session:
            assert (
                len(
                    list(
                        await session.scalars(
                            select(ReportArtifact).where(
                                ReportArtifact.campaign_report_id == identity
                            )
                        )
                    )
                )
                == 2
            )

    asyncio.run(assert_frozen())


def test_daily_read_is_owned_zero_filled_and_bounded(db_client, db_sessionmaker, monkeypatch):
    owner, _, campaign = owner_graph(db_sessionmaker, "daily")
    other, _, _ = owner_graph(db_sessionmaker, "daily-other")
    headers = auth_headers(db_client, owner.email, PASSWORD)
    now = datetime(2020, 1, 2, 0, 15, tzinfo=UTC)  # 01:15 WAT, partial day.

    async def clock(_session):
        return now

    monkeypatch.setattr("app.services.payout_rule_serialization.database_clock", clock)
    response = db_client.get(
        f"/api/v1/advertiser/campaigns/{campaign.id}/daily-metrics", headers=headers
    )
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["timezone"] == "Africa/Lagos"
    assert len(data["items"]) == data["total"] == 7
    assert data["items"][-1]["date"] == "2020-01-02"
    assert all(
        row["distance_m"] == "0.00" and row["vehicle_count"] == 0 for row in data["items"][:-1]
    )
    assert data["items"][-1]["status"] == "not_ready"
    denied = db_client.get(
        f"/api/v1/advertiser/campaigns/{campaign.id}/daily-metrics",
        headers=auth_headers(db_client, other.email, PASSWORD),
    )
    assert denied.status_code == 404
    page = db_client.get(
        f"/api/v1/advertiser/campaigns/{campaign.id}/daily-metrics",
        headers=headers,
        params={"start_at": "1970-01-01T00:00:00+01:00", "limit": 1, "offset": 10},
    )
    assert page.status_code == 200, page.text
    assert len(page.json()["items"]) == 1 and page.json()["total"] > 10_000


def test_finished_is_a_read_only_date_status_and_cannot_trigger_a_new_refund(
    db_client,
    db_sessionmaker,
):
    owner, _, campaign = owner_graph(db_sessionmaker, "finished")
    headers = auth_headers(db_client, owner.email, PASSWORD)
    response = db_client.get(f"/api/v1/advertiser/campaigns/{campaign.id}", headers=headers)
    assert response.status_code == 200 and response.json()["status"] == "finished"
    finished = db_client.get(
        "/api/v1/advertiser/campaigns", headers=headers, params={"status": "finished"}
    )
    live = db_client.get(
        "/api/v1/advertiser/campaigns", headers=headers, params={"status": "active"}
    )
    assert finished.status_code == live.status_code == 200
    assert finished.json()["total"] == 1 and live.json()["total"] == 0
    admin = create_test_user(db_sessionmaker, email="finished-staff@example.com", password=PASSWORD)
    cancellation = db_client.post(
        f"/api/v1/admin/campaigns/{campaign.id}/cancel",
        headers=auth_headers(db_client, admin.email, PASSWORD),
        json={"client_request_id": str(uuid4()), "reason": "Check ended-campaign protection"},
    )
    assert cancellation.status_code == 409, cancellation.text
    assert cancellation.json()["error"]["code"] == "CAMPAIGN_FINISHED"


def test_automatic_weekly_final_and_staff_rerun_share_one_report_object(
    db_client,
    db_sessionmaker,
    report_storage,
    settings,
    monkeypatch,
):
    from app.models.user import User, UserStatus
    from app.services.report_authorization import (
        REPORT_ACTOR_EMAIL,
        REPORT_ACTOR_ID,
        REPORT_ACTOR_NAME,
        REPORT_ACTOR_PASSWORD,
    )
    from app.services.report_scheduling import discover_reports, rerun_campaign_report

    _, _, campaign = owner_graph(db_sessionmaker, "schedule")
    admin = create_test_user(
        db_sessionmaker, email="report-rerun-staff@example.com", password=PASSWORD
    )

    async def exercise():
        async with db_sessionmaker() as session:
            session.add(
                User(
                    id=REPORT_ACTOR_ID,
                    email=REPORT_ACTOR_EMAIL,
                    full_name=REPORT_ACTOR_NAME,
                    password_hash=REPORT_ACTOR_PASSWORD,
                    role=UserRole.ADMIN,
                    staff_departments=["super_admin"],
                    status=UserStatus.DISABLED,
                )
            )
            await session.commit()
        for expected in (1, 1, 1, 1, 1, 0):
            async with db_sessionmaker() as session:
                created = await discover_reports(
                    session, settings=settings, storage=report_storage, limit=10
                )
                assert created == expected
                await session.commit()
        async with db_sessionmaker() as session:
            rows = list(
                await session.scalars(select(CampaignReport).order_by(CampaignReport.period_end_at))
            )
            assert [row.kind for row in rows] == ["weekly"] * 4 + ["final"]
            assert [row.period_end_at for row in rows] == [
                START + WEEK * n for n in range(1, 5)
            ] + [START + timedelta(days=31)]
            original_id, original_sha = rows[-1].id, rows[-1].snapshot_sha256
        request_id = uuid4()
        async with db_sessionmaker() as session:
            report = await rerun_campaign_report(
                session,
                actor_user_id=admin.id,
                campaign_id=campaign.id,
                request_id=request_id,
                settings=settings,
                storage=report_storage,
            )
            assert report.version == 2 and report.rerun_of_id == original_id
            new_id = report.id
            await session.commit()
        async with db_sessionmaker() as session:
            replay = await rerun_campaign_report(
                session,
                actor_user_id=admin.id,
                campaign_id=campaign.id,
                request_id=request_id,
                settings=settings,
                storage=report_storage,
            )
            assert replay.id == new_id
            original = await session.get(CampaignReport, original_id)
            assert original.snapshot_sha256 == original_sha
            await session.commit()

    asyncio.run(exercise())


@pytest.mark.parametrize(
    "fault", ["bug", "source_invalid", "lock_timeout", "artwork", "commit", "last_commit"]
)
def test_one_failing_campaign_does_not_hold_up_the_next_scheduled_report(
    db_sessionmaker, report_storage, settings, monkeypatch, fault
):
    from asyncpg.exceptions import LockNotAvailableError
    from sqlalchemy.exc import DBAPIError

    import app.services.campaign_reports as campaign_reports
    import app.services.report_scheduling as scheduling
    import app.services.unexpected_errors as unexpected_errors
    from app.core.errors import AppError
    from app.models.audit import AuditEvent
    from app.models.report_schedule import ReportScheduleCursor
    from app.models.user import User, UserStatus
    from app.services.report_authorization import (
        REPORT_ACTOR_EMAIL,
        REPORT_ACTOR_ID,
        REPORT_ACTOR_NAME,
        REPORT_ACTOR_PASSWORD,
    )

    first, second = sorted(
        (owner_graph(db_sessionmaker, f"{fault}-{n}")[2] for n in (1, 2)),
        key=lambda campaign: campaign.id,
    )
    errors = {
        "bug": RuntimeError("secret campaign figures"),
        "source_invalid": AppError(
            "REPORT_SOURCE_INVALID", "Report source could not be verified", status_code=409
        ),
        "lock_timeout": DBAPIError("select", {}, LockNotAvailableError()),
        "artwork": AppError(
            "REPORT_ARTWORK_UNAVAILABLE", "Artwork preview is too large", status_code=409
        ),
        # A campaign's report builds, then its commit is lost: the first
        # campaign's, or the last one's (the walk must still move past it, or
        # it would never wrap round to the earlier campaigns).
        "commit": RuntimeError("commit lost"),
        "last_commit": RuntimeError("commit lost"),
    }
    # Commit 1 is the page of campaign ids, 2 the first campaign, 3 the second.
    lost_commit = {"commit": 2, "last_commit": 3}.get(fault)
    built = first if fault == "last_commit" else second
    original = campaign_reports.load_cells

    async def load_cells(session, **kwargs):
        if lost_commit is None and kwargs["campaign_id"] == first.id:
            raise errors[fault]
        return await original(session, **kwargs)

    monkeypatch.setattr(campaign_reports, "load_cells", load_cells)
    reported: list[Exception] = []
    monkeypatch.setattr(unexpected_errors, "capture_exception", reported.append)

    async def exercise():
        async with db_sessionmaker() as session:
            session.add(
                User(
                    id=REPORT_ACTOR_ID,
                    email=REPORT_ACTOR_EMAIL,
                    full_name=REPORT_ACTOR_NAME,
                    password_hash=REPORT_ACTOR_PASSWORD,
                    role=UserRole.ADMIN,
                    staff_departments=["super_admin"],
                    status=UserStatus.DISABLED,
                )
            )
            await session.commit()
        async with db_sessionmaker() as session:
            if lost_commit is not None:
                commit, commits = session.commit, 0

                async def lose_one_commit():
                    nonlocal commits
                    commits += 1
                    if commits == lost_commit:
                        raise errors[fault]
                    await commit()

                monkeypatch.setattr(session, "commit", lose_one_commit)
            created = await scheduling.discover_reports(
                session, settings=settings, storage=report_storage, limit=10
            )
        assert created == 1
        async with db_sessionmaker() as session:
            reports = list(await session.scalars(select(CampaignReport)))
            assert [report.campaign_id for report in reports] == [built.id]
            assert await session.scalar(select(ReportScheduleCursor.campaign_id)) == second.id
            failures = list(
                await session.scalars(
                    select(AuditEvent.entity_id).where(
                        AuditEvent.action == "campaign_report.preparation_failed"
                    )
                )
            )
        audited = fault in {"source_invalid", "artwork"}
        assert failures == ([str(first.id)] if audited else [])
        loud = {"bug", "source_invalid", "commit", "last_commit"}
        assert reported == ([errors[fault]] if fault in loud else [])

    asyncio.run(exercise())


@pytest.mark.parametrize("flag_status", ["confirmed", "open"])
def test_confirmed_flag_does_not_stop_later_scheduled_reports(
    db_sessionmaker, report_storage, settings, monkeypatch, flag_status
):
    """REQ-390 R-1 (D211): readiness is read under the snapshot lock; confirmed is not held."""
    from sqlalchemy.exc import DBAPIError
    from test_req311_cells import _flag_trip

    import app.services.campaign_reports as campaign_reports
    import app.services.disclosure as disclosure
    import app.services.report_scheduling as scheduling
    from app.core.errors import LOCK_NOT_AVAILABLE
    from app.db.integrity import database_sqlstate
    from app.models.trip import TripSession
    from app.models.user import User, UserStatus
    from app.services.report_authorization import (
        REPORT_ACTOR_EMAIL,
        REPORT_ACTOR_ID,
        REPORT_ACTOR_NAME,
        REPORT_ACTOR_PASSWORD,
    )

    _, _, campaign = owner_graph(db_sessionmaker, f"req390-{flag_status}")
    trip = driving_trip(
        db_sessionmaker,
        campaign=campaign,
        suffix=f"req390-{flag_status}",
        ended_at=START + timedelta(days=1, hours=12),
    )
    original = disclosure.load_cells
    probes: list[bool] = []

    async def load_cells(session, **kwargs):
        # A staff flag decision locks the trip row for update; while readiness
        # is read, the snapshot's shared lock must already keep it out.
        async with db_sessionmaker() as other:
            try:
                await other.scalar(
                    select(TripSession.id)
                    .where(TripSession.id == trip.id)
                    .with_for_update(nowait=True)
                )
                probes.append(False)
            except DBAPIError as error:
                assert database_sqlstate(error) == LOCK_NOT_AVAILABLE
                probes.append(True)
            await other.rollback()
        return await original(session, **kwargs)

    for module in (disclosure, scheduling, campaign_reports):
        monkeypatch.setattr(module, "load_cells", load_cells, raising=False)

    async def exercise():
        async with db_sessionmaker() as session:
            session.add(
                User(
                    id=REPORT_ACTOR_ID,
                    email=REPORT_ACTOR_EMAIL,
                    full_name=REPORT_ACTOR_NAME,
                    password_hash=REPORT_ACTOR_PASSWORD,
                    role=UserRole.ADMIN,
                    staff_departments=["super_admin"],
                    status=UserStatus.DISABLED,
                )
            )
            await session.commit()
            await _flag_trip(session, await session.get(TripSession, trip.id), flag_status)
        async with db_sessionmaker() as session:
            created = await scheduling.discover_reports(
                session, settings=settings, storage=report_storage, limit=10
            )
            await session.commit()
        assert created == (1 if flag_status == "confirmed" else 0)
        assert probes and all(probes)
        async with db_sessionmaker() as session:
            reports = list(await session.scalars(select(CampaignReport)))
            assert [(r.kind, r.period_end_at) for r in reports] == (
                [("weekly", START + WEEK)] if flag_status == "confirmed" else []
            )
            if reports:
                (day,) = [
                    d
                    for d in reports[0].snapshot["campaigns"][0]["daily"]
                    if d["date"] == "2020-01-02"
                ]
                # The confirmed trip is left out; the one car left is too few.
                assert day["status"] == "released" and day["trip_count"] == 0
                # Nor does the report say that a trip was checked and failed (REQ-414).
                assert day["trips_checked"] == 0

    asyncio.run(exercise())


def test_report_download_filename_is_readable_and_hostile_names_are_safe():
    from types import SimpleNamespace

    from app.services.campaign_report_delivery import _pair
    from app.services.disclosure import _canonical_hash

    frozen = snapshot()
    frozen["campaigns"][0]["name"] = 'Lunch routes/../../x"\r\nHeader: bad'
    report = SimpleNamespace(
        id=uuid4(),
        organization_id=uuid4(),
        snapshot=frozen,
        snapshot_sha256=_canonical_hash(frozen),
    )
    artifacts = _pair(report)
    for artifact in artifacts:
        name = artifact["filename"]
        assert "Lunch-routes" in name and "2020-01-01-2020-01-02" in name
        assert "/" not in name and '"' not in name and "\r" not in name and "\n" not in name


@pytest.mark.parametrize(
    "link", ["https://[broken", "https://user:secret@example.test/art", "https://example.test/art"]
)
def test_report_artwork_links_never_embed_invalid_or_credential_urls(link):
    frozen = snapshot()
    for campaign in frozen["campaigns"]:
        for creative in campaign["creatives"]:
            creative["preview_path"] = link
    pdf = render_campaign_pdf(frozen)
    if link == "https://example.test/art":
        assert b"/URI (https://example.test/art)" in pdf
    else:
        assert b"/URI" not in pdf
        assert b"secret" not in pdf


@pytest.mark.parametrize(
    "value,label", [(None, "Not recorded"), ("", "Not recorded"), ("2026-11-03", "3 Nov 2026")]
)
def test_report_dates_are_readable_and_missing_dates_are_honest(value, label):
    from app.services.campaign_report_rendering import _report_date

    assert _report_date(value) == label
