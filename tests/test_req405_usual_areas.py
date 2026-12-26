"""Where a driver usually drives, and which cars staff see first for a campaign (REQ-405)."""

import asyncio
import copy
import math
from datetime import UTC, datetime, timedelta
from itertools import pairwise

import pytest
from conftest import (
    auth_headers,
    create_test_campaign_assignment,
    create_test_driver_profile,
    create_test_user,
    create_test_vehicle,
)
from database_guards import lift_guards
from sqlalchemy import delete, func, select
from test_campaign_assignments import (
    PASSWORD,
    admin_headers,
    assignment_payload,
    create_assignment_ready_graph,
    create_postgres_offer,
    driver_headers,
    update_driver_areas,
)
from test_req180_batch2_artwork import artwork_graph, endpoint

from app.api.v1.dependencies import get_registration_rate_limiter
from app.core.config import get_settings
from app.core.districts import District
from app.core.rate_limit import InMemoryRegistrationRateLimiter
from app.models.campaign_assignment import CampaignAssignment, CampaignAssignmentStatus
from app.models.campaign_zone import CampaignZone
from app.models.driver import DriverOnboardingStatus, DriverProfile
from app.models.user import UserRole
from app.models.vehicle import VehicleStatus
from app.services import campaign_assignments as assignments_service
from app.services.campaign_assignments import canonical_offer_terms_sha256
from app.services.near_districts import campaign_near_districts

RECOMMENDATIONS = "/api/v1/admin/campaign-assignments/recommendations"
KM_LATITUDE = 1 / 110.6
KM_LONGITUDE = 1 / (111.32 * math.cos(math.radians(9.07)))


def outline(corners) -> str:
    ring = ",".join(f"{x} {y}" for x, y in [*corners, corners[0]])
    return f"MULTIPOLYGON((({ring})))"


def box(east: float, north: float, width_km: float, height_km: float) -> str:
    dx, dy = width_km / 2 * KM_LONGITUDE, height_km / 2 * KM_LATITUDE
    return outline(
        [
            (east - dx, north - dy),
            (east + dx, north - dy),
            (east + dx, north + dy),
            (east - dx, north + dy),
        ]
    )


def around(district: District, size_km: float) -> str:
    return box(district.longitude, district.latitude, size_km, size_km)


# Mapped shapes, © OpenStreetMap contributors (ODbL), simplified to about 100 m.
WUSE_II = outline(  # relation 12200353
    [
        (7.4565364, 9.0778786),
        (7.4654072, 9.0707777),
        (7.4807037, 9.0672695),
        (7.4873264, 9.0617703),
        (7.4900204, 9.0629003),
        (7.4942602, 9.0699068),
        (7.4932051, 9.0744964),
        (7.4856786, 9.0823702),
        (7.471365, 9.0886314),
    ]
)
JABI = outline(  # relation 12207340
    [
        (7.4105157, 9.0755257),
        (7.4118263, 9.0494428),
        (7.4171699, 9.0482192),
        (7.4285492, 9.0505287),
        (7.4282139, 9.0529926),
        (7.4312469, 9.0548713),
        (7.4346679, 9.0768966),
        (7.4204987, 9.0791311),
    ]
)
AHMADU_BELLO_WAY = [  # ways 368774503, 582886064 and 4863141
    (7.4295198, 9.0888822),
    (7.4423456, 9.0865384),
    (7.4527404, 9.089245),
    (7.4634922, 9.0830158),
    (7.4744073, 9.0765451),
    (7.4872036, 9.0727688),
    (7.4918716, 9.0666616),
]


def road(points, width_km: float) -> list[tuple[str, str]]:
    """A road as staff draw it: one narrow target area for each straight part."""
    zones = []
    for start, end in pairwise(points):
        dx, dy = (end[0] - start[0]) / KM_LONGITUDE, (end[1] - start[1]) / KM_LATITUDE
        length = math.hypot(dx, dy)
        ox = -dy / length * width_km / 2 * KM_LONGITUDE
        oy = dx / length * width_km / 2 * KM_LATITUDE
        corners = [(start, 1), (end, 1), (end, -1), (start, -1)]
        zones.append(("target", outline([(x + s * ox, y + s * oy) for (x, y), s in corners])))
    return zones


def set_zones(maker, campaign, admin, *zones: tuple[str, str]) -> None:
    """Make these the campaign's only zones."""

    async def run() -> None:
        async with maker() as session:
            await session.execute(
                delete(CampaignZone).where(CampaignZone.campaign_id == campaign.id)
            )
            for zone_type, wkt in zones:
                session.add(
                    CampaignZone(
                        campaign_id=campaign.id,
                        created_by_user_id=admin.id,
                        name=f"{zone_type} area",
                        zone_type=zone_type,
                        geom=func.ST_GeomFromText(wkt, 4326),
                        zone_metadata={},
                    )
                )
            await session.commit()

    asyncio.run(run())


def add_car(maker, name: str, areas: tuple[str, ...]):
    user = create_test_user(
        maker, email=f"{name}@example.com", password=PASSWORD, role=UserRole.DRIVER
    )
    profile = create_test_driver_profile(
        maker,
        user_id=user.id,
        onboarding_status=DriverOnboardingStatus.ACTIVE,
        usual_areas=areas,
    )
    vehicle = create_test_vehicle(
        maker,
        driver_profile_id=profile.id,
        plate_number=name.upper(),
        vehicle_status=VehicleStatus.ACTIVE,
    )
    return profile, vehicle


def find_cars(client, campaign, **params) -> dict:
    response = client.get(
        RECOMMENDATIONS,
        headers=admin_headers(client),
        params={"campaign_id": str(campaign.id), **params},
    )
    assert response.status_code == 200, response.text
    return response.json()


def context_of(item: dict) -> dict:
    return {key: item[key] for key in ("vehicle_type", "matching_version", "fingerprint")}


@pytest.mark.parametrize(
    ("zones", "expected"),
    [
        pytest.param(
            [("target", WUSE_II)],
            ["central_area", "katampe", "mabushi", "maitama", "utako", "wuse", "wuse_ii"],
            id="one-district",
        ),
        pytest.param(
            road(AHMADU_BELLO_WAY, 0.2),
            ["central_area", "kado", "katampe", "mabushi", "maitama", "utako", "wuse", "wuse_ii"],
            id="road",
        ),
        # Utako starts where Jabi ends: a campaign in Jabi is near it, unless the side
        # of Jabi towards Utako is left out.
        pytest.param(
            [("target", JABI)],
            ["dakibiyu", "jabi", "kado", "life_camp", "mabushi", "utako", "wuye"],
            id="just-across-a-border",
        ),
        pytest.param(
            [("target", JABI), ("exclusion", box(7.4352, 9.0635, 2.2, 4))],
            ["dakibiyu", "jabi", "kado", "life_camp", "wuye"],
            id="near-side-excluded",
        ),
        # Leaving out the middle of Kubwa leaves nothing within 2 km of its centre.
        pytest.param(
            [("target", around(District.KUBWA, 6))], ["dutse_alhaji", "kubwa"], id="kubwa"
        ),
        pytest.param(
            [("target", around(District.KUBWA, 6)), ("exclusion", around(District.KUBWA, 5))],
            ["dutse_alhaji"],
            id="kubwa-middle-excluded",
        ),
        pytest.param(
            [("target", around(District.KUBWA, 2)), ("exclusion", around(District.KUBWA, 3))],
            [],
            id="everything-excluded",
        ),
        pytest.param([("exclusion", around(District.KUBWA, 2))], [], id="no-target"),
        pytest.param([], [], id="no-zones"),
    ],
)
def test_districts_near_a_campaign(db_sessionmaker, zones, expected) -> None:
    admin, campaign, *_ = create_assignment_ready_graph(db_sessionmaker)
    set_zones(db_sessionmaker, campaign, admin, *zones)

    async def near():
        async with db_sessionmaker() as session:
            return await campaign_near_districts(session, campaign.id)

    assert asyncio.run(near()) == expected


def test_nearby_drivers_come_first_across_pages(db_client, db_sessionmaker) -> None:
    admin, campaign, _, first, _ = create_assignment_ready_graph(db_sessionmaker)
    set_zones(db_sessionmaker, campaign, admin, ("target", around(District.WUSE_II, 2)))
    update_driver_areas(db_sessionmaker, first.id, ["kubwa"])
    far, _ = add_car(db_sessionmaker, "far", ("kuje", "lugbe"))
    near, _ = add_car(db_sessionmaker, "near", ("wuse_ii",))
    # Near, but already with another job: today's order would put this car last.
    busy, busy_car = add_car(db_sessionmaker, "busy", ("jabi", "maitama", "wuse"))
    add_car(db_sessionmaker, "nowhere", ())
    _, other_campaign, *_ = create_assignment_ready_graph(
        db_sessionmaker,
        admin_email="admin2@example.com",
        advertiser_email="advertiser2@example.com",
        driver_email="driver2@example.com",
        plate_number="OTHER-1",
        driver_status=DriverOnboardingStatus.SUSPENDED,
    )
    create_test_campaign_assignment(
        db_sessionmaker,
        campaign_id=other_campaign.id,
        driver_profile_id=busy.id,
        vehicle_id=busy_car.id,
        assigned_by_user_id=admin.id,
        assignment_status=CampaignAssignmentStatus.OFFERED,
    )

    pages = [find_cars(db_client, campaign, limit=1, offset=offset) for offset in range(4)]
    items = [page["items"][0] for page in pages]

    assert {page["total"] for page in pages} == {4}
    assert [item["rank"] for item in items] == [1, 2, 3, 4]
    assert [item["driver_profile_id"] for item in items[:2]] == [str(near.id), str(busy.id)]
    assert {item["driver_profile_id"] for item in items[2:]} == {str(first.id), str(far.id)}
    assert [item["near_areas"] for item in items] == [["wuse_ii"], ["maitama", "wuse"], [], []]
    assert items[1]["usual_areas"] == ["jabi", "maitama", "wuse"]
    assert find_cars(db_client, campaign, limit=4)["items"] == items

    # Choosing an area narrows the list and leaves the order alone.
    narrowed = find_cars(db_client, campaign, area="maitama")
    assert [item["driver_profile_id"] for item in narrowed["items"]] == [str(busy.id)]
    assert find_cars(db_client, campaign, area="asokoro")["total"] == 0
    refused = db_client.get(
        RECOMMENDATIONS,
        headers=admin_headers(db_client),
        params={"campaign_id": str(campaign.id), "area": "Lagos"},
    )
    assert refused.status_code == 422


@pytest.mark.parametrize("change", ["nothing", "zone", "far_zone", "areas"])
def test_a_choice_made_from_an_old_list_is_refused(db_client, db_sessionmaker, change) -> None:
    admin, campaign, _, profile, vehicle = create_assignment_ready_graph(db_sessionmaker)
    zone = ("target", around(District.WUSE_II, 2))
    set_zones(db_sessionmaker, campaign, admin, zone)
    listed = find_cars(db_client, campaign)["items"][0]
    assert listed["near_areas"] == ["wuse_ii"]

    if change == "zone":
        set_zones(db_sessionmaker, campaign, admin, ("target", around(District.KUBWA, 2)))
    elif change == "far_zone":  # the driver is still near, but the campaign's districts changed
        set_zones(db_sessionmaker, campaign, admin, zone, ("target", around(District.KUBWA, 2)))
    elif change == "areas":
        update_driver_areas(db_sessionmaker, profile.id, ["jabi", "wuse_ii"])
    response = db_client.post(
        "/api/v1/admin/campaign-assignments",
        headers=admin_headers(db_client),
        json=assignment_payload(
            campaign, profile, vehicle, recommendation_context=context_of(listed)
        ),
    )

    if change == "nothing":
        assert response.status_code == 201, response.text
    else:
        assert response.status_code == 409
        assert response.json()["error"]["code"] == "STALE_RECOMMENDATION"


def read_assignment(maker, identity) -> CampaignAssignment:
    async def read():
        async with maker() as session:
            return await session.get(CampaignAssignment, identity)

    return asyncio.run(read())


def replace_frozen_area(maker, identity, service_area: dict, **changes) -> None:
    async def run() -> None:
        async with maker() as session:
            await lift_guards(session, CampaignAssignment)
            assignment = await session.get(CampaignAssignment, identity)
            terms = copy.deepcopy(assignment.offer_terms)
            terms["service_area"] = service_area
            assignment.offer_terms = terms
            assignment.offer_terms_sha256 = canonical_offer_terms_sha256(terms)
            for name, value in changes.items():
                setattr(assignment, name, value)
            await session.commit()

    asyncio.run(run())


def test_an_offer_keeps_its_areas_and_is_accepted_after_the_driver_edits_them(
    db_client, db_sessionmaker, settings
) -> None:
    admin, campaign, _, profile, vehicle = create_assignment_ready_graph(
        db_sessionmaker, campaign_status="active"
    )
    update_driver_areas(db_sessionmaker, profile.id, ["garki_ii", "wuse_ii"])
    identity = create_postgres_offer(db_sessionmaker, settings, admin, campaign, profile, vehicle)
    frozen = read_assignment(db_sessionmaker, identity).offer_terms["service_area"]
    assert frozen == {
        "areas": [{"id": "garki_ii", "name": "Garki II"}, {"id": "wuse_ii", "name": "Wuse II"}],
        "country_code": "NG",
    }
    headers = driver_headers(db_client)
    edited = db_client.patch(
        "/api/v1/driver/profile", headers=headers, json={"usual_areas": ["kubwa"]}
    )
    assert edited.status_code == 200, edited.text

    accepted = db_client.post(
        f"/api/v1/driver/campaign-assignments/{identity}/accept", headers=headers, json={}
    )

    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["status"] == "accepted"
    assert read_assignment(db_sessionmaker, identity).offer_terms["service_area"] == frozen


@pytest.mark.parametrize(
    "service_area",
    [
        {"city": "abuja", "country_code": "NG"},
        {"areas": [], "country_code": "NG"},
        {"areas": [{"id": "wuse_ii"}], "country_code": "NG"},
    ],
    ids=["city-only", "no-areas", "no-name"],
)
def test_a_job_whose_terms_hold_no_areas_is_neither_accepted_nor_started(
    db_client, db_sessionmaker, settings, monkeypatch, service_area
) -> None:
    admin, campaign, _, profile, vehicle = create_assignment_ready_graph(
        db_sessionmaker, campaign_status="active"
    )
    identity = create_postgres_offer(db_sessionmaker, settings, admin, campaign, profile, vehicle)
    whole = read_assignment(db_sessionmaker, identity).offer_terms["service_area"]

    replace_frozen_area(db_sessionmaker, identity, service_area)
    accepted = db_client.post(
        f"/api/v1/driver/campaign-assignments/{identity}/accept",
        headers=driver_headers(db_client),
        json={},
    )
    assert accepted.status_code == 409
    assert accepted.json()["error"]["code"] == "FROZEN_OFFER_TERMS_REQUIRED"

    # Past the campaign's review, starting the job stops at the same terms.
    async def reviewed(*_args, **_kwargs):
        return None

    monkeypatch.setattr(assignments_service, "ensure_campaign_review_approved", reviewed)

    def start():
        return db_client.post(
            f"/api/v1/admin/campaign-assignments/{identity}/activate",
            headers=admin_headers(db_client),
            json={},
        ).json()["error"]

    now = datetime.now(UTC)
    replace_frozen_area(db_sessionmaker, identity, service_area, status="accepted", accepted_at=now)
    assert start()["code"] == "FROZEN_OFFER_TERMS_REQUIRED"
    replace_frozen_area(db_sessionmaker, identity, whole)
    assert start()["code"] != "FROZEN_OFFER_TERMS_REQUIRED"


def test_a_running_job_from_before_areas_still_shows_its_artwork(
    db_client, db_sessionmaker, settings
) -> None:
    _, _, driver, identity, file, storage = artwork_graph(db_client, db_sessionmaker, settings)
    replace_frozen_area(
        db_sessionmaker,
        identity,
        {"city": "abuja", "country_code": "NG"},
        status="active",
        accepted_at=datetime.now(UTC) - timedelta(days=1),
    )

    response = db_client.post(
        endpoint(identity), headers=auth_headers(db_client, driver.email, PASSWORD)
    )

    assert response.status_code == 200, response.text
    assert storage.presigned_gets[0]["object_key"] == file.storage_key


def test_every_way_of_saving_areas_checks_them(db_client, db_sessionmaker, settings) -> None:
    db_client.app.dependency_overrides[get_settings] = lambda: settings
    limiter = InMemoryRegistrationRateLimiter()
    db_client.app.dependency_overrides[get_registration_rate_limiter] = lambda: limiter
    _, _, _, profile, _ = create_assignment_ready_graph(db_sessionmaker)
    person = {"email": "new@example.com", "full_name": "New Driver", "country_code": "NG"}
    admin, driver = admin_headers(db_client), driver_headers(db_client)
    writes = {
        "apply": lambda areas: db_client.post(
            "/api/v1/auth/register-driver", json={**person, **areas}
        ),
        "staff add": lambda areas: db_client.post(
            "/api/v1/admin/drivers", headers=admin, json={**person, **areas}
        ),
        "driver": lambda areas: db_client.patch(
            "/api/v1/driver/profile", headers=driver, json=areas
        ),
        "staff edit": lambda areas: db_client.patch(
            f"/api/v1/admin/drivers/{profile.id}", headers=admin, json=areas
        ),
    }
    for name, write in writes.items():
        for wrong in (None, [], ["lagos"], ["Wuse II"], "wuse_ii"):
            response = write({"usual_areas": wrong})
            assert response.status_code == 422, (name, wrong, response.text)
        assert write({"service_city": "Abuja"}).status_code == 422, name
    assert writes["apply"]({}).status_code == 422
    assert writes["staff add"]({}).status_code == 422

    mixed = {"usual_areas": ["wuse_ii", "garki", "wuse_ii"]}
    for name in ("driver", "staff edit"):
        response = writes[name](mixed)
        assert response.status_code == 200, (name, response.text)
        assert response.json()["usual_areas"] == ["garki", "wuse_ii"]
    # Saving something else leaves the areas alone.
    kept = db_client.patch(
        "/api/v1/driver/profile", headers=driver, json={"license_number": "ABJ-1"}
    )
    assert kept.json()["usual_areas"] == ["garki", "wuse_ii"]
    applied = writes["apply"](mixed)
    assert applied.status_code in {200, 201, 202}, applied.text

    async def stored() -> list[str]:
        async with db_sessionmaker() as session:
            return await session.scalar(
                select(DriverProfile.usual_areas).where(DriverProfile.id != profile.id)
            )

    assert asyncio.run(stored()) == ["garki", "wuse_ii"]


def test_the_district_list_is_sound() -> None:
    names = [district.label for district in District]
    assert len(set(names)) == len(names) == len(District)
    assert names == sorted(names)
    for district in District:
        # Inside the Federal Capital Territory.
        assert 6.7 < district.longitude < 7.65 and 8.4 < district.latitude < 9.35, district
