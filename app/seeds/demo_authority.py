"""Explicit local-only demo facts consumed by the unchanged production Start guards.

No provider object, bank verification, real credit or physical installation is
asserted by these synthetic fixtures. Existing immutable facts survive reruns.
"""

import hashlib
import io
import json
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from typing import NamedTuple, Protocol
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5
from zoneinfo import ZoneInfo

from pydantic import SecretStr
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.adapters.banks import BankAdapter
from app.adapters.crypto import AssociatedData, EnvelopeCryptoProvider
from app.adapters.scanner import MalwareScanVerdict, build_malware_scanner
from app.adapters.storage import build_storage_provider
from app.core.config import Settings
from app.models.billing import ProductionStart
from app.models.campaign import Campaign, CampaignCreative
from app.models.campaign_assignment import (
    CampaignActivationEvent,
    CampaignActivationEventType,
    CampaignAssignment,
)
from app.models.driver import DriverProfile
from app.models.fleet import Fleet, FleetStatus
from app.models.installation_evidence import (
    InstallationEvidencePhoto,
    InstallationEvidenceStatus,
    InstallationEvidenceSubmission,
)
from app.models.kyc import (
    DriverKycSubmission,
    KycReviewReason,
    KycSubmissionStatus,
    VehicleEvidenceSubmission,
    VehicleReviewReason,
)
from app.models.payee import Payee, PayeeBankAccount, PayeeBankAccountVersion, PayeeVersion
from app.models.payout import AssignmentRuleBinding, CampaignPayoutRule, CampaignPayoutRuleRevision
from app.models.stored_file import (
    FilePurpose,
    FileUploadIntent,
    StoredFile,
)
from app.models.user import User, UserRole
from app.models.vehicle import Vehicle, VehicleType
from app.services.bank_capture import check_account_name
from app.services.billing.authority import reserve_assignment_liability
from app.services.campaign_assignments import (
    build_offer_terms,
    create_rule_binding_for_accept,
    ensure_current_activation_snapshot,
)
from app.services.driver_agreement import DRIVER_AGREEMENT_VERSION
from app.services.fleets import FLEET_AGREEMENT_VERSION, create_fleet
from app.services.installation_evidence import (
    INSTALLATION_EVIDENCE_VIEWS,
)
from app.services.payout_eligibility import PAYOUT_V5

# Realistic synthetic issuer facts for local and test invoices (D42 real facts are
# still pending). Staging records the same facts through the admin issuer endpoint.
SYNTHETIC_ISSUER_FACTS = {
    "legal_name": "Terrax Media Company Ltd",
    "tax_identification_number": "2521515778093",
    "company_registration_number": "8688553",
    "registered_address": "73 Lome Crescent, Wuse Zone 7, Abuja",
    "country_code": "NG",
    "invoice_wording": "Please use your invoice number as the payment reference.",
    "numbering_prefix": "TXM",
    "external_input_reference": "cardvert-synthetic-issuer",
    "contact_phone": "07074200080",
    "contact_email": "terraxmediacompany@gmail.com",
    "bank_name": "Moniepoint",
    "bank_account_name": "Terrax Media Company Ltd",
    "bank_account_number": "0000000000",
}
# A made-up amount for sample data only. The client has not set the real one (REQ-415).
DEMO_WEEKLY_AMOUNT_NAIRA = Decimal("72000.00")
SEED_PLANNED_INVOICES = "cardvert_seed_planned_invoices"


async def managed_seed_image(
    session,
    *,
    settings,
    subject,
    label,
    purpose,
    organization_id=None,
    identity="",
    at=None,
    data=None,
):
    """Persist the same real image bytes referenced by the private file record."""
    file_id = uuid5(NAMESPACE_URL, f"cardvert-preview:{subject.id}:{purpose}:{identity}:{label}")
    stored = await session.get(StoredFile, file_id)
    if stored is not None:
        return stored
    if data is None:
        asset = Path(__file__).with_name("assets") / f"{label.replace('_', '-')}.png"
        data = asset.read_bytes()

    async def chunks():
        yield data

    scan = await build_malware_scanner(settings).scan(chunks())
    if scan.verdict != MalwareScanVerdict.CLEAN:
        raise ValueError("Installation image did not pass malware scanning")
    digest = hashlib.sha256(data).hexdigest()
    key = f"campaign-files/{file_id}.png"
    await build_storage_provider(settings).put(
        object_key=key, content_type="image/png", data=data, checksum_sha256=digest
    )
    now = at or datetime.now(UTC)
    intent = FileUploadIntent(
        subject_user_id=None if organization_id else subject.id,
        uploader_user_id=subject.id,
        organization_id=organization_id,
        client_request_id=file_id,
        request_fingerprint=digest,
        purpose=purpose,
        original_filename=f"{label}.png",
        declared_content_type="image/png",
        declared_size_bytes=len(data),
        declared_sha256=digest,
        object_key=key,
        expires_at=now + timedelta(hours=1),
        status="confirmed",
        created_at=now,
        updated_at=now,
    )
    session.add(intent)
    await session.flush()
    stored = StoredFile(
        id=file_id,
        upload_intent_id=intent.id,
        subject_user_id=None if organization_id else subject.id,
        uploader_user_id=subject.id,
        organization_id=organization_id,
        purpose=purpose,
        original_filename=f"{label}.png",
        storage_key=key,
        content_type="image/png",
        size_bytes=len(data),
        checksum_sha256=digest,
        scan_status="clean",
        actual_content_type="image/png",
        scan_attempts=1,
        scanned_at=now,
        created_at=now,
    )
    session.add(stored)
    await session.flush()
    return stored


async def prepare_weekly_offer(
    session, *, campaign, profile, admin, advertiser, settings, offered_at
):
    """Publish the campaign's demo weekly amount and freeze the offer made from it."""
    rule = await session.scalar(
        select(CampaignPayoutRule).where(
            CampaignPayoutRule.campaign_id == campaign.id, CampaignPayoutRule.status == "active"
        )
    )
    if rule is None:
        rule = CampaignPayoutRule(
            campaign_id=campaign.id,
            created_by_user_id=admin.id,
            updated_by_user_id=admin.id,
            formula_version=PAYOUT_V5,
            status="active",
            currency="NGN",
            rule_metadata={
                "seed_version": campaign.campaign_metadata.get("seed_version", "f7_rich_v1")
            },
        )
        session.add(rule)
        await session.flush()
    revision = await session.scalar(
        select(CampaignPayoutRuleRevision)
        .where(CampaignPayoutRuleRevision.campaign_id == campaign.id)
        .order_by(CampaignPayoutRuleRevision.revision_number.desc())
        .limit(1)
    )
    if revision is None:
        revision = CampaignPayoutRuleRevision(
            campaign_id=campaign.id,
            payout_rule_id=rule.id,
            revision_number=1,
            # Terms must be in force when the offer is made, even for a campaign weeks away.
            effective_from=min(campaign.start_at - timedelta(days=7), offered_at),
            weekly_amount_naira=DEMO_WEEKLY_AMOUNT_NAIRA,
            currency="NGN",
            eligibility_params={},
            formula_version=PAYOUT_V5,
            reason="Demo weekly amount for the sample campaigns.",
            created_by_user_id=admin.id,
        )
        session.add(revision)
        await session.flush()
    creative = await session.scalar(
        select(CampaignCreative)
        .where(CampaignCreative.campaign_id == campaign.id)
        .order_by(CampaignCreative.created_at)
        .limit(1)
    )
    assert creative
    if creative.stored_file_id is None:
        stored = await managed_seed_image(
            session,
            settings=settings,
            subject=advertiser,
            label=campaign.name.split(" — ")[0].lower().replace(" ", "-"),
            identity=str(creative.id),
            purpose=FilePurpose.CREATIVE.value,
            organization_id=campaign.organization_id,
            at=offered_at - timedelta(hours=3),
        )
        creative.stored_file_id = stored.id
        creative.asset_url = None
        creative.checksum = stored.checksum_sha256
        creative.status = "draft"
        creative.mime_type = "image/png"
        await session.flush()
        await session.refresh(creative)
        from sqlalchemy import event

        from app.models.audit import AuditEvent
        from app.models.campaign import CreativeReviewEvent, CreativeStatus
        from app.models.notification import Notification
        from app.models.user import User
        from app.services.campaigns import decide_creative_review, submit_creative_for_review

        compliance = await session.scalar(
            select(User).where(User.email == "olumide.fashola@terraxmedia.com")
        )
        review_at = offered_at - timedelta(hours=2)

        def record_review_time(seed_session, _flush_context, _instances):
            for row in seed_session.new:
                if isinstance(row, CreativeReviewEvent) and row.creative_id == creative.id:
                    row.created_at = review_at
                elif isinstance(row, AuditEvent) and row.entity_id == str(creative.id):
                    row.created_at = review_at
                elif isinstance(row, Notification) and row.payload.get("creative_id") == str(
                    creative.id
                ):
                    row.created_at = review_at

        # The review came before the campaign ran.
        status, campaign.status = campaign.status, "approved"
        event.listen(session.sync_session, "before_flush", record_review_time)
        try:
            await session.flush()
            await submit_creative_for_review(
                session, user_id=advertiser.id, campaign_id=campaign.id, creative_id=creative.id
            )
            review_at = offered_at - timedelta(hours=1)
            await decide_creative_review(
                session,
                admin_user_id=(compliance or admin).id,
                creative_id=creative.id,
                target_status=CreativeStatus.APPROVED,
                reviewed_at=review_at,
            )
        finally:
            event.remove(session.sync_session, "before_flush", record_review_time)
        campaign.status = status
        await session.flush()
        await session.refresh(creative)

    await session.refresh(campaign)
    terms, digest = await build_offer_terms(
        session,
        campaign=campaign,
        driver_profile=profile,
        now=offered_at,
        creative_id=creative.id,
        settings=settings,
    )
    return terms, digest


async def ensure_weekly_terms(
    session, *, campaign, assignment, profile, admin, advertiser, settings
):
    binding = await session.scalar(
        select(AssignmentRuleBinding).where(AssignmentRuleBinding.assignment_id == assignment.id)
    )
    if binding is not None or assignment.accepted_at is None:
        return binding
    return await create_rule_binding_for_accept(
        session,
        assignment=assignment,
        fleet_id=profile.fleet_id,
        now=assignment.accepted_at,
    )


async def seed_campaign_financials(
    session,
    *,
    campaign,
    admin,
    advertiser,
    funding_fraction=Decimal("1"),
    production=True,
    financial_at=None,
    accept_terms=True,
):
    """Historical fictional cash facts, never submitted to a payment provider."""
    from app.models.billing import (
        CampaignFinancialAuthorization,
        CommercialQuotationRevision,
        CommercialQuoteRequest,
        CommercialTerms,
        FinancialAuthorizationAllocation,
        Invoice,
        InvoiceIssuerProfile,
        PaymentReceipt,
        ReceiptAllocation,
        ReceiptLifecycleEvent,
    )

    if await session.scalar(
        select(CommercialQuoteRequest.id).where(
            CommercialQuoteRequest.campaign_id == campaign.id,
            CommercialQuoteRequest.design_change_id.is_(None),
        )
    ):
        return
    from app.models.organization import AdvertiserOrganization
    from app.services.billing.invoices import _customer_snapshot, issuer_snapshot

    organization = await session.get(AdvertiserOrganization, campaign.organization_id)
    organization.billing_contact_name = organization.billing_contact_name or advertiser.full_name
    organization.billing_email = organization.billing_email or advertiser.email
    organization.billing_contact_phone = (
        organization.billing_contact_phone or advertiser.phone or "+2340000000200"
    )
    organization.address_city = organization.address_city or "Abuja"
    organization.address_region = organization.address_region or "FCT"
    organization.address_country_code = organization.address_country_code or "NG"
    if "planned_cars" not in campaign.campaign_metadata:
        existing_jobs = await session.scalar(
            select(func.count(CampaignAssignment.id)).where(
                CampaignAssignment.campaign_id == campaign.id
            )
        )
        campaign.campaign_metadata = {
            **campaign.campaign_metadata,
            "planned_cars": max(existing_jobs or 0, 1),
        }
    at = financial_at or campaign.start_at - timedelta(days=8)
    gross = campaign.budget_amount
    net = (gross / Decimal("1.075")).quantize(Decimal("0.01"))
    tax = gross - net
    lines = [
        {
            "code": "media",
            "description": "Vehicle advertising on the agreed routes",
            "kind": "media",
            "amount": str(net),
        }
    ]
    request = CommercialQuoteRequest(
        campaign_id=campaign.id,
        organization_id=campaign.organization_id,
        source="in_platform",
        request_details={"notes": "Please quote for weekday visibility around the selected areas."},
        requested_by_user_id=advertiser.id,
        requested_at=at,
    )
    session.add(request)
    await session.flush()
    common = dict(
        campaign_id=campaign.id,
        organization_id=campaign.organization_id,
        quote_reference=f"TX-{campaign.id.hex[:8].upper()}",
        currency="NGN",
        line_items=lines,
        production_scope={
            "vehicle_count": campaign.campaign_metadata["planned_cars"],
            "campaign_start_date": campaign.start_at.astimezone(ZoneInfo("Africa/Lagos"))
            .date()
            .isoformat(),
            "campaign_end_date": campaign.end_at.astimezone(ZoneInfo("Africa/Lagos"))
            .date()
            .isoformat(),
        },
        production_cost_amount=Decimal("0"),
        payment_class="standard_prepaid",
        payment_terms={"notes": "Payment before printing and installation."},
        standard_production_wait_hours=24,
        net_amount=net,
        tax_rate=Decimal("0.075"),
        tax_amount=tax,
        gross_amount=gross,
    )
    quote = CommercialQuotationRevision(
        quote_request_id=request.id,
        revision_number=1,
        created_by_user_id=admin.id,
        created_at=at + timedelta(hours=1),
        **common,
    )
    session.add(quote)
    await session.flush()
    if not accept_terms:
        return
    terms = CommercialTerms(
        quotation_revision_id=quote.id,
        quotation_revision_number=1,
        acceptance_method="in_platform",
        accepted_by_user_id=advertiser.id,
        recorded_by_user_id=advertiser.id,
        accepted_at=at + timedelta(hours=2),
        created_at=at + timedelta(hours=2),
        **common,
    )
    session.add(terms)
    await session.flush()
    funded_amount = (gross * funding_fraction).quantize(Decimal("0.01"))
    if funded_amount > 0:
        receipt = PaymentReceipt(
            organization_id=campaign.organization_id,
            method="manual_transfer",
            provider="bank_transfer",
            external_transaction_id=f"TRX-{campaign.id.hex[:12].upper()}",
            amount=funded_amount,
            currency="NGN",
            payer_name=organization.name,
            evidence_reference="Transfer advice received by Finance.",
            observed_by_user_id=admin.id,
            observed_at=at + timedelta(hours=3),
        )
        session.add(receipt)
        await session.flush()
        for i, state in enumerate(("recorded", "confirmed")):
            session.add(
                ReceiptLifecycleEvent(
                    receipt_id=receipt.id,
                    status=state,
                    sequence_number=i + 1,
                    actor_user_id=admin.id,
                    reason="Transfer amount matches the accepted quotation."
                    if funding_fraction == 1
                    else "First instalment received; the balance is due before printing.",
                    occurred_at=at + timedelta(hours=3 + i),
                )
            )
        allocation = ReceiptAllocation(
            receipt_id=receipt.id,
            commercial_terms_id=terms.id,
            amount=funded_amount,
            currency="NGN",
            allocation_source="manual",
            allocated_by_user_id=admin.id,
            allocated_at=at + timedelta(hours=6),
        )
        session.add(allocation)
        if production:
            auth = CampaignFinancialAuthorization(
                campaign_id=campaign.id,
                commercial_terms_id=terms.id,
                revision_number=1,
                authority_type="prepaid_cash",
                currency="NGN",
                authorized_amount=gross,
                funded_cash_amount=gross,
                max_driver_liability=gross,
                effective_from=at + timedelta(hours=6),
                created_by_user_id=admin.id,
                reason="Full payment received for the agreed routes.",
                created_at=at + timedelta(hours=6),
            )
            session.add(auth)
            await session.flush()
            session.add(
                FinancialAuthorizationAllocation(
                    authorization_id=auth.id, receipt_allocation_id=allocation.id, amount=gross
                )
            )
            session.add(
                ProductionStart(
                    campaign_id=campaign.id,
                    authorization_id=auth.id,
                    authority_basis="standard_window_elapsed",
                    fully_funded_at=at + timedelta(hours=6),
                    started_by_user_id=admin.id,
                    started_at=at + timedelta(days=2),
                )
            )
    issuer = await session.scalar(
        select(InvoiceIssuerProfile).where(
            InvoiceIssuerProfile.external_input_reference
            == SYNTHETIC_ISSUER_FACTS["external_input_reference"]
        )
    )
    if issuer is None:
        issuer = InvoiceIssuerProfile(
            **SYNTHETIC_ISSUER_FACTS,
            verification_status="synthetic",
            recorded_by_user_id=admin.id,
            recorded_at=at,
        )
        session.add(issuer)
        await session.flush()
    # Issued invoices are immutable, and the seed reaches campaigns out of date order, so
    # invoices are written together at the end, numbered in issue-date order.
    session.info.setdefault(SEED_PLANNED_INVOICES, []).append(
        Invoice(
            commercial_terms_id=terms.id,
            campaign_id=campaign.id,
            organization_id=campaign.organization_id,
            issuer_profile_id=issuer.id,
            status="issued",
            customer_snapshot=_customer_snapshot(organization),
            issuer_snapshot=issuer_snapshot(issuer, synthetic_test_authority=True),
            line_items=lines,
            currency="NGN",
            net_amount=net,
            tax_rate=Decimal("0.075"),
            tax_amount=tax,
            gross_amount=gross,
            # Cardvert issues the invoice when the terms are accepted (owner, 3 Dec 2026).
            created_by_user_id=None,
            issued_by_user_id=None,
            issued_at=terms.accepted_at,
            created_at=terms.accepted_at,
        )
    )


async def write_planned_seed_invoices(session) -> None:
    """Write the seed's invoices, numbered by issue date in their issue year (as issuing does)."""
    from app.models.billing import InvoiceNumberSequence
    from app.services.billing.invoices import LAGOS_TZ, _acquire_invoice_number_lock

    planned = session.info.pop(SEED_PLANNED_INVOICES, [])
    for invoice in sorted(
        planned, key=lambda row: (row.issued_at or row.created_at, str(row.campaign_id))
    ):
        if invoice.issued_at is not None:
            year = invoice.issued_at.astimezone(LAGOS_TZ).year
            await _acquire_invoice_number_lock(session, "TXM", year)
            sequence = await session.scalar(
                select(InvoiceNumberSequence)
                .where(
                    InvoiceNumberSequence.number_prefix == "TXM",
                    InvoiceNumberSequence.calendar_year == year,
                )
                .with_for_update()
            )
            if sequence is None:
                sequence = InvoiceNumberSequence(
                    number_prefix="TXM", calendar_year=year, next_number=1
                )
                session.add(sequence)
                await session.flush()
            invoice.invoice_number = f"TXM-{year}-{sequence.next_number:06d}"
            sequence.next_number += 1
        session.add(invoice)
        await session.flush()


class StartAuthorityGraph(Protocol):
    @property
    def driver(self) -> User: ...

    @property
    def admin(self) -> User: ...

    @property
    def advertiser(self) -> User: ...

    @property
    def driver_profile(self) -> DriverProfile: ...

    @property
    def assignment(self) -> CampaignAssignment: ...

    @property
    def campaign(self) -> Campaign: ...

    @property
    def vehicle(self) -> Vehicle: ...


class SeedStartAuthorityGraph(NamedTuple):
    driver: User
    admin: User
    advertiser: User
    driver_profile: DriverProfile
    assignment: CampaignAssignment
    campaign: Campaign
    vehicle: Vehicle


def require_seed_value[T](value: T | None, label: str) -> T:
    if value is None:
        raise ValueError(f"Expected demo {label} is missing")
    return value


# Each demo applicant's plate, and whether its documents are pictures kept in assets/.
APPLICANT_CARS = {
    "ayodele.bakare@demo.mobility.local": ("ABJ-603-MR", True),
    "nneka.umeh@demo.mobility.local": ("ABJ-604-NU", False),
    "suleiman.idris@demo.mobility.local": ("ABJ-605-SI", False),
}


async def ensure_applicant_review(session, *, application, person, stage, staff, settings):
    from app.seeds.history import initial_action_history

    with initial_action_history(session, application.created_at + timedelta(days=1)) as clock:
        await _ensure_applicant_review(
            session,
            application=application,
            person=person,
            stage=stage,
            staff=staff,
            settings=settings,
            clock=clock,
        )


async def _ensure_applicant_review(session, *, application, person, stage, staff, settings, clock):
    from app.schemas.driver_onboarding import (
        PersonPayeeReviewDecisionCreate,
        PersonPayeeSubmissionCreate,
    )
    from app.services.driver_applications import (
        _access_token_value,
        issue_driver_application_access,
    )
    from app.services.driver_onboarding import (
        review_application_person_payee,
        submit_application_person_payee,
    )
    from app.services.kyc import reveal_driver_nin
    from app.services.payees import (
        read_verified_bank_account,
        verify_bank_account_version_for_payout,
    )
    from app.services.stored_files import issue_admin_file_download

    current = await session.scalar(
        select(DriverKycSubmission).where(
            DriverKycSubmission.driver_profile_id == application.driver_profile_id
        )
    )
    if stage == "not_submitted" or current is not None:
        return
    access = await issue_driver_application_access(
        session, application=application, settings=settings
    )
    if access is None:
        raise ValueError("Expected demo applicant access token is missing")
    token = _access_token_value(access, settings)
    crypto = EnvelopeCryptoProvider(
        keys=settings.payout_crypto_keys, active_key_version=settings.payout_crypto_key_version
    )
    clock[0] += timedelta(hours=1)
    files = {}
    for kind in ("driver_license", "driver_photo"):
        stored = await managed_seed_image(
            session,
            settings=settings,
            subject=person,
            label=f"{person.full_name.lower().replace(' ', '-')}-{kind.replace('_', '-')}",
            purpose=FilePurpose.DRIVER_KYC.value,
            identity=str(application.id),
            at=clock[0],
        )
        files[kind] = stored.id
    clock[0] += timedelta(hours=1)
    bank_check = await check_account_name(
        user_id=application.user_id,
        bank_code="058",
        account_number="0000000000",
        adapter=BankAdapter(),
        settings=settings,
    )
    view = await submit_application_person_payee(
        session,
        settings=settings,
        crypto=crypto,
        payload=PersonPayeeSubmissionCreate(
            application_access_token=SecretStr(token),
            client_request_id=uuid5(application.id, "person-payee"),
            nin=SecretStr("00000000000"),
            account_name=SecretStr(person.full_name),
            account_number=SecretStr("0000000000"),
            bank_code=SecretStr("058"),
            driver_license_file_id=files["driver_license"],
            driver_photo_file_id=files["driver_photo"],
            agreement_version=DRIVER_AGREEMENT_VERSION,
            agreement_accepted=True,
            bank_check_receipt=SecretStr(bank_check.bank_check_receipt),
        ),
    )
    if view.submission is None:
        raise ValueError("Expected demo person/payee submission is missing")
    # Staff only review a complete application, so the car goes in before anyone decides.
    await _ensure_applicant_vehicle(
        session,
        application=application,
        person=person,
        token=token,
        settings=settings,
        clock=clock,
    )
    if stage == "pending_review":
        return
    clock[0] += timedelta(hours=1)
    if stage == "approved":
        assert view.submission.bank_account_version_id is not None
        await verify_bank_account_version_for_payout(
            session,
            bank_account_version_id=view.submission.bank_account_version_id,
            verification_reference=f"BNK-{application.id.hex.upper()}",
            actor_user_id=staff[0].id,
        )
        await reveal_driver_nin(
            session,
            submission_id=view.submission.id,
            actor_user_id=staff[2].id,
            purpose="person_payee_approval",
            crypto=crypto,
        )
        await read_verified_bank_account(
            session,
            bank_account_version_id=view.submission.bank_account_version_id,
            actor_user_id=staff[2].id,
            purpose="person_payee_approval",
            crypto=crypto,
        )
        for file_id in files.values():
            await issue_admin_file_download(
                session,
                actor_user_id=staff[2].id,
                file_id=file_id,
                access_purpose="kyc_review",
                reason=f"person_payee_approval:{view.submission.id}",
                storage=build_storage_provider(settings),
                settings=settings,
            )
    await review_application_person_payee(
        session,
        settings=settings,
        application_id=application.id,
        actor_user_id=staff[2].id,
        payload=PersonPayeeReviewDecisionCreate(
            submission_id=view.submission.id,
            client_request_id=uuid5(application.id, "person-review"),
            decision=KycSubmissionStatus(stage),
            reason_code=KycReviewReason.COMPLETE_CURRENT_EVIDENCE
            if stage == "approved"
            else KycReviewReason.UNREADABLE_EVIDENCE,
            identity_match_confirmed=stage == "approved",
            bank_account_match_confirmed=stage == "approved",
            documents_readable_confirmed=stage == "approved",
        ),
    )
    if stage == "rejected":
        from app.models.driver_application import DriverApplicationStatus
        from app.services.driver_applications import terminalize_driver_application

        await terminalize_driver_application(
            session,
            application=application,
            terminal_status=DriverApplicationStatus.REJECTED,
            actor_user_id=staff[2].id,
            source_entity_type="driver_kyc_submission",
            source_entity_id=view.submission.id,
        )
        person.status = "disabled"


async def _ensure_applicant_vehicle(session, *, application, person, token, settings, clock):
    from app.schemas.driver_onboarding import (
        ApplicantVehicleSubmissionCreate,
    )
    from app.services.vehicle_onboarding import (
        submit_application_vehicle,
    )

    clock[0] += timedelta(hours=1)
    files = {}
    plate_number, pictured = APPLICANT_CARS[person.email]
    for kind in ("registration", "insurance", "vehicle_photo"):
        stored = await managed_seed_image(
            session,
            settings=settings,
            subject=person,
            label=f"{person.full_name.lower().replace(' ', '-')}-{kind.replace('_', '-')}",
            purpose=FilePurpose.VEHICLE_EVIDENCE.value,
            identity=str(application.id),
            at=clock[0],
            data=None if pictured else synthetic_driver_document(person, kind),
        )
        files[kind] = stored.id
    clock[0] += timedelta(hours=1)
    view = await submit_application_vehicle(
        session,
        settings=settings,
        payload=ApplicantVehicleSubmissionCreate(
            application_access_token=SecretStr(token),
            client_request_id=uuid5(application.id, "vehicle"),
            plate_number=plate_number,
            plate_country_code="NG",
            vehicle_type=VehicleType.CAR,
            make="Toyota",
            model="Corolla",
            year=2020,
            color="White",
            registration_file_id=files["registration"],
            insurance_file_id=files["insurance"],
            vehicle_photo_file_id=files["vehicle_photo"],
        ),
    )
    if view.submission is None:
        raise ValueError("Expected demo vehicle submission is missing")


def synthetic_driver_document(driver, kind):
    from PIL import Image, ImageDraw

    image = Image.new("RGB", (640, 360), "#eef3f7")
    draw = ImageDraw.Draw(image)
    draw.rectangle((18, 18, 622, 342), outline="#253b53", width=4)
    draw.text((40, 44), "CARDVERT DEMO SAMPLE", fill="#253b53", font_size=26)
    draw.text((40, 110), kind.replace("_", " ").title(), fill="#253b53", font_size=24)
    draw.text((40, 168), driver.full_name, fill="#253b53", font_size=22)
    draw.text((40, 222), f"Sample reference {driver.id.hex[:12]}", fill="#253b53", font_size=17)
    draw.text((40, 276), "Fictional record for product testing", fill="#253b53", font_size=17)
    output = io.BytesIO()
    image.save(output, format="PNG")
    return output.getvalue()


async def ensure_demo_documents(session, *, driver, profile, vehicle, reviewer, settings):
    """Submit and approve fictional person, bank and vehicle evidence; a fleet's driver
    sends no bank account."""
    primary_driver = driver.email == "driver@demo.mobility.local"
    from app.schemas.driver_onboarding import (
        DocumentReviewRead,
        PersonPayeeReviewDecisionCreate,
        VehicleReviewDecisionCreate,
    )
    from app.services.driver_onboarding import review_application_person_payee
    from app.services.kyc import reveal_driver_nin, submit_driver_kyc, submit_vehicle_evidence
    from app.services.payees import read_verified_bank_account
    from app.services.stored_files import issue_admin_file_download
    from app.services.vehicle_onboarding import review_application_vehicle

    crypto = EnvelopeCryptoProvider(
        keys=settings.payout_crypto_keys, active_key_version=settings.payout_crypto_key_version
    )
    valid_until = datetime.now(UTC) + timedelta(days=90)
    # Document expiry dates are Nigeria dates; a UTC date can end before valid_until.
    expires_on = valid_until.astimezone(ZoneInfo("Africa/Lagos")).date()

    async def documents(kinds, purpose):
        return {
            kind: (
                await managed_seed_image(
                    session,
                    settings=settings,
                    subject=driver,
                    label=(f"emeka-nwankwo-{kind.replace('_', '-')}" if primary_driver else kind),
                    purpose=purpose,
                    identity="primary-demo-documents",
                    data=None if primary_driver else synthetic_driver_document(driver, kind),
                )
            ).id
            for kind in kinds
        }

    async def read_files(files, reason):
        for file_id in files.values():
            await issue_admin_file_download(
                session,
                actor_user_id=reviewer.id,
                file_id=file_id,
                access_purpose="kyc_review",
                reason=reason,
                storage=build_storage_provider(settings),
                settings=settings,
            )

    if not await session.scalar(
        select(DriverKycSubmission.id).where(DriverKycSubmission.driver_profile_id == profile.id)
    ):
        bank = await session.scalar(
            select(PayeeBankAccountVersion)
            .join(PayeeBankAccount)
            .join(Payee)
            .where(Payee.subject_id == profile.id, Payee.tenant_id == driver.id)
            .order_by(PayeeBankAccountVersion.version.desc())
            .limit(1)
        )
        if profile.fleet_id is None:
            bank = require_seed_value(bank, "driver bank account")
        files = await documents(("driver_license", "driver_photo"), FilePurpose.DRIVER_KYC.value)
        view = await submit_driver_kyc(
            session,
            actor_user_id=driver.id,
            client_request_id=uuid5(driver.id, "primary-demo-person"),
            nin="00000000000",
            bank_account_version_id=bank.id if bank else None,
            document_file_ids=files,
            crypto=crypto,
            settings=settings,
            agreement_version=DRIVER_AGREEMENT_VERSION,
            agreement_accepted=True,
        )
        await reveal_driver_nin(
            session,
            submission_id=view.submission.id,
            actor_user_id=reviewer.id,
            purpose="person_payee_approval",
            crypto=crypto,
        )
        if bank:
            await read_verified_bank_account(
                session,
                bank_account_version_id=bank.id,
                actor_user_id=reviewer.id,
                purpose="person_payee_approval",
                crypto=crypto,
            )
        await read_files(files, f"person_payee_approval:{view.submission.id}")
        await review_application_person_payee(
            session,
            settings=settings,
            driver_profile_id=profile.id,
            actor_user_id=reviewer.id,
            payload=PersonPayeeReviewDecisionCreate(
                submission_id=view.submission.id,
                client_request_id=uuid5(driver.id, "primary-demo-person-review"),
                decision=KycSubmissionStatus.APPROVED,
                reason_code=KycReviewReason.COMPLETE_CURRENT_EVIDENCE,
                identity_match_confirmed=True,
                bank_account_match_confirmed=True if bank else None,
                documents_readable_confirmed=True,
                document_reviews={
                    kind: DocumentReviewRead(
                        status="accepted",
                        expires_on=expires_on if kind == "driver_license" else None,
                    )
                    for kind in files
                },
            ),
        )
    if not await session.scalar(
        select(VehicleEvidenceSubmission.id).where(
            VehicleEvidenceSubmission.vehicle_id == vehicle.id
        )
    ):
        files = await documents(
            ("registration", "insurance", "vehicle_photo"), FilePurpose.VEHICLE_EVIDENCE.value
        )
        view = await submit_vehicle_evidence(
            session,
            actor_user_id=driver.id,
            vehicle_id=vehicle.id,
            client_request_id=uuid5(driver.id, "primary-demo-vehicle"),
            document_file_ids=files,
            settings=settings,
        )
        await read_files(files, f"vehicle_approval:{view.submission.id}")
        await review_application_vehicle(
            session,
            settings=settings,
            driver_profile_id=profile.id,
            vehicle_id=vehicle.id,
            submission_id=view.submission.id,
            actor_user_id=reviewer.id,
            payload=VehicleReviewDecisionCreate(
                client_request_id=uuid5(driver.id, "primary-demo-vehicle-review"),
                decision=KycSubmissionStatus.APPROVED,
                reason_code=VehicleReviewReason.COMPLETE_CURRENT_EVIDENCE,
                owner_match_confirmed=True,
                vehicle_identity_confirmed=True,
                roadworthy_confirmed=True,
                pilot_car_confirmed=True,
                documents_readable_confirmed=True,
                valid_until=valid_until,
                document_reviews={
                    kind: DocumentReviewRead(
                        status="accepted",
                        expires_on=expires_on if kind == "insurance" else None,
                    )
                    for kind in files
                },
            ),
        )


async def ensure_demo_verified_bank(
    session, *, owner, subject, admin, settings, verified_at, payee_type="driver"
):
    """A checked account in the owner's name: a driver's own (their profile), or a fleet's."""
    if not await session.scalar(
        select(Payee.id).where(
            Payee.tenant_id == owner.id,
            Payee.payee_type == payee_type,
            Payee.subject_id == subject.id,
        )
    ):
        payee = Payee(
            tenant_id=owner.id,
            payee_type=payee_type,
            subject_id=subject.id,
            created_by_user_id=admin.id,
        )
        session.add(payee)
        await session.flush()
        payee_version = PayeeVersion(
            payee_id=payee.id,
            version=1,
            payee_type=payee_type,
            subject_id=subject.id,
            created_by_user_id=admin.id,
        )
        bank = PayeeBankAccount(payee_id=payee.id, created_by_user_id=admin.id)
        session.add_all([payee_version, bank])
        await session.flush()
        crypto = EnvelopeCryptoProvider(
            keys=settings.payout_crypto_keys, active_key_version=settings.payout_crypto_key_version
        )
        bank_envelope = crypto.encrypt(
            json.dumps(
                {
                    "account_name": subject.name if payee_type == "fleet" else owner.full_name,
                    "account_number": "0000000000",
                    "bank_code": "999",
                }
            ).encode(),
            AssociatedData(
                tenant_id=owner.id, record_id=bank.id, field_name="bank_account.details"
            ),
        )
        bank_version = PayeeBankAccountVersion(
            bank_account_id=bank.id,
            payee_version_id=payee_version.id,
            version=1,
            encrypted_details=bank_envelope.to_mapping(),
            encryption_algorithm="AES-256-GCM",
            encryption_key_version=bank_envelope.key_version,
            verification_reference_sha256=hashlib.sha256(bank.id.bytes).hexdigest(),
            verified_at=verified_at,
            verified_by_user_id=admin.id,
        )
        session.add(bank_version)
        await session.flush()
        from app.models.payee import PayeeBankAccountPayoutVerification

        session.add(
            PayeeBankAccountPayoutVerification(
                bank_account_version_id=bank_version.id,
                verification_reference_sha256=bank_version.verification_reference_sha256,
                verified_by_user_id=admin.id,
                created_at=verified_at,
            )
        )


async def ensure_demo_fleet(session, *, admin, settings):
    """A fleet whose agreement and bank account are done, and its owner's login."""
    from app.seeds.demo import upsert_user

    owner = await upsert_user(
        session,
        email="fleet@demo.mobility.local",
        password="LagosRoutes2026!",
        full_name="Adaobi Ekwueme",
        role=UserRole.FLEET_OWNER,
        settings=settings,
    )
    fleet = await session.scalar(select(Fleet).where(Fleet.owner_user_id == owner.id))
    if fleet is None:
        now = datetime.now(UTC)
        fleet = await create_fleet(session, owner=owner, name="Sunrise Cabs")
        fleet.agreement_version, fleet.agreement_accepted_at = FLEET_AGREEMENT_VERSION, now
        fleet.status = FleetStatus.ACTIVE.value
        await ensure_demo_verified_bank(
            session,
            owner=owner,
            subject=fleet,
            admin=admin,
            settings=settings,
            verified_at=now,
            payee_type="fleet",
        )
    return fleet


async def ensure_demo_start_authority(
    session: AsyncSession, *, graph: StartAuthorityGraph, settings: Settings
) -> None:
    from app.seeds.demo import ensure_seed_allowed

    ensure_seed_allowed(
        settings.model_copy(
            update={"database_url": settings.database_url or str(session.get_bind().url)}
        )
    )
    accepted_at = require_seed_value(graph.assignment.accepted_at, "assignment acceptance date")
    activated_at = require_seed_value(graph.assignment.activated_at, "assignment activation date")
    driver, admin, advertiser = graph.driver, graph.admin, graph.advertiser
    from app.models.user import User

    operations = await session.scalar(
        select(User).where(User.email == "ibrahim.danjuma@terraxmedia.com")
    )
    finance = await session.scalar(select(User).where(User.email == "hauwa.sani@terraxmedia.com"))
    compliance = await session.scalar(
        select(User).where(User.email == "olumide.fashola@terraxmedia.com")
    )
    admin = operations or admin
    profile, assignment, campaign, vehicle = (
        graph.driver_profile,
        graph.assignment,
        graph.campaign,
        graph.vehicle,
    )
    now = datetime.now(UTC)
    await ensure_weekly_terms(
        session,
        campaign=campaign,
        assignment=assignment,
        profile=profile,
        admin=admin,
        advertiser=advertiser,
        settings=settings,
    )
    await seed_campaign_financials(
        session, campaign=campaign, admin=finance or admin, advertiser=advertiser
    )

    if profile.fleet_id is None:
        await ensure_demo_verified_bank(
            session,
            owner=driver,
            subject=profile,
            admin=finance or admin,
            settings=settings,
            verified_at=accepted_at,
        )
    if driver.email == "driver@demo.mobility.local":
        from app.seeds.history import initial_action_history

        with initial_action_history(session, accepted_at):
            await ensure_demo_documents(
                session,
                driver=driver,
                profile=profile,
                vehicle=vehicle,
                reviewer=compliance or admin,
                settings=settings,
            )
    image_revision = (
        await session.scalar(
            select(func.max(InstallationEvidenceSubmission.revision)).where(
                InstallationEvidenceSubmission.assignment_id == assignment.id
            )
        )
        or 0
    ) + 1

    evidence_step = (activated_at - accepted_at) / 4
    captured_at = accepted_at + evidence_step
    submitted_at = captured_at + evidence_step
    reviewed_at = submitted_at + evidence_step

    async def managed_image(label):
        return await managed_seed_image(
            session,
            settings=settings,
            subject=driver,
            label=label,
            purpose=FilePurpose.INSTALLATION_EVIDENCE.value,
            identity=f"{assignment.id}:{image_revision}",
            at=captured_at,
        )

    evidence = await session.scalar(
        select(InstallationEvidenceSubmission)
        .where(
            InstallationEvidenceSubmission.assignment_id == assignment.id,
            InstallationEvidenceSubmission.status == InstallationEvidenceStatus.APPROVED.value,
        )
        .order_by(InstallationEvidenceSubmission.revision.desc())
        .limit(1)
    )
    if (
        evidence is None
        or evidence.approved_until is None
        or evidence.approved_until.replace(tzinfo=UTC) <= now + timedelta(days=30)
    ):
        installation_file = await managed_image("front")
        device_id = uuid4()
        evidence = InstallationEvidenceSubmission(
            assignment_id=assignment.id,
            campaign_id=campaign.id,
            creative_id=UUID(
                require_seed_value(assignment.offer_terms, "frozen offer terms")["creative"]["id"]
            ),
            driver_profile_id=profile.id,
            vehicle_id=vehicle.id,
            submitted_by_user_id=driver.id,
            reviewed_by_user_id=(compliance or admin).id,
            revision=(
                await session.scalar(
                    select(func.max(InstallationEvidenceSubmission.revision)).where(
                        InstallationEvidenceSubmission.assignment_id == assignment.id
                    )
                )
                or 0
            )
            + 1,
            client_request_id=uuid4(),
            request_fingerprint="d" * 64,
            device_id=device_id,
            captured_at=captured_at,
            required_views=list(INSTALLATION_EVIDENCE_VIEWS),
            status=InstallationEvidenceStatus.APPROVED.value,
            reviewed_at=reviewed_at,
            approved_until=now + timedelta(days=45),
            evidence_metadata={"demo_synthetic": True},
            submitted_at=submitted_at,
        )
        session.add(evidence)
        await session.flush()
        for index, view in enumerate(evidence.required_views):
            image_file = installation_file if index == 0 else await managed_image(view)
            session.add(
                InstallationEvidencePhoto(
                    submission_id=evidence.id, view_code=view, stored_file_id=image_file.id
                )
            )

    await ensure_weekly_terms(
        session,
        campaign=campaign,
        assignment=assignment,
        profile=profile,
        admin=admin,
        advertiser=advertiser,
        settings=settings,
    )
    await seed_campaign_financials(
        session, campaign=campaign, admin=finance or admin, advertiser=advertiser
    )
    reservation = await reserve_assignment_liability(
        session, assignment_id=assignment.id, actor_user_id=admin.id
    )
    assert reservation.status == "reserved"

    activation = await session.scalar(
        select(CampaignActivationEvent)
        .where(
            CampaignActivationEvent.assignment_id == assignment.id,
            CampaignActivationEvent.event_type == CampaignActivationEventType.ACTIVATED.value,
        )
        .order_by(CampaignActivationEvent.occurred_at.desc(), CampaignActivationEvent.id.desc())
        .limit(1)
    )
    if activation is None or "activation_snapshot" not in activation.event_metadata:
        binding = require_seed_value(
            await session.scalar(
                select(AssignmentRuleBinding).where(
                    AssignmentRuleBinding.assignment_id == assignment.id
                )
            ),
            "assignment rule binding",
        )
        production = require_seed_value(
            await session.scalar(
                select(ProductionStart).where(ProductionStart.campaign_id == campaign.id)
            ),
            "production start",
        )
        activated_at = assignment.activated_at
        assert activated_at
        if activated_at.tzinfo is None:
            activated_at = activated_at.replace(tzinfo=UTC)
        else:
            activated_at = activated_at.astimezone(UTC)
        snapshot = {
            "version": "assignment-activation-v1",
            "assignment_id": str(assignment.id),
            "campaign_id": str(campaign.id),
            "driver_profile_id": str(profile.id),
            "vehicle_id": str(vehicle.id),
            "offer_terms_sha256": assignment.offer_terms_sha256,
            "activated_at": activated_at.isoformat(),
            "creative_id": str(evidence.creative_id),
            "installation_evidence_submission_id": str(evidence.id),
            "installation_evidence_revision": evidence.revision,
            "assignment_rule_binding_id": str(binding.id),
            "liability_reservation_id": str(reservation.id),
            "financial_authorization_id": str(reservation.authorization_id),
            "production_start_id": str(production.id),
            "demo_synthetic": True,
        }
        canonical = json.dumps(snapshot, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
        session.add(
            CampaignActivationEvent(
                assignment_id=assignment.id,
                actor_user_id=admin.id,
                event_type=CampaignActivationEventType.ACTIVATED.value,
                previous_status="accepted",
                new_status="active",
                occurred_at=activated_at,
                event_metadata={
                    "activation_snapshot": snapshot,
                    "activation_snapshot_sha256": hashlib.sha256(canonical.encode()).hexdigest(),
                    "demo_synthetic": True,
                },
                offer_terms_sha256=assignment.offer_terms_sha256,
            )
        )
    await session.flush()
    if assignment.status == "active":
        await ensure_current_activation_snapshot(session, assignment=assignment, lock=True)


async def ensure_job_driver_documents(session, *, reviewer, settings):
    from app.seeds.history import initial_action_history

    rows = await session.execute(
        select(User, DriverProfile, Vehicle, func.min(Campaign.start_at))
        .join(DriverProfile, DriverProfile.user_id == User.id)
        .join(CampaignAssignment, CampaignAssignment.driver_profile_id == DriverProfile.id)
        .join(Vehicle, Vehicle.id == CampaignAssignment.vehicle_id)
        .join(Campaign, Campaign.id == CampaignAssignment.campaign_id)
        .where(
            User.id.in_(session.info.get("demo_seed_user_ids", set())),
            Campaign.campaign_metadata["demo"].as_boolean().is_(True),
        )
        .group_by(User.id, DriverProfile.id, Vehicle.id)
        .order_by(User.id, Vehicle.id)
    )
    for driver, profile, vehicle, first_job in rows:
        recorded = (first_job or datetime.now(UTC)) - timedelta(days=2)
        with initial_action_history(session, recorded):
            if profile.fleet_id is None:
                await ensure_demo_verified_bank(
                    session,
                    owner=driver,
                    subject=profile,
                    admin=reviewer,
                    settings=settings,
                    verified_at=recorded,
                )
            await ensure_demo_documents(
                session,
                driver=driver,
                profile=profile,
                vehicle=vehicle,
                reviewer=reviewer,
                settings=settings,
            )
