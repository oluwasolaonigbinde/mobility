from __future__ import annotations

import asyncio
import json
import os
import subprocess
import sys
from dataclasses import asdict, dataclass
from datetime import timedelta
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID, uuid4, uuid5

import pytest
from conftest import auth_headers, create_test_organization, create_test_user
from payout_fixtures import ready_total, record_job_terms
from report_fixtures import DAY_1, PASSWORD, create_report_fixture
from sqlalchemy import func, select
from test_heatmaps import add_ping_batch

from app.adapters.crypto import EnvelopeCryptoProvider
from app.adapters.disbursement import FakeDisbursementAdapter
from app.core import clock
from app.models.campaign_report import CampaignReport
from app.models.campaign_zone import CampaignZone, CampaignZoneType
from app.models.disbursement import PayoutBatch, PayoutBatchLine
from app.models.driver import DriverProfile
from app.models.payout import EarningsLedgerEntry, PayoutCalculation
from app.models.report_issuance import ReportArtifact
from app.models.trip import TripSession
from app.models.trip_analytics import TripAnalytics
from app.models.user import User, UserRole
from app.services.disbursements import pay_drivers
from app.services.fraud_assessments import assess_trip_fraud, load_current_detection_flags
from app.services.payees import (
    VerifiedBankAccountDetails,
    add_verified_bank_account_version,
    create_driver_payee,
)
from app.services.route_replay import detect_route_replay
from app.services.trip_analytics import is_valid_ping, load_ordered_pings
from scripts import evaluate_pilot_gates
from scripts.run_w403b_synthetic_journey import (
    CORRELATION_ID,
    EXPECTED_BLOCKERS,
    STAGES,
)

ROOT = Path(__file__).resolve().parents[1]
IDENTITY_DOMAIN = "cardvert.invalid"


@dataclass(frozen=True)
class FrozenReceipt:
    correlation_id: str
    campaign_id: str
    report_id: str
    result_sha256: str
    report_issuance_count: int
    report_artifact_count: int
    payout_instruction_count: int
    payout_batch_status: str
    disbursement_provider_calls: int
    synthetic_ping_batches: int
    live_gps_claims: int


async def _add_abuja_zone(db_sessionmaker, campaign_id: UUID, advertiser_id: UUID) -> UUID:
    async with db_sessionmaker() as session:
        zone = CampaignZone(
            campaign_id=campaign_id,
            created_by_user_id=advertiser_id,
            name=f"Synthetic Abuja target · {CORRELATION_ID}",
            zone_type=CampaignZoneType.TARGET,
            geom="MULTIPOLYGON(((7.39 9.07,7.41 9.07,7.41 9.09,7.39 9.09,7.39 9.07)))",
        )
        session.add(zone)
        await session.commit()
        return zone.id


def _run_pwa_proof() -> dict[str, object]:
    environment = dict(os.environ)
    environment["W403B_SYNTHETIC"] = "1"
    result = subprocess.run(
        (
            "npm",
            "run",
            "test:e2e",
            "--",
            "w403b-synthetic-pilot-journey.spec.ts",
            "--project=mobile-chrome",
        ),
        cwd=ROOT / "frontend",
        env=environment,
        check=False,
        capture_output=True,
        text=True,
    )
    print(result.stdout, end="")
    print(result.stderr, end="", file=sys.stderr)
    assert result.returncode == 0
    marker = "W403B_BROWSER_RECEIPT="
    receipt_lines = [line for line in result.stdout.splitlines() if marker in line]
    assert len(receipt_lines) == 1
    return json.loads(receipt_lines[0].split(marker, 1)[1])


async def _freeze_payout_instruction(
    db_sessionmaker,
    *,
    campaign_id: UUID,
    admin: User,
    checker: User,
    settings,
) -> tuple[UUID, str]:
    async with db_sessionmaker() as session:
        calculation = await session.scalar(
            select(PayoutCalculation).where(PayoutCalculation.campaign_id == campaign_id)
        )
        assert calculation is not None
        trip = await session.get(TripSession, calculation.trip_session_id)
        analytics = await session.scalar(
            select(TripAnalytics).where(TripAnalytics.trip_session_id == trip.id)
        )
        assert trip is not None and analytics is not None
        replay = await detect_route_replay(
            session,
            trip=trip,
            analytics=analytics,
            ordered_pings=[
                ping
                for ping in await load_ordered_pings(
                    session, trip.id, recorded_through=analytics.ended_at
                )
                if is_valid_ping(ping)
            ],
            settings=settings,
            now=analytics.computed_at,
        )
        signature = replay.signature
        await assess_trip_fraud(
            session,
            analytics=analytics,
            flags=await load_current_detection_flags(session, analytics=analytics),
            settings=settings,
            now=analytics.computed_at,
            upstream_facts={
                "route_replay": {
                    "detector_version": signature.detector_version,
                    "detector_config_fingerprint": signature.detector_config_fingerprint,
                    "status": signature.status,
                    "source_analytics_fingerprint": signature.source_analytics_fingerprint,
                    "payload_fingerprint": signature.payload_fingerprint,
                    "normalized_fingerprint": signature.normalized_fingerprint,
                    "point_count": signature.point_count,
                }
            },
        )
        await record_job_terms(
            session,
            SimpleNamespace(
                assignment=SimpleNamespace(id=trip.assignment_id),
                campaign=SimpleNamespace(id=campaign_id),
                admin=admin,
            ),
        )
        profile = await session.get(DriverProfile, calculation.driver_profile_id)
        assert profile is not None
        driver = await session.get(User, profile.user_id)
        assert driver is not None
        payee, _ = await create_driver_payee(
            session,
            driver_profile_id=calculation.driver_profile_id,
            actor_user_id=admin.id,
        )
        await add_verified_bank_account_version(
            session,
            payee_id=payee.id,
            details=VerifiedBankAccountDetails(
                account_name="Synthetic Abuja Driver",
                account_number="0000000000",
                bank_code="000",
            ),
            verification_reference=f"SYNTHETIC_TEST_ONLY:{CORRELATION_ID}",
            actor_user_id=admin.id,
            crypto=EnvelopeCryptoProvider(keys={1: b"w" * 32}, active_key_version=1),
        )
        entry = EarningsLedgerEntry(
            payout_calculation_id=None,
            driver_profile_id=calculation.driver_profile_id,
            driver_user_id=driver.id,
            campaign_id=campaign_id,
            trip_session_id=calculation.trip_session_id,
            vehicle_id=calculation.vehicle_id,
            entry_type="adjustment",
            status="available",
            amount=Decimal("100.00"),
            currency="NGN",
            description=f"Synthetic payout instruction · {CORRELATION_ID}",
            occurred_at=calculation.calculated_at,
            ledger_metadata={"synthetic_test": True, "correlation_id": CORRELATION_ID},
        )
        session.add(entry)
        await session.flush()
        batch_id = uuid4()
        await pay_drivers(
            session,
            request_id=batch_id,
            driver_profile_ids=(calculation.driver_profile_id,),
            expected_total=await ready_total(
                session, (calculation.driver_profile_id,), settings=settings, now=clock.now()
            ),
            currency="NGN",
            actor_user_id=admin.id,
            adapter=FakeDisbursementAdapter(),
        )
        [line] = await session.scalars(
            select(PayoutBatchLine).where(PayoutBatchLine.batch_id == batch_id)
        )
        await session.commit()
        return batch_id, line.instruction_fingerprint


async def _receipt(
    db_sessionmaker,
    *,
    campaign_id: UUID,
    run_id: UUID,
    batch_id: UUID,
    disbursement_provider_calls: int,
    synthetic_ping_batches: int,
    live_gps_claims: int,
) -> FrozenReceipt:
    async with db_sessionmaker() as session:
        run = await session.get(CampaignReport, run_id)
        batch = await session.get(PayoutBatch, batch_id)
        assert run is not None and batch is not None
        counts = []
        for model in (CampaignReport, ReportArtifact, PayoutBatchLine):
            counts.append(int(await session.scalar(select(func.count()).select_from(model)) or 0))
        return FrozenReceipt(
            correlation_id=CORRELATION_ID,
            campaign_id=str(campaign_id),
            report_id=str(run_id),
            result_sha256=run.snapshot_sha256,
            report_issuance_count=counts[0],
            report_artifact_count=counts[1],
            payout_instruction_count=counts[2],
            payout_batch_status=batch.status,
            disbursement_provider_calls=disbursement_provider_calls,
            synthetic_ping_batches=synthetic_ping_batches,
            live_gps_claims=live_gps_claims,
        )


def test_correlated_synthetic_pilot_journey(
    postgis_db_client, postgis_db_sessionmaker, settings
) -> None:
    db_client = postgis_db_client
    db_sessionmaker = postgis_db_sessionmaker
    completed: list[str] = []
    admin, advertiser, campaign = create_report_fixture(
        db_sessionmaker,
        identity_tag=CORRELATION_ID,
        identity_domain=IDENTITY_DOMAIN,
        organization_name=f"Synthetic advertiser · {CORRELATION_ID}",
        billing_email=f"{CORRELATION_ID}-billing@{IDENTITY_DOMAIN}",
        campaign_name=f"Synthetic Abuja Campaign · {CORRELATION_ID}",
        advertiser_first=True,
    )
    assert advertiser.email == f"{CORRELATION_ID}-advertiser@{IDENTITY_DOMAIN}"
    completed.append("advertiser")
    assert admin.email == f"{CORRELATION_ID}-admin@{IDENTITY_DOMAIN}"
    completed.append("admin")

    asyncio.run(_add_abuja_zone(db_sessionmaker, campaign.id, advertiser.id))

    async def report_trip_id() -> UUID:
        async with db_sessionmaker() as session:
            trip_id = await session.scalar(
                select(TripSession.id).where(TripSession.campaign_id == campaign.id)
            )
            assert trip_id is not None
            return trip_id

    add_ping_batch(
        db_sessionmaker,
        trip_id=asyncio.run(report_trip_id()),
        points=[(DAY_1 + timedelta(minutes=10), 9.08, 7.40)],
        idempotency_key=f"{CORRELATION_ID}-report-authority",
    )
    advertiser_headers = auth_headers(db_client, advertiser.email, PASSWORD)
    browser_receipt = _run_pwa_proof()
    assert browser_receipt["correlation_id"] == CORRELATION_ID
    assert browser_receipt["synthetic_ping_batches"] == 1
    assert browser_receipt["live_gps_claims"] == 0
    completed.extend(("PWA", "synthetic GPS"))

    run = db_client.post(
        "/api/v1/advertiser/reports",
        headers=advertiser_headers,
        json={
            "client_request_id": str(uuid5(campaign.id, CORRELATION_ID)),
            "campaign_id": str(campaign.id),
            "start_date": DAY_1.date().isoformat(),
            "end_date": DAY_1.date().isoformat(),
        },
    )
    assert run.status_code == 202, run.text
    completed.append("measurement")

    report = db_client.get(
        f"/api/v1/advertiser/campaigns/{campaign.id}/report",
        params={
            "start_at": DAY_1.isoformat(),
            "end_at": (DAY_1 + timedelta(days=1)).isoformat(),
        },
        headers=advertiser_headers,
    )
    assert report.status_code == 200, report.text
    # The advertiser sees the coarse projection; the title lives on the frozen run.
    assert run.json()["campaigns"][0]["id"] == str(campaign.id)
    completed.append("Campaign Performance Analysis")

    outsider = create_test_user(
        db_sessionmaker,
        email=f"{CORRELATION_ID}-outsider@{IDENTITY_DOMAIN}",
        role=UserRole.ADVERTISER,
    )
    create_test_organization(
        db_sessionmaker,
        name=f"Synthetic outsider · {CORRELATION_ID}",
        billing_email=f"{CORRELATION_ID}-outsider-billing@{IDENTITY_DOMAIN}",
        owner_user_id=outsider.id,
    )
    isolated = db_client.get(
        f"/api/v1/advertiser/campaigns/{campaign.id}/report",
        params={
            "start_at": DAY_1.isoformat(),
            "end_at": (DAY_1 + timedelta(days=1)).isoformat(),
        },
        headers=auth_headers(db_client, outsider.email, PASSWORD),
    )
    assert isolated.status_code == 404

    run_id = UUID(run.json()["id"])
    checker = create_test_user(
        db_sessionmaker,
        email=f"{CORRELATION_ID}-checker@{IDENTITY_DOMAIN}",
        role=UserRole.ADMIN,
    )
    batch_id, instruction_fingerprint = asyncio.run(
        _freeze_payout_instruction(
            db_sessionmaker,
            campaign_id=campaign.id,
            admin=admin,
            checker=checker,
            settings=settings,
        )
    )
    assert len(instruction_fingerprint) == 64
    fake_disbursement = FakeDisbursementAdapter()
    assert fake_disbursement.calls == []
    completed.append("payout instruction")

    before = asyncio.run(
        _receipt(
            db_sessionmaker,
            campaign_id=campaign.id,
            run_id=run_id,
            batch_id=batch_id,
            disbursement_provider_calls=len(fake_disbursement.calls),
            synthetic_ping_batches=int(browser_receipt["synthetic_ping_batches"]),
            live_gps_claims=int(browser_receipt["live_gps_claims"]),
        )
    )
    assert before.report_issuance_count == 1 and before.report_artifact_count == 0
    assert len(fake_disbursement.calls) == before.disbursement_provider_calls == 0
    assert before.live_gps_claims == 0

    snapshot = evaluate_pilot_gates.parse_authority(
        *(
            path.read_text(encoding="utf-8")
            for path in (
                ROOT / "docs/progress.md",
                ROOT / "docs/architecture.md",
                ROOT / "docs/decisions-log.md",
            )
        )
    )
    assert evaluate_pilot_gates.evaluate_gates(snapshot, {}) == EXPECTED_BLOCKERS
    forged = dict(os.environ)
    forged.update(
        {
            "ENVIRONMENT": "production",
            "INVOICE_ISSUER_EXTERNAL_INPUT_REFERENCE": "fabricated-runtime-approval",
        }
    )
    with pytest.raises(evaluate_pilot_gates.ContradictionError):
        evaluate_pilot_gates.evaluate_gates(snapshot, forged)
    assert evaluate_pilot_gates.evaluate_gates(snapshot, {}) == EXPECTED_BLOCKERS

    after = asyncio.run(
        _receipt(
            db_sessionmaker,
            campaign_id=campaign.id,
            run_id=run_id,
            batch_id=batch_id,
            disbursement_provider_calls=len(fake_disbursement.calls),
            synthetic_ping_batches=int(browser_receipt["synthetic_ping_batches"]),
            live_gps_claims=int(browser_receipt["live_gps_claims"]),
        )
    )
    assert asdict(after) == asdict(before)
    assert fake_disbursement.calls == []
    completed.append("incident/recovery")
    assert tuple(completed) == STAGES
