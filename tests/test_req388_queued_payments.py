"""REQ-388: a payment for which no send was ever attempted goes back to To pay
when its trip is flagged (P-c, D204) or its driver's bank account was replaced
(P-b, D205); the other payments of its Pay are still sent. A payment ever
attempted keeps its frozen account and reference and resolves the existing way."""

import asyncio
from decimal import Decimal
from uuid import uuid4

import pytest
from payout_fixtures import (
    add_bank_account,
    add_flag,
    deduct,
    expire_claims,
    fetch,
    in_session,
    intent_of,
    lines,
    pay_ready,
    provider_says,
    queued_payments,
    send_due,
    sent_payment,
)
from sqlalchemy import select
from test_mny03a_earnings_release import build_graph

from app.adapters.crypto import EnvelopeCryptoProvider
from app.adapters.disbursement import (
    FakeDisbursementAdapter,
    ProviderLookup,
    ProviderLookupStatus,
)
from app.core.config import get_settings
from app.core.errors import AppError
from app.jobs.disbursements import sweep_disbursement_intents
from app.models.audit import AuditEvent
from app.models.disbursement import PayoutBatchLine
from app.models.payee import Payee
from app.services import disbursements
from app.services.disbursements import (
    claim_payout_submission_intent,
    process_payout_submission_intent,
)
from app.services.payees import VerifiedBankAccountDetails, add_applicant_bank_account_version
from app.services.payout_operations import payout_line_rows

NEW_ACCOUNT = "9876543210"


@pytest.fixture
def db(postgis_db_sessionmaker):
    return postgis_db_sessionmaker


class LostAnswers(FakeDisbursementAdapter):
    """The provider takes the transfer but its answer is lost for the named lines."""

    lose_answer_for: frozenset = frozenset()

    async def submit_batch(self, *, batch_id, instructions):
        receipt = await super().submit_batch(batch_id=batch_id, instructions=instructions)
        if {item.line_id for item in instructions} & self.lose_answer_for:
            raise TimeoutError("provider accepted the transfer but the response was lost")
        return receipt


def new_graph(db, tag):
    return build_graph(db, f"req388-{tag}-{uuid4().hex[:8]}")


def process(db, intent_id, adapter) -> str:
    return asyncio.run(process_payout_submission_intent(db, intent_id=intent_id, adapter=adapter))


def sweep(db, adapter) -> tuple[int, int, int]:
    ctx = {"sessionmaker": db, "disbursement_adapter": adapter}
    return tuple(asyncio.run(sweep_disbursement_intents(ctx)).values())


def state(db, line_id) -> tuple[str, str, str | None]:
    [line] = [line for line in lines(db) if line.id == line_id]
    return intent_of(db, line_id).state, line.status, line.void_reason


def cancelled(db) -> list[AuditEvent]:
    return fetch(db, AuditEvent, AuditEvent.action == "worker.payout_submission.cancelled")


def sent_lines(adapter) -> list[str]:
    return [item.line_id for _, items in adapter.calls for item in items]


def test_a_flagged_never_attempted_payment_goes_back_and_the_rest_is_sent(db) -> None:
    graphs = [new_graph(db, "flag") for _ in range(2)]
    held, clean = queued_payments(db, *graphs).line_ids
    add_flag(db, graphs[0], flag_status="open")
    adapter = FakeDisbursementAdapter()
    assert sweep(db, adapter) == (2, 2, 0)
    assert sweep(db, adapter) == (0, 0, 0)
    assert sent_lines(adapter) == [str(clean)]
    assert state(db, held) == ("cancelled", "void", "trip_changed")
    assert state(db, clean) == ("resolved", "submitted", None)
    [audit] = cancelled(db)
    assert audit.event_metadata == {
        "reason": "trip_changed",
        "error_code": "PAYOUT_ENTRY_HELD",
        "line_ids": [str(held)],
    }
    assert fetch(db, AuditEvent, AuditEvent.action == "worker.payout_submission.failed") == []


@pytest.mark.parametrize("change", ["flag", "deduction"])
def test_an_attempted_payment_that_goes_bad_is_kept_and_holds_back_nobody(db, change) -> None:
    graphs = [new_graph(db, "attempted") for _ in range(2)]
    payment = queued_payments(db, *graphs)
    tried, clean = payment.line_ids
    adapter = LostAnswers()
    adapter.lose_answer_for = frozenset({str(tried)})
    assert process(db, payment.intent_ids[0], adapter) == "query_only"
    adapter.set_lookup_result(
        idempotency_key=intent_of(db, tried).idempotency_key,
        result=ProviderLookup(status=ProviderLookupStatus.NOT_FOUND),
    )
    if change == "flag":
        add_flag(db, graphs[0], flag_status="open")
    else:
        deduct(db, graphs[0], "20.00")
    # The first pass looks one up (nothing found) and sends the other.
    assert sweep(db, adapter) == (2, 2, 0)
    assert state(db, tried) == ("pending", "reserved", None)
    # Then it is refused on its own every time; nothing is cancelled.
    assert sweep(db, adapter) == sweep(db, adapter) == (1, 0, 1)
    refusals = fetch(db, AuditEvent, AuditEvent.action == "worker.payout_submission.failed")
    assert {row.event_metadata["error_code"] for row in refusals} == {
        "PAYOUT_ENTRY_HELD" if change == "flag" else "PAYOUT_TRIP_AMOUNT_CHANGED"
    }
    assert state(db, tried) == ("pending", "reserved", None)
    assert state(db, clean) == ("resolved", "submitted", None)
    assert sent_lines(adapter) == [str(tried), str(clean)]
    assert cancelled(db) == []


def test_a_second_payment_dropped_before_sending_leaves_the_failed_one_waiting(db) -> None:
    graph = new_graph(db, "again")
    adapter = FakeDisbursementAdapter()
    _, failed, _ = in_session(db, lambda s: sent_payment(s, graph, adapter))
    provider_says(db, adapter, failed.id, "failed")

    def waiting():
        rows = in_session(db, lambda s: payout_line_rows(s, state="failed"))["items"]
        return [row["id"] for row in rows]

    assert waiting() == [failed.id]
    in_session(db, lambda s: pay_ready(s, graph))
    assert waiting() == []
    in_session(db, lambda s: add_bank_account(s, graph, account_number=NEW_ACCOUNT))
    assert send_due(db, get_settings(), adapter) == ["skipped"]
    assert waiting() == [failed.id]
    assert len(adapter.calls) == 1


# --- P-b: the driver's bank account was replaced (D205) -------------------------------


async def submit_unchecked_account(session, graph) -> None:
    payee = await session.scalar(select(Payee).where(Payee.subject_id == graph.profile.id))
    await add_applicant_bank_account_version(
        session,
        payee_id=payee.id,
        details=VerifiedBankAccountDetails(
            account_name="Ada Replacement", account_number=NEW_ACCOUNT, bank_code="058"
        ),
        verification_reference=f"req388-{uuid4().hex}",
        actor_user_id=graph.driver.id,
        crypto=EnvelopeCryptoProvider(keys={1: b"e" * 32}, active_key_version=1),
    )


@pytest.mark.parametrize("checked", [True, False])
def test_a_queued_payment_whose_account_was_replaced_goes_back_and_pays_the_new_one(
    db, checked
) -> None:
    graph = new_graph(db, "account")
    payment = queued_payments(db, graph)
    [old] = fetch(db, PayoutBatchLine)
    if checked:
        in_session(db, lambda s: add_bank_account(s, graph, account_number=NEW_ACCOUNT))
    else:
        in_session(db, lambda s: submit_unchecked_account(s, graph))
    adapter = FakeDisbursementAdapter()
    assert process(db, payment.intent_ids[0], adapter) == "skipped"
    assert state(db, old.id) == ("cancelled", "void", "account_replaced")
    assert [row.event_metadata["reason"] for row in cancelled(db)] == ["account_replaced"]

    def pay_again():
        return in_session(db, lambda s: pay_ready(s, graph, expected=Decimal("100.00")))

    if not checked:  # Nobody is paid while the newest account waits for its check.
        with pytest.raises(AppError) as refused:
            pay_again()
        assert refused.value.code == "PAYOUT_AMOUNT_CHANGED"
        assert adapter.calls == []
        return
    pay_again()
    assert send_due(db, get_settings(), adapter) == ["resolved"]
    [(_, [instruction])] = adapter.calls
    [new] = fetch(db, PayoutBatchLine, PayoutBatchLine.id != old.id)
    assert new.bank_account_version_id != old.bank_account_version_id
    assert instruction.instruction["bank_account_version_id"] == str(new.bank_account_version_id)


def test_an_attempted_payment_keeps_its_frozen_account_after_a_replacement(db) -> None:
    """The send's answer was lost; the account is replaced; the lookup finds
    nothing: the payment is sent again under the same key to the frozen account."""
    graph = new_graph(db, "frozen")
    [intent_id] = queued_payments(db, graph).intent_ids
    [line] = fetch(db, PayoutBatchLine)
    adapter = LostAnswers()
    adapter.lose_answer_for = frozenset({str(line.id)})
    assert process(db, intent_id, adapter) == "query_only"
    in_session(db, lambda s: add_bank_account(s, graph, account_number=NEW_ACCOUNT))
    adapter.lose_answer_for = frozenset()
    adapter.set_lookup_result(
        idempotency_key=line.idempotency_key,
        result=ProviderLookup(status=ProviderLookupStatus.NOT_FOUND),
    )
    assert [process(db, intent_id, adapter) for _ in range(3)] == ["pending", "resolved", "skipped"]
    assert state(db, line.id) == ("resolved", "submitted", None)
    assert [
        (item.idempotency_key, item.instruction["bank_account_version_id"])
        for _, [item] in adapter.calls
    ] == [(line.idempotency_key, str(line.bank_account_version_id))] * 2
    assert cancelled(db) == []


@pytest.mark.parametrize("first", ["replacement", "claim"])
def test_the_committed_claim_is_the_cut_off_for_a_replacement(db, monkeypatch, first) -> None:
    """The account check runs under the payee lock: a replacement committed
    first sends the payment back; a claim committed first makes the
    replacement wait, and the payment goes out once to the frozen account."""
    graph = new_graph(db, "race")
    [intent_id] = queued_payments(db, graph).intent_ids
    [line] = fetch(db, PayoutBatchLine)
    adapter = FakeDisbursementAdapter()
    checked, release = asyncio.Event(), asyncio.Event()
    replaced = disbursements._bank_account_replaced

    async def held_check(session, **kwargs):
        result = await replaced(session, **kwargs)
        checked.set()
        await asyncio.wait_for(release.wait(), timeout=30)
        return result

    async def replace(session):
        await add_bank_account(session, graph, account_number=NEW_ACCOUNT)

    async def replace_and_commit():
        async with db() as session:
            await replace(session)
            await session.commit()

    async def still_waiting(task):
        with pytest.raises(TimeoutError):
            await asyncio.wait_for(asyncio.shield(task), timeout=0.5)

    async def exercise():
        claiming = claim_payout_submission_intent(db, intent_id=intent_id, adapter=adapter)
        if first == "replacement":
            async with db() as holder:
                await replace(holder)
                claim = asyncio.create_task(claiming)
                await still_waiting(claim)
                await holder.commit()
            return await asyncio.wait_for(claim, timeout=30)
        monkeypatch.setattr(disbursements, "_bank_account_replaced", held_check)
        claim = asyncio.create_task(claiming)
        await asyncio.wait_for(checked.wait(), timeout=30)
        replacement = asyncio.create_task(replace_and_commit())
        await still_waiting(replacement)
        release.set()
        await asyncio.wait_for(replacement, timeout=30)
        return await claim

    claim = asyncio.run(exercise())
    if first == "replacement":
        assert claim is None
        assert state(db, line.id) == ("cancelled", "void", "account_replaced")
        assert adapter.calls == []
        return
    # The worker that claimed it died; the lookup finds nothing, so it is sent under
    # the same reference to the frozen account.
    assert claim.action == "submit"
    expire_claims(db)
    assert [process(db, intent_id, adapter) for _ in range(2)] == ["pending", "resolved"]
    [(_, [instruction])] = adapter.calls
    assert instruction.instruction["bank_account_version_id"] == str(line.bank_account_version_id)
