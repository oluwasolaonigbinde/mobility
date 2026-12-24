"""Which districts a campaign is near: the one matching rule (D229).

An approximate signal for staff choosing cars, never a condition for work or pay."""

from uuid import UUID

from sqlalchemy import Float, String, column, func, select, values
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.districts import District
from app.models.campaign_zone import CampaignZone, CampaignZoneType

NEAR_DISTANCE_M = 2_000


async def campaign_near_districts(session: AsyncSession, campaign_id: UUID) -> list[District]:
    """The districts whose centre is within 2 km of the area the campaign can use, its
    target zones less its excluded ones, in one fixed order."""

    def zones(zone_type: CampaignZoneType):
        return func.ST_Union(CampaignZone.geom).filter(CampaignZone.zone_type == zone_type.value)

    usable = (
        select(
            func.ST_Difference(
                zones(CampaignZoneType.TARGET),
                func.coalesce(
                    zones(CampaignZoneType.EXCLUSION),
                    func.ST_GeomFromText("MULTIPOLYGON EMPTY", 4326),
                ),
            ).label("geom")
        )
        .where(CampaignZone.campaign_id == campaign_id)
        .cte("usable")
        .prefix_with("MATERIALIZED")
    )
    centres = values(
        column("id", String),
        column("longitude", Float),
        column("latitude", Float),
        name="centres",
    ).data([(item.value, item.longitude, item.latitude) for item in District])
    centre = func.ST_SetSRID(func.ST_MakePoint(centres.c.longitude, centres.c.latitude), 4326)
    found = await session.scalars(
        select(centres.c.id).where(
            func.ST_DWithin(
                func.geography(select(usable.c.geom).scalar_subquery()),
                func.geography(centre),
                NEAR_DISTANCE_M,
            )
        )
    )
    return sorted(District(value) for value in found)
