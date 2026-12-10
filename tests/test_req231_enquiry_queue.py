import asyncio

from conftest import auth_headers, create_test_user

from app.models.campaign_enquiry import CampaignEnquiry


def test_enquiry_badge_matches_new_list_and_disappears_after_conversion(db_client, db_sessionmaker):
    admin = create_test_user(db_sessionmaker, email="queue-admin@example.invalid")

    async def seed():
        async with db_sessionmaker() as session:
            enquiry = CampaignEnquiry(
                company="Queue company",
                contact_name="Enquiry contact",
                email="contact@example.invalid",
                phone="",
                brief="Advertise in Abuja",
            )
            session.add(enquiry)
            await session.commit()
            return enquiry.id

    enquiry_id = asyncio.run(seed())
    headers = auth_headers(db_client, admin.email)
    listed = db_client.get("/api/v1/admin/campaign-enquiries?status=new", headers=headers)
    badges = db_client.get("/api/v1/admin/badge-summary", headers=headers)
    assert listed.status_code == badges.status_code == 200
    assert listed.json()["total"] == badges.json()["source_counts"]["enquiries"] == 1
    assert badges.json()["total"] == 1
    converted = db_client.post(
        f"/api/v1/admin/campaign-enquiries/{enquiry_id}/create-advertiser", headers=headers, json={}
    )
    assert converted.status_code == 200, converted.text
    # W7: email is connected in these settings, so the invite was sent.
    assert converted.json()["login_invite_sent"] is True
    assert (
        db_client.get("/api/v1/admin/campaign-enquiries?status=new", headers=headers).json()[
            "total"
        ]
        == 0
    )
    badges = db_client.get("/api/v1/admin/badge-summary", headers=headers).json()
    assert badges["source_counts"]["enquiries"] == 0
    # The new company's login moves to Customer Service's invites only while
    # its link could not be sent (REQ-346 round 3 ruling 13).
    assert badges["total"] == badges["source_counts"]["invites"] == 0


def test_enquiry_list_orders_oldest_first_on_request(db_client, db_sessionmaker):
    from datetime import UTC, datetime, timedelta

    admin = create_test_user(db_sessionmaker, email="order-admin@example.invalid")
    now = datetime.now(UTC)

    async def seed():
        async with db_sessionmaker() as session:
            rows = [
                CampaignEnquiry(
                    company=f"Company {age}",
                    contact_name="Contact",
                    email=f"c{age}@example.invalid",
                    phone="",
                    brief="Brief",
                    created_at=now - timedelta(days=age),
                )
                for age in (1, 3, 2)
            ]
            session.add_all(rows)
            await session.commit()

    asyncio.run(seed())
    headers = auth_headers(db_client, admin.email)
    newest = db_client.get("/api/v1/admin/campaign-enquiries", headers=headers).json()
    oldest = db_client.get(
        "/api/v1/admin/campaign-enquiries", headers=headers, params={"oldest_first": "true"}
    ).json()
    assert [row["company"] for row in newest["items"]] == ["Company 1", "Company 2", "Company 3"]
    assert [row["company"] for row in oldest["items"]] == ["Company 3", "Company 2", "Company 1"]
    assert newest["total"] == oldest["total"] == 3


def test_closed_and_added_lists_order_by_when_each_finished(db_client, db_sessionmaker):
    """The Inbox's Closed list asks for added and closed enquiries newest first
    and merges them by when each was added or closed; the new list is unchanged."""
    from datetime import UTC, datetime, timedelta

    from sqlalchemy import update

    admin = create_test_user(db_sessionmaker, email="finished-admin@example.invalid")
    base = datetime(2026, 9, 1, tzinfo=UTC)

    async def seed():
        async with db_sessionmaker() as session:
            rows = [
                CampaignEnquiry(
                    company=f"Company {index}",
                    contact_name="Contact",
                    email=f"f{index}@example.invalid",
                    phone="",
                    brief="Brief",
                )
                for index in range(7)
            ]
            session.add_all(rows)
            await session.commit()
            return [row.id for row in rows]

    ids = asyncio.run(seed())
    headers = auth_headers(db_client, admin.email)
    for enquiry_id in ids[:3]:
        closed = db_client.post(
            f"/api/v1/admin/campaign-enquiries/{enquiry_id}/close",
            headers=headers,
            json={"reason": "Not a fit"},
        )
        assert closed.status_code == 200, closed.text
    for enquiry_id in ids[3:5]:
        added = db_client.post(
            f"/api/v1/admin/campaign-enquiries/{enquiry_id}/create-advertiser",
            headers=headers,
            json={},
        )
        assert added.status_code == 200, added.text
    # Created in the reverse order of finishing; two closed at the same instant.
    closed_days = {0: (1, 9), 1: (3, 2), 2: (3, 1)}
    added_days = {3: (2, 8), 4: (4, 7)}
    new_days = {5: 6, 6: 5}

    async def shape():
        async with db_sessionmaker() as session:
            for index, (closed_day, created_day) in closed_days.items():
                await session.execute(
                    update(CampaignEnquiry)
                    .where(CampaignEnquiry.id == ids[index])
                    .values(
                        closed_at=base + timedelta(days=closed_day),
                        created_at=base + timedelta(days=created_day),
                    )
                )
            for index, (added_day, created_day) in added_days.items():
                await session.execute(
                    update(CampaignEnquiry)
                    .where(CampaignEnquiry.id == ids[index])
                    .values(
                        converted_at=base + timedelta(days=added_day),
                        created_at=base + timedelta(days=created_day),
                    )
                )
            for index, created_day in new_days.items():
                await session.execute(
                    update(CampaignEnquiry)
                    .where(CampaignEnquiry.id == ids[index])
                    .values(created_at=base + timedelta(days=created_day))
                )
            await session.commit()

    asyncio.run(shape())

    def listed(status, oldest_first):
        body = db_client.get(
            "/api/v1/admin/campaign-enquiries",
            headers=headers,
            params={"status": status, "oldest_first": oldest_first},
        ).json()
        return [row["id"] for row in body["items"]]

    tied = sorted([str(ids[1]), str(ids[2])], reverse=True)
    assert listed("closed", "false") == [*tied, str(ids[0])]
    assert listed("closed", "true") == [str(ids[0]), *tied]
    assert listed("added", "false") == [str(ids[4]), str(ids[3])]
    assert listed("added", "true") == [str(ids[3]), str(ids[4])]
    assert listed("new", "true") == [str(ids[6]), str(ids[5])]
    assert listed("new", "false") == [str(ids[5]), str(ids[6])]
