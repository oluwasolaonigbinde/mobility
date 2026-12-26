"""One running campaign with a car on the road, and the steps of a new design (D236)."""

import asyncio
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import UUID, uuid4

from conftest import (
    auth_headers,
    create_test_campaign_creative,
    create_test_driver_profile,
    create_test_user,
    create_test_vehicle,
)
from database_guards import lift_guards
from fleet_fixtures import staff
from sqlalchemy import func, select, update
from test_campaign_assignments import (
    PASSWORD,
    create_assignment_ready_graph,
    create_postgres_offer,
)
from test_installation_evidence import evidence_payload
from test_invoices import _issuer
from test_payment_checkout import _deliver, _paystack_result
from test_receipt_allocations import _accepted_terms
from test_req314_money_fixes import _pay

from app.jobs.payment_gateway import sweep_payment_gateway_events
from app.models.billing import (
    CommercialTerms,
    Invoice,
    IssuerVerificationStatus,
    PaymentCheckoutIntent,
    PaymentClass,
    PaymentReceipt,
)
from app.models.campaign import Campaign, CampaignCreative, CampaignStatus, CreativeStatus
from app.models.campaign_assignment import CampaignAssignment
from app.models.driver import DriverOnboardingStatus
from app.models.stored_file import (
    FilePurpose,
    FileScanStatus,
    FileUploadIntent,
    StoredFile,
    UploadIntentStatus,
)
from app.models.user import UserRole
from app.models.vehicle import VehicleStatus
from app.services.billing.authority import (
    record_approved_credit_authorization,
    record_expedited_production_waiver,
    record_prepaid_cash_authorization,
    record_production_start,
)
from app.services.billing.common import (
    EXPEDITED_WAIVER_WORDING,
    EXPEDITED_WAIVER_WORDING_HASH,
    EXPEDITED_WAIVER_WORDING_VERSION,
)

API = "/api/v1"
PRICE = [
    {"code": "PRINTING", "description": "Printing", "kind": "production", "amount": "70.00"},
    {"code": "FITTING", "description": "Fitting", "kind": "production", "amount": "30.00"},
]


class World:
    """An approved campaign on design A, its production started and one job accepted."""

    def __init__(
        self,
        client,
        maker,
        settings,
        *,
        credit: bool = False,
        produced: bool = True,
        end_at: datetime | None = None,
        quotation: dict | None = None,
    ):
        self.client, self.maker, self.settings = client, maker, settings
        now = datetime.now(UTC)
        self.admin, self.campaign, driver, profile, vehicle = create_assignment_ready_graph(
            maker,
            campaign_status=CampaignStatus.DRAFT,
            start_at=now - timedelta(hours=1),
            end_at=end_at or now + timedelta(days=30),
        )
        self.design_a = UUID(self.campaign.campaign_metadata["_test_creative_id"])
        self.owner_id = self.campaign.created_by_user_id
        self.organization = SimpleNamespace(id=self.campaign.organization_id)
        self.owner = auth_headers(client, "advertiser@example.com", PASSWORD)
        self.operations = staff(client, maker, "operations")
        self.compliance = staff(client, maker, "compliance")
        self.finance = staff(client, maker, "finance")
        self.set(Campaign, self.campaign.id, budget_amount=1000000)
        own = f"{API}/advertiser/campaigns/{self.campaign.id}/submit"
        self.ok(client.post(own, headers=self.owner))
        approve = f"{API}/admin/campaigns/{self.campaign.id}/approve"
        self.ok(client.post(approve, headers=self.operations))
        self.run(self._fund(credit, quotation or {}))
        if produced:
            self.start_production()
        self.job = self._job(driver, profile, vehicle)

    def run(self, work):
        async def go():
            async with self.maker() as session:
                result = await work(session)
                await session.commit()
                return result

        return asyncio.run(go())

    def rewrite(self, statement) -> None:
        """Change what is stored directly, past the database's own protection."""

        async def write(session):
            await lift_guards(session, statement.table)
            await session.execute(statement)

        self.run(write)

    def set(self, model, row_id, **values) -> None:
        self.rewrite(update(model).where(model.id == row_id).values(**values))

    def _fund(self, credit: bool, quotation: dict):
        """The campaign's own price, paid, or on company credit; and driver pay approved."""

        async def work(session):
            await _issuer(
                session,
                self.admin,
                IssuerVerificationStatus.SYNTHETIC,
                "DESIGN-TEST",
                self.settings,
            )
            self.settings.invoice_issuer_external_input_reference = "DESIGN-TEST"
            limits = {"campaign_id": self.campaign.id, "actor_user_id": self.admin.id}
            terms = await _accepted_terms(
                session,
                campaign=self.campaign,
                admin=self.admin,
                owner=SimpleNamespace(id=self.owner_id),
                reference="CAMPAIGN-PRICE",
                amount="1000000.00",
                payment_class=PaymentClass.APPROVED_CORPORATE_CREDIT
                if credit
                else PaymentClass.STANDARD_PREPAID,
                issued=True,
                **quotation,
            )
            self.campaign_terms = terms.id
            if credit:
                await record_approved_credit_authorization(
                    session,
                    credit_limit="1000000.00",
                    max_driver_liability="900000.00",
                    due_at=datetime.now(UTC) + timedelta(days=30),
                    credit_terms={"synthetic": True},
                    reason="Company credit",
                    **limits,
                )
                return
            await self._transfer(session, terms, str(terms.gross_amount))
            await record_prepaid_cash_authorization(
                session, max_driver_liability="900000.00", reason="Driver pay", **limits
            )
            self.waiver = await record_expedited_production_waiver(
                session,
                campaign_id=self.campaign.id,
                actor_user_id=self.owner_id,
                wording_version=EXPEDITED_WAIVER_WORDING_VERSION,
                accepted_wording=EXPEDITED_WAIVER_WORDING,
                accepted_wording_hash=EXPEDITED_WAIVER_WORDING_HASH,
            )

        return work

    def start_production(self) -> None:
        waiver = getattr(self, "waiver", None)
        self.run(
            lambda session: record_production_start(
                session,
                campaign_id=self.campaign.id,
                actor_user_id=self.admin.id,
                waiver_id=waiver.id if waiver else None,
            )
        )

    # --- jobs, photos and trips -------------------------------------------------

    def _job(self, driver, profile, vehicle, *, creative=None, accept: bool = True):
        self.campaign.campaign_metadata["_test_creative_id"] = str(creative or self.design_a)
        job_id = create_postgres_offer(
            self.maker, self.settings, self.admin, self.campaign, profile, vehicle
        )
        job = SimpleNamespace(
            id=job_id, driver=driver, headers=auth_headers(self.client, driver.email, PASSWORD)
        )
        if accept:
            self.accept_job(job)
        return job

    def accept_job(self, job) -> None:
        url = f"{API}/driver/campaign-assignments/{job.id}/accept"
        self.ok(self.client.post(url, headers=job.headers, json={}))

    def another_job(self, *, creative=None, accept: bool = True):
        tag = uuid4().hex[:6]
        driver = create_test_user(
            self.maker, email=f"driver-{tag}@example.com", password=PASSWORD, role=UserRole.DRIVER
        )
        profile = create_test_driver_profile(
            self.maker, user_id=driver.id, onboarding_status=DriverOnboardingStatus.ACTIVE
        )
        vehicle = create_test_vehicle(
            self.maker,
            driver_profile_id=profile.id,
            plate_number=f"CAR-{tag}",
            vehicle_status=VehicleStatus.ACTIVE,
        )
        return self._job(driver, profile, vehicle, creative=creative, accept=accept)

    def photos(self, job, creative=None) -> dict:
        body = evidence_payload(self.maker, driver_id=job.driver.id)
        return {**body, "creative_id": str(creative)} if creative else body

    def send_photos(self, job, creative=None, *, body=None):
        return self.client.post(
            f"{API}/driver/campaign-assignments/{job.id}/installation-evidence",
            headers=job.headers,
            json=body or self.photos(job, creative),
        )

    def review_photos(self, sent, decision: str = "approve"):
        return self.client.post(
            f"{API}/admin/installation-evidence/{self.ok(sent, 201)['id']}/{decision}",
            headers=self.compliance,
            json={"reason": "Blurred"} if decision == "reject" else {},
        )

    def fit(self, job, creative=None) -> None:
        self.ok(self.review_photos(self.send_photos(job, creative)))

    def job_view(self, job) -> dict:
        url = f"{API}/driver/campaign-assignments/{job.id}"
        return self.ok(self.client.get(url, headers=job.headers))

    def job_designs(self, job) -> tuple[str | None, str | None]:
        """What the driver is shown: the design on the car, and the one replacing it."""
        view = self.job_view(job)
        shown = [view["car_design"], view["new_design"]]
        assert all(design is None or design["creative_type"] == "image" for design in shown)
        car, new = (design and design["id"] for design in shown)
        return car, new

    def drive(self, job) -> None:
        """A trip starts and ends."""
        trip = self.client.post(
            f"{API}/driver/trips/start",
            headers=job.headers,
            json={"assignment_id": str(job.id), "evidence_protocol_version": 2, "metadata": {}},
        )
        trip_id = self.ok(trip, 201)["id"]
        ended = self.client.post(
            f"{API}/driver/trips/{trip_id}/end", headers=job.headers, json={"metadata": {}}
        )
        assert ended.status_code == 200, ended.text

    # --- the new design ---------------------------------------------------------

    def file(self, **values) -> UUID:
        """A clean artwork file of the advertiser."""

        async def store(session):
            file_id = uuid4()
            shared = {
                "organization_id": self.organization.id,
                "uploader_user_id": self.owner_id,
                "purpose": FilePurpose.CREATIVE.value,
                "original_filename": "new-design.png",
            }
            intent = FileUploadIntent(
                client_request_id=uuid4(),
                request_fingerprint="a" * 64,
                declared_content_type="image/png",
                declared_size_bytes=128,
                declared_sha256="b" * 64,
                object_key=f"test-intents/{file_id}",
                expires_at=datetime.now(UTC) + timedelta(hours=1),
                status=UploadIntentStatus.CONFIRMED.value,
                **shared,
            )
            session.add(intent)
            await session.flush()
            facts = {
                "content_type": "image/png",
                "size_bytes": 128,
                "checksum_sha256": uuid4().hex * 2,
                "scan_status": FileScanStatus.CLEAN.value,
                "actual_content_type": "image/png",
                "scan_attempts": 1,
                "scanned_at": datetime.now(UTC),
                **shared,
                **values,
            }
            session.add(
                StoredFile(
                    id=file_id,
                    upload_intent_id=intent.id,
                    storage_key=f"test-files/{file_id}",
                    **facts,
                )
            )
            return file_id

        return self.run(store)

    def another_design(self) -> UUID:
        """A second approved design on the campaign."""
        return create_test_campaign_creative(
            self.maker, campaign_id=self.campaign.id, creative_status=CreativeStatus.APPROVED
        ).id

    def request_body(self, replaces=None, **values) -> dict:
        return {
            "client_request_id": str(uuid4()),
            "replaces_creative_id": str(replaces or self.design_a),
            "stored_file_id": str(self.file()),
            "name": "New design",
            **values,
        }

    def ask(self, replaces=None, *, body=None, headers=None):
        return self.client.post(
            f"{API}/advertiser/campaigns/{self.campaign.id}/design-changes",
            headers=headers or self.owner,
            json=body or self.request_body(replaces),
        )

    def requested(self, replaces=None) -> dict:
        return self.ok(self.ask(replaces), 201)

    def decide(self, creative_id, decision: str = "approve"):
        return self.client.post(
            f"{API}/admin/creatives/{creative_id}/{decision}",
            headers=self.compliance,
            json={"reason": "The logo is cut off"} if decision == "reject" else None,
        )

    def approved(self, replaces=None) -> dict:
        change = self.requested(replaces)
        self.ok(self.decide(change["creative_id"]))
        return self.admin_view(change["id"])

    def price(self, change, **values):
        return self.client.post(
            f"{API}/admin/quote-requests/{change['quote_request_id']}/revisions",
            headers=self.finance,
            json={
                "quote_reference": f"DESIGN-{uuid4().hex[:8]}",
                "currency": "NGN",
                "line_items": PRICE,
                "production_scope": {},
                "payment_class": "standard_prepaid",
                "tax_rate": "0.075",
                **values,
            },
        )

    def priced(self, replaces=None) -> dict:
        change = self.approved(replaces)
        self.ok(self.price(change), 201)
        return self.admin_view(change["id"])

    def accept(self, change):
        return self.client.post(
            f"{API}/advertiser/quotations/{change['quotation']['id']}/accept",
            headers=self.owner,
            json={},
        )

    def accepted(self, replaces=None) -> dict:
        """Accepted at 107.50, invoiced and unpaid."""
        change = self.priced(replaces)
        self.ok(self.accept(change))
        return self.admin_view(change["id"])

    def paid(self, replaces=None) -> dict:
        change = self.accepted(replaces)
        self.transfer(change)
        return self.admin_view(change["id"])

    def printing(self, replaces=None) -> dict:
        return self.ok(self.act(self.paid(replaces), "start-printing"))

    def act(self, change, step: str, *, headers=None):
        return self.client.post(
            f"{API}/admin/design-changes/{change['id']}/{step}",
            headers=headers or self.operations,
            json={"reason": "No longer needed"} if step == "close" else None,
        )

    def cancel_campaign(self) -> dict:
        cancelled = self.client.post(
            f"{API}/admin/campaigns/{self.campaign.id}/cancel",
            headers=self.operations,
            json={"client_request_id": str(uuid4()), "reason": "Advertiser asked"},
        )
        return self.ok(cancelled, 201)

    def withdraw(self, change, *, headers=None):
        url = f"{API}/advertiser/design-changes/{change['id']}/withdraw"
        return self.client.post(url, headers=headers or self.owner)

    def owner_view(self) -> dict:
        url = f"{API}/advertiser/campaigns/{self.campaign.id}/design-changes"
        return self.ok(self.client.get(url, headers=self.owner))

    def admin_view(self, change_id: str) -> dict:
        url = f"{API}/admin/campaigns/{self.campaign.id}/design-changes"
        items = self.ok(self.client.get(url, headers=self.operations))["items"]
        return next(item for item in items if item["id"] == change_id)

    # --- money ------------------------------------------------------------------

    async def _transfer(self, session, terms, amount: str):
        return await _pay(
            session,
            organization=self.organization,
            admin=self.admin,
            terms=terms,
            reference=f"TRANSFER-{uuid4().hex[:8]}",
            amount=amount,
            observed_at=datetime.now(UTC),
        )

    def transfer(self, change, amount: str = "107.50"):
        terms = SimpleNamespace(id=UUID(change["commercial_terms_id"]))
        return self.run(lambda session: self._transfer(session, terms, amount))

    def checkout(self, terms_id, amount: str):
        """An online payment's checkout, and what Paystack will confirm for it."""
        reference = f"CV-{uuid4().hex[:12]}"

        async def open_checkout(session):
            invoice = await session.scalar(
                select(Invoice).where(Invoice.commercial_terms_id == UUID(str(terms_id)))
            )
            session.add(
                PaymentCheckoutIntent(
                    reference=reference,
                    provider="paystack",
                    organization_id=self.organization.id,
                    commercial_terms_id=invoice.commercial_terms_id,
                    invoice_id=invoice.id,
                    requested_by_user_id=self.owner_id,
                    customer_email="billing@example.com",
                    amount=amount,
                    currency="NGN",
                    status="initialized",
                    checkout_url="https://checkout.example/pay",
                    created_at=datetime.now(UTC),
                    initialized_at=datetime.now(UTC),
                )
            )

        self.run(open_checkout)
        return _paystack_result(reference, terms_id, self.organization.id, amount)

    def pay_online(self, terms_id, amount: str) -> None:
        _deliver(self.maker, self.checkout(terms_id, amount))
        self.apply_payments()

    def apply_payments(self) -> None:
        asyncio.run(sweep_payment_gateway_events({"sessionmaker": self.maker}))

    def invoice(self, terms_id) -> dict:
        """The invoice as the Finance list shows it."""
        url = f"{API}/admin/invoices"
        params = {"campaign_id": str(self.campaign.id)}
        rows = self.ok(self.client.get(url, headers=self.finance, params=params))["items"]
        wanted = self.run(
            lambda session: session.scalar(
                select(Invoice.id).where(Invoice.commercial_terms_id == UUID(str(terms_id)))
            )
        )
        return next(row for row in rows if row["id"] == str(wanted))

    def correct(self, change, kind: str, net_amount: str):
        invoice = self.invoice(change["commercial_terms_id"])
        return self.client.post(
            f"{API}/admin/invoices/{invoice['id']}/corrections",
            headers=self.finance,
            json={
                "correction_reference": f"NOTE-{uuid4().hex[:8]}",
                "correction_type": kind,
                "net_amount": net_amount,
                "reason": "Agreed with the advertiser",
            },
        )

    def reverse_last_payment(self):
        async def last(session):
            return await session.scalar(
                select(PaymentReceipt.id).order_by(PaymentReceipt.created_at.desc()).limit(1)
            )

        return self.client.post(
            f"{API}/admin/receipts/{self.run(last)}/reverse",
            headers=self.finance,
            json={"kind": "not_received", "reason": "The bank took it back"},
        )

    def count(self, model) -> int:
        return self.run(lambda session: session.scalar(select(func.count()).select_from(model)))

    def badge(self, source: str, headers) -> int:
        url = f"{API}/admin/badge-summary"
        return self.ok(self.client.get(url, headers=headers))["source_counts"].get(source, 0)

    @staticmethod
    def ok(response, status: int = 200) -> dict:
        assert response.status_code == status, response.text
        return response.json()

    @staticmethod
    def refused(response, code: str, status: int = 409) -> str:
        assert response.status_code == status, response.text
        assert response.json()["error"]["code"] == code
        return response.text


__all__ = [
    "API",
    "PRICE",
    "Campaign",
    "CampaignAssignment",
    "CampaignCreative",
    "CommercialTerms",
    "World",
]
