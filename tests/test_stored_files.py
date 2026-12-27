import asyncio
import hashlib
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from conftest import (
    auth_headers,
    create_test_campaign,
    create_test_campaign_creative,
    create_test_driver_profile,
    create_test_organization,
    create_test_user,
)
from sqlalchemy import func, select

import app.services.stored_object_deletions as stored_object_deletions
import app.services.unexpected_errors as unexpected_errors
from app.adapters.storage import (
    ObjectMetadata,
    PresignedGet,
    PresignedPost,
    StorageObjectConflict,
    StorageObjectNotFound,
    StorageProvider,
    StorageUnavailable,
)
from app.api.v1.dependencies import get_storage_provider
from app.jobs import file_lifecycle as file_lifecycle_jobs
from app.models.audit import AuditEvent
from app.models.campaign import CreativeStatus
from app.models.organization import MembershipRole
from app.models.stored_file import FileUploadIntent, StoredFile, StoredObjectDeletion
from app.models.user import UserRole
from app.services.stored_files import purge_expired_upload_intents
from app.services.stored_object_deletions import (
    delete_stored_object,
    ensure_stored_object_deletion,
    process_stored_object_deletions,
)

PASSWORD = "long-secure-password"


def test_generated_object_put_has_no_hidden_sdk_retry():
    import threading
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    from app.adapters.storage import S3StorageProvider, StorageWriteUncertain

    writes = []

    class UncertainStorage(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def do_GET(self):
            self.respond(404, "NoSuchKey")

        def do_PUT(self):
            self.rfile.read(int(self.headers["Content-Length"]))
            writes.append(self.path)
            self.respond(503, "ServiceUnavailable")

        def respond(self, status, code):
            body = f"<Error><Code>{code}</Code></Error>".encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/xml")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    server = ThreadingHTTPServer(("127.0.0.1", 0), UncertainStorage)
    thread = threading.Thread(target=server.serve_forever)
    thread.start()
    endpoint = f"http://127.0.0.1:{server.server_port}"
    provider = S3StorageProvider(
        endpoint_url=endpoint,
        public_endpoint_url=endpoint,
        region="us-east-1",
        bucket="synthetic",
        access_key_id="synthetic-local",
        secret_access_key="synthetic-local",
    )
    try:
        with pytest.raises(StorageWriteUncertain):
            asyncio.run(
                provider.put(
                    object_key="managed/report.csv",
                    content_type="text/csv",
                    data=b"synthetic",
                    checksum_sha256=hashlib.sha256(b"synthetic").hexdigest(),
                )
            )
        assert writes == ["/synthetic/managed/report.csv"]
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)


def test_generated_object_put_conflict_accepts_an_identical_concurrent_write():
    import threading
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    from app.adapters.storage import S3StorageProvider

    data = b"synthetic"
    stored = []

    class RacedStorage(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def do_GET(self):
            if not stored:
                self.respond(404, b"<Error><Code>NoSuchKey</Code></Error>", "application/xml")
            else:
                self.respond(200, data, "text/csv")

        def do_PUT(self):
            self.rfile.read(int(self.headers["Content-Length"]))
            # Another writer stored the same bytes first.
            stored.append(self.path)
            self.respond(412, b"<Error><Code>PreconditionFailed</Code></Error>", "application/xml")

        def respond(self, status, body, content_type):
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    server = ThreadingHTTPServer(("127.0.0.1", 0), RacedStorage)
    thread = threading.Thread(target=server.serve_forever)
    thread.start()
    endpoint = f"http://127.0.0.1:{server.server_port}"
    provider = S3StorageProvider(
        endpoint_url=endpoint,
        public_endpoint_url=endpoint,
        region="us-east-1",
        bucket="synthetic",
        access_key_id="synthetic-local",
        secret_access_key="synthetic-local",
    )
    try:
        observed = asyncio.run(
            provider.put(
                object_key="managed/report.csv",
                content_type="text/csv",
                data=data,
                checksum_sha256=hashlib.sha256(data).hexdigest(),
            )
        )
        assert observed.size_bytes == len(data)
        assert observed.checksum_sha256 == hashlib.sha256(data).hexdigest()
        assert stored == ["/synthetic/managed/report.csv"]
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)


def test_generated_object_put_conflict_refuses_different_concurrent_bytes():
    from unittest.mock import Mock

    from app.adapters.storage.s3 import S3StorageProvider

    data = b"synthetic"
    checksum = hashlib.sha256(data).hexdigest()
    provider = object.__new__(S3StorageProvider)
    provider._bucket = "synthetic"
    conflict = Exception("conflict")
    conflict.response = {"Error": {"Code": "PreconditionFailed"}}
    provider._put_client = Mock()
    provider._put_client.put_object.side_effect = conflict
    # Nothing is there at first; then another writer has stored something else.
    provider._stat_sync = Mock(
        side_effect=[
            StorageObjectNotFound("missing"),
            ObjectMetadata(
                object_key="managed/report.csv",
                content_type="text/csv",
                size_bytes=len(data),
                checksum_sha256=hashlib.sha256(b"different").hexdigest(),
            ),
        ]
    )

    with pytest.raises(StorageObjectConflict):
        provider._put_sync(
            object_key="managed/report.csv",
            content_type="text/csv",
            data=data,
            checksum_sha256=checksum,
        )

    provider._put_client.put_object.assert_called_once()


@pytest.mark.parametrize("destination_exists", [False, True])
def test_s3_promotion_keeps_temporary_source(destination_exists):
    from unittest.mock import Mock

    from app.adapters.storage.s3 import S3StorageProvider

    provider = object.__new__(S3StorageProvider)
    provider._bucket = "synthetic"
    provider._client = Mock()
    provider._put_client = Mock()
    metadata = ObjectMetadata("managed/exact", 68, "image/png", "a" * 64)
    provider._stat_sync = Mock(
        side_effect=[metadata]
        if destination_exists
        else [StorageObjectNotFound("missing"), metadata]
    )
    assert provider._promote_sync("temporary/exact", "managed/exact") == metadata
    provider._put_client.delete_object.assert_not_called()
    assert provider._put_client.copy_object.call_count == int(not destination_exists)


def _synthetic_s3_provider():
    from app.adapters.storage.s3 import S3StorageProvider

    # Building the clients opens no connection.
    return S3StorageProvider(
        endpoint_url="http://127.0.0.1:9",
        public_endpoint_url="http://127.0.0.1:9",
        region="us-east-1",
        bucket="synthetic",
        access_key_id="synthetic-local",
        secret_access_key="synthetic-local",
    )


def test_s3_clients_cut_off_a_stalled_connection():
    """REQ-385 S1: every storage client gives up on a stalled connection; reads
    and listings get two attempts in total, writes exactly one."""
    provider = _synthetic_s3_provider()
    clients = {
        "read": provider._client,
        "presign": provider._public_client,
        "write": provider._put_client,
    }
    for name, client in clients.items():
        config = client.meta.config
        assert (config.connect_timeout, config.read_timeout) == (5, 20), name
        assert config.signature_version == "s3v4", name
        assert config.s3 == {"addressing_style": "path"}, name
    assert provider._client.meta.config.retries == {"mode": "standard", "total_max_attempts": 2}
    assert provider._public_client.meta.config.retries == {
        "mode": "standard",
        "total_max_attempts": 2,
    }
    assert provider._put_client.meta.config.retries == {
        "mode": "standard",
        "total_max_attempts": 1,
    }


def test_s3_every_write_goes_through_the_single_attempt_client():
    """REQ-385 S1: no call that changes storage is sent through a retrying client."""
    from unittest.mock import Mock

    from app.adapters.storage.s3 import S3StorageProvider

    provider = object.__new__(S3StorageProvider)
    provider._bucket = "synthetic"
    provider._client = Mock()
    provider._public_client = Mock()
    provider._put_client = Mock()
    data = b"synthetic"
    checksum = hashlib.sha256(data).hexdigest()
    written = ObjectMetadata("managed/report.csv", len(data), "text/csv", checksum)
    provider._stat_sync = Mock(
        side_effect=[
            StorageObjectNotFound("missing"),  # put: destination is free
            written,  # put: read back
            StorageObjectNotFound("missing"),  # promote: destination is free
            written,  # promote: read back
            StorageObjectNotFound("missing"),  # delete_all_versions: gone
        ]
    )
    provider._client.get_paginator.return_value.paginate.side_effect = [
        [{"Versions": [{"Key": "managed/old", "VersionId": "v1"}]}],
        [{}],
    ]

    async def exercise() -> None:
        await provider.put(
            object_key="managed/report.csv",
            content_type="text/csv",
            data=data,
            checksum_sha256=checksum,
        )
        await provider.promote(source_key="temporary/report.csv", destination_key="managed/x")
        await provider.delete("managed/gone")
        await provider.delete_all_versions("managed/old")

    asyncio.run(exercise())

    def operations(client) -> set[str]:
        return {call[0].split(".")[0].split("(")[0] for call in client.mock_calls}

    assert operations(provider._put_client) == {"put_object", "copy_object", "delete_object"}
    assert provider._put_client.delete_object.call_count == 2
    assert operations(provider._client) == {"get_paginator"}
    assert operations(provider._public_client) == set()


class FakeStorageProvider(StorageProvider):
    async def delete_all_versions(self, object_key: str) -> None:
        await self.delete(object_key)
        if object_key in self.objects:
            raise StorageObjectConflict("Private object remains after deletion")

    def __init__(self) -> None:
        self.objects: dict[str, ObjectMetadata] = {}
        self.contents: dict[str, bytes] = {}
        self.presigned: list[dict[str, object]] = []
        self.presigned_gets: list[dict[str, object]] = []
        self.deleted: list[str] = []
        self.unavailable = False

    async def presign_post(
        self,
        *,
        object_key: str,
        content_type: str,
        size_bytes: int,
        checksum_sha256: str,
        expires_in_seconds: int,
    ) -> PresignedPost:
        if self.unavailable:
            raise StorageUnavailable("storage is unavailable")
        request = {
            "object_key": object_key,
            "content_type": content_type,
            "size_bytes": size_bytes,
            "checksum_sha256": checksum_sha256,
            "expires_in_seconds": expires_in_seconds,
        }
        self.presigned.append(request)
        return PresignedPost(
            url="http://storage.test/cardvert-private",
            fields={
                "key": object_key,
                "Content-Type": content_type,
                "x-amz-meta-sha256": checksum_sha256,
            },
        )

    async def stat(self, object_key: str) -> ObjectMetadata:
        if self.unavailable:
            raise StorageUnavailable("storage is unavailable")
        try:
            return self.objects[object_key]
        except KeyError:
            raise StorageObjectNotFound(object_key) from None

    async def put(
        self,
        *,
        object_key: str,
        content_type: str,
        data: bytes,
        checksum_sha256: str,
    ) -> ObjectMetadata:
        if self.unavailable:
            raise StorageUnavailable("storage is unavailable")
        observed_hash = hashlib.sha256(data).hexdigest()
        if observed_hash != checksum_sha256:
            raise StorageObjectConflict("checksum mismatch")
        existing = self.objects.get(object_key)
        if existing is not None:
            if (
                existing.content_type != content_type
                or existing.size_bytes != len(data)
                or existing.checksum_sha256 != checksum_sha256
                or self.contents.get(object_key) != data
            ):
                raise StorageObjectConflict("immutable object mismatch")
            return existing
        metadata = ObjectMetadata(
            object_key=object_key,
            size_bytes=len(data),
            content_type=content_type,
            checksum_sha256=checksum_sha256,
        )
        self.objects[object_key] = metadata
        self.contents[object_key] = data
        return metadata

    async def stream(self, object_key: str):
        if self.unavailable:
            raise StorageUnavailable("storage is unavailable")
        try:
            yield self.contents[object_key]
        except KeyError:
            raise StorageObjectNotFound(object_key) from None

    async def presign_get(
        self, *, object_key: str, expires_in_seconds: int, download_filename: str | None = None
    ) -> PresignedGet:
        if self.unavailable:
            raise StorageUnavailable("storage is unavailable")
        self.presigned_gets.append(
            {"object_key": object_key, "expires_in_seconds": expires_in_seconds}
        )
        return PresignedGet(
            url="http://storage.test/private-download",
            expires_in_seconds=expires_in_seconds,
        )

    async def promote(self, *, source_key: str, destination_key: str) -> ObjectMetadata:
        if self.unavailable:
            raise StorageUnavailable("storage is unavailable")
        if destination_key in self.objects:
            return self.objects[destination_key]
        try:
            metadata = self.objects[source_key]
        except KeyError:
            raise StorageObjectNotFound(source_key) from None
        promoted = replace(metadata, object_key=destination_key)
        self.objects[destination_key] = promoted
        if source_key in self.contents:
            self.contents[destination_key] = self.contents[source_key]
        return promoted

    async def delete(self, object_key: str) -> None:
        if self.unavailable:
            raise StorageUnavailable("storage is unavailable")
        self.deleted.append(object_key)
        self.objects.pop(object_key, None)
        self.contents.pop(object_key, None)


@pytest.fixture
def storage(db_client):
    provider = FakeStorageProvider()
    db_client.app.dependency_overrides[get_storage_provider] = lambda: provider
    yield provider
    db_client.app.dependency_overrides.pop(get_storage_provider, None)


def advertiser_with_org(db_sessionmaker, email: str, *, role=MembershipRole.ADVERTISER):
    user = create_test_user(
        db_sessionmaker,
        email=email,
        password=PASSWORD,
        role=UserRole.ADVERTISER,
    )
    organization, _ = create_test_organization(
        db_sessionmaker,
        owner_user_id=user.id,
        membership_role=role,
    )
    return user, organization


def upload_payload(**changes):
    payload = {
        "client_request_id": "8ec6bdcc-65f1-47aa-a5d9-659f53b270c2",
        "purpose": "creative",
        "filename": "campaign-art.png",
        "content_type": "image/png",
        "size_bytes": 68,
        "sha256": "a" * 64,
    }
    payload.update(changes)
    return payload


def create_upload(db_client, email: str, payload=None):
    return db_client.post(
        "/api/v1/advertiser/files/uploads",
        headers=auth_headers(db_client, email, PASSWORD),
        json=payload or upload_payload(),
    )


@pytest.mark.parametrize("remove_source", [False, True])
def test_confirmation_retry_adopts_promoted_bytes_after_database_rollback(
    postgis_db_sessionmaker, settings, remove_source
):
    from app.schemas.stored_files import FileUploadCreate
    from app.services.stored_files import confirm_advertiser_upload, create_advertiser_upload_intent

    actor, _ = advertiser_with_org(postgis_db_sessionmaker, "rollback-upload@example.com")
    storage = FakeStorageProvider()

    async def exercise():
        async with postgis_db_sessionmaker() as session:
            intent, _ = await create_advertiser_upload_intent(
                session,
                actor_user_id=actor.id,
                payload=FileUploadCreate(**upload_payload()),
                storage=storage,
                settings=settings,
            )
            await session.commit()
            upload_id, source_key = intent.id, intent.object_key
        storage.objects[source_key] = ObjectMetadata(
            object_key=source_key, size_bytes=68, content_type="image/png", checksum_sha256="a" * 64
        )
        async with postgis_db_sessionmaker() as session:
            first = await confirm_advertiser_upload(
                session,
                actor_user_id=actor.id,
                upload_id=upload_id,
                storage=storage,
                settings=settings,
            )
            destination = first.storage_key
            await session.rollback()
        if remove_source:
            await storage.delete(source_key)
        async with postgis_db_sessionmaker() as session:
            retried = await confirm_advertiser_upload(
                session,
                actor_user_id=actor.id,
                upload_id=upload_id,
                storage=storage,
                settings=settings,
            )
            await session.commit()
            assert retried.storage_key == destination
            again = await confirm_advertiser_upload(
                session,
                actor_user_id=actor.id,
                upload_id=upload_id,
                storage=storage,
                settings=settings,
            )
            assert again.id == retried.id
            assert await session.scalar(select(func.count()).select_from(StoredFile)) == 1
            assert (
                await session.scalar(
                    select(func.count())
                    .select_from(AuditEvent)
                    .where(AuditEvent.action == "stored_file.confirmed")
                )
                == 1
            )

    asyncio.run(exercise())


def test_driver_uploads_are_subject_scoped_and_role_purpose_bound(
    db_client, db_sessionmaker, storage
) -> None:
    first = create_test_user(
        db_sessionmaker,
        email="driver-files-a@example.com",
        password=PASSWORD,
        role=UserRole.DRIVER,
    )
    second = create_test_user(
        db_sessionmaker,
        email="driver-files-b@example.com",
        password=PASSWORD,
        role=UserRole.DRIVER,
    )
    create_test_driver_profile(db_sessionmaker, user_id=first.id)
    create_test_driver_profile(db_sessionmaker, user_id=second.id)
    payload = upload_payload(purpose="driver_kyc", filename="12345678901-licence.png")

    created = db_client.post(
        "/api/v1/driver/files/uploads",
        headers=auth_headers(db_client, first.email, PASSWORD),
        json=payload,
    )
    forbidden = db_client.post(
        "/api/v1/driver/files/uploads",
        headers=auth_headers(db_client, first.email, PASSWORD),
        json=upload_payload(client_request_id="0342e450-fb55-451d-9676-a28fdd284192"),
    )

    assert created.status_code == 201
    assert forbidden.status_code == 403
    assert forbidden.json()["error"]["code"] == "FILE_PURPOSE_FORBIDDEN"
    key = created.json()["upload"]["fields"]["key"]
    assert key.startswith(f"unconfirmed/subject/{first.id}/")
    storage.objects[key] = ObjectMetadata(
        object_key=key,
        size_bytes=68,
        content_type="image/png",
        checksum_sha256="a" * 64,
    )

    cross_subject = db_client.post(
        f"/api/v1/driver/files/uploads/{created.json()['upload_id']}/confirm",
        headers=auth_headers(db_client, second.email, PASSWORD),
    )
    confirmed = db_client.post(
        f"/api/v1/driver/files/uploads/{created.json()['upload_id']}/confirm",
        headers=auth_headers(db_client, first.email, PASSWORD),
    )

    assert cross_subject.status_code == 404
    assert confirmed.status_code == 201
    assert confirmed.json()["organization_id"] is None
    assert confirmed.json()["subject_user_id"] == str(first.id)
    assert confirmed.json()["purpose"] == "driver_kyc"
    assert confirmed.json()["original_filename"] == "driver-kyc.png"
    assert "12345678901" not in str(confirmed.json())

    async def inspect_sensitive_filename() -> None:
        async with db_sessionmaker() as session:
            intent = await session.get(FileUploadIntent, UUID(created.json()["upload_id"]))
            assert intent is not None and intent.original_filename == "driver-kyc.png"

    asyncio.run(inspect_sensitive_filename())


def test_presigned_post_is_private_condition_bound_and_same_retry_converges(
    db_client, db_sessionmaker, storage
) -> None:
    _, organization = advertiser_with_org(db_sessionmaker, "upload-owner@example.com")

    first = create_upload(db_client, "upload-owner@example.com")
    replay = create_upload(db_client, "upload-owner@example.com")

    assert first.status_code == 201
    assert replay.status_code == 201
    assert replay.json()["upload_id"] == first.json()["upload_id"]
    object_key = first.json()["upload"]["fields"]["key"]
    assert replay.json()["upload"]["fields"]["key"] == object_key
    assert object_key.startswith(f"unconfirmed/{organization.id}/")
    assert "object_key" not in first.json()
    assert first.json()["upload"]["url"].startswith("http://storage.test/")
    assert first.json()["upload"]["fields"] == {
        "key": object_key,
        "Content-Type": "image/png",
        "x-amz-meta-sha256": "a" * 64,
    }
    assert storage.presigned[-1]["size_bytes"] == 68

    async def inspect_audit() -> None:
        async with db_sessionmaker() as session:
            audits = list(
                (
                    await session.scalars(
                        select(AuditEvent).where(
                            AuditEvent.action == "stored_file.upload_requested"
                        )
                    )
                ).all()
            )
            assert len(audits) == 1
            assert "filename" not in audits[0].event_metadata

    asyncio.run(inspect_audit())

    changed = create_upload(
        db_client,
        "upload-owner@example.com",
        upload_payload(filename="changed.png"),
    )
    assert changed.status_code == 409
    assert changed.json()["error"]["code"] == "FILE_UPLOAD_RETRY_CONFLICT"


def test_confirmation_promotes_exact_object_once_and_keeps_it_private(
    db_client, db_sessionmaker, storage
) -> None:
    advertiser, organization = advertiser_with_org(db_sessionmaker, "confirm-owner@example.com")
    created = create_upload(db_client, advertiser.email).json()
    object_key = created["upload"]["fields"]["key"]
    storage.objects[object_key] = ObjectMetadata(
        object_key=object_key,
        size_bytes=68,
        content_type="image/png",
        checksum_sha256="a" * 64,
    )

    first = db_client.post(
        f"/api/v1/advertiser/files/uploads/{created['upload_id']}/confirm",
        headers=auth_headers(db_client, advertiser.email, PASSWORD),
    )
    replay = db_client.post(
        f"/api/v1/advertiser/files/uploads/{created['upload_id']}/confirm",
        headers=auth_headers(db_client, advertiser.email, PASSWORD),
    )

    assert first.status_code == 201
    assert replay.status_code == 201
    assert replay.json() == first.json()
    body = first.json()
    assert body["organization_id"] == str(organization.id)
    assert body["scan_status"] == "pending"
    assert "url" not in body and "bucket" not in body and "storage_key" not in body
    managed_key = next(key for key in storage.objects if key.startswith("managed/"))
    assert managed_key.startswith(f"managed/{organization.id}/")
    assert created["upload"]["fields"]["key"] in storage.objects

    async def inspect() -> None:
        async with db_sessionmaker() as session:
            assert await session.scalar(select(func.count()).select_from(StoredFile)) == 1
            intent = await session.get(FileUploadIntent, UUID(created["upload_id"]))
            assert intent is not None and intent.status == "confirmed"
            audits = (
                await session.scalars(
                    select(AuditEvent).where(AuditEvent.action == "stored_file.confirmed")
                )
            ).all()
            assert len(audits) == 1
            assert "filename" not in audits[0].event_metadata

    asyncio.run(inspect())


@pytest.mark.parametrize(
    ("metadata_change", "error_code"),
    [
        ({"size_bytes": 69}, "FILE_UPLOAD_SIZE_MISMATCH"),
        ({"content_type": "text/html"}, "FILE_UPLOAD_TYPE_MISMATCH"),
        ({"checksum_sha256": "b" * 64}, "FILE_UPLOAD_CHECKSUM_MISMATCH"),
    ],
)
@pytest.mark.parametrize("already_promoted", [False, True])
def test_confirmation_rejects_server_observed_mismatch_without_creating_file(
    db_client, db_sessionmaker, storage, metadata_change, error_code, already_promoted
) -> None:
    advertiser, organization = advertiser_with_org(
        db_sessionmaker, f"mismatch-{error_code.lower()}@example.com"
    )
    created = create_upload(db_client, advertiser.email).json()
    object_key = created["upload"]["fields"]["key"]
    if already_promoted:
        object_key = f"managed/{organization.id}/{created['upload_id']}"
    expected = {
        "object_key": object_key,
        "size_bytes": 68,
        "content_type": "image/png",
        "checksum_sha256": "a" * 64,
    }
    expected.update(metadata_change)
    storage.objects[object_key] = ObjectMetadata(**expected)

    response = db_client.post(
        f"/api/v1/advertiser/files/uploads/{created['upload_id']}/confirm",
        headers=auth_headers(db_client, advertiser.email, PASSWORD),
    )

    assert response.status_code == 409
    assert response.json()["error"]["code"] == error_code

    async def inspect() -> None:
        async with db_sessionmaker() as session:
            assert await session.scalar(select(func.count()).select_from(StoredFile)) == 0

    asyncio.run(inspect())


def test_upload_expiry_cross_tenant_and_disabled_company_fail_closed(
    db_client, db_sessionmaker, storage
) -> None:
    owner_a, _ = advertiser_with_org(db_sessionmaker, "tenant-a@example.com")
    owner_b, _ = advertiser_with_org(db_sessionmaker, "tenant-b@example.com")
    disabled_user, disabled_company = advertiser_with_org(
        db_sessionmaker,
        "disabled-company-upload@example.com",
    )

    async def disable_company():
        async with db_sessionmaker() as session:
            company = await session.get(type(disabled_company), disabled_company.id)
            company.status = "disabled"
            await session.commit()

    asyncio.run(disable_company())
    created = create_upload(db_client, owner_a.email).json()
    object_key = created["upload"]["fields"]["key"]
    storage.objects[object_key] = ObjectMetadata(
        object_key=object_key,
        size_bytes=68,
        content_type="image/png",
        checksum_sha256="a" * 64,
    )

    cross_tenant = db_client.post(
        f"/api/v1/advertiser/files/uploads/{created['upload_id']}/confirm",
        headers=auth_headers(db_client, owner_b.email, PASSWORD),
    )
    disabled_upload = create_upload(db_client, disabled_user.email)

    assert cross_tenant.status_code == 404
    assert cross_tenant.json()["error"]["code"] == "FILE_UPLOAD_NOT_FOUND"
    assert disabled_upload.status_code == 404
    assert disabled_upload.json()["error"]["code"] == "FILE_SCOPE_NOT_FOUND"

    async def expire() -> None:
        async with db_sessionmaker() as session:
            intent = await session.get(FileUploadIntent, UUID(created["upload_id"]))
            assert intent is not None
            intent.expires_at = datetime.now(UTC) - timedelta(seconds=1)
            await session.commit()

    asyncio.run(expire())
    expired = db_client.post(
        f"/api/v1/advertiser/files/uploads/{created['upload_id']}/confirm",
        headers=auth_headers(db_client, owner_a.email, PASSWORD),
    )
    assert expired.status_code == 410
    assert expired.json()["error"]["code"] == "FILE_UPLOAD_EXPIRED"


def test_orphan_cleanup_deletes_both_possible_keys_and_is_retry_safe(
    db_sessionmaker, storage
) -> None:
    advertiser, organization = advertiser_with_org(db_sessionmaker, "cleanup-upload@example.com")

    async def scenario() -> None:
        intent_id = None
        async with db_sessionmaker() as session:
            intent = FileUploadIntent(
                organization_id=organization.id,
                uploader_user_id=advertiser.id,
                client_request_id=UUID("b4c293d9-3698-4096-a82a-6c01f24b204a"),
                request_fingerprint="f" * 64,
                purpose="creative",
                original_filename="old.png",
                declared_content_type="image/png",
                declared_size_bytes=68,
                declared_sha256="a" * 64,
                object_key=f"unconfirmed/{organization.id}/orphan",
                expires_at=datetime.now(UTC) - timedelta(hours=1),
                status="pending",
            )
            session.add(intent)
            await session.commit()
            intent_id = intent.id
        assert intent_id is not None
        managed_key = f"managed/{organization.id}/{intent_id}"
        storage.objects[managed_key] = ObjectMetadata(
            object_key=managed_key,
            size_bytes=68,
            content_type="image/png",
            checksum_sha256="a" * 64,
        )

        async with db_sessionmaker() as session:
            assert await purge_expired_upload_intents(session, storage=storage, limit=10) == 1
            await session.commit()
        async with db_sessionmaker() as session:
            assert await purge_expired_upload_intents(session, storage=storage, limit=10) == 0
            intent = await session.get(FileUploadIntent, intent_id)
            assert intent is not None and intent.status == "expired"
        assert storage.deleted == [
            f"unconfirmed/{organization.id}/orphan",
            managed_key,
        ]

    asyncio.run(scenario())


def test_postgres_overlapping_orphan_cleaners_claim_one_owner(
    postgis_db_sessionmaker,
) -> None:
    sessionmaker = postgis_db_sessionmaker
    storage = FakeStorageProvider()
    advertiser, organization = advertiser_with_org(sessionmaker, "cleanup-overlap@example.com")

    async def scenario() -> None:
        async with sessionmaker() as session:
            intent = FileUploadIntent(
                organization_id=organization.id,
                uploader_user_id=advertiser.id,
                client_request_id=UUID("cb8af331-b11d-4f4b-a06f-54d81ac77f85"),
                request_fingerprint="9" * 64,
                purpose="creative",
                original_filename="overlap.png",
                declared_content_type="image/png",
                declared_size_bytes=68,
                declared_sha256="8" * 64,
                object_key=f"unconfirmed/{organization.id}/overlap",
                expires_at=datetime.now(UTC) - timedelta(hours=1),
                status="pending",
            )
            session.add(intent)
            await session.commit()

        entered = asyncio.Event()
        release = asyncio.Event()
        original_delete = storage.delete

        async def blocking_delete(object_key: str) -> None:
            entered.set()
            await release.wait()
            await original_delete(object_key)

        storage.delete = blocking_delete  # type: ignore[method-assign]

        async def first_cleaner() -> int:
            async with sessionmaker() as session:
                result = await purge_expired_upload_intents(session, storage=storage, limit=1)
                await session.commit()
                return result

        first_task = asyncio.create_task(first_cleaner())
        await entered.wait()
        async with sessionmaker() as session:
            second = await purge_expired_upload_intents(session, storage=storage, limit=1)
            await session.commit()
        release.set()
        first = await first_task
        async with sessionmaker() as session:
            audits = int(
                await session.scalar(
                    select(func.count(AuditEvent.id)).where(
                        AuditEvent.action == "stored_file.upload_deletion_completed"
                    )
                )
                or 0
            )
        assert (first, second, audits) == (1, 0, 1)

    asyncio.run(scenario())


def test_orphan_cleanup_recovers_after_delete_before_receipt_commit(
    postgis_db_sessionmaker,
) -> None:
    db_sessionmaker = postgis_db_sessionmaker
    storage = FakeStorageProvider()
    advertiser, organization = advertiser_with_org(
        db_sessionmaker, "cleanup-kill-restart@example.com"
    )

    async def scenario() -> None:
        async with db_sessionmaker() as session:
            intent = FileUploadIntent(
                organization_id=organization.id,
                uploader_user_id=advertiser.id,
                client_request_id=UUID("6ecb31ed-4d7e-4d60-a1d1-a85c387560d0"),
                request_fingerprint="e" * 64,
                purpose="creative",
                original_filename="crashed.png",
                declared_content_type="image/png",
                declared_size_bytes=68,
                declared_sha256="b" * 64,
                object_key=f"unconfirmed/{organization.id}/crashed",
                expires_at=datetime.now(UTC) - timedelta(hours=1),
                status="pending",
            )
            session.add(intent)
            await session.commit()
            intent_id = intent.id
        managed_key = f"managed/{organization.id}/{intent_id}"
        for object_key in (intent.object_key, managed_key):
            storage.objects[object_key] = ObjectMetadata(
                object_key=object_key,
                size_bytes=68,
                content_type="image/png",
                checksum_sha256="b" * 64,
            )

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
                await purge_expired_upload_intents(session, storage=storage, limit=10)
            await session.rollback()

        async with db_sessionmaker() as session:
            persisted = await session.get(FileUploadIntent, intent_id)
            assert persisted is not None and persisted.status == "pending"
            deletions = list(await session.scalars(select(StoredObjectDeletion)))
            assert len(deletions) == 2
            assert {row.state for row in deletions} == {"pending"}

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
            persisted = await session.get(FileUploadIntent, intent_id)
            assert persisted is not None and persisted.status == "expired"
            deletions = list(await session.scalars(select(StoredObjectDeletion)))
            assert {row.state for row in deletions} == {"completed"}

    asyncio.run(scenario())


def test_duplicate_workers_serialize_one_object_and_resume_provider_receipt(
    postgis_db_sessionmaker,
) -> None:
    storage = FakeStorageProvider()
    storage_key = "managed/synthetic/recoverable-object"
    storage.objects[storage_key] = ObjectMetadata(
        object_key=storage_key,
        size_bytes=68,
        content_type="image/png",
        checksum_sha256="c" * 64,
    )

    async def scenario() -> None:
        async with postgis_db_sessionmaker() as session:
            intent = await ensure_stored_object_deletion(
                session,
                storage_key=storage_key,
                object_checksum_sha256="c" * 64,
                reason="synthetic_worker_recovery",
                owner_type="synthetic_test",
                owner_id=UUID("16f4ac7d-e46c-49d8-8746-3804950d50de"),
                organization_id=UUID("4fe55530-3d29-4d68-971e-42d66e34eb91"),
                subject_user_id=None,
            )
            await session.commit()
            intent_id = intent.id

        original_delete = storage.delete

        async def delayed_delete(object_key: str) -> None:
            await asyncio.sleep(0.05)
            await original_delete(object_key)

        storage.delete = delayed_delete  # type: ignore[method-assign]
        results = await asyncio.gather(
            process_stored_object_deletions(
                postgis_db_sessionmaker,
                storage=storage,
                limit=1,
            ),
            process_stored_object_deletions(
                postgis_db_sessionmaker,
                storage=storage,
                limit=1,
            ),
        )
        assert sum(results) == 1
        assert storage.deleted == [storage_key]

        second_key = "managed/synthetic/provider-receipt"
        storage.objects[second_key] = ObjectMetadata(
            object_key=second_key,
            size_bytes=68,
            content_type="image/png",
            checksum_sha256="d" * 64,
        )
        async with postgis_db_sessionmaker() as session:
            second = await ensure_stored_object_deletion(
                session,
                storage_key=second_key,
                object_checksum_sha256="d" * 64,
                reason="synthetic_provider_receipt",
                owner_type="synthetic_test",
                owner_id=UUID("39232649-8a4f-4027-985a-cb52da08027f"),
                organization_id=UUID("4fe55530-3d29-4d68-971e-42d66e34eb91"),
                subject_user_id=None,
            )
            await session.commit()
            await delete_stored_object(session, intent=second, storage=storage)
            assert second.state == "provider_deleted"
        assert (
            await process_stored_object_deletions(
                postgis_db_sessionmaker,
                storage=storage,
                limit=1,
            )
            == 1
        )
        assert storage.deleted.count(second_key) == 1

        async with postgis_db_sessionmaker() as session:
            first = await session.get(StoredObjectDeletion, intent_id)
            second = await session.get(StoredObjectDeletion, second.id)
            assert first is not None and first.state == "completed"
            assert second is not None and second.state == "completed"

    asyncio.run(scenario())


class RefusesKeys(FakeStorageProvider):
    """Storage that is unavailable for some objects only."""

    def __init__(self, *refused: str) -> None:
        super().__init__()
        self.refused = set(refused)

    async def delete(self, object_key: str) -> None:
        if object_key in self.refused:
            raise StorageUnavailable("storage is unavailable")
        await super().delete(object_key)


def _queue_deletion(
    maker,
    storage,
    name: str,
    *,
    stored_file_id=None,
    provider_deleted: bool = False,
    owner_type: str = "synthetic_test",
    owner_id: UUID | None = None,
) -> tuple[UUID, str]:
    """One queued deletion (id, object key); optionally with the provider's
    deletion receipt already recorded."""
    storage_key = f"managed/synthetic/{name}"
    storage.objects[storage_key] = ObjectMetadata(
        object_key=storage_key,
        size_bytes=68,
        content_type="image/png",
        checksum_sha256="c" * 64,
    )

    async def create() -> UUID:
        async with maker() as session:
            intent = await ensure_stored_object_deletion(
                session,
                storage_key=storage_key,
                object_checksum_sha256="c" * 64,
                reason=f"synthetic_{name}",
                owner_type=owner_type,
                owner_id=owner_id or uuid4(),
                organization_id=UUID("4fe55530-3d29-4d68-971e-42d66e34eb91"),
                subject_user_id=None,
                stored_file_id=stored_file_id,
            )
            await session.commit()
            if provider_deleted:
                await delete_stored_object(session, intent=intent, storage=storage)
                assert intent.state == "provider_deleted"
            return intent.id

    return asyncio.run(create()), storage_key


def _deletion_rows(maker, *ids: UUID) -> list[StoredObjectDeletion]:
    async def read() -> list[StoredObjectDeletion]:
        async with maker() as session:
            rows = [await session.get(StoredObjectDeletion, row_id) for row_id in ids]
            assert all(row is not None for row in rows)
            return rows

    return asyncio.run(read())


def _run_deletion_job(monkeypatch, maker, settings, storage) -> dict[str, int]:
    monkeypatch.setattr(file_lifecycle_jobs, "build_storage_provider", lambda _settings: storage)
    return asyncio.run(
        file_lifecycle_jobs.recover_stored_object_deletions(
            {"settings": settings, "sessionmaker": maker}
        )
    )


@pytest.fixture
def reported_errors(monkeypatch) -> list[Exception]:
    reported: list[Exception] = []
    monkeypatch.setattr(unexpected_errors, "capture_exception", reported.append)
    return reported


def test_deletion_queue_continues_past_files_the_provider_refuses(
    postgis_db_sessionmaker, settings, monkeypatch, reported_errors
) -> None:
    """REQ-382: files the provider will not delete no longer end the run. Each
    is tried once per run and stays queued, the file behind them is deleted,
    and the outage is reported once per run, not once per file."""
    maker = postgis_db_sessionmaker
    storage = RefusesKeys("managed/synthetic/refused-a", "managed/synthetic/refused-b")
    refused_a, _ = _queue_deletion(maker, storage, "refused-a")
    refused_b, _ = _queue_deletion(maker, storage, "refused-b")
    deletable, deletable_key = _queue_deletion(maker, storage, "deletable")

    result = _run_deletion_job(monkeypatch, maker, settings, storage)

    assert result == {"completed": 1, "failed": 2}
    assert storage.deleted == [deletable_key]
    stuck_a, stuck_b, done = _deletion_rows(maker, refused_a, refused_b, deletable)
    assert done.state == "completed"
    for stuck in (stuck_a, stuck_b):
        assert (stuck.state, stuck.attempts) == ("pending", 1)
        assert stuck.last_error_code == "storage_unavailable"
        assert stuck.provider_deleted_at is None
    assert [getattr(error, "code", None) for error in reported_errors] == [
        "FILE_STORAGE_UNAVAILABLE"
    ]

    again = _run_deletion_job(monkeypatch, maker, settings, storage)

    assert again == {"completed": 0, "failed": 2}
    assert [row.attempts for row in _deletion_rows(maker, refused_a, refused_b)] == [2, 2]
    assert len(reported_errors) == 2


def test_deletion_queue_reaches_rows_behind_one_that_cannot_be_finalised(
    postgis_db_sessionmaker, settings, monkeypatch, reported_errors
) -> None:
    """REQ-382: a provider-deleted row whose file is still needed by another
    record is looked at once per run, so the row behind it is finished."""
    maker = postgis_db_sessionmaker
    storage = FakeStorageProvider()
    advertiser, organization = advertiser_with_org(maker, "still-referenced@example.com")
    campaign = create_test_campaign(
        maker, organization_id=organization.id, created_by_user_id=advertiser.id
    )
    creative = create_test_campaign_creative(
        maker, campaign_id=campaign.id, creative_status=CreativeStatus.APPROVED
    )
    assert creative.stored_file_id is not None
    stuck, _ = _queue_deletion(
        maker,
        storage,
        "still-referenced",
        stored_file_id=creative.stored_file_id,
        provider_deleted=True,
    )
    behind, _ = _queue_deletion(maker, storage, "behind", provider_deleted=True)

    result = _run_deletion_job(
        monkeypatch, maker, settings.model_copy(update={"worker_sweep_batch_size": 2}), storage
    )

    assert result["completed"] == 1
    assert result == {"completed": 1, "failed": 0}
    waiting, finished = _deletion_rows(maker, stuck, behind)
    assert (waiting.state, finished.state) == ("provider_deleted", "completed")
    assert reported_errors == []

    async def file_kept() -> bool:
        async with maker() as session:
            return await session.get(StoredFile, creative.stored_file_id) is not None

    assert asyncio.run(file_kept())


def test_deletion_queue_reports_a_retired_agreement_that_is_still_needed(
    postgis_db_sessionmaker, settings, monkeypatch, reported_errors
) -> None:
    """REQ-382: a retired agreement whose file another record still uses is
    left alone, counted, and reported once per run, so its waiting row is seen."""
    maker = postgis_db_sessionmaker
    storage = FakeStorageProvider()
    advertiser, organization = advertiser_with_org(maker, "retired-needed@example.com")
    campaign = create_test_campaign(
        maker, organization_id=organization.id, created_by_user_id=advertiser.id
    )
    creative = create_test_campaign_creative(
        maker, campaign_id=campaign.id, creative_status=CreativeStatus.APPROVED
    )
    assert creative.stored_file_id is not None
    waiting = [
        _queue_deletion(
            maker,
            storage,
            name,
            owner_type="retired_driver_agreement",
            owner_id=creative.stored_file_id,
        )[0]
        for name in ("retired-a", "retired-b")
    ]
    behind, behind_key = _queue_deletion(maker, storage, "behind-retired")

    result = _run_deletion_job(monkeypatch, maker, settings, storage)

    assert result == {"completed": 1, "failed": 2}
    # The provider was asked to delete only the unrelated file.
    assert storage.deleted == [behind_key]
    *kept, done = _deletion_rows(maker, *waiting, behind)
    assert [(row.state, row.attempts) for row in kept] == [("pending", 0)] * 2
    assert done.state == "completed"
    assert [getattr(error, "code", None) for error in reported_errors] == [
        "FILE_RETIREMENT_REFERENCED"
    ]


def test_deletion_queue_keeps_the_provider_receipt_when_finalisation_fails(
    postgis_db_sessionmaker, settings, monkeypatch, reported_errors
) -> None:
    """REQ-382: when finalisation fails after the provider's deletion receipt
    was committed, the receipt is kept and the partial finalisation undone;
    the next row is still processed, and the next run finishes the row without
    asking the provider again."""
    maker = postgis_db_sessionmaker
    storage = FakeStorageProvider()
    first, first_key = _queue_deletion(maker, storage, "finalise-fails")
    second, _ = _queue_deletion(maker, storage, "after-it")
    real_finalize = stored_object_deletions.finalize_stored_object_deletion
    error = RuntimeError("finalisation failed")
    faults = [error]

    async def finalize(session, *, intent, actor_user_id=None):
        if intent.id == first and faults:
            intent.state = "completed"
            intent.completed_at = datetime.now(UTC)
            await session.flush()
            raise faults.pop()
        return await real_finalize(session, intent=intent, actor_user_id=actor_user_id)

    monkeypatch.setattr(stored_object_deletions, "finalize_stored_object_deletion", finalize)

    result = _run_deletion_job(monkeypatch, maker, settings, storage)

    assert result == {"completed": 1, "failed": 1}
    assert reported_errors == [error]
    kept, done = _deletion_rows(maker, first, second)
    assert done.state == "completed"
    assert (kept.state, kept.attempts) == ("provider_deleted", 1)
    assert kept.provider_deleted_at is not None and kept.completed_at is None

    again = _run_deletion_job(monkeypatch, maker, settings, storage)

    assert again == {"completed": 1, "failed": 0}
    (finished,) = _deletion_rows(maker, first)
    assert (finished.state, finished.attempts) == ("completed", 1)
    assert finished.provider_deleted_at == kept.provider_deleted_at
    assert storage.deleted.count(first_key) == 1
    assert reported_errors == [error]


def test_deletion_queue_skips_a_row_another_worker_completed(
    postgis_db_sessionmaker, settings, monkeypatch, reported_errors
) -> None:
    """REQ-382: after the receipt commit the row is read again under its lock;
    if another worker completed it meanwhile it is left exactly as it is and
    is not counted here."""
    maker = postgis_db_sessionmaker
    storage = FakeStorageProvider()
    row_id, _ = _queue_deletion(maker, storage, "completed-elsewhere")
    real_delete = stored_object_deletions.delete_stored_object
    completed_elsewhere_at = datetime(2026, 1, 1, tzinfo=UTC)

    async def delete(session, *, intent, storage):
        await real_delete(session, intent=intent, storage=storage)
        async with maker() as other:
            row = await other.get(StoredObjectDeletion, row_id, with_for_update=True)
            assert row is not None and row.state == "provider_deleted"
            row.state = "completed"
            row.completed_at = completed_elsewhere_at
            await other.commit()

    monkeypatch.setattr(stored_object_deletions, "delete_stored_object", delete)

    result = _run_deletion_job(monkeypatch, maker, settings, storage)

    assert result["completed"] == 0
    assert result == {"completed": 0, "failed": 0}
    (row,) = _deletion_rows(maker, row_id)
    assert row.state == "completed"
    assert row.completed_at == completed_elsewhere_at
    assert reported_errors == []


def test_storage_outage_creates_no_intent(db_client, db_sessionmaker, storage) -> None:
    advertiser_with_org(db_sessionmaker, "storage-down@example.com")
    storage.unavailable = True

    response = create_upload(db_client, "storage-down@example.com")

    assert response.status_code == 503
    assert response.json()["error"]["code"] == "FILE_STORAGE_UNAVAILABLE"

    async def inspect() -> None:
        async with db_sessionmaker() as session:
            assert await session.scalar(select(func.count()).select_from(FileUploadIntent)) == 0

    asyncio.run(inspect())


@pytest.mark.parametrize(
    "prefix,expected",
    [
        (b"%PDF-1.7", "application/pdf"),
        (b"\xff\xd8\xff", "image/jpeg"),
        (b"\x89PNG\r\n\x1a\n", "image/png"),
        (b"RIFF0000WEBP", "image/webp"),
        (b"0000ftypisom", "video/mp4"),
        (b"RIFF0000WAVE", None),
        (b"RIFF", None),
        (b"<script>private()</script>", None),
    ],
)
def test_uploaded_content_magic_discriminates_supported_types(prefix, expected):
    from app.services.stored_files import _detected_content_type

    assert _detected_content_type(prefix) == expected


def test_report_filename_is_bound_into_signed_download_only_when_requested():
    from unittest.mock import Mock

    from app.adapters.storage.s3 import S3StorageProvider

    storage = object.__new__(S3StorageProvider)
    storage._bucket = "private"
    storage._public_client = Mock()
    storage._public_client.generate_presigned_url.return_value = "https://storage.test/signed"
    asyncio.run(
        storage.presign_get(
            object_key="reports/file.pdf",
            expires_in_seconds=60,
            download_filename='report"\r\nInjected.pdf',
        )
    )
    params = storage._public_client.generate_presigned_url.call_args.kwargs["Params"]
    assert params["ResponseContentDisposition"] == 'attachment; filename="report-Injected.pdf"'
    asyncio.run(storage.presign_get(object_key="kyc/file.pdf", expires_in_seconds=60))
    params = storage._public_client.generate_presigned_url.call_args.kwargs["Params"]
    assert "ResponseContentDisposition" not in params
