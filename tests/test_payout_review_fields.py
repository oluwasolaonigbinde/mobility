"""REQ-346 round 3, after the consolidated change review: the To pay row says
when its payment goes to a new bank account whatever its reason shows, and the
close-out read gives "not yet paid" itself."""

import asyncio
from decimal import Decimal
from uuid import uuid4

from test_mny03a_earnings_release import build_graph
from test_payout_batches import _seed_authority
from test_payout_recoveries import seed_debt

from app.adapters.disbursement import FakeDisbursementAdapter
from app.schemas.disbursements import CampaignMoneyPositionRead
from app.services.automatic_payouts import load_control
from app.services.disbursements import pay_driver_entries
from app.services.payout_operations import campaign_money_position, payable_driver_rows


def test_a_paused_to_pay_row_still_says_it_goes_to_a_new_bank_account(db_sessionmaker):
    """While automatic payouts are paused every row's reason is
    `automatic_paused`; `new_bank_account` still tells a driver whose checked
    account was never paid from one whose account was."""
    first = build_graph(db_sessionmaker, f"new-account-{uuid4().hex[:8]}")
    known = build_graph(db_sessionmaker, f"known-account-{uuid4().hex[:8]}")

    async def seed():
        async with db_sessionmaker() as session:
            control = await load_control(session)
            if control is not None:
                control.paused = True
            await _seed_authority(session, first, amount="100.00")
            # A payment the bank confirmed to this driver's current account.
            await seed_debt(session, known, payable="100.00", deduction="0.00")
            await session.commit()

    asyncio.run(seed())

    async def rows():
        async with db_sessionmaker() as session:
            return {
                row["driver_profile_id"]: row
                for row in await payable_driver_rows(session, manual=True)
            }

    listed = asyncio.run(rows())
    new, paid_before = listed[first.profile.id], listed[known.profile.id]
    assert (new["reason"], paid_before["reason"]) == ("automatic_paused", "automatic_paused")
    assert (new["new_bank_account"], paid_before["new_bank_account"]) == (True, False)


def _position(db_sessionmaker, campaign_id):
    async def read():
        async with db_sessionmaker() as session:
            return CampaignMoneyPositionRead.model_validate(
                await campaign_money_position(session, campaign_id=campaign_id)
            ).model_dump(mode="json")

    return asyncio.run(read())


def test_close_out_not_yet_paid_is_zero_once_offset_and_never_negative(db_sessionmaker):
    """Fully offset pay shows 0.00; a trip paid more than it earned (a late
    duplicate success) counts 0.00, never a negative amount."""
    offset = build_graph(db_sessionmaker, f"unpaid-offset-{uuid4().hex[:8]}")

    async def seed_offset():
        async with db_sessionmaker() as session:
            funding, _ = await seed_debt(session, offset, payable="100.00", deduction="100.00")
            await session.commit()
            return funding.id

    funding_id = asyncio.run(seed_offset())
    before = _position(db_sessionmaker, offset.campaign.id)
    assert before["unpaid_amount"] == "100.00"
    assert [row["unpaid_amount"] for row in before["items"]] == ["100.00"]

    async def pay():
        async with db_sessionmaker() as session:
            result = await pay_driver_entries(
                session,
                request_id=uuid4(),
                ledger_entry_ids=(funding_id,),
                expected_total=Decimal("0.00"),
                currency="NGN",
                actor_user_id=offset.admin.id,
                adapter=FakeDisbursementAdapter(),
            )
            await session.commit()
            return result

    assert asyncio.run(pay())["queued"] is False  # the debt took the whole pay
    after = _position(db_sessionmaker, offset.campaign.id)
    assert after["unpaid_amount"] == "0.00"
    assert [row["unpaid_amount"] for row in after["items"]] == ["0.00"]

    duplicate = build_graph(db_sessionmaker, f"unpaid-duplicate-{uuid4().hex[:8]}")

    async def seed_duplicate():
        async with db_sessionmaker() as session:
            # The earlier trip earned 10,000.00 and the bank confirmed 10,050.00.
            await seed_debt(session, duplicate, payable="100.00", cash="10050.00", deduction="0.00")
            await session.commit()

    asyncio.run(seed_duplicate())
    position = _position(db_sessionmaker, duplicate.campaign.id)
    # Only the unpaid trip counts; the overpaid one is 0.00, not -50.00.
    assert position["unpaid_amount"] == "100.00"
    assert [row["unpaid_amount"] for row in position["items"]] == ["100.00"]
