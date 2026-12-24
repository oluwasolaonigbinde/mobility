import asyncio
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from decimal import Decimal
from types import SimpleNamespace
from uuid import UUID

import httpx
import pytest
from conftest import auth_headers, create_test_campaign, create_test_organization, create_test_user
from paystack_fixtures import SYNTHETIC_TEST_KEY, RecordingTransport, ok, transaction
from sqlalchemy import func, select
from test_invoices import _issuer
from test_receipt_allocations import _accepted_terms
from test_req314_money_fixes import _pay

from app.adapters.payments import CheckoutSession
from app.adapters.payments.paystack import (
    PaystackClient,
    PaystackNotFinalError,
    PaystackNotFoundError,
    PaystackOutcomeUnknownError,
    PaystackPaymentGatewayAdapter,
)
from app.api.v1.billing import get_payment_gateway_adapter
from app.api.v1.dependencies import get_payment_event_enqueuer
from app.core.errors import AppError
from app.jobs.payment_gateway import sweep_payment_gateway_events
from app.models.audit import AuditEvent
from app.models.billing import (
    Invoice,
    InvoiceStatus,
    IssuerVerificationStatus,
    PaymentCheckoutIntent,
    PaymentGatewayEvent,
    PaymentReceipt,
    ReceiptAllocation,
    ReceiptReversalKind,
)
from app.models.user import UserRole
from app.services.billing.checkout import (
    initialize_invoice_payment_checkout,
    prepare_invoice_payment_checkout,
)
from app.services.billing.gateway import ingest_verified_payment_event
from app.services.billing.invoices import (
    create_invoice_draft,
    invoice_payment_status,
    issue_invoice,
)
from app.services.billing.receipts import reverse_payment_receipt


@pytest.mark.parametrize("webhook_wins", [False, True])
def test_checkout_recovery_serializes_create_verify_and_intervening_webhook(
    db_sessionmaker, settings, monkeypatch, webhook_wins
):
    from app.api.v1 import billing as billing_api
    from app.services.billing import checkout as service
    from app.services.billing.gateway import ingest_verified_payment_event

    admin = create_test_user(db_sessionmaker, email="serial-checkout-admin@example.test")
    owner = create_test_user(
        db_sessionmaker, email="serial-checkout-owner@example.test", role=UserRole.ADVERTISER
    )
    organization, _ = create_test_organization(db_sessionmaker, owner_user_id=owner.id)
    campaign = create_test_campaign(
        db_sessionmaker, organization_id=organization.id, created_by_user_id=admin.id
    )

    async def scenario():
        async with db_sessionmaker() as session:
            terms = await _accepted_terms(
                session,
                campaign=campaign,
                admin=admin,
                owner=owner,
                reference="SERIAL-CHECKOUT",
                amount="100.00",
            )
            draft = await create_invoice_draft(
                session, commercial_terms_id=terms.id, actor_user_id=admin.id
            )
            issuer = await _issuer(
                session, admin, IssuerVerificationStatus.SYNTHETIC, "SERIAL-ISSUER", settings
            )
            invoice = await issue_invoice(
                session,
                invoice_id=draft.id,
                issuer_profile_id=issuer.id,
                actor_user_id=admin.id,
                settings=settings,
            )
            adapter = PaystackPaymentGatewayAdapter(PaystackClient(SYNTHETIC_TEST_KEY))
            saved = await prepare_invoice_payment_checkout(
                session, invoice_id=invoice.id, actor_user_id=owner.id, adapter=adapter
            )
            if not webhook_wins:
                saved.status = "initialization_unknown"  # process died before dispatch
            await session.commit()
            checkout_id, reference, terms_id = saved.id, saved.reference, terms.id

        dispatched, release = asyncio.Event(), asyncio.Event()
        calls = []
        verifies = []
        verified = adapter._transaction_event(
            transaction(
                reference=reference, terms_id=str(terms_id), organization_id=str(organization.id)
            )
        )

        async def create(request):
            calls.append(request)
            dispatched.set()
            await release.wait()
            return CheckoutSession(reference, f"https://checkout.paystack.com/{reference}")

        async def verify(ref):
            verifies.append(ref)
            if not webhook_wins and len(verifies) == 1:
                raise PaystackNotFoundError("synthetic ambiguous absence")
            return verified

        monkeypatch.setattr(adapter, "create_checkout", create)
        monkeypatch.setattr(adapter, "verify_transaction", verify)
        attempts = {name: asyncio.Event() for name in ("second", "verify")}
        real_lock = service.checkout_reference_lock

        @asynccontextmanager
        async def observed_lock(session, identity):
            name = asyncio.current_task().get_name()
            if name in attempts:
                attempts[name].set()
            async with real_lock(session, identity) as locked:
                yield locked

        monkeypatch.setattr(service, "checkout_reference_lock", observed_lock)
        monkeypatch.setattr(billing_api, "checkout_reference_lock", observed_lock)

        async def initialize():
            async with db_sessionmaker() as session:
                return await initialize_invoice_payment_checkout(
                    session,
                    checkout_id=checkout_id,
                    adapter=adapter,
                    return_url="http://localhost:3000/advertiser/billing/paystack/return",
                )

        class Enqueuer:
            async def enqueue_payment_event(self, _identity):
                pass

        async def explicit_verify():
            async with db_sessionmaker() as session:
                return await billing_api.advertiser_verify_payment_checkout(
                    reference, SimpleNamespace(id=owner.id), session, adapter, Enqueuer()
                )

        first = asyncio.create_task(initialize(), name="first")
        await asyncio.wait_for(dispatched.wait(), 5)
        second = asyncio.create_task(initialize(), name="second")
        verifier = asyncio.create_task(explicit_verify(), name="verify")
        await asyncio.wait_for(asyncio.gather(*(event.wait() for event in attempts.values())), 5)

        from sqlalchemy import text

        async def wait_for_blocked_owners():
            async with db_sessionmaker() as session:
                while (
                    await session.scalar(
                        text(
                            "SELECT count(*) FROM pg_locks "
                            "WHERE locktype = 'advisory' AND NOT granted AND database = "
                            "(SELECT oid FROM pg_database WHERE datname = current_database())"
                        )
                    )
                    < 2
                ):
                    await asyncio.sleep(0)

        await asyncio.wait_for(wait_for_blocked_owners(), 5)
        assert len(calls) == 1
        if webhook_wins:
            async with db_sessionmaker() as webhook_session:
                await ingest_verified_payment_event(
                    webhook_session, adapter=adapter, verified=verified
                )
                await webhook_session.commit()
        release.set()
        results = await asyncio.wait_for(asyncio.gather(first, second, verifier), 5)
        assert len(calls) == 1 and calls[0].idempotency_key == reference
        assert all(item[0].reference == reference for item in results[:2])
        assert results[2].status == "confirmed"
        async with db_sessionmaker() as session:
            assert await session.scalar(select(func.count(PaymentCheckoutIntent.id))) == 1
            assert await session.scalar(select(func.count(PaymentGatewayEvent.id))) == 1
            assert await session.scalar(select(func.count(PaymentReceipt.id))) == 0
            current = await session.get(PaymentCheckoutIntent, checkout_id)
            assert current.status == "confirmed"
            if webhook_wins:
                assert current.checkout_url is None
                assert verifies == []

    asyncio.run(scenario())


def test_unlock_failure_discards_owned_connection_without_losing_saved_checkout(
    db_sessionmaker, settings
):
    import hashlib

    from sqlalchemy import event
    from sqlalchemy.exc import OperationalError
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    admin = create_test_user(db_sessionmaker, email="unlock-admin@example.test")
    owner = create_test_user(
        db_sessionmaker, email="unlock-owner@example.test", role=UserRole.ADVERTISER
    )
    organization, _ = create_test_organization(db_sessionmaker, owner_user_id=owner.id)
    campaign = create_test_campaign(
        db_sessionmaker, organization_id=organization.id, created_by_user_id=admin.id
    )

    async def scenario():
        transport = RecordingTransport()
        adapter = PaystackPaymentGatewayAdapter(
            PaystackClient(SYNTHETIC_TEST_KEY, transport=transport)
        )
        async with db_sessionmaker() as session:
            terms = await _accepted_terms(
                session,
                campaign=campaign,
                admin=admin,
                owner=owner,
                reference="UNLOCK-CHECKOUT",
                amount="100.00",
            )
            draft = await create_invoice_draft(
                session, commercial_terms_id=terms.id, actor_user_id=admin.id
            )
            issuer = await _issuer(
                session, admin, IssuerVerificationStatus.SYNTHETIC, "UNLOCK-ISSUER", settings
            )
            invoice = await issue_invoice(
                session,
                invoice_id=draft.id,
                issuer_profile_id=issuer.id,
                actor_user_id=admin.id,
                settings=settings,
            )
            saved = await prepare_invoice_payment_checkout(
                session, invoice_id=invoice.id, actor_user_id=owner.id, adapter=adapter
            )
            await session.commit()
            checkout_id, reference = saved.id, saved.reference
        url = f"https://checkout.paystack.com/{reference}"
        transport.queue(ok({"reference": reference, "authorization_url": url}))

        # Use a real reusable connection: NullPool would close it anyway and
        # conceal a missing invalidation after failed session-lock cleanup.
        bind = db_sessionmaker.kw["bind"]
        options = bind.get_execution_options()
        schema = options["schema_translate_map"][None]
        engine = create_async_engine(
            bind.url,
            connect_args={"server_settings": {"search_path": f"{schema},public"}},
            execution_options=options,
            pool_size=1,
            max_overflow=0,
        )
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        failed = []

        def fail_unlock(_connection, _cursor, statement, parameters, _context, _many):
            if "pg_advisory_unlock(" in statement and not failed:
                failed.append(True)
                raise OperationalError(statement, parameters, RuntimeError("unlock driver failure"))

        event.listen(engine.sync_engine, "before_cursor_execute", fail_unlock)
        try:
            async with sessions() as session:
                with pytest.raises(OperationalError, match="unlock driver failure"):
                    await initialize_invoice_payment_checkout(
                        session,
                        checkout_id=checkout_id,
                        adapter=adapter,
                        return_url="http://localhost:3000/advertiser/billing/paystack/return",
                    )
            assert failed == [True]
            key = int.from_bytes(
                hashlib.sha256(f"payment-checkout:{checkout_id}".encode()).digest()[:8],
                "big",
                signed=True,
            )
            async with db_sessionmaker() as waiter:
                # A different PostgreSQL connection must own this key; reusing
                # the failed owner's connection could hide a reentrant leak.
                assert await waiter.scalar(select(func.pg_try_advisory_lock(key))) is True
                assert await waiter.scalar(select(func.pg_advisory_unlock(key))) is True
                current = await waiter.get(PaymentCheckoutIntent, checkout_id)
                assert current.status == "initialized"
                assert current.reference == reference and current.checkout_url == url
                assert current.invoice_id == invoice.id
                assert current.organization_id == organization.id
                assert await waiter.scalar(select(func.count(PaymentCheckoutIntent.id))) == 1
                assert await waiter.scalar(select(func.count(PaymentGatewayEvent.id))) == 0
                assert await waiter.scalar(select(func.count(PaymentReceipt.id))) == 0

            async def retry():
                async with sessions() as session:
                    return await initialize_invoice_payment_checkout(
                        session,
                        checkout_id=checkout_id,
                        adapter=adapter,
                        return_url="http://localhost:3000/advertiser/billing/paystack/return",
                    )

            recovered, provider_session = await asyncio.wait_for(retry(), 5)
            assert recovered.reference == reference and recovered.checkout_url == url
            assert recovered.status == "initialized" and provider_session is None
            assert len(transport.requests) == 1 and transport.requests[0].method == "POST"
        finally:
            event.remove(engine.sync_engine, "before_cursor_execute", fail_unlock)
            await engine.dispose()

    asyncio.run(scenario())


def test_issued_invoice_checkout_is_stable_and_verified_before_funding(
    db_client, db_sessionmaker, settings, monkeypatch
) -> None:
    settings.paystack_checkout_return_url = (
        "http://localhost:3000/advertiser/billing/paystack/return"
    )
    admin = create_test_user(db_sessionmaker, email="checkout-admin@example.com")
    owner = create_test_user(
        db_sessionmaker,
        email="checkout-owner@example.com",
        role=UserRole.ADVERTISER,
    )
    organization, _ = create_test_organization(
        db_sessionmaker,
        owner_user_id=owner.id,
        billing_email="billing@example.com",
    )
    campaign = create_test_campaign(
        db_sessionmaker,
        organization_id=organization.id,
        created_by_user_id=admin.id,
    )

    async def arrange():
        async with db_sessionmaker() as session:
            terms = await _accepted_terms(
                session,
                campaign=campaign,
                admin=admin,
                owner=owner,
                reference="CHECKOUT-Q1",
                amount="100.00",
            )
            draft = await create_invoice_draft(
                session, commercial_terms_id=terms.id, actor_user_id=admin.id
            )
            issuer = await _issuer(
                session,
                admin,
                IssuerVerificationStatus.SYNTHETIC,
                "SYNTHETIC-CHECKOUT-ISSUER",
                settings,
            )
            invoice = await issue_invoice(
                session,
                invoice_id=draft.id,
                issuer_profile_id=issuer.id,
                actor_user_id=admin.id,
                settings=settings,
            )
            await session.commit()
            assert invoice.status == InvoiceStatus.ISSUED.value
            return terms.id, invoice.id, organization.id

    terms_id, invoice_id, organization_id = asyncio.run(arrange())
    fixed_id = UUID("11111111-2222-4333-8444-555555555555")
    reference = f"cv-{fixed_id.hex}"
    monkeypatch.setattr("app.services.billing.checkout.uuid4", lambda: fixed_id)
    transport = RecordingTransport(
        ok(
            {
                "reference": reference,
                "authorization_url": f"https://checkout.paystack.com/{reference}",
            }
        ),
        ok(
            transaction(
                reference=reference,
                terms_id=str(terms_id),
                organization_id=str(organization_id),
                amount=10000,
            )
        ),
    )
    adapter = PaystackPaymentGatewayAdapter(PaystackClient(SYNTHETIC_TEST_KEY, transport=transport))
    db_client.app.dependency_overrides[get_payment_gateway_adapter] = lambda: adapter
    headers = auth_headers(db_client, owner.email)
    try:
        checkout = db_client.post(
            f"/api/v1/advertiser/invoices/{invoice_id}/checkout", headers=headers
        )
        assert checkout.status_code == 201, checkout.text
        assert checkout.json() == {
            "reference": reference,
            "invoice_id": str(invoice_id),
            "amount": "100.00",
            "currency": "NGN",
            "status": "initialized",
            "checkout_url": f"https://checkout.paystack.com/{reference}",
        }
        assert transport.json_bodies()[0]["email"] == "billing@example.com"
        assert len(transport.requests) == 1

        verified = db_client.post(
            f"/api/v1/advertiser/payment-checkouts/{reference}/verify", headers=headers
        )
        assert verified.status_code == 200, verified.text
        assert verified.json()["status"] == "confirmed"
        assert len(transport.requests) == 2
        blocked = db_client.post(
            f"/api/v1/advertiser/invoices/{invoice_id}/checkout", headers=headers
        )
        assert blocked.status_code == 409
        assert blocked.json()["error"]["code"] == "PAYMENT_CONFIRMATION_PROCESSING"
        assert len(transport.requests) == 2
        asyncio.run(sweep_payment_gateway_events({"sessionmaker": db_sessionmaker}))

        async def reverse_applied_payment() -> None:
            async with db_sessionmaker() as session:
                receipt_id = await session.scalar(select(PaymentReceipt.id))
                assert receipt_id is not None
                await reverse_payment_receipt(
                    session,
                    receipt_id=receipt_id,
                    actor_user_id=admin.id,
                    kind=ReceiptReversalKind.REFUND,
                    reason="synthetic gateway reversal",
                )
                await session.commit()

        asyncio.run(reverse_applied_payment())
        replacement_id = UUID("66666666-7777-4888-8999-000000000000")
        replacement_reference = f"cv-{replacement_id.hex}"
        monkeypatch.setattr("app.services.billing.checkout.uuid4", lambda: replacement_id)
        transport.queue(
            ok(
                {
                    "reference": replacement_reference,
                    "authorization_url": (f"https://checkout.paystack.com/{replacement_reference}"),
                }
            )
        )
        replacement = db_client.post(
            f"/api/v1/advertiser/invoices/{invoice_id}/checkout", headers=headers
        )
        assert replacement.status_code == 201, replacement.text
        assert replacement.json()["reference"] == replacement_reference
        assert replacement.json()["amount"] == "100.00"
        assert len(transport.requests) == 3
    finally:
        db_client.app.dependency_overrides.pop(get_payment_gateway_adapter, None)

    async def assert_funded():
        async with db_sessionmaker() as session:
            intent = await session.scalar(
                select(PaymentCheckoutIntent).where(PaymentCheckoutIntent.reference == reference)
            )
            assert intent is not None and intent.status == "confirmed"
            assert await session.scalar(select(func.count(PaymentGatewayEvent.id))) == 1
            assert await session.scalar(select(func.count(PaymentReceipt.id))) == 1

    asyncio.run(assert_funded())


def test_paystack_verification_rejects_amount_outside_saved_checkout(
    db_client, db_sessionmaker, settings, monkeypatch
) -> None:
    settings.paystack_checkout_return_url = (
        "http://localhost:3000/advertiser/billing/paystack/return"
    )
    admin = create_test_user(db_sessionmaker, email="checkout-amount-admin@example.com")
    owner = create_test_user(
        db_sessionmaker,
        email="checkout-amount-owner@example.com",
        role=UserRole.ADVERTISER,
    )
    organization, _ = create_test_organization(db_sessionmaker, owner_user_id=owner.id)
    campaign = create_test_campaign(
        db_sessionmaker,
        organization_id=organization.id,
        created_by_user_id=admin.id,
    )

    async def arrange():
        async with db_sessionmaker() as session:
            terms = await _accepted_terms(
                session,
                campaign=campaign,
                admin=admin,
                owner=owner,
                reference="CHECKOUT-Q2",
                amount="100.00",
            )
            draft = await create_invoice_draft(
                session, commercial_terms_id=terms.id, actor_user_id=admin.id
            )
            issuer = await _issuer(
                session,
                admin,
                IssuerVerificationStatus.SYNTHETIC,
                "SYNTHETIC-CHECKOUT-AMOUNT",
                settings,
            )
            invoice = await issue_invoice(
                session,
                invoice_id=draft.id,
                issuer_profile_id=issuer.id,
                actor_user_id=admin.id,
                settings=settings,
            )
            await session.commit()
            return terms.id, invoice.id, organization.id

    terms_id, invoice_id, organization_id = asyncio.run(arrange())
    fixed_id = UUID("aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee")
    reference = f"cv-{fixed_id.hex}"
    monkeypatch.setattr("app.services.billing.checkout.uuid4", lambda: fixed_id)
    transport = RecordingTransport(
        ok(
            {
                "reference": reference,
                "authorization_url": f"https://checkout.paystack.com/{reference}",
            }
        ),
        ok(
            transaction(
                reference=reference,
                terms_id=str(terms_id),
                organization_id=str(organization_id),
                amount=9999,
            )
        ),
    )
    adapter = PaystackPaymentGatewayAdapter(PaystackClient(SYNTHETIC_TEST_KEY, transport=transport))
    db_client.app.dependency_overrides[get_payment_gateway_adapter] = lambda: adapter
    headers = auth_headers(db_client, owner.email)
    try:
        assert (
            db_client.post(
                f"/api/v1/advertiser/invoices/{invoice_id}/checkout", headers=headers
            ).status_code
            == 201
        )
        rejected = db_client.post(
            f"/api/v1/advertiser/payment-checkouts/{reference}/verify", headers=headers
        )
        assert rejected.status_code == 409
        assert rejected.json()["error"]["code"] == "PAYMENT_CHECKOUT_BINDING_MISMATCH"
    finally:
        db_client.app.dependency_overrides.pop(get_payment_gateway_adapter, None)

    async def assert_rejected():
        async with db_sessionmaker() as session:
            assert await session.scalar(select(func.count(PaymentGatewayEvent.id))) == 0
            assert await session.scalar(select(func.count(PaymentReceipt.id))) == 0

    asyncio.run(assert_rejected())


@pytest.mark.parametrize(
    "crash", ["before_dispatch", "after_acceptance", "cancelled_after_acceptance"]
)
def test_interrupted_checkout_recovers_the_same_saved_reference(
    db_sessionmaker, settings, monkeypatch, crash
) -> None:
    settings.paystack_checkout_return_url = (
        "http://localhost:3000/advertiser/billing/paystack/return"
    )
    admin = create_test_user(db_sessionmaker, email="checkout-crash-admin@example.com")
    owner = create_test_user(
        db_sessionmaker,
        email="checkout-crash-owner@example.com",
        role=UserRole.ADVERTISER,
    )
    organization, _ = create_test_organization(db_sessionmaker, owner_user_id=owner.id)
    campaign = create_test_campaign(
        db_sessionmaker,
        organization_id=organization.id,
        created_by_user_id=admin.id,
    )

    async def scenario() -> None:
        async with db_sessionmaker() as session:
            terms = await _accepted_terms(
                session,
                campaign=campaign,
                admin=admin,
                owner=owner,
                reference="CHECKOUT-CRASH-Q1",
                amount="100.00",
            )
            draft = await create_invoice_draft(
                session, commercial_terms_id=terms.id, actor_user_id=admin.id
            )
            issuer = await _issuer(
                session,
                admin,
                IssuerVerificationStatus.SYNTHETIC,
                "SYNTHETIC-CHECKOUT-CRASH",
                settings,
            )
            invoice = await issue_invoice(
                session,
                invoice_id=draft.id,
                issuer_profile_id=issuer.id,
                actor_user_id=admin.id,
                settings=settings,
            )
            checkout = await prepare_invoice_payment_checkout(
                session,
                invoice_id=invoice.id,
                actor_user_id=owner.id,
                adapter=PaystackPaymentGatewayAdapter(PaystackClient(SYNTHETIC_TEST_KEY)),
            )
            await session.commit()
            checkout_id = checkout.id
            checkout_reference = checkout.reference
            terms_id = terms.id

            transport = RecordingTransport(
                ok(
                    {
                        "reference": checkout.reference,
                        "authorization_url": (
                            f"https://checkout.paystack.com/{checkout.reference}"
                        ),
                    }
                )
            )
            adapter = PaystackPaymentGatewayAdapter(
                PaystackClient(SYNTHETIC_TEST_KEY, transport=transport)
            )

            async def local_save_failed(_session):
                if crash == "cancelled_after_acceptance":
                    raise asyncio.CancelledError("synthetic cancellation after provider acceptance")
                raise RuntimeError("synthetic local persistence failure")

            from app.services.billing import checkout as checkout_service

            async def process_died(_request):
                raise RuntimeError("synthetic local persistence failure before dispatch")

            with monkeypatch.context() as failure:
                if crash == "before_dispatch":
                    failure.setattr(adapter, "create_checkout", process_died)
                else:
                    failure.setattr(checkout_service, "database_clock", local_save_failed)
                failure_type = (
                    asyncio.CancelledError
                    if crash == "cancelled_after_acceptance"
                    else RuntimeError
                )
                failure_message = (
                    "cancellation after provider acceptance"
                    if crash == "cancelled_after_acceptance"
                    else "local persistence failure"
                )
                with pytest.raises(failure_type, match=failure_message):
                    await initialize_invoice_payment_checkout(
                        session,
                        checkout_id=checkout_id,
                        adapter=adapter,
                        return_url=settings.paystack_checkout_return_url,
                    )
            await session.rollback()

        if crash == "before_dispatch":
            # No dispatch happened. A not-found check allows only the SAME
            # reference to be submitted, not a newly minted checkout.
            transport.responses.insert(0, httpx.Response(404, json={"status": False}))
        else:
            transport.queue(
                ok(
                    transaction(
                        reference=checkout_reference,
                        terms_id=str(terms_id),
                        organization_id=str(organization.id),
                        amount=10000,
                    )
                )
            )
        async with db_sessionmaker() as recovery_session:
            saved = await recovery_session.get(PaymentCheckoutIntent, checkout_id)
            assert saved is not None
            assert saved.status == "initialization_unknown"
            recovered, _ = await initialize_invoice_payment_checkout(
                recovery_session,
                checkout_id=saved.id,
                adapter=adapter,
                return_url=settings.paystack_checkout_return_url,
            )
            assert recovered.reference == checkout_reference
            assert recovered.status == (
                "initialized" if crash == "before_dispatch" else "confirmed"
            )
            assert len(transport.requests) == 2
            assert await recovery_session.scalar(select(func.count(PaymentCheckoutIntent.id))) == 1
            audits = list(
                await recovery_session.scalars(
                    select(AuditEvent).where(
                        AuditEvent.action == "advertiser.payment_checkout.reconciled"
                    )
                )
            )
            assert len(audits) == 1
            assert len([r for r in transport.requests if r.method == "POST"]) == 1

    asyncio.run(scenario())


def test_invalid_billing_email_fails_before_provider_and_can_be_corrected(
    db_client, db_sessionmaker, settings, monkeypatch
) -> None:
    settings.paystack_checkout_return_url = (
        "http://localhost:3000/advertiser/billing/paystack/return"
    )
    admin = create_test_user(db_sessionmaker, email="checkout-email-admin@example.com")
    owner = create_test_user(
        db_sessionmaker,
        email="checkout-email-owner@example.com",
        role=UserRole.ADVERTISER,
    )
    organization, _ = create_test_organization(
        db_sessionmaker,
        owner_user_id=owner.id,
        billing_email="billing@invalid",
    )
    campaign = create_test_campaign(
        db_sessionmaker,
        organization_id=organization.id,
        created_by_user_id=admin.id,
    )

    async def arrange() -> UUID:
        async with db_sessionmaker() as session:
            terms = await _accepted_terms(
                session,
                campaign=campaign,
                admin=admin,
                owner=owner,
                reference="CHECKOUT-EMAIL-Q1",
                amount="100.00",
            )
            draft = await create_invoice_draft(
                session, commercial_terms_id=terms.id, actor_user_id=admin.id
            )
            issuer = await _issuer(
                session,
                admin,
                IssuerVerificationStatus.SYNTHETIC,
                "SYNTHETIC-CHECKOUT-EMAIL",
                settings,
            )
            invoice = await issue_invoice(
                session,
                invoice_id=draft.id,
                issuer_profile_id=issuer.id,
                actor_user_id=admin.id,
                settings=settings,
            )
            await session.commit()
            return invoice.id

    invoice_id = asyncio.run(arrange())
    first_id = UUID("10101010-2020-4030-8040-505050505050")
    replacement_id = UUID("60606060-7070-4080-8090-a0a0a0a0a0a0")
    monkeypatch.setattr("app.services.billing.checkout.uuid4", lambda: first_id)
    replacement_reference = f"cv-{replacement_id.hex}"
    transport = RecordingTransport(
        ok(
            {
                "reference": replacement_reference,
                "authorization_url": f"https://checkout.paystack.com/{replacement_reference}",
            }
        )
    )
    adapter = PaystackPaymentGatewayAdapter(PaystackClient(SYNTHETIC_TEST_KEY, transport=transport))
    db_client.app.dependency_overrides[get_payment_gateway_adapter] = lambda: adapter
    headers = auth_headers(db_client, owner.email)
    try:
        rejected = db_client.post(
            f"/api/v1/advertiser/invoices/{invoice_id}/checkout", headers=headers
        )
        assert rejected.status_code == 409, rejected.text
        assert rejected.json()["error"]["code"] == "PAYMENT_CHECKOUT_INVALID"
        assert transport.requests == []

        async def correct_email() -> None:
            async with db_sessionmaker() as session:
                saved_organization = await session.get(type(organization), organization.id)
                assert saved_organization is not None
                saved_organization.billing_email = "billing@example.com"
                await session.commit()

        asyncio.run(correct_email())
        monkeypatch.setattr("app.services.billing.checkout.uuid4", lambda: replacement_id)
        created = db_client.post(
            f"/api/v1/advertiser/invoices/{invoice_id}/checkout", headers=headers
        )
        assert created.status_code == 201, created.text
        assert created.json()["reference"] == replacement_reference
        assert len(transport.requests) == 1
    finally:
        db_client.app.dependency_overrides.pop(get_payment_gateway_adapter, None)

    async def assert_states() -> None:
        async with db_sessionmaker() as session:
            states = list(
                await session.scalars(
                    select(PaymentCheckoutIntent.status).order_by(
                        PaymentCheckoutIntent.created_at, PaymentCheckoutIntent.id
                    )
                )
            )
            assert states == ["failed", "initialized"]

    asyncio.run(assert_states())


# --- REQ-389 (D208): an abandoned checkout is replaced by a new one ---


class ScriptedPaystack:
    """Stands in for Paystack: opens a link per reference and answers each
    verification from `answers` (a value, an exception, or an async callable)."""

    provider_name = "paystack"

    def __init__(self) -> None:
        self.answers: dict = {}
        self.created: list[str] = []
        self.verified: list[str] = []

    def validate_checkout(self, _request) -> None:
        return None

    async def create_checkout(self, request):
        self.created.append(request.idempotency_key)
        return CheckoutSession(
            provider_checkout_id=f"id-{request.idempotency_key}",
            checkout_url=f"https://checkout.paystack.com/{request.idempotency_key}",
        )

    async def verify_transaction(self, reference):
        self.verified.append(reference)
        answer = self.answers[reference]
        if callable(answer):
            answer = await answer()
        if isinstance(answer, Exception):
            raise answer
        return answer


class RecordingEnqueuer:
    def __init__(self) -> None:
        self.ids: list = []

    async def enqueue_payment_event(self, event_id) -> None:
        self.ids.append(event_id)


_PAYSTACK = PaystackPaymentGatewayAdapter(
    PaystackClient(SYNTHETIC_TEST_KEY, transport=RecordingTransport())
)


def _paystack_result(reference: str, terms_id, organization_id, naira: str, status="success"):
    """Paystack's verified answer for a checkout, as the real adapter builds it."""
    return _PAYSTACK._transaction_event(
        transaction(
            reference=reference,
            terms_id=str(terms_id),
            organization_id=str(organization_id),
            amount=int(Decimal(naira) * 100),
            status=status,
        )
    )


def _replacement_graph(db_client, db_sessionmaker, settings, suffix: str):
    settings.paystack_checkout_return_url = (
        "http://localhost:3000/advertiser/billing/paystack/return"
    )
    admin = create_test_user(db_sessionmaker, email=f"replace-admin-{suffix}@example.com")
    owner = create_test_user(
        db_sessionmaker, email=f"replace-owner-{suffix}@example.com", role=UserRole.ADVERTISER
    )
    organization, _ = create_test_organization(
        db_sessionmaker, owner_user_id=owner.id, billing_email="billing@example.com"
    )
    campaign = create_test_campaign(
        db_sessionmaker, organization_id=organization.id, created_by_user_id=admin.id
    )

    async def arrange():
        async with db_sessionmaker() as session:
            terms = await _accepted_terms(
                session,
                campaign=campaign,
                admin=admin,
                owner=owner,
                reference=f"REPLACE-{suffix}",
                amount="1000.00",
                issued=True,
            )
            invoice_id = await session.scalar(
                select(Invoice.id).where(Invoice.commercial_terms_id == terms.id)
            )
            await session.commit()
            return terms, invoice_id

    terms, invoice_id = asyncio.run(arrange())
    adapter = ScriptedPaystack()
    enqueuer = RecordingEnqueuer()
    db_client.app.dependency_overrides[get_payment_gateway_adapter] = lambda: adapter
    db_client.app.dependency_overrides[get_payment_event_enqueuer] = lambda: enqueuer
    return SimpleNamespace(
        admin=admin,
        owner=owner,
        organization=organization,
        terms=terms,
        invoice_id=invoice_id,
        adapter=adapter,
        enqueuer=enqueuer,
        headers=auth_headers(db_client, owner.email),
    )


def _drop_overrides(db_client) -> None:
    db_client.app.dependency_overrides.pop(get_payment_gateway_adapter, None)
    db_client.app.dependency_overrides.pop(get_payment_event_enqueuer, None)


def _press_pay(db_client, graph):
    return db_client.post(
        f"/api/v1/advertiser/invoices/{graph.invoice_id}/checkout", headers=graph.headers
    )


def _checkouts(db_sessionmaker) -> list[tuple[str, str, str, str | None]]:
    async def read():
        async with db_sessionmaker() as session:
            rows = await session.execute(
                select(
                    PaymentCheckoutIntent.reference,
                    PaymentCheckoutIntent.amount,
                    PaymentCheckoutIntent.status,
                    PaymentCheckoutIntent.failure_code,
                ).order_by(PaymentCheckoutIntent.created_at)
            )
            return [(ref, f"{amount:.2f}", status, code) for ref, amount, status, code in rows]

    return asyncio.run(read())


def _deliver(db_sessionmaker, verified) -> None:
    """A Paystack webhook: store the verified event, as the webhook route does."""

    async def deliver():
        async with db_sessionmaker() as session:
            await ingest_verified_payment_event(session, adapter=_PAYSTACK, verified=verified)
            await session.commit()

    asyncio.run(deliver())


@pytest.mark.parametrize("first", ["old", "new"])
def test_abandoned_checkout_is_replaced_and_two_payments_credit_the_invoice_once(
    db_client, db_sessionmaker, settings, first
) -> None:
    """Invoice ₦1,000. Checkout A opens for ₦1,000 and is left; Finance records
    ₦400; Pay again asks Paystack (abandoned), closes A and opens B for ₦600.
    Paystack in progress or unreachable blocks a third. Then both A and B are
    paid, each webhook twice, in either order: two confirmed receipts, ₦1,000
    allocated in all, the invoice paid and its row unchanged, A confirmed."""
    graph = _replacement_graph(db_client, db_sessionmaker, settings, f"pair-{first}")
    try:
        opened = _press_pay(db_client, graph)
        assert opened.status_code == 201, opened.text
        old = opened.json()["reference"]

        async def finance_records_400():
            async with db_sessionmaker() as session:
                await _pay(
                    session,
                    organization=graph.organization,
                    admin=graph.admin,
                    terms=graph.terms,
                    reference=f"REPLACE-TRANSFER-{first}",
                    amount="400.00",
                    observed_at=datetime.now(UTC),
                )
                invoice = await session.get(Invoice, graph.invoice_id)
                await session.commit()
                return (invoice.status, invoice.gross_amount, invoice.issued_at)

        invoice_before = asyncio.run(finance_records_400())
        graph.adapter.answers[old] = PaystackNotFinalError("not final", status="abandoned")
        replaced = _press_pay(db_client, graph)
        assert replaced.status_code == 201, replaced.text
        new = replaced.json()["reference"]
        assert new != old and replaced.json()["amount"] == "600.00"
        assert replaced.json()["status"] == "initialized"
        assert _checkouts(db_sessionmaker) == [
            (old, "1000.00", "failed", "replaced"),
            (new, "600.00", "initialized", None),
        ]

        graph.adapter.answers[new] = PaystackNotFinalError("not final", status="ongoing")
        in_progress = _press_pay(db_client, graph)
        assert in_progress.status_code == 409
        assert in_progress.json()["error"]["code"] == "PAYMENT_NOT_FINAL"
        graph.adapter.answers[new] = PaystackOutcomeUnknownError("timeout")
        unknown = _press_pay(db_client, graph)
        assert unknown.status_code == 502
        assert unknown.json()["error"]["code"] == "PAYMENT_VERIFICATION_UNAVAILABLE"
        graph.adapter.answers[new] = PaystackNotFoundError("unknown reference")
        assert _press_pay(db_client, graph).status_code == 502
        assert [row[2] for row in _checkouts(db_sessionmaker)] == ["failed", "initialized"]
        assert len(graph.adapter.created) == 2
    finally:
        _drop_overrides(db_client)

    paid_old = _paystack_result(old, graph.terms.id, graph.organization.id, "1000.00")
    paid_new = _paystack_result(new, graph.terms.id, graph.organization.id, "600.00")
    order = [paid_old, paid_new] if first == "old" else [paid_new, paid_old]
    for verified in order:
        _deliver(db_sessionmaker, verified)
        _deliver(db_sessionmaker, verified)
        asyncio.run(sweep_payment_gateway_events({"sessionmaker": db_sessionmaker}))

    async def outcome():
        async with db_sessionmaker() as session:
            invoice = await session.get(Invoice, graph.invoice_id)
            rows = await session.execute(
                select(
                    PaymentReceipt.external_transaction_id,
                    func.coalesce(func.sum(ReceiptAllocation.amount), 0),
                )
                .outerjoin(ReceiptAllocation, ReceiptAllocation.receipt_id == PaymentReceipt.id)
                .group_by(PaymentReceipt.external_transaction_id)
            )
            allocated = {ref: f"{amount:.2f}" for ref, amount in rows}
            status, funded = await invoice_payment_status(session, invoice)
            return (
                allocated,
                status,
                funded,
                (
                    invoice.status,
                    invoice.gross_amount,
                    invoice.issued_at,
                ),
            )

    allocated, status, funded, invoice_after = asyncio.run(outcome())
    expected_online = (
        {f"paystack:{old}": "600.00", f"paystack:{new}": "0.00"}
        if first == "old"
        else {f"paystack:{old}": "0.00", f"paystack:{new}": "600.00"}
    )
    assert allocated == {"REPLACE-TRANSFER-" + first: "400.00", **expected_online}
    assert (status, funded) == ("paid", Decimal("1000.00"))
    assert invoice_after == invoice_before
    assert [(row[0], row[2]) for row in _checkouts(db_sessionmaker)] == [
        (old, "confirmed"),
        (new, "confirmed"),
    ]


def test_paid_earlier_checkout_is_applied_instead_of_replaced(
    db_client, db_sessionmaker, settings
) -> None:
    graph = _replacement_graph(db_client, db_sessionmaker, settings, "paid")
    try:
        old = _press_pay(db_client, graph).json()["reference"]
        graph.adapter.answers[old] = _paystack_result(
            old, graph.terms.id, graph.organization.id, "1000.00"
        )
        response = _press_pay(db_client, graph)
        assert response.status_code == 409
        assert response.json()["error"]["code"] == "PAYMENT_CONFIRMATION_PROCESSING"
        assert _checkouts(db_sessionmaker) == [(old, "1000.00", "confirmed", None)]
        assert len(graph.enqueuer.ids) == 1
        assert graph.adapter.created == [old]
    finally:
        _drop_overrides(db_client)


def test_payment_confirmed_during_the_paystack_check_is_not_replaced(
    db_client, db_sessionmaker, settings
) -> None:
    """The success webhook lands between Paystack's "abandoned" answer and the
    re-read of the checkout: no new checkout, and the old one stays confirmed."""
    graph = _replacement_graph(db_client, db_sessionmaker, settings, "overlap")
    try:
        old = _press_pay(db_client, graph).json()["reference"]
        paid = _paystack_result(old, graph.terms.id, graph.organization.id, "1000.00")

        async def abandoned_then_paid():
            async with db_sessionmaker() as session:
                await ingest_verified_payment_event(session, adapter=_PAYSTACK, verified=paid)
                await session.commit()
            return PaystackNotFinalError("not final", status="abandoned")

        graph.adapter.answers[old] = abandoned_then_paid
        response = _press_pay(db_client, graph)
        assert response.status_code == 409
        assert response.json()["error"]["code"] == "PAYMENT_CONFIRMATION_PROCESSING"
        assert _checkouts(db_sessionmaker) == [(old, "1000.00", "confirmed", None)]
        assert graph.adapter.created == [old]
    finally:
        _drop_overrides(db_client)


def test_failed_result_on_the_return_page_never_undoes_a_confirmed_payment(
    db_client, db_sessionmaker, settings
) -> None:
    """The return page asks Paystack; while it waits, the success webhook
    confirms the checkout; Paystack's earlier "failed" answer then arrives. The
    checkout stays confirmed."""
    graph = _replacement_graph(db_client, db_sessionmaker, settings, "return")
    try:
        old = _press_pay(db_client, graph).json()["reference"]
        paid = _paystack_result(old, graph.terms.id, graph.organization.id, "1000.00")
        failed = _paystack_result(
            old, graph.terms.id, graph.organization.id, "1000.00", status="failed"
        )

        async def failed_after_webhook():
            async with db_sessionmaker() as session:
                await ingest_verified_payment_event(session, adapter=_PAYSTACK, verified=paid)
                await session.commit()
            return failed

        graph.adapter.answers[old] = failed_after_webhook
        response = db_client.post(
            f"/api/v1/advertiser/payment-checkouts/{old}/verify", headers=graph.headers
        )
        assert response.status_code == 200, response.text
        assert response.json()["status"] == "confirmed"
        assert _checkouts(db_sessionmaker) == [(old, "1000.00", "confirmed", None)]
    finally:
        _drop_overrides(db_client)


def test_pay_pressed_while_the_worker_applies_the_payment_does_not_deadlock(
    db_client, db_sessionmaker, settings, monkeypatch
) -> None:
    """The success webhook has confirmed checkout A and the worker is applying it.
    Pay pressed at that moment locks the invoice, then reads A; the worker then
    needs the invoice to allocate. Neither may wait on the other: Pay answers
    "being applied", and the worker records one receipt and one allocation."""
    import app.services.billing.gateway as gateway

    graph = _replacement_graph(db_client, db_sessionmaker, settings, "deadlock")
    try:
        old = _press_pay(db_client, graph).json()["reference"]
    finally:
        _drop_overrides(db_client)
    _deliver(
        db_sessionmaker,
        _paystack_result(old, graph.terms.id, graph.organization.id, "1000.00"),
    )
    real_record = gateway.record_payment_receipt

    async def scenario():
        async with db_sessionmaker() as session:
            event_id = await session.scalar(select(PaymentGatewayEvent.id))
        worker_paused = asyncio.Event()
        resume_worker = asyncio.Event()

        async def paused_record(*args, **kwargs):
            worker_paused.set()
            await resume_worker.wait()
            return await real_record(*args, **kwargs)

        monkeypatch.setattr(gateway, "record_payment_receipt", paused_record)

        async def worker():
            async with db_sessionmaker() as session:
                attempt = await gateway.process_payment_gateway_event(session, event_id=event_id)
                await session.commit()
                return attempt.outcome

        async def pay():
            async with db_sessionmaker() as session:
                with pytest.raises(AppError) as refused:
                    await prepare_invoice_payment_checkout(
                        session,
                        invoice_id=graph.invoice_id,
                        actor_user_id=graph.owner.id,
                        adapter=ScriptedPaystack(),
                    )
                return refused.value.code

        worker_task = asyncio.create_task(worker())
        await worker_paused.wait()
        pay_task = asyncio.create_task(pay())
        await asyncio.sleep(0.5)  # Pay holds the invoice and reaches checkout A
        resume_worker.set()
        return await asyncio.wait_for(asyncio.gather(worker_task, pay_task), timeout=30)

    assert asyncio.run(scenario()) == ["confirmed", "PAYMENT_CONFIRMATION_PROCESSING"]

    async def applied_once():
        async with db_sessionmaker() as session:
            assert await session.scalar(select(func.count(PaymentReceipt.id))) == 1
            assert await session.scalar(select(func.count(ReceiptAllocation.id))) == 1

    asyncio.run(applied_once())
