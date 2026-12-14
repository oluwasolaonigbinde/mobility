import asyncio
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from conftest import (
    auth_headers,
    create_test_campaign,
    create_test_organization,
    create_test_vehicle,
)
from sqlalchemy import func, select
from sqlalchemy.exc import DBAPIError
from test_kyc import NIN, PASSWORD, _seed_driver_authority
from test_stored_files import FakeStorageProvider

from app.adapters.crypto import EnvelopeCryptoProvider
from app.adapters.storage import StorageUnavailable
from app.api.v1.dependencies import get_storage_provider
from app.core.config import get_settings
from app.core.errors import AppError
from app.models.audit import AuditEvent
from app.models.campaign import CampaignCreative
from app.models.kyc import (
    DriverKycDocument,
    DriverKycReviewDecision,
    DriverKycSubmission,
    KycSubmissionStatus,
    VehicleEvidenceReviewDecision,
    VehicleEvidenceSubmission,
)
from app.models.stored_file import FileUploadIntent, StoredFile, StoredObjectDeletion
from app.schemas.driver_onboarding import PersonPayeeRenewalCreate, PersonPayeeReviewDecisionCreate
from app.services.driver_onboarding import (
    review_application_person_payee,
    submit_application_person_payee,
)
from app.services.file_kyc_lifecycle import purge_terminal_file_kyc
from app.services.kyc import rewrap_driver_nin, submit_driver_kyc, submit_vehicle_evidence
from app.services.stored_object_deletions import (
    ensure_stored_object_deletion,
    process_stored_object_deletions,
)


async def _create_terminal_submission(
    session,
    *,
    driver_id,
    bank_id,
    files,
    now,
    settings,
    decided_by,
    decided_at=None,
) -> DriverKycSubmission:
    """A person submission rejected at `decided_at` (default 200 days before
    `now`); the retention clock runs from that decision (D215)."""
    view = await submit_driver_kyc(
        session,
        actor_user_id=driver_id,
        client_request_id=uuid4(),
        nin=NIN,
        bank_account_version_id=bank_id,
        document_file_ids={name: files[name] for name in ("driver_license", "driver_photo")},
        crypto=EnvelopeCryptoProvider(keys={1: bytes(range(32))}, active_key_version=1),
        settings=settings,
        agreement_version="1",
        agreement_accepted=True,
    )
    view.submission.status = KycSubmissionStatus.REJECTED
    session.add(
        DriverKycReviewDecision(
            submission_id=view.submission.id,
            client_request_id=uuid4(),
            request_fingerprint="a" * 64,
            decision="rejected",
            reason_code="missing_evidence",
            identity_match_confirmed=False,
            bank_account_match_confirmed=False,
            documents_readable_confirmed=False,
            decided_by_user_id=decided_by,
            created_at=decided_at or now - timedelta(days=200),
        )
    )
    await session.flush()
    return view.submission


def test_six_calendar_months_end_at_the_decision_time_plus_six_months(
    db_sessionmaker, settings
) -> None:
    """Rejected 28 Feb 10:15: eligible from 28 Aug 10:15, not a moment before.
    Rejected 31 Aug 10:15: the month-end clamps, so eligible from 28 Feb 10:15."""
    rejections = (
        datetime(2026, 2, 28, 10, 15, tzinfo=UTC),
        datetime(2026, 8, 31, 10, 15, tzinfo=UTC),
    )
    seeded = [
        _seed_driver_authority(db_sessionmaker, suffix=f"retention-calendar-{index}")
        for index in range(len(rejections))
    ]
    admin = seeded[0][0]

    async def exercise():
        for (staff, driver, _, bank_id, files), rejected_at in zip(seeded, rejections, strict=True):
            async with db_sessionmaker() as session:
                await _create_terminal_submission(
                    session,
                    driver_id=driver.id,
                    bank_id=bank_id,
                    files=files,
                    now=rejected_at,
                    settings=settings,
                    decided_by=staff.id,
                    decided_at=rejected_at,
                )
                await session.commit()
        eligible = []
        for now in (
            datetime(2026, 8, 28, 10, 14, 59, 999999, tzinfo=UTC),
            datetime(2026, 8, 28, 10, 15, tzinfo=UTC),
            datetime(2027, 2, 28, 10, 14, 59, 999999, tzinfo=UTC),
            datetime(2027, 2, 28, 10, 15, tzinfo=UTC),
        ):
            async with db_sessionmaker() as session:
                result = await purge_terminal_file_kyc(
                    session,
                    storage=FakeStorageProvider(),
                    limit=10,
                    dry_run=True,
                    actor_user_id=admin.id,
                    reason="calendar_boundary_review",
                    now=now,
                )
                assert result.purged_submissions == result.purged_files == 0
                eligible.append(result.eligible_submissions)
                await session.commit()
        return eligible

    assert asyncio.run(exercise()) == [0, 1, 1, 2]


def test_a_rewrapped_rejected_version_counts_from_the_original_rejection(
    db_sessionmaker, settings
) -> None:
    """An identity key rotation copies a rejected version, with its files, into
    a new version that has no review decision of its own. It counts from the
    original rejection of the same NIN record, so both versions and their files
    are deleted six months after that rejection."""
    admin, driver, _, bank_id, files = _seed_driver_authority(
        db_sessionmaker, suffix="retention-rewrap"
    )
    storage = FakeStorageProvider()
    now = datetime.now(UTC)

    async def exercise():
        async with db_sessionmaker() as session:
            original = await _create_terminal_submission(
                session,
                driver_id=driver.id,
                bank_id=bank_id,
                files=files,
                now=now,
                settings=settings,
                decided_by=admin.id,
            )
            await session.commit()
        async with db_sessionmaker() as session:
            rotated = await rewrap_driver_nin(
                session,
                submission_id=original.id,
                actor_user_id=admin.id,
                crypto=EnvelopeCryptoProvider(
                    keys={1: bytes(range(32)), 2: bytes(range(1, 33))}, active_key_version=2
                ),
            )
            await session.commit()
            assert rotated.submission.status == KycSubmissionStatus.REJECTED
            assert rotated.submission.version == original.version + 1
        async with db_sessionmaker() as session:
            result = await purge_terminal_file_kyc(
                session,
                storage=storage,
                limit=10,
                dry_run=False,
                actor_user_id=admin.id,
                reason="synthetic_rewrap_retention",
                now=now,
            )
            await session.commit()
            purged = list(
                await session.scalars(
                    select(DriverKycSubmission.purged_at).order_by(DriverKycSubmission.version)
                )
            )
        return result, purged

    result, purged = asyncio.run(exercise())
    assert (result.eligible_submissions, result.purged_submissions) == (2, 2)
    assert result.purged_files == 2
    assert all(moment is not None for moment in purged)
    assert len(storage.deleted) == 2


def test_file_kyc_retention_is_dry_run_first_audited_and_removes_terminal_objects(
    db_sessionmaker,
    settings,
) -> None:
    admin, driver, _, bank_id, files = _seed_driver_authority(db_sessionmaker, suffix="retention")
    storage = FakeStorageProvider()
    now = datetime.now(UTC)

    async def exercise():
        async with db_sessionmaker() as session:
            submission = await _create_terminal_submission(
                session,
                driver_id=driver.id,
                bank_id=bank_id,
                files=files,
                now=now,
                settings=settings,
                decided_by=admin.id,
            )
            await session.commit()
            submission_id = submission.id
        async with db_sessionmaker() as session:
            planned = await purge_terminal_file_kyc(
                session,
                storage=storage,
                limit=10,
                dry_run=True,
                actor_user_id=admin.id,
                reason="synthetic_retention_review",
                now=now,
            )
            await session.commit()
        async with db_sessionmaker() as session:
            assert await session.get(DriverKycSubmission, submission_id) is not None
            executed = await purge_terminal_file_kyc(
                session,
                storage=storage,
                limit=10,
                dry_run=False,
                actor_user_id=admin.id,
                reason="synthetic_retention_execution",
                now=now,
            )
            await session.commit()
        async with db_sessionmaker() as session:
            submission_count = int(
                await session.scalar(select(func.count(DriverKycSubmission.id))) or 0
            )
            document_count = int(
                await session.scalar(select(func.count(DriverKycDocument.id))) or 0
            )
            actions = list((await session.scalars(select(AuditEvent.action))).all())
        return planned, executed, submission_count, document_count, actions

    planned, executed, submission_count, document_count, actions = asyncio.run(exercise())
    assert planned.dry_run is True
    assert planned.eligible_submissions == 1
    assert planned.purged_submissions == planned.purged_files == 0
    assert executed.purged_submissions == 1
    assert executed.purged_files == 2
    assert submission_count == 1
    assert document_count == 0
    assert len(storage.deleted) == 2
    assert "file_kyc.retention_dry_run" in actions
    assert "file_kyc.retention_executed" in actions


def test_shared_files_survive_old_rejected_version(
    db_sessionmaker,
    settings,
) -> None:
    """Version 1 uploaded 200 days ago and rejected today; version 2 reuses its
    files and is approved. Today nothing is eligible (the clock runs from the
    rejection, D215). Six months later version 1 is purged and the shared files
    and version 2 stay."""
    admin, driver, profile, bank_id, files = _seed_driver_authority(
        db_sessionmaker, suffix="retention-shared"
    )
    storage = FakeStorageProvider()
    now = datetime.now(UTC)

    async def exercise():
        async with db_sessionmaker() as session:
            pending = await submit_driver_kyc(
                session,
                actor_user_id=driver.id,
                client_request_id=uuid4(),
                nin=NIN,
                bank_account_version_id=bank_id,
                document_file_ids={
                    name: files[name] for name in ("driver_license", "driver_photo")
                },
                crypto=EnvelopeCryptoProvider(keys={1: bytes(range(32))}, active_key_version=1),
                settings=settings,
                agreement_version="1",
                agreement_accepted=True,
            )
            previous = pending.submission
            previous.created_at = now - timedelta(days=200)
            await session.flush()
            await review_application_person_payee(
                session,
                settings=settings,
                driver_profile_id=profile.id,
                actor_user_id=admin.id,
                payload=PersonPayeeReviewDecisionCreate(
                    submission_id=previous.id,
                    client_request_id=uuid4(),
                    decision="rejected",
                    reason_code="unreadable_evidence",
                ),
            )
            current = await submit_application_person_payee(
                session,
                actor_user_id=driver.id,
                payload=PersonPayeeRenewalCreate(
                    expected_submission_id=previous.id,
                    client_request_id=uuid4(),
                    nin="10987654321",
                    **{
                        f"{name}_file_id": files[name]
                        for name in ("driver_license", "driver_photo")
                    },
                ),
                crypto=EnvelopeCryptoProvider(keys={1: bytes(range(32))}, active_key_version=1),
                settings=settings,
            )
            assert current.submission.id != previous.id
            assert current.submission.version == previous.version + 1
            assert current.submission.bank_account_version_id == bank_id
            assert current.document_file_ids == {
                name: files[name] for name in ("driver_license", "driver_photo")
            }
            current.submission.status = KycSubmissionStatus.APPROVED
            session.add(
                DriverKycReviewDecision(
                    submission_id=current.submission.id,
                    client_request_id=uuid4(),
                    request_fingerprint="b" * 64,
                    decision="approved",
                    reason_code="complete_current_evidence",
                    identity_match_confirmed=True,
                    bank_account_match_confirmed=True,
                    documents_readable_confirmed=True,
                    decided_by_user_id=admin.id,
                )
            )
            previous_id, current_id = previous.id, current.submission.id
            await session.commit()
        runs = []
        for moment in (now, now + timedelta(days=190)):
            async with db_sessionmaker() as session:
                runs.append(
                    await purge_terminal_file_kyc(
                        session,
                        storage=storage,
                        limit=10,
                        dry_run=False,
                        actor_user_id=admin.id,
                        reason="synthetic_shared_file_retention",
                        now=moment,
                    )
                )
                await session.commit()
        async with db_sessionmaker() as session:
            remaining_files = int(await session.scalar(select(func.count(StoredFile.id))) or 0)
            purged = await session.get(DriverKycSubmission, previous_id)
            approved = await session.get(DriverKycSubmission, current_id)
            approved_documents = int(
                await session.scalar(
                    select(func.count(DriverKycDocument.id)).where(
                        DriverKycDocument.submission_id == current_id
                    )
                )
                or 0
            )
            return (
                runs,
                remaining_files,
                purged.purged_at is not None,
                (approved.status, approved.purged_at, approved.encrypted_nin is not None),
                approved_documents,
            )

    runs, remaining_files, previous_purged, approved, approved_documents = asyncio.run(exercise())
    assert [(run.eligible_submissions, run.purged_submissions) for run in runs] == [
        (0, 0),
        (1, 1),
    ]
    assert runs[1].purged_files == 0
    assert previous_purged is True
    assert approved == ("approved", None, True)
    assert approved_documents == 2
    assert remaining_files == 5
    assert storage.deleted == []


def test_storage_outage_preserves_retired_identity_and_durable_cleanup(db_sessionmaker, settings):
    admin, driver, _, bank_id, files = _seed_driver_authority(
        db_sessionmaker, suffix="retention-outage"
    )
    storage = FakeStorageProvider()
    storage.unavailable = True
    now = datetime.now(UTC)

    async def exercise() -> tuple[int, int]:
        async with db_sessionmaker() as session:
            await _create_terminal_submission(
                session,
                driver_id=driver.id,
                bank_id=bank_id,
                files=files,
                now=now,
                settings=settings,
                decided_by=admin.id,
            )
            await session.commit()
        async with db_sessionmaker() as session:
            with pytest.raises(AppError) as raised:
                await purge_terminal_file_kyc(
                    session,
                    storage=storage,
                    limit=10,
                    dry_run=False,
                    actor_user_id=admin.id,
                    reason="synthetic_outage_probe",
                    now=now,
                )
            assert raised.value.code == "FILE_STORAGE_UNAVAILABLE"
            await session.rollback()
        async with db_sessionmaker() as session:
            retained = await session.scalar(select(DriverKycSubmission))
            assert retained.purged_at is not None
            assert retained.encrypted_nin is None
            pending = list(await session.scalars(select(StoredObjectDeletion)))
            assert len(pending) == 2
            assert {row.state for row in pending} == {"pending"}
            assert sum(row.last_error_code == "storage_unavailable" for row in pending) == 1
            submissions = int(await session.scalar(select(func.count(DriverKycSubmission.id))) or 0)
            documents = int(await session.scalar(select(func.count(DriverKycDocument.id))) or 0)
            return submissions, documents

    assert asyncio.run(exercise()) == (1, 0)


def test_mid_batch_storage_outage_is_idempotently_recoverable(db_sessionmaker, settings) -> None:
    admin, driver, _, bank_id, files = _seed_driver_authority(
        db_sessionmaker, suffix="retention-mid-batch"
    )
    storage = FakeStorageProvider()
    now = datetime.now(UTC)

    async def exercise() -> tuple[int, int]:
        async with db_sessionmaker() as session:
            await _create_terminal_submission(
                session,
                driver_id=driver.id,
                bank_id=bank_id,
                files=files,
                now=now,
                settings=settings,
                decided_by=admin.id,
            )
            await session.commit()

        original_delete = storage.delete
        calls = 0

        async def fail_second_delete(object_key: str) -> None:
            nonlocal calls
            calls += 1
            if calls == 2:
                raise StorageUnavailable("synthetic mid-batch outage")
            await original_delete(object_key)

        storage.delete = fail_second_delete  # type: ignore[method-assign]
        async with db_sessionmaker() as session:
            with pytest.raises(AppError) as raised:
                await purge_terminal_file_kyc(
                    session,
                    storage=storage,
                    limit=10,
                    dry_run=False,
                    actor_user_id=admin.id,
                    reason="synthetic_mid_batch_outage",
                    now=now,
                )
            assert raised.value.code == "FILE_STORAGE_UNAVAILABLE"
            await session.rollback()

        storage.delete = original_delete  # type: ignore[method-assign]
        assert (
            await process_stored_object_deletions(db_sessionmaker, storage=storage, limit=10) == 1
        )
        async with db_sessionmaker() as session:
            retried = await purge_terminal_file_kyc(
                session,
                storage=storage,
                limit=10,
                dry_run=False,
                actor_user_id=admin.id,
                reason="synthetic_mid_batch_retry",
                now=now,
            )
            await session.commit()
            assert set(await session.scalars(select(StoredObjectDeletion.state))) == {"completed"}
            retained = await session.scalar(select(DriverKycSubmission))
            assert retained.purged_at is not None
            assert retained.encrypted_nin is None
        return retried.purged_submissions, retried.purged_files

    assert asyncio.run(exercise()) == (0, 0)
    assert len(set(storage.deleted)) == 2


def test_kill_after_external_delete_recovers_from_durable_intent(
    postgis_db_sessionmaker, settings
) -> None:
    db_sessionmaker = postgis_db_sessionmaker
    admin, driver, _, bank_id, files = _seed_driver_authority(
        db_sessionmaker, suffix="retention-kill-restart"
    )
    storage = FakeStorageProvider()
    now = datetime.now(UTC)

    async def exercise() -> tuple[int, int, int, list[str]]:
        async with db_sessionmaker() as session:
            await _create_terminal_submission(
                session,
                driver_id=driver.id,
                bank_id=bank_id,
                files=files,
                now=now,
                settings=settings,
                decided_by=admin.id,
            )
            await session.commit()

        original_delete = storage.delete
        killed = False

        async def kill_after_delete(object_key: str) -> None:
            nonlocal killed
            await original_delete(object_key)
            if not killed:
                killed = True
                raise RuntimeError("synthetic process kill after provider delete")

        storage.delete = kill_after_delete  # type: ignore[method-assign]
        async with db_sessionmaker() as session:
            with pytest.raises(RuntimeError, match="synthetic process kill"):
                await purge_terminal_file_kyc(
                    session,
                    storage=storage,
                    limit=10,
                    dry_run=False,
                    actor_user_id=admin.id,
                    reason="synthetic_kill_restart",
                    now=now,
                )
            await session.rollback()

        async with db_sessionmaker() as session:
            assert int(await session.scalar(select(func.count(DriverKycSubmission.id))) or 0) == 1
            assert int(await session.scalar(select(func.count(DriverKycDocument.id))) or 0) == 0
            retained = await session.scalar(select(DriverKycSubmission))
            assert retained.purged_at is not None and retained.encrypted_nin is None
            pending = list(await session.scalars(select(StoredObjectDeletion)))
            assert len(pending) == 2
            assert {row.state for row in pending} == {"pending"}
            owned_upload_intent_ids = {
                row.upload_intent_id for row in pending if row.upload_intent_id is not None
            }
            assert {row.object_checksum_sha256 for row in pending} == {
                "1" * 64,
                "2" * 64,
            }

        storage.delete = original_delete  # type: ignore[method-assign]
        assert (
            await process_stored_object_deletions(
                db_sessionmaker,
                storage=storage,
                limit=10,
            )
            == 1
        )
        async with db_sessionmaker() as session:
            remaining_submissions = int(
                await session.scalar(select(func.count(DriverKycSubmission.id))) or 0
            )
            remaining_documents = int(
                await session.scalar(select(func.count(DriverKycDocument.id))) or 0
            )
            remaining_owned_upload_intents = int(
                await session.scalar(
                    select(func.count(FileUploadIntent.id)).where(
                        FileUploadIntent.id.in_(owned_upload_intent_ids)
                    )
                )
                or 0
            )
            states = list(
                await session.scalars(
                    select(StoredObjectDeletion.state).order_by(StoredObjectDeletion.id)
                )
            )
        return remaining_submissions, remaining_documents, remaining_owned_upload_intents, states

    assert asyncio.run(exercise()) == (1, 0, 0, ["completed", "completed"])


def test_admin_retention_endpoint_is_dry_run_first_with_fixed_policy(
    db_client,
    db_sessionmaker,
    settings,
) -> None:
    admin, driver, _, _, _ = _seed_driver_authority(db_sessionmaker, suffix="retention-api")
    storage = FakeStorageProvider()
    db_client.app.dependency_overrides[get_storage_provider] = lambda: storage
    headers = auth_headers(db_client, admin.email, PASSWORD)
    driver_auth = auth_headers(db_client, driver.email, PASSWORD)
    configured = settings

    try:
        db_client.app.dependency_overrides[get_settings] = lambda: configured
        planned = db_client.post(
            "/api/v1/admin/operations/file-kyc-retention",
            headers=headers,
            json={"dry_run": True, "reason": "synthetic_api_retention_review"},
        )
        forbidden = db_client.post(
            "/api/v1/admin/operations/file-kyc-retention",
            headers=driver_auth,
            json={"dry_run": True, "reason": "synthetic_api_retention_review"},
        )
        unsafe = db_client.post(
            "/api/v1/admin/operations/file-kyc-retention",
            headers=headers,
            json={"dry_run": False, "reason": "unsafe_api_retention_execution"},
        )
    finally:
        db_client.app.dependency_overrides.pop(get_storage_provider, None)
        db_client.app.dependency_overrides.pop(get_settings, None)

    assert planned.status_code == 200, planned.text
    assert planned.json()["policy_configured"] is True
    assert planned.json()["dry_run"] is True
    assert forbidden.status_code == 403
    assert unsafe.status_code == 200
    assert unsafe.json()["policy_configured"] is True


def test_postgres_retention_lock_prevents_concurrent_double_purge(
    postgis_db_sessionmaker,
    settings,
) -> None:
    sessionmaker = postgis_db_sessionmaker
    admin, driver, _, bank_id, files = _seed_driver_authority(
        sessionmaker, suffix="retention-pg-lock"
    )
    storage = FakeStorageProvider()
    now = datetime.now(UTC)

    async def exercise():
        entered = asyncio.Event()
        release = asyncio.Event()
        original_delete = storage.delete
        first_delete = True

        async def blocking_delete(object_key: str) -> None:
            nonlocal first_delete
            if first_delete:
                first_delete = False
                entered.set()
                await release.wait()
            await original_delete(object_key)

        storage.delete = blocking_delete  # type: ignore[method-assign]
        async with sessionmaker() as seed_session:
            await _create_terminal_submission(
                seed_session,
                driver_id=driver.id,
                bank_id=bank_id,
                files=files,
                now=now,
                settings=settings,
                decided_by=admin.id,
            )
            await seed_session.commit()

        async def first_run():
            async with sessionmaker() as session:
                result = await purge_terminal_file_kyc(
                    session,
                    storage=storage,
                    limit=10,
                    dry_run=False,
                    actor_user_id=admin.id,
                    reason="synthetic_pg_retention_first",
                    now=now,
                )
                await session.commit()
                return result

        first_task = asyncio.create_task(first_run())
        await entered.wait()
        async with sessionmaker() as second_session:
            second = await purge_terminal_file_kyc(
                second_session,
                storage=storage,
                limit=10,
                dry_run=False,
                actor_user_id=admin.id,
                reason="synthetic_pg_retention_second",
                now=now,
            )
            await second_session.commit()
        release.set()
        first = await first_task
        async with sessionmaker() as session:
            remaining = int(await session.scalar(select(func.count(DriverKycSubmission.id))) or 0)
            executions = int(
                await session.scalar(
                    select(func.count(AuditEvent.id)).where(
                        AuditEvent.action == "file_kyc.retention_executed"
                    )
                )
                or 0
            )
        return first, second, remaining, executions

    first, second, remaining, executions = asyncio.run(exercise())
    assert first.lock_acquired is True
    assert first.purged_submissions == 1
    assert second.lock_acquired is False
    assert second.purged_submissions == 0
    assert remaining == 1
    assert executions == 1
    assert len(storage.deleted) == 2


def test_postgres_deletion_intent_fences_concurrent_new_file_reference(
    postgis_db_sessionmaker,
    settings,
) -> None:
    sessionmaker = postgis_db_sessionmaker
    admin, driver, _, bank_id, files = _seed_driver_authority(
        sessionmaker, suffix="retention-reference-fence"
    )
    organization, _ = create_test_organization(sessionmaker, owner_user_id=admin.id)
    campaign = create_test_campaign(
        sessionmaker,
        organization_id=organization.id,
        created_by_user_id=admin.id,
    )
    storage = FakeStorageProvider()
    now = datetime.now(UTC)

    async def exercise() -> None:
        async with sessionmaker() as session:
            await _create_terminal_submission(
                session,
                driver_id=driver.id,
                bank_id=bank_id,
                files=files,
                now=now,
                settings=settings,
                decided_by=admin.id,
            )
            creative = CampaignCreative(
                campaign_id=campaign.id,
                name="Synthetic pending reference",
                creative_type="image",
                placement="vehicle_exterior",
                asset_url="https://example.test/pending.png",
                status="draft",
            )
            session.add(creative)
            await session.commit()
            creative_id = creative.id

        entered = asyncio.Event()
        release = asyncio.Event()
        original_delete = storage.delete

        async def blocking_delete(object_key: str) -> None:
            entered.set()
            await release.wait()
            await original_delete(object_key)

        storage.delete = blocking_delete  # type: ignore[method-assign]

        async def purge() -> None:
            async with sessionmaker() as session:
                await purge_terminal_file_kyc(
                    session,
                    storage=storage,
                    limit=10,
                    dry_run=False,
                    actor_user_id=admin.id,
                    reason="synthetic_reference_fence",
                    now=now,
                )
                await session.commit()

        task = asyncio.create_task(purge())
        await entered.wait()
        try:
            async with sessionmaker() as session:
                creative = await session.get(CampaignCreative, creative_id)
                assert creative is not None
                creative.asset_url = None
                creative.stored_file_id = next(iter(files.values()))
                with pytest.raises((DBAPIError, ValueError), match="active deletion intent"):
                    await session.flush()
                await session.rollback()
        finally:
            release.set()
            await task

    asyncio.run(exercise())


def test_postgres_deletion_waits_for_prior_reference_then_skips_that_file(
    postgis_db_sessionmaker,
    settings,
) -> None:
    sessionmaker = postgis_db_sessionmaker
    admin, driver, _, bank_id, files = _seed_driver_authority(
        sessionmaker, suffix="retention-prior-reference"
    )
    organization, _ = create_test_organization(sessionmaker, owner_user_id=admin.id)
    campaign = create_test_campaign(
        sessionmaker,
        organization_id=organization.id,
        created_by_user_id=admin.id,
    )
    storage = FakeStorageProvider()
    now = datetime.now(UTC)
    target_file_id = next(iter(files.values()))

    async def exercise() -> None:
        async with sessionmaker() as seed_session:
            await _create_terminal_submission(
                seed_session,
                driver_id=driver.id,
                bank_id=bank_id,
                files=files,
                now=now,
                settings=settings,
                decided_by=admin.id,
            )
            creative = CampaignCreative(
                campaign_id=campaign.id,
                name="Synthetic prior reference",
                creative_type="image",
                placement="vehicle_exterior",
                asset_url="https://example.test/prior.png",
                status="draft",
            )
            seed_session.add(creative)
            await seed_session.commit()
            creative_id = creative.id

        async with sessionmaker() as link_session:
            creative = await link_session.get(CampaignCreative, creative_id)
            assert creative is not None
            creative.asset_url = None
            creative.stored_file_id = target_file_id
            await link_session.flush()

            async def purge():
                async with sessionmaker() as purge_session:
                    result = await purge_terminal_file_kyc(
                        purge_session,
                        storage=storage,
                        limit=10,
                        dry_run=False,
                        actor_user_id=admin.id,
                        reason="synthetic_prior_reference",
                        now=now,
                    )
                    await purge_session.commit()
                    return result

            task = asyncio.create_task(purge())
            with pytest.raises(TimeoutError):
                await asyncio.wait_for(asyncio.shield(task), timeout=0.1)
            await link_session.commit()
            result = await task
        assert result.purged_submissions == 1
        assert result.purged_files == 1
        async with sessionmaker() as session:
            assert await session.get(StoredFile, target_file_id) is not None

    asyncio.run(exercise())


def test_kyc_retirement_keeps_deletion_pending_when_provider_versions_remain(
    db_sessionmaker, settings
):
    from app.adapters.storage import StorageObjectConflict

    class RetainsVersions(FakeStorageProvider):
        async def delete_all_versions(self, object_key):
            raise StorageObjectConflict("provider version still present")

    admin, driver, _, bank_id, files = _seed_driver_authority(
        db_sessionmaker, suffix="retained-provider-versions"
    )
    storage = RetainsVersions()
    now = datetime.now(UTC)

    async def exercise():
        async with db_sessionmaker() as session:
            submission = await _create_terminal_submission(
                session,
                driver_id=driver.id,
                bank_id=bank_id,
                files=files,
                now=now,
                settings=settings,
                decided_by=admin.id,
            )
            identity = submission.id
            await session.commit()
            with pytest.raises(AppError) as unavailable:
                await purge_terminal_file_kyc(
                    session,
                    storage=storage,
                    limit=10,
                    dry_run=False,
                    actor_user_id=admin.id,
                    reason="version_deletion_retry",
                    now=now,
                )
            assert unavailable.value.code == "FILE_STORAGE_UNAVAILABLE"
        async with db_sessionmaker() as session:
            shell = await session.get(DriverKycSubmission, identity)
            assert shell.purged_at is not None and shell.encrypted_nin is None
            receipts = list(await session.scalars(select(StoredObjectDeletion)))
            assert len(receipts) == 2
            assert {row.state for row in receipts} == {"pending"}
            failed = [row for row in receipts if row.attempts]
            assert len(failed) == 1
            assert failed[0].last_error_code == "storage_object_remains"
            assert failed[0].provider_deleted_at is None
        assert (
            await process_stored_object_deletions(
                db_sessionmaker, storage=FakeStorageProvider(), limit=10
            )
            == 1
        )

    asyncio.run(exercise())


async def _lapsed_car_submission(
    session,
    *,
    admin_id,
    driver_id,
    vehicle_id,
    files,
    settings,
    now,
    approval_ended,
    approved_first=True,
):
    """A car uploaded and approved twelve months ago whose approval ended at
    `approval_ended`; the expiry sweep wrote its `expired` decision today.
    Without `approved_first`, staff recorded `expired` (with that date) as the
    car's first review decision today."""
    view = await submit_vehicle_evidence(
        session,
        actor_user_id=driver_id,
        vehicle_id=vehicle_id,
        client_request_id=uuid4(),
        document_file_ids={
            key: files[key] for key in ("registration", "insurance", "vehicle_photo")
        },
        settings=settings,
    )
    submission = view.submission
    submission.created_at = now - timedelta(days=365)
    submission.status = KycSubmissionStatus.EXPIRED
    decisions = ((1, "approved"), (2, "expired")) if approved_first else ((1, "expired"),)
    for sequence, decision in decisions:
        approved = decision == "approved"
        session.add(
            VehicleEvidenceReviewDecision(
                submission_id=submission.id,
                sequence=sequence,
                client_request_id=uuid4(),
                request_fingerprint=f"{sequence}" * 64,
                decision=decision,
                reason_code="complete_current_evidence" if approved else "expired_evidence",
                owner_match_confirmed=approved,
                vehicle_identity_confirmed=approved,
                roadworthy_confirmed=approved,
                pilot_car_confirmed=approved,
                documents_readable_confirmed=approved,
                valid_until=approval_ended,
                decided_by_user_id=admin_id if approved or not approved_first else None,
                **({"created_at": now - timedelta(days=365)} if approved else {}),
            )
        )
        await session.flush()
    return submission.id


def test_car_retention_runs_from_the_approval_end_not_upload_or_the_late_sweep(
    db_sessionmaker, settings
) -> None:
    """D215: a car's clock starts when its approval really ended. Ended
    yesterday: kept, though uploaded a year ago. Ended seven months ago but
    only swept today: purged. Marked expired at its first review today, with a
    date ten months back: kept, as no approval ever existed to end then."""
    now = datetime.now(UTC)
    ended = {
        "yesterday": now - timedelta(days=1),
        "seven-months": now - timedelta(days=213),
        "first-review": now - timedelta(days=300),
    }
    seeded = {}
    for label in ended:
        admin, driver, profile, _, files = _seed_driver_authority(
            db_sessionmaker, suffix=f"retention-car-{label}"
        )
        vehicle = create_test_vehicle(
            db_sessionmaker,
            driver_profile_id=profile.id,
            plate_number={"yesterday": "LAP-001", "seven-months": "LAP-007"}.get(label, "LAP-010"),
        )
        seeded[label] = admin, driver, vehicle, files

    async def exercise():
        submissions = {}
        for label, approval_ended in ended.items():
            admin, driver, vehicle, files = seeded[label]
            async with db_sessionmaker() as session:
                submissions[label] = await _lapsed_car_submission(
                    session,
                    admin_id=admin.id,
                    driver_id=driver.id,
                    vehicle_id=vehicle.id,
                    files=files,
                    settings=settings,
                    now=now,
                    approval_ended=approval_ended,
                    approved_first=label != "first-review",
                )
                await session.commit()
        results = []
        for dry_run in (True, False):
            async with db_sessionmaker() as session:
                results.append(
                    await purge_terminal_file_kyc(
                        session,
                        storage=FakeStorageProvider(),
                        limit=10,
                        dry_run=dry_run,
                        actor_user_id=admin.id,
                        reason="synthetic_car_retention",
                        now=now,
                    )
                )
                await session.commit()
        async with db_sessionmaker() as session:
            purged = {
                label: (await session.get(VehicleEvidenceSubmission, identity)).purged_at
                is not None
                for label, identity in submissions.items()
            }
        return results, purged

    (planned, executed), purged = asyncio.run(exercise())
    assert planned.eligible_submissions == 1
    assert (executed.purged_submissions, executed.purged_files) == (1, 3)
    assert purged == {"yesterday": False, "seven-months": True, "first-review": False}


def test_approved_person_with_an_old_expired_licence_is_never_purged(
    db_sessionmaker, settings
) -> None:
    """An approved submission stays out of the purge even when its licence's
    recorded expiry date passed eight months ago (S-1 changes only the clock of
    rejected or expired submissions)."""
    admin, driver, _, bank_id, files = _seed_driver_authority(
        db_sessionmaker, suffix="retention-approved-expired-licence"
    )
    now = datetime.now(UTC)

    async def exercise():
        async with db_sessionmaker() as session:
            view = await submit_driver_kyc(
                session,
                actor_user_id=driver.id,
                client_request_id=uuid4(),
                nin=NIN,
                bank_account_version_id=bank_id,
                document_file_ids={
                    name: files[name] for name in ("driver_license", "driver_photo")
                },
                crypto=EnvelopeCryptoProvider(keys={1: bytes(range(32))}, active_key_version=1),
                settings=settings,
                agreement_version="1",
                agreement_accepted=True,
            )
            view.submission.created_at = now - timedelta(days=400)
            view.submission.status = KycSubmissionStatus.APPROVED
            licence_expired = (now - timedelta(days=245)).date().isoformat()
            session.add(
                DriverKycReviewDecision(
                    submission_id=view.submission.id,
                    client_request_id=uuid4(),
                    request_fingerprint="c" * 64,
                    decision="approved",
                    reason_code="complete_current_evidence",
                    identity_match_confirmed=True,
                    bank_account_match_confirmed=True,
                    documents_readable_confirmed=True,
                    decided_by_user_id=admin.id,
                    document_reviews={
                        "driver_license": {"status": "accepted", "expires_on": licence_expired}
                    },
                    created_at=now - timedelta(days=400),
                )
            )
            identity = view.submission.id
            await session.commit()
        async with db_sessionmaker() as session:
            result = await purge_terminal_file_kyc(
                session,
                storage=FakeStorageProvider(),
                limit=10,
                dry_run=False,
                actor_user_id=admin.id,
                reason="synthetic_approved_retention",
                now=now,
            )
            await session.commit()
            kept = await session.get(DriverKycSubmission, identity)
            documents = int(
                await session.scalar(
                    select(func.count(DriverKycDocument.id)).where(
                        DriverKycDocument.submission_id == identity
                    )
                )
                or 0
            )
            return result.eligible_submissions, kept.purged_at, documents

    assert asyncio.run(exercise()) == (0, None, 2)


def test_recovery_never_deletes_a_queued_identity_file_before_its_six_months(
    db_sessionmaker, settings
) -> None:
    """A deletion request committed for a person submission uploaded 200 days
    ago but rejected yesterday (as the old upload clock allowed) is not sent to
    storage by the inline purge or by the recovery job: the six-month check
    from the rejection runs again immediately before every KYC object delete."""
    admin, driver, _, bank_id, files = _seed_driver_authority(
        db_sessionmaker, suffix="retention-queued-early"
    )
    storage = FakeStorageProvider()
    now = datetime.now(UTC)

    async def exercise():
        async with db_sessionmaker() as session:
            submission = await _create_terminal_submission(
                session,
                driver_id=driver.id,
                bank_id=bank_id,
                files=files,
                now=now,
                settings=settings,
                decided_by=admin.id,
                decided_at=now - timedelta(days=1),
            )
            submission.created_at = now - timedelta(days=200)
            await session.commit()
        # A run whose clock is wrong commits the deletion requests; storage is
        # contacted only after the commit, and the real-time check refuses it.
        async with db_sessionmaker() as session:
            with pytest.raises(AppError) as refused:
                await purge_terminal_file_kyc(
                    session,
                    storage=storage,
                    limit=10,
                    dry_run=False,
                    actor_user_id=admin.id,
                    reason="synthetic_early_queue",
                    now=now + timedelta(days=190),
                )
            assert refused.value.code == "KYC_RETENTION_AUTHORITY_REQUIRED"
            await session.rollback()
        failed: list = []
        completed = await process_stored_object_deletions(
            db_sessionmaker, storage=storage, limit=10, failed_ids=failed
        )
        async with db_sessionmaker() as session:
            states = sorted(await session.scalars(select(StoredObjectDeletion.state)))
        return completed, failed, states

    completed, failed, states = asyncio.run(exercise())
    assert storage.deleted == []
    assert (completed, failed) == (0, [])
    assert states == ["pending", "pending"]


def test_deletion_queue_takes_rows_in_order_of_last_try(db_sessionmaker) -> None:
    """REQ-391: two rows storage keeps refusing and a row waiting on one of them
    do not hold the queue: each taken row is stamped, so with two rows per run
    the good row is deleted on the second run."""
    _, driver, _, _, files = _seed_driver_authority(db_sessionmaker, suffix="deletion-order")
    now = datetime.now(UTC)

    class RefusesSome(FakeStorageProvider):
        refused: set[str] = set()

        async def delete(self, object_key: str) -> None:
            if object_key in self.refused:
                raise StorageUnavailable("synthetic lasting refusal")
            await super().delete(object_key)

    storage = RefusesSome()

    async def exercise():
        async with db_sessionmaker() as session:
            stored = await session.get(StoredFile, files["driver_license"])
            waiting_owner = stored.upload_intent_id
            rows = {}
            for minutes, label, owner_id, upload_intent_id in (
                (10, "waiting", waiting_owner, waiting_owner),
                (9, "refused-1", waiting_owner, None),
                (8, "refused-2", uuid4(), None),
                (7, "good", uuid4(), None),
            ):
                row = await ensure_stored_object_deletion(
                    session,
                    storage_key=f"managed/order/{label}",
                    object_checksum_sha256="d" * 64,
                    reason="synthetic_queue_order",
                    owner_type="file_upload_intent",
                    owner_id=owner_id,
                    organization_id=None,
                    subject_user_id=driver.id,
                    upload_intent_id=upload_intent_id,
                )
                row.updated_at = now - timedelta(minutes=minutes)
                if label == "waiting":
                    row.state = "provider_deleted"
                    row.provider_deleted_at = now - timedelta(minutes=minutes)
                rows[label] = row.id
            await session.commit()
        storage.refused = {"managed/order/refused-1", "managed/order/refused-2"}
        for _ in range(2):
            await process_stored_object_deletions(db_sessionmaker, storage=storage, limit=2)
        async with db_sessionmaker() as session:
            return {
                label: (await session.get(StoredObjectDeletion, identity)).state
                for label, identity in rows.items()
            }

    assert asyncio.run(exercise()) == {
        "waiting": "provider_deleted",
        "refused-1": "pending",
        "refused-2": "pending",
        "good": "completed",
    }
