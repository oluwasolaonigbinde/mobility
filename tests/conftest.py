# ruff: noqa: E402
import asyncio
import functools
import hashlib
import json
import os
from collections.abc import Generator, Iterator, Sequence
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from uuid import UUID, uuid4

os.environ.setdefault("ENVIRONMENT", "test")
os.environ.setdefault(
    "PAYOUT_CRYPTO_KEYRING_B64",
    '{"1":"AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8="}',
)

import pytest
from database_guards import guards_sql
from fastapi.testclient import TestClient
from sqlalchemy import create_mock_engine, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.core.config import Settings
from app.core.security import hash_password
from app.db.base import Base
from app.db.session import get_session
from app.main import create_app
from app.models.audit import AuditEvent
from app.models.billing import CommercialQuoteRequest
from app.models.campaign import (
    Campaign,
    CampaignCreative,
    CampaignStatus,
    CreativePlacement,
    CreativeStatus,
    CreativeType,
)
from app.models.campaign_assignment import (
    CampaignActivationEvent,
    CampaignActivationEventType,
    CampaignAssignment,
    CampaignAssignmentStatus,
)
from app.models.campaign_zone import CampaignZone, CampaignZoneType
from app.models.driver import DriverOnboardingStatus, DriverProfile
from app.models.impression import ImpressionEstimate
from app.models.installation_evidence import (
    InstallationEvidencePhoto,
    InstallationEvidenceStatus,
    InstallationEvidenceSubmission,
)
from app.models.organization import (
    AdvertiserOrganization,
    MembershipRole,
    MembershipStatus,
    OrganizationMembership,
    OrganizationStatus,
)
from app.models.payout import (
    AssignmentRuleBinding,
    CampaignPayoutRule,
    CampaignPayoutRuleRevision,
    EarningsLedgerEntry,
    PayoutCalculation,
)
from app.models.stored_file import (
    FilePurpose,
    FileScanStatus,
    FileUploadIntent,
    StoredFile,
    UploadIntentStatus,
)
from app.models.trip import (
    LocationPing,
    LocationPingBatch,
    TripSealReason,
    TripSession,
    TripSessionStatus,
)
from app.models.trip_analytics import TripAnalytics
from app.models.user import User, UserRole, UserStatus
from app.models.vehicle import Vehicle, VehicleStatus, VehicleType
from app.seeds.demo_authority import DEMO_WEEKLY_AMOUNT_NAIRA
from app.services import payout_selection
from app.services.billing.quotes import (
    record_external_quote_request,
    request_quotation_on_approval,
)
from app.services.campaign_zones import geometry_expression
from app.services.payout_eligibility import PAYOUT_V5
from app.services.payout_rule_serialization import acquire_campaign_terms_lock
from app.services.users import normalize_email
from app.services.vehicles import normalize_plate_number


@pytest.fixture
def settings() -> Settings:
    return Settings(
        email_provider="smtp",
        email_smtp_host="localhost",
        email_sender_address="tests@demo.mobility.local",
        app_name="mobility-adtech-api",
        environment="test",
        database_url=None,
        redis_url=None,
        backend_cors_origins=["http://localhost:3000"],
        jwt_secret_key="test-secret-key-at-least-32-bytes",
        access_token_expire_minutes=60,
        privacy_min_vehicles_per_cell=1,
        privacy_min_resolution_m=50,
        paystack_secret_key=None,
        paystack_checkout_return_url="",
    )


# --- R02 / TST-001, DB-005: real-integration authority -----------------------
#
# All DB fixtures require PostgreSQL/PostGIS. Full CI additionally refuses any
# service-gated skips; metadata fixtures are unit/integration setups, while the
# baseline migration tests verify database-installed triggers and constraints.

REAL_INTEGRATION_AUTHORITY_ENV = "REQUIRE_REAL_INTEGRATIONS"

_unexpected_skips: dict[str, str] = {}


def real_integration_authority_required() -> bool:
    return os.environ.get(REAL_INTEGRATION_AUTHORITY_ENV) == "1"


def _configured_database_url() -> str | None:
    # Only the dedicated test variable counts. `DATABASE_URL` names the app's own
    # database, and these fixtures create extensions, schemas and databases.
    return os.environ.get("TEST_DATABASE_URL")


def pytest_configure(config: pytest.Config) -> None:
    """DB-005: refuse to produce authoritative evidence from a SQLite-only run."""
    if not real_integration_authority_required():
        return

    database_url = _configured_database_url()
    if database_url is None or not database_url.startswith("postgresql+asyncpg://"):
        raise pytest.UsageError(
            f"{REAL_INTEGRATION_AUTHORITY_ENV}=1 requires TEST_DATABASE_URL to be a "
            f"real postgresql+asyncpg:// database; got {database_url!r}. SQLite "
            f"create_all evidence is not authoritative."
        )


def pytest_runtest_logreport(report: pytest.TestReport) -> None:
    """TST-001: account for every skip taken under integration authority."""
    if not real_integration_authority_required():
        return
    if not report.skipped or hasattr(report, "wasxfail"):
        return

    # report.longrepr for a skip is (path, lineno, "Skipped: <reason>").
    reason = report.longrepr[2] if isinstance(report.longrepr, tuple) else str(report.longrepr)
    _unexpected_skips.setdefault(report.nodeid, reason)


def pytest_sessionfinish(session: pytest.Session, exitstatus: int) -> None:
    if _unexpected_skips and session.exitstatus == 0:
        session.exitstatus = 1


def pytest_terminal_summary(terminalreporter) -> None:
    if not _unexpected_skips:
        return

    terminalreporter.section("real-integration authority", red=True)
    terminalreporter.write_line(
        f"{len(_unexpected_skips)} test(s) skipped while "
        f"{REAL_INTEGRATION_AUTHORITY_ENV}=1. Under integration authority a skip is a "
        f"hole in the release evidence: provision the service or remove the test."
    )
    for nodeid, reason in sorted(_unexpected_skips.items()):
        terminalreporter.write_line(f"  {nodeid}: {reason}")


@pytest.fixture
def client(settings: Settings) -> Generator[TestClient, None, None]:
    with TestClient(create_app(settings)) as test_client:
        yield test_client


@pytest.fixture
def db_sessionmaker(postgis_db_sessionmaker):
    """All database tests use an isolated PostgreSQL/PostGIS schema."""
    return postgis_db_sessionmaker


@pytest.fixture
def accounts_paid_before(monkeypatch) -> None:
    """Every bank account has been paid once by a person, so the automatic run may use it."""

    async def paid_before(_session, account_ids):
        return set(account_ids)

    monkeypatch.setattr(payout_selection, "accounts_paid_before", paid_before)


@pytest.fixture
def postgis_db_sessionmaker() -> Generator[async_sessionmaker[AsyncSession], None, None]:
    with isolated_postgis_sessionmaker() as sessionmaker:
        yield sessionmaker


@functools.cache
def metadata_schema_sql() -> str:
    """`Base.metadata.create_all` as one script, compiled once per process.

    Names are unqualified, so the caller's search_path picks the schema. Sending one
    script instead of several hundred statements is most of a database test's setup
    time (REQ-426); test_isolated_schema.py proves both build the same schema.
    """
    statements: list[str] = []

    def record(ddl, *_args, **_kwargs) -> None:
        statements.append(str(ddl.compile(dialect=engine.dialect)))

    engine = create_mock_engine("postgresql+asyncpg://", record)
    Base.metadata.create_all(engine, checkfirst=False)
    return ";\n".join(statements)


@contextmanager
def isolated_postgis_sessionmaker() -> Iterator[async_sessionmaker[AsyncSession]]:
    """A fresh PostGIS schema, dropped on exit; a test may open a second one as a control."""
    database_url = _configured_database_url()
    if database_url is None or not database_url.startswith("postgresql+asyncpg://"):
        if real_integration_authority_required():
            pytest.fail("PostGIS test database is not configured under integration authority")
        pytest.fail("TEST_DATABASE_URL must configure an isolated PostgreSQL/PostGIS database")

    schema_name = f"test_{uuid4().hex}"
    engine = create_async_engine(
        database_url,
        connect_args={"server_settings": {"search_path": f"{schema_name},public"}},
        execution_options={"schema_translate_map": {None: schema_name}},
        poolclass=NullPool,
    )

    async def setup_database() -> None:
        async with engine.begin() as connection:
            await connection.execute(text("CREATE EXTENSION IF NOT EXISTS pgcrypto"))
            await connection.execute(text("CREATE EXTENSION IF NOT EXISTS postgis"))
            await connection.execute(text(f"CREATE SCHEMA {schema_name}"))
            await connection.execute(text(f"SET search_path TO {schema_name}, public"))
            raw_connection = await connection.get_raw_connection()
            await raw_connection.driver_connection.execute(metadata_schema_sql())
            await raw_connection.driver_connection.execute(guards_sql())

    async def teardown_database() -> None:
        async with engine.begin() as connection:
            await connection.execute(text(f"DROP SCHEMA IF EXISTS {schema_name} CASCADE"))
        await engine.dispose()

    asyncio.run(setup_database())
    try:
        yield async_sessionmaker(engine, expire_on_commit=False)
    finally:
        asyncio.run(teardown_database())


@pytest.fixture
def db_client(
    settings: Settings,
    db_sessionmaker: async_sessionmaker[AsyncSession],
) -> Generator[TestClient, None, None]:
    app = create_app(settings)

    async def override_get_session():
        async with db_sessionmaker() as session:
            yield session

    app.dependency_overrides[get_session] = override_get_session
    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture
def postgis_db_client(
    settings: Settings,
    postgis_db_sessionmaker: async_sessionmaker[AsyncSession],
) -> Generator[TestClient, None, None]:
    app = create_app(settings)

    async def override_get_session():
        async with postgis_db_sessionmaker() as session:
            yield session

    app.dependency_overrides[get_session] = override_get_session
    with TestClient(app) as test_client:
        yield test_client


def create_test_user(
    db_sessionmaker: async_sessionmaker[AsyncSession],
    *,
    email: str,
    password: str = "long-secure-password",
    full_name: str = "Test User",
    role: UserRole = UserRole.ADMIN,
    user_status: UserStatus = UserStatus.ACTIVE,
    phone: str | None = None,
    staff_departments: list[str] | None = None,
    legacy_schema: bool = False,
) -> User:
    """Staff logins default to Super Admin (REQ-346); pass departments to narrow.

    `legacy_schema` seeds the stable 0106 baseline columns for migration tests
    that stop before later user columns (staff departments, 0124); upgrading
    to head then makes existing staff Super Admins. The returned user is not
    attached to a session."""
    if staff_departments is None:
        staff_departments = ["super_admin"] if role == UserRole.ADMIN else []

    async def create() -> User:
        async with db_sessionmaker() as session:
            if legacy_schema:
                user = User(
                    id=uuid4(),
                    email=normalize_email(email),
                    password_hash=hash_password(password),
                    full_name=full_name,
                    phone=phone,
                    role=role,
                    status=user_status,
                    staff_departments=[],
                    session_version=1,
                )
                await session.execute(
                    text(
                        "INSERT INTO users "
                        "(id, email, password_hash, full_name, phone, role, status) "
                        "VALUES (:id, :email, :password_hash, :full_name, :phone, :role, :status)"
                    ),
                    {
                        "id": user.id,
                        "email": user.email,
                        "password_hash": user.password_hash,
                        "full_name": full_name,
                        "phone": phone,
                        "role": UserRole(role).value,
                        "status": UserStatus(user_status).value,
                    },
                )
                await session.commit()
                return user
            user = User(
                email=normalize_email(email),
                password_hash=hash_password(password),
                full_name=full_name,
                phone=phone,
                role=role,
                status=user_status,
                staff_departments=staff_departments,
            )
            session.add(user)
            await session.commit()
            await session.refresh(user)
            return user

    return asyncio.run(create())


def create_test_organization(
    db_sessionmaker: async_sessionmaker[AsyncSession],
    *,
    name: str = "Acme Ads",
    billing_email: str | None = "billing@acme.test",
    country_code: str | None = "NG",
    currency: str = "NGN",
    organization_status: OrganizationStatus = OrganizationStatus.ACTIVE,
    owner_user_id: UUID | None = None,
    membership_role: MembershipRole = MembershipRole.ADVERTISER,
    membership_status: MembershipStatus = MembershipStatus.ACTIVE,
    legacy_schema: bool = False,
) -> tuple[AdvertiserOrganization, OrganizationMembership | None]:
    async def create() -> tuple[AdvertiserOrganization, OrganizationMembership | None]:
        async with db_sessionmaker() as session:
            if legacy_schema:
                # Historical migration tests deliberately stop before the
                # Package 3 company-profile columns. Seed the stable 0002
                # shape instead of asking the current ORM to INSERT columns
                # that do not exist at that revision.
                organization_id = uuid4()
                await session.execute(
                    text(
                        "INSERT INTO advertiser_organizations "
                        "(id, name, billing_email, country_code, currency, status) "
                        "VALUES (:id, :name, :billing_email, :country_code, :currency, :status)"
                    ),
                    {
                        "id": organization_id,
                        "name": name,
                        "billing_email": billing_email,
                        "country_code": country_code,
                        "currency": currency,
                        "status": organization_status.value,
                    },
                )
                membership = None
                if owner_user_id is not None:
                    membership_id = uuid4()
                    await session.execute(
                        text(
                            "INSERT INTO organization_memberships "
                            "(id, organization_id, user_id, role, status) "
                            "VALUES (:id, :organization_id, :user_id, :role, :status)"
                        ),
                        {
                            "id": membership_id,
                            "organization_id": organization_id,
                            "user_id": owner_user_id,
                            "role": "owner",  # The actual pre-0114 storage value.
                            "status": membership_status.value,
                        },
                    )
                    membership = OrganizationMembership(
                        id=membership_id,
                        organization_id=organization_id,
                        user_id=owner_user_id,
                        role="owner",
                        status=membership_status,
                    )
                await session.commit()
                organization = AdvertiserOrganization(
                    id=organization_id,
                    name=name,
                    billing_email=billing_email,
                    country_code=country_code,
                    currency=currency,
                    status=organization_status,
                )
                return organization, membership

            organization = AdvertiserOrganization(
                name=name,
                billing_email=billing_email,
                country_code=country_code,
                currency=currency,
                status=organization_status,
            )
            session.add(organization)
            await session.flush()

            membership = None
            if owner_user_id is not None:
                membership = OrganizationMembership(
                    organization_id=organization.id,
                    user_id=owner_user_id,
                    role=membership_role,
                    status=membership_status,
                )
                session.add(membership)

            await session.commit()
            await session.refresh(organization)
            if membership is not None:
                await session.refresh(membership)
            return organization, membership

    return asyncio.run(create())


def create_test_driver_profile(
    db_sessionmaker: async_sessionmaker[AsyncSession],
    *,
    user_id: UUID,
    onboarding_status: DriverOnboardingStatus = DriverOnboardingStatus.PENDING,
    license_number: str | None = "DRV-123",
    usual_areas: Sequence[str] = ("wuse_ii",),
    country_code: str | None = "NG",
    metadata: dict | None = None,
    legacy_schema: bool = False,
) -> DriverProfile:
    """`legacy_schema` seeds the 0106 baseline columns for migration tests that stop
    before the usual areas (0131). That profile is not attached to a session."""

    async def create() -> DriverProfile:
        async with db_sessionmaker() as session:
            if legacy_schema:
                profile = DriverProfile(id=uuid4(), user_id=user_id)
                await session.execute(
                    text(
                        "INSERT INTO driver_profiles (id, user_id, onboarding_status) "
                        "VALUES (:id, :user_id, :onboarding_status)"
                    ),
                    {
                        "id": profile.id,
                        "user_id": user_id,
                        "onboarding_status": onboarding_status.value,
                    },
                )
                await session.commit()
                return profile
            profile = DriverProfile(
                user_id=user_id,
                onboarding_status=onboarding_status,
                license_number=license_number,
                usual_areas=list(usual_areas),
                country_code=country_code,
                profile_metadata=metadata or {},
            )
            session.add(profile)
            await session.commit()
            await session.refresh(profile)
            return profile

    return asyncio.run(create())


def create_test_vehicle(
    db_sessionmaker: async_sessionmaker[AsyncSession],
    *,
    driver_profile_id: UUID,
    plate_number: str = "ABC-123",
    plate_country_code: str = "NG",
    vehicle_type: VehicleType = VehicleType.CAR,
    make: str | None = "Toyota",
    model: str | None = "Corolla",
    year: int | None = 2018,
    color: str | None = "White",
    vehicle_status: VehicleStatus = VehicleStatus.PENDING,
    metadata: dict | None = None,
) -> Vehicle:
    async def create() -> Vehicle:
        async with db_sessionmaker() as session:
            vehicle = Vehicle(
                driver_profile_id=driver_profile_id,
                plate_number=plate_number,
                plate_number_normalized=normalize_plate_number(plate_number),
                plate_country_code=plate_country_code.upper(),
                vehicle_type=vehicle_type,
                make=make,
                model=model,
                year=year,
                color=color,
                status=vehicle_status,
                vehicle_metadata=metadata or {},
            )
            session.add(vehicle)
            await session.commit()
            await session.refresh(vehicle)
            return vehicle

    return asyncio.run(create())


def create_test_campaign(
    db_sessionmaker: async_sessionmaker[AsyncSession],
    *,
    organization_id: UUID,
    created_by_user_id: UUID,
    name: str = "Launch Campaign",
    description: str | None = "Shared ride vehicle campaign",
    campaign_status: CampaignStatus = CampaignStatus.DRAFT,
    start_at=None,
    end_at=None,
    budget_amount=None,
    daily_budget_amount=None,
    cars_wanted: int | None = 5,
    guarantee_wanted: bool = False,
    currency: str = "NGN",
    metadata: dict | None = None,
    legacy_schema: bool = False,
) -> Campaign:
    """`legacy_schema` seeds the 0106 baseline columns for migration tests that stop
    before the cars wanted (0140). That campaign is not attached to a session."""

    async def create() -> Campaign:
        async with db_sessionmaker() as session:
            if legacy_schema:
                campaign = Campaign(id=uuid4(), organization_id=organization_id)
                await session.execute(
                    text(
                        "INSERT INTO campaigns "
                        "(id, organization_id, created_by_user_id, name, status, currency) "
                        "VALUES (:id, :organization_id, :created_by, :name, :status, :currency)"
                    ),
                    {
                        "id": campaign.id,
                        "organization_id": organization_id,
                        "created_by": created_by_user_id,
                        "name": name,
                        "status": campaign_status.value,
                        "currency": currency,
                    },
                )
                await session.commit()
                return campaign
            campaign = Campaign(
                organization_id=organization_id,
                created_by_user_id=created_by_user_id,
                name=name,
                description=description,
                status=campaign_status,
                start_at=start_at,
                end_at=end_at,
                budget_amount=budget_amount,
                daily_budget_amount=daily_budget_amount,
                cars_wanted=cars_wanted,
                guarantee_wanted=guarantee_wanted,
                currency=currency,
                campaign_metadata=metadata or {},
            )
            session.add(campaign)
            await session.commit()
            await session.refresh(campaign)
            return campaign

    return asyncio.run(create())


async def quotation_request(
    session: AsyncSession, *, campaign_id: UUID, actor_user_id: UUID
) -> CommercialQuoteRequest:
    """The request approval makes (D241), also for a campaign the test created approved."""
    await acquire_campaign_terms_lock(session, campaign_id)
    campaign = await session.get_one(Campaign, campaign_id, with_for_update=True)
    made = select(CommercialQuoteRequest).where(
        CommercialQuoteRequest.campaign_id == campaign_id,
        CommercialQuoteRequest.design_change_id.is_(None),
    )
    if await session.scalar(made) is None:
        assert await request_quotation_on_approval(
            session,
            campaign=campaign,
            submitted_by_user_id=actor_user_id,
            approved_by_user_id=actor_user_id,
        )
    return (await session.scalars(made)).one()


async def external_quotation_request(
    session: AsyncSession, *, campaign_id: UUID, owner_user_id: UUID, admin_user_id: UUID
) -> CommercialQuoteRequest:
    """Approval's request, taken over by staff who agreed the price outside Cardvert."""
    await quotation_request(session, campaign_id=campaign_id, actor_user_id=owner_user_id)
    return await record_external_quote_request(
        session, campaign_id=campaign_id, actor_user_id=admin_user_id, request_details={}
    )


def create_quotation_request(
    db_sessionmaker: async_sessionmaker[AsyncSession], *, campaign_id: UUID, actor_user_id: UUID
) -> UUID:
    async def create() -> UUID:
        async with db_sessionmaker() as session:
            request = await quotation_request(
                session, campaign_id=campaign_id, actor_user_id=actor_user_id
            )
            await session.commit()
            return request.id

    return asyncio.run(create())


def create_test_campaign_assignment(
    db_sessionmaker: async_sessionmaker[AsyncSession],
    *,
    campaign_id: UUID,
    driver_profile_id: UUID,
    vehicle_id: UUID,
    assigned_by_user_id: UUID,
    assignment_status: CampaignAssignmentStatus = CampaignAssignmentStatus.OFFERED,
    offered_at=None,
    accepted_at=None,
    activated_at=None,
    deactivated_at=None,
    cancelled_at=None,
    completed_at=None,
    notes: str | None = None,
    metadata: dict | None = None,
    legacy_schema: bool = False,
) -> CampaignAssignment:
    offered_at = offered_at or datetime.now(UTC)

    async def create() -> CampaignAssignment:
        async with db_sessionmaker() as session:
            if legacy_schema:
                assignment_id = uuid4()
                await session.execute(
                    text(
                        "INSERT INTO campaign_assignments "
                        "(id,campaign_id,driver_profile_id,vehicle_id,assigned_by_user_id,"
                        "status,offered_at,accepted_at,activated_at,deactivated_at,cancelled_at,"
                        "completed_at,notes,metadata) VALUES "
                        "(:id,:campaign_id,:driver_profile_id,:vehicle_id,:assigned_by_user_id,"
                        ":status,:offered_at,:accepted_at,:activated_at,:deactivated_at,"
                        ":cancelled_at,:completed_at,:notes,'{}')"
                    ),
                    {
                        "id": assignment_id,
                        "campaign_id": campaign_id,
                        "driver_profile_id": driver_profile_id,
                        "vehicle_id": vehicle_id,
                        "assigned_by_user_id": assigned_by_user_id,
                        "status": assignment_status.value,
                        "offered_at": offered_at,
                        "accepted_at": accepted_at,
                        "activated_at": activated_at,
                        "deactivated_at": deactivated_at,
                        "cancelled_at": cancelled_at,
                        "completed_at": completed_at,
                        "notes": notes,
                    },
                )
                await session.commit()
                return CampaignAssignment(
                    id=assignment_id,
                    campaign_id=campaign_id,
                    driver_profile_id=driver_profile_id,
                    vehicle_id=vehicle_id,
                    assigned_by_user_id=assigned_by_user_id,
                    status=assignment_status.value,
                    offered_at=offered_at,
                )
            assignment = CampaignAssignment(
                campaign_id=campaign_id,
                driver_profile_id=driver_profile_id,
                vehicle_id=vehicle_id,
                assigned_by_user_id=assigned_by_user_id,
                status=assignment_status,
                offered_at=offered_at,
                accepted_at=accepted_at,
                activated_at=activated_at,
                deactivated_at=deactivated_at,
                cancelled_at=cancelled_at,
                notes=notes,
                assignment_metadata=metadata or {},
            )
            session.add(assignment)
            await session.commit()
            await session.refresh(assignment)
            return assignment

    return asyncio.run(create())


def create_test_activation_snapshot(
    db_sessionmaker: async_sessionmaker[AsyncSession],
    *,
    assignment_id: UUID,
    actor_user_id: UUID,
) -> CampaignActivationEvent | None:
    """Seed explicit synthetic W2-03D authority for active test assignments."""

    async def create() -> CampaignActivationEvent | None:
        async with db_sessionmaker() as session:
            assignment = await session.get(CampaignAssignment, assignment_id)
            assert assignment is not None
            if assignment.status != CampaignAssignmentStatus.ACTIVE.value:
                return None
            existing = await session.scalar(
                select(CampaignActivationEvent).where(
                    CampaignActivationEvent.assignment_id == assignment.id,
                    CampaignActivationEvent.event_type
                    == CampaignActivationEventType.ACTIVATED.value,
                )
            )
            if existing is not None:
                return existing
            activated_at = assignment.activated_at or datetime.now(UTC)
            assignment.activated_at = activated_at
            normalized_activated_at = (
                activated_at.replace(tzinfo=UTC)
                if activated_at.tzinfo is None
                else activated_at.astimezone(UTC)
            )
            snapshot = {
                "version": "assignment-activation-v1",
                "assignment_id": str(assignment.id),
                "campaign_id": str(assignment.campaign_id),
                "driver_profile_id": str(assignment.driver_profile_id),
                "vehicle_id": str(assignment.vehicle_id),
                "offer_terms_sha256": assignment.offer_terms_sha256,
                "activated_at": normalized_activated_at.isoformat(),
                "synthetic_test": True,
            }
            canonical = json.dumps(
                snapshot,
                sort_keys=True,
                separators=(",", ":"),
                ensure_ascii=True,
            )
            event = CampaignActivationEvent(
                assignment_id=assignment.id,
                actor_user_id=actor_user_id,
                event_type=CampaignActivationEventType.ACTIVATED.value,
                previous_status=CampaignAssignmentStatus.ACCEPTED.value,
                new_status=CampaignAssignmentStatus.ACTIVE.value,
                occurred_at=activated_at,
                event_metadata={
                    "activation_snapshot": snapshot,
                    "activation_snapshot_sha256": hashlib.sha256(
                        canonical.encode("utf-8")
                    ).hexdigest(),
                    "synthetic_test": True,
                },
                offer_terms_sha256=assignment.offer_terms_sha256,
            )
            session.add(event)
            await session.commit()
            await session.refresh(event)
            return event

    return asyncio.run(create())


def create_test_installation_evidence(
    db_sessionmaker: async_sessionmaker[AsyncSession],
    *,
    assignment_id: UUID,
    reviewed_by_user_id: UUID,
) -> InstallationEvidenceSubmission:
    """Seed explicit synthetic W2-03C authority for tests outside that boundary."""

    async def create() -> InstallationEvidenceSubmission:
        async with db_sessionmaker() as session:
            assignment = await session.get(CampaignAssignment, assignment_id)
            assert assignment is not None
            profile = await session.get(DriverProfile, assignment.driver_profile_id)
            assert profile is not None
            now = datetime.now(UTC)

            async def managed_image(label: str) -> StoredFile:
                file_id = uuid4()
                intent = FileUploadIntent(
                    subject_user_id=profile.user_id,
                    uploader_user_id=profile.user_id,
                    client_request_id=uuid4(),
                    request_fingerprint="c" * 64,
                    purpose=FilePurpose.INSTALLATION_EVIDENCE.value,
                    original_filename=f"{label}.png",
                    declared_content_type="image/png",
                    declared_size_bytes=128,
                    declared_sha256="d" * 64,
                    object_key=f"test-intents/{file_id}",
                    expires_at=now + timedelta(hours=1),
                    status=UploadIntentStatus.CONFIRMED.value,
                )
                session.add(intent)
                await session.flush()
                stored = StoredFile(
                    id=file_id,
                    upload_intent_id=intent.id,
                    subject_user_id=profile.user_id,
                    uploader_user_id=profile.user_id,
                    purpose=FilePurpose.INSTALLATION_EVIDENCE.value,
                    original_filename=f"{label}.png",
                    storage_key=f"test-files/{file_id}",
                    content_type="image/png",
                    size_bytes=128,
                    checksum_sha256="d" * 64,
                    scan_status=FileScanStatus.CLEAN.value,
                    actual_content_type="image/png",
                    scan_attempts=1,
                    scanned_at=now,
                    created_at=now,
                )
                session.add(stored)
                await session.flush()
                return stored

            if assignment.offer_terms is not None:
                creative_id = UUID(assignment.offer_terms["creative"]["id"])
            else:
                creative = CampaignCreative(
                    campaign_id=assignment.campaign_id,
                    name="Test design",
                    creative_type=CreativeType.IMAGE.value,
                    placement=CreativePlacement.VEHICLE_EXTERIOR.value,
                    status=CreativeStatus.ARCHIVED.value,
                )
                session.add(creative)
                await session.flush()
                creative_id = creative.id
            device_id = uuid4()
            evidence = InstallationEvidenceSubmission(
                assignment_id=assignment.id,
                campaign_id=assignment.campaign_id,
                creative_id=creative_id,
                driver_profile_id=assignment.driver_profile_id,
                vehicle_id=assignment.vehicle_id,
                submitted_by_user_id=profile.user_id,
                reviewed_by_user_id=reviewed_by_user_id,
                revision=1,
                client_request_id=uuid4(),
                request_fingerprint="e" * 64,
                device_id=device_id,
                captured_at=now,
                required_views=["front", "back", "left", "right", "close_up"],
                status=InstallationEvidenceStatus.APPROVED.value,
                reviewed_at=now,
                approved_until=now + timedelta(days=7),
                evidence_metadata={"synthetic_test": True},
                submitted_at=now,
            )
            session.add(evidence)
            await session.flush()
            for view in evidence.required_views:
                evidence_file = await managed_image(view)
                session.add(
                    InstallationEvidencePhoto(
                        submission_id=evidence.id,
                        view_code=view,
                        stored_file_id=evidence_file.id,
                    )
                )
            await session.commit()
            await session.refresh(evidence)
            return evidence

    evidence = asyncio.run(create())
    create_test_activation_snapshot(
        db_sessionmaker,
        assignment_id=assignment_id,
        actor_user_id=reviewed_by_user_id,
    )
    return evidence


def sign_test_trip_manifest(trip: TripSession) -> None:
    """Give non-pricing sealed fixtures an explicit signed v2 manifest."""
    from app.services.trip_evidence import manifest_root, sign_manifest_receipt

    trip.id = trip.id or uuid4()
    trip.evidence_protocol_version = 2
    trip.evidence_manifest_version = 2
    trip.evidence_manifest_root_sha256 = manifest_root(trip_id=trip.id, entries=[], ping_count=0)
    trip.evidence_manifest_batch_count = 0
    trip.evidence_manifest_ping_count = 0
    trip.evidence_manifest_committed_at = trip.ended_at
    trip.evidence_manifest_complete = True
    assert trip.ended_at is not None
    trip.evidence_manifest_verified_at = trip.ended_at.replace(
        microsecond=(trip.ended_at.microsecond // 1000) * 1000
    )
    sign_manifest_receipt(trip, Settings(environment="test"))


def create_test_trip_session(
    db_sessionmaker: async_sessionmaker[AsyncSession],
    *,
    assignment_id: UUID,
    campaign_id: UUID,
    driver_profile_id: UUID,
    vehicle_id: UUID,
    started_by_user_id: UUID,
    trip_status: TripSessionStatus = TripSessionStatus.ACTIVE,
    started_at=None,
    ended_at=None,
    end_reason: str | None = None,
    sealed_at=None,
    seal_reason: str | None = None,
    metadata: dict | None = None,
) -> TripSession:
    started_at = started_at or datetime.now(UTC)
    # Sealed trips must satisfy ck_trip_sessions_sealed_fields; default the
    # evidence columns so factory callers only pick the status.
    if trip_status == TripSessionStatus.SEALED:
        ended_at = ended_at or started_at
        sealed_at = sealed_at or ended_at
        seal_reason = seal_reason or TripSealReason.CLIENT_COMPLETE.value

    async def create() -> TripSession:
        async with db_sessionmaker() as session:
            trip = TripSession(
                id=uuid4(),
                evidence_protocol_version=2,
                assignment_id=assignment_id,
                campaign_id=campaign_id,
                driver_profile_id=driver_profile_id,
                vehicle_id=vehicle_id,
                started_by_user_id=started_by_user_id,
                status=trip_status,
                started_at=started_at,
                ended_at=ended_at,
                end_reason=end_reason,
                sealed_at=sealed_at,
                seal_reason=seal_reason,
                trip_metadata=metadata or {},
            )
            if trip_status == TripSessionStatus.SEALED:
                sign_test_trip_manifest(trip)
            session.add(trip)
            await session.commit()
            await session.refresh(trip)
            return trip

    return asyncio.run(create())


def create_test_trip_analytics(
    db_sessionmaker: async_sessionmaker[AsyncSession],
    *,
    trip_session_id: UUID,
    assignment_id: UUID,
    campaign_id: UUID,
    driver_profile_id: UUID,
    vehicle_id: UUID,
    formula_version: str = "route_analytics_v1",
    status: str = "computed",
    started_at=None,
    ended_at=None,
    first_ping_at=None,
    last_ping_at=None,
    distance_m=0,
    active_tracking_seconds: int = 0,
    stationary_seconds: int = 0,
    moving_seconds: int = 0,
    target_zone_distance_m=0,
    bonus_zone_distance_m=0,
    exclusion_zone_distance_m=0,
    quality_score=1,
    computed_at=None,
    metadata: dict | None = None,
) -> TripAnalytics:
    async def create() -> TripAnalytics:
        async with db_sessionmaker() as session:
            analytics = TripAnalytics(
                trip_session_id=trip_session_id,
                assignment_id=assignment_id,
                campaign_id=campaign_id,
                driver_profile_id=driver_profile_id,
                vehicle_id=vehicle_id,
                formula_version=formula_version,
                status=status,
                ping_count=2,
                valid_ping_count=2,
                invalid_ping_count=0,
                started_at=started_at,
                ended_at=ended_at,
                first_ping_at=first_ping_at,
                last_ping_at=last_ping_at,
                duration_seconds=0,
                active_tracking_seconds=active_tracking_seconds,
                moving_seconds=moving_seconds,
                stationary_seconds=stationary_seconds,
                distance_m=distance_m,
                avg_speed_mps=None,
                max_observed_speed_mps=None,
                avg_accuracy_m=None,
                poor_accuracy_ping_count=0,
                target_zone_distance_m=target_zone_distance_m,
                bonus_zone_distance_m=bonus_zone_distance_m,
                exclusion_zone_distance_m=exclusion_zone_distance_m,
                target_zone_seconds=0,
                bonus_zone_seconds=0,
                exclusion_zone_seconds=0,
                quality_score=quality_score,
                computed_at=computed_at or datetime.now(UTC),
                analytics_metadata=metadata or {},
            )
            session.add(analytics)
            await session.flush()
            await session.refresh(analytics)
            if metadata is None:
                from app.services.trip_analytics import analytics_output_fingerprint

                analytics.analytics_metadata = {
                    "output_fingerprint": analytics_output_fingerprint(analytics)
                }
            await session.commit()
            await session.refresh(analytics)
            return analytics

    return asyncio.run(create())


def create_test_impression_estimate(
    db_sessionmaker: async_sessionmaker[AsyncSession],
    *,
    trip_session_id: UUID,
    trip_analytics_id: UUID,
    assignment_id: UUID,
    campaign_id: UUID,
    driver_profile_id: UUID,
    vehicle_id: UUID,
    traffic_density_profile_id: UUID | None = None,
    formula_version: str = Settings.impression_formula_version,
    status: str = "estimated",
    estimated_impressions=0,
    estimated_at=None,
    metadata: dict | None = None,
    is_authoritative: bool = True,
) -> ImpressionEstimate:
    async def create() -> ImpressionEstimate:
        async with db_sessionmaker() as session:
            estimate = ImpressionEstimate(
                trip_session_id=trip_session_id,
                trip_analytics_id=trip_analytics_id,
                assignment_id=assignment_id,
                campaign_id=campaign_id,
                driver_profile_id=driver_profile_id,
                vehicle_id=vehicle_id,
                traffic_density_profile_id=traffic_density_profile_id,
                formula_version=formula_version,
                status=status,
                estimated_impressions=estimated_impressions,
                base_distance_impressions=0,
                dwell_impressions=0,
                target_zone_impressions=0,
                bonus_zone_impressions=0,
                exclusion_zone_adjustment=0,
                quality_multiplier=1,
                fraud_adjustment_multiplier=1,
                confidence_score=1,
                is_authoritative=is_authoritative,
                estimated_at=estimated_at or datetime.now(UTC),
                estimate_metadata=(
                    metadata
                    if metadata is not None
                    else {"fraud_flag_counts": {"low": 0, "medium": 0, "high": 0}}
                ),
            )
            session.add(estimate)
            await session.commit()
            await session.refresh(estimate)
            return estimate

    return asyncio.run(create())


def create_test_payout_rule(
    db_sessionmaker: async_sessionmaker[AsyncSession],
    *,
    campaign_id: UUID,
    created_by_user_id: UUID,
    status: str = "active",
    currency: str = "NGN",
    metadata: dict | None = None,
) -> CampaignPayoutRule:
    async def create() -> CampaignPayoutRule:
        async with db_sessionmaker() as session:
            rule = CampaignPayoutRule(
                campaign_id=campaign_id,
                created_by_user_id=created_by_user_id,
                formula_version=PAYOUT_V5,
                status=status,
                currency=currency,
                rule_metadata=metadata or {},
            )
            session.add(rule)
            await session.commit()
            await session.refresh(rule)
            return rule

    return asyncio.run(create())


def create_test_payout_authority(db_sessionmaker, *, campaign_id, created_by_user_id, zone_ids=()):
    """Seed complete current terms for worker fixtures' existing assignments."""
    from payout_fixtures import create_payout_revision, insert_payout_binding

    rule = create_test_payout_rule(
        db_sessionmaker, campaign_id=campaign_id, created_by_user_id=created_by_user_id
    )
    revision = create_payout_revision(
        db_sessionmaker, campaign_id=campaign_id, rule_id=rule.id, admin_id=created_by_user_id
    )

    async def unbound_assignments():
        async with db_sessionmaker() as session:
            return list(
                (
                    await session.scalars(
                        select(CampaignAssignment.id).where(
                            CampaignAssignment.campaign_id == campaign_id,
                            ~select(AssignmentRuleBinding.id)
                            .where(AssignmentRuleBinding.assignment_id == CampaignAssignment.id)
                            .exists(),
                        )
                    )
                ).all()
            )

    for assignment_id in asyncio.run(unbound_assignments()):
        insert_payout_binding(
            db_sessionmaker,
            Settings(environment="test"),
            assignment_id=assignment_id,
            revision=revision,
            zone_ids=zone_ids,
        )
    return rule


def create_test_campaign_payout_revision(
    db_sessionmaker: async_sessionmaker[AsyncSession],
    *,
    campaign_id: UUID,
    created_by_user_id: UUID,
    effective_from: datetime | None = None,
    weekly_amount_naira=DEMO_WEEKLY_AMOUNT_NAIRA,
) -> CampaignPayoutRuleRevision:
    rule = create_test_payout_rule(
        db_sessionmaker,
        campaign_id=campaign_id,
        created_by_user_id=created_by_user_id,
    )

    async def create() -> CampaignPayoutRuleRevision:
        async with db_sessionmaker() as session:
            revision = CampaignPayoutRuleRevision(
                campaign_id=campaign_id,
                payout_rule_id=rule.id,
                revision_number=1,
                effective_from=effective_from or datetime.now(UTC) - timedelta(days=1),
                weekly_amount_naira=weekly_amount_naira,
                currency="NGN",
                eligibility_params={},
                formula_version=PAYOUT_V5,
                reason="test offer terms",
                created_by_user_id=created_by_user_id,
            )
            session.add(revision)
            await session.commit()
            await session.refresh(revision)
            return revision

    return asyncio.run(create())


def create_test_frozen_payout_binding(
    db_sessionmaker: async_sessionmaker[AsyncSession],
    *,
    campaign: Campaign,
    assignment: CampaignAssignment,
    admin: User,
    weekly_amount_naira: Decimal = DEMO_WEEKLY_AMOUNT_NAIRA,
) -> None:
    async def latest_revision() -> CampaignPayoutRuleRevision | None:
        async with db_sessionmaker() as session:
            return await session.scalar(
                select(CampaignPayoutRuleRevision)
                .where(CampaignPayoutRuleRevision.campaign_id == campaign.id)
                .order_by(CampaignPayoutRuleRevision.revision_number.desc())
                .limit(1)
            )

    revision = asyncio.run(latest_revision())
    if revision is None:
        revision = create_test_campaign_payout_revision(
            db_sessionmaker,
            campaign_id=campaign.id,
            created_by_user_id=admin.id,
            weekly_amount_naira=weekly_amount_naira,
        )

    async def bind() -> None:
        async with db_sessionmaker() as session:
            session.add(
                AssignmentRuleBinding(
                    assignment_id=assignment.id,
                    revision_id=revision.id,
                    weekly_amount_naira=revision.weekly_amount_naira,
                    currency=revision.currency,
                    eligibility_params=revision.eligibility_params or {},
                    resolved_eligibility_params={},
                    formula_version=revision.formula_version,
                    premium_zone_ids=[],
                    premium_zone_geometry_hash=hashlib.sha256(b"").hexdigest(),
                    premium_zone_geometry_wkts=[],
                    exclusion_zone_ids=[],
                    exclusion_zone_geometry_hash=hashlib.sha256(b"").hexdigest(),
                    exclusion_zone_geometry_wkts=[],
                    stationary_policy_marker="d39-stop-5min-v1",
                    campaign_window_start_at=campaign.start_at,
                    campaign_window_end_at=campaign.end_at,
                    campaign_window_frozen=True,
                    bound_at=datetime.now(UTC),
                )
            )
            await session.commit()

    asyncio.run(bind())


def create_test_campaign_zone(
    db_sessionmaker: async_sessionmaker[AsyncSession],
    *,
    campaign_id: UUID,
    created_by_user_id: UUID,
    zone_type: CampaignZoneType = CampaignZoneType.TARGET,
) -> CampaignZone:
    async def create() -> CampaignZone:
        async with db_sessionmaker() as session:
            geojson = {
                "type": "MultiPolygon",
                "coordinates": [
                    [[[3.30, 6.40], [3.50, 6.40], [3.50, 6.60], [3.30, 6.60], [3.30, 6.40]]]
                ],
            }
            geom = geometry_expression(json.dumps(geojson, separators=(",", ":")))
            zone = CampaignZone(
                campaign_id=campaign_id,
                created_by_user_id=created_by_user_id,
                name=f"{zone_type.value.title()} test area",
                zone_type=zone_type.value,
                geom=geom,
                zone_metadata={},
            )
            session.add(zone)
            await session.commit()
            await session.refresh(zone)
            return zone

    return asyncio.run(create())


def make_test_campaign_reviewable(
    db_sessionmaker: async_sessionmaker[AsyncSession],
    *,
    campaign_id: UUID,
    created_by_user_id: UUID,
    end_at: datetime | None = None,
) -> None:
    """Give a draft the dates, total budget and target area D38(d) requires for review."""

    async def complete() -> None:
        async with db_sessionmaker() as session:
            campaign = await session.get(Campaign, campaign_id)
            if campaign.start_at is None:
                campaign.start_at = datetime(2026, 10, 1, 8, tzinfo=UTC)
            if campaign.end_at is None:
                campaign.end_at = end_at or datetime(2026, 10, 31, 17, tzinfo=UTC)
            if campaign.budget_amount is None:
                campaign.budget_amount = Decimal("250000.00")
            await session.commit()

    asyncio.run(complete())
    create_test_campaign_zone(
        db_sessionmaker, campaign_id=campaign_id, created_by_user_id=created_by_user_id
    )


async def approve_campaign_for_quotation(session: AsyncSession, campaign_id: UUID) -> None:
    """D220: a quotation needs an approved campaign. A test's stand-in for staff
    review: a draft, waiting or rejected campaign becomes approved; a campaign
    already approved or later keeps its status."""
    await session.execute(
        update(Campaign)
        .where(
            Campaign.id == campaign_id,
            Campaign.status.in_(("draft", "pending_review", "rejected")),
        )
        .values(status=CampaignStatus.APPROVED.value)
    )


def approve_test_campaign(
    db_sessionmaker: async_sessionmaker[AsyncSession], campaign_id: UUID
) -> None:
    """``approve_campaign_for_quotation`` for tests that drive the API."""

    async def approve() -> None:
        async with db_sessionmaker() as session:
            await approve_campaign_for_quotation(session, campaign_id)
            await session.commit()

    asyncio.run(approve())


def create_test_estimate_source(_db_sessionmaker, **values):
    """Historical estimate-source facts, not a current profile registry (S10/D118)."""
    from types import SimpleNamespace

    from app.services.impressions import FIXED_ESTIMATE_FACTORS

    facts = dict(vars(FIXED_ESTIMATE_FACTORS))
    facts.update(values)
    facts.update(
        id=uuid4(),
        lineage_id=uuid4(),
        revision=1,
        effective_from=datetime.now(UTC),
        value_fingerprint="a" * 64,
    )
    return SimpleNamespace(**facts)


def create_test_campaign_creative(
    db_sessionmaker: async_sessionmaker[AsyncSession],
    *,
    campaign_id: UUID,
    name: str = "Exterior Wrap",
    creative_type: CreativeType = CreativeType.IMAGE,
    placement: CreativePlacement = CreativePlacement.VEHICLE_EXTERIOR,
    asset_url: str | None = "https://example.com/wrap.png",
    mime_type: str | None = "image/png",
    width_px: int | None = 1200,
    height_px: int | None = 800,
    duration_seconds: int | None = None,
    checksum: str | None = "sha256-placeholder",
    creative_status: CreativeStatus = CreativeStatus.DRAFT,
    metadata: dict | None = None,
) -> CampaignCreative:
    async def create() -> CampaignCreative:
        async with db_sessionmaker() as session:
            managed_file = None
            persisted_checksum = checksum
            persisted_asset_url = asset_url
            if creative_status == CreativeStatus.APPROVED:
                campaign = await session.get(Campaign, campaign_id)
                assert campaign is not None
                file_id = uuid4()
                persisted_checksum = (
                    checksum if checksum is not None and len(checksum) == 64 else ("a" * 64)
                )
                intent = FileUploadIntent(
                    organization_id=campaign.organization_id,
                    uploader_user_id=campaign.created_by_user_id,
                    client_request_id=uuid4(),
                    request_fingerprint="b" * 64,
                    purpose=FilePurpose.CREATIVE.value,
                    original_filename="test-creative.png",
                    declared_content_type=mime_type or "image/png",
                    declared_size_bytes=128,
                    declared_sha256=persisted_checksum,
                    object_key=f"test-intents/{file_id}",
                    expires_at=datetime.now(UTC) + timedelta(hours=1),
                    status=UploadIntentStatus.CONFIRMED.value,
                )
                session.add(intent)
                await session.flush()
                managed_file = StoredFile(
                    id=file_id,
                    upload_intent_id=intent.id,
                    organization_id=campaign.organization_id,
                    uploader_user_id=campaign.created_by_user_id,
                    purpose=FilePurpose.CREATIVE.value,
                    original_filename="test-creative.png",
                    storage_key=f"test-files/{file_id}",
                    content_type=mime_type or "image/png",
                    size_bytes=128,
                    checksum_sha256=persisted_checksum,
                    scan_status=FileScanStatus.CLEAN.value,
                    actual_content_type=mime_type or "image/png",
                    scan_attempts=1,
                    scanned_at=datetime.now(UTC),
                )
                session.add(managed_file)
                persisted_asset_url = None
                await session.flush()
            creative = CampaignCreative(
                campaign_id=campaign_id,
                name=name,
                creative_type=creative_type,
                placement=placement,
                stored_file_id=managed_file.id if managed_file else None,
                asset_url=persisted_asset_url,
                mime_type=mime_type,
                width_px=width_px,
                height_px=height_px,
                duration_seconds=duration_seconds,
                checksum=persisted_checksum,
                status=creative_status,
                creative_metadata=metadata or {},
            )
            session.add(creative)
            await session.commit()
            await session.refresh(creative)
            return creative

    return asyncio.run(create())


def fetch_user_by_email(
    db_sessionmaker: async_sessionmaker[AsyncSession],
    email: str,
) -> User | None:
    async def fetch() -> User | None:
        async with db_sessionmaker() as session:
            result = await session.execute(select(User).where(User.email == normalize_email(email)))
            return result.scalar_one_or_none()

    return asyncio.run(fetch())


def fetch_audit_events(db_sessionmaker: async_sessionmaker[AsyncSession]) -> list[AuditEvent]:
    async def fetch() -> list[AuditEvent]:
        async with db_sessionmaker() as session:
            result = await session.execute(
                select(AuditEvent)
                .where(~AuditEvent.action.like("auth.%"))
                .order_by(AuditEvent.created_at)
            )
            return list(result.scalars().all())

    return asyncio.run(fetch())


def fetch_auth_audit_events(
    db_sessionmaker: async_sessionmaker[AsyncSession],
) -> list[AuditEvent]:
    async def fetch() -> list[AuditEvent]:
        async with db_sessionmaker() as session:
            result = await session.execute(
                select(AuditEvent)
                .where(AuditEvent.action.like("auth.%"))
                .order_by(AuditEvent.created_at, AuditEvent.id)
            )
            return list(result.scalars().all())

    return asyncio.run(fetch())


def fetch_activation_events(
    db_sessionmaker: async_sessionmaker[AsyncSession],
) -> list[CampaignActivationEvent]:
    async def fetch() -> list[CampaignActivationEvent]:
        async with db_sessionmaker() as session:
            result = await session.execute(
                select(CampaignActivationEvent).order_by(
                    CampaignActivationEvent.occurred_at,
                    CampaignActivationEvent.id,
                )
            )
            return list(result.scalars().all())

    return asyncio.run(fetch())


def fetch_trip_sessions(db_sessionmaker: async_sessionmaker[AsyncSession]) -> list[TripSession]:
    async def fetch() -> list[TripSession]:
        async with db_sessionmaker() as session:
            result = await session.execute(select(TripSession).order_by(TripSession.created_at))
            return list(result.scalars().all())

    return asyncio.run(fetch())


def fetch_location_ping_batches(
    db_sessionmaker: async_sessionmaker[AsyncSession],
) -> list[LocationPingBatch]:
    async def fetch() -> list[LocationPingBatch]:
        async with db_sessionmaker() as session:
            result = await session.execute(
                select(LocationPingBatch).order_by(LocationPingBatch.created_at)
            )
            return list(result.scalars().all())

    return asyncio.run(fetch())


def fetch_location_pings(
    db_sessionmaker: async_sessionmaker[AsyncSession],
) -> list[LocationPing]:
    async def fetch() -> list[LocationPing]:
        async with db_sessionmaker() as session:
            result = await session.execute(select(LocationPing).order_by(LocationPing.recorded_at))
            return list(result.scalars().all())

    return asyncio.run(fetch())


def fetch_impression_estimates(
    db_sessionmaker: async_sessionmaker[AsyncSession],
) -> list[ImpressionEstimate]:
    async def fetch() -> list[ImpressionEstimate]:
        async with db_sessionmaker() as session:
            result = await session.execute(
                select(ImpressionEstimate).order_by(ImpressionEstimate.created_at)
            )
            return list(result.scalars().all())

    return asyncio.run(fetch())


def fetch_payout_calculations(
    db_sessionmaker: async_sessionmaker[AsyncSession],
) -> list[PayoutCalculation]:
    async def fetch() -> list[PayoutCalculation]:
        async with db_sessionmaker() as session:
            result = await session.execute(
                select(PayoutCalculation).order_by(PayoutCalculation.created_at)
            )
            return list(result.scalars().all())

    return asyncio.run(fetch())


def fetch_earnings_ledger_entries(
    db_sessionmaker: async_sessionmaker[AsyncSession],
) -> list[EarningsLedgerEntry]:
    async def fetch() -> list[EarningsLedgerEntry]:
        async with db_sessionmaker() as session:
            result = await session.execute(
                select(EarningsLedgerEntry).order_by(EarningsLedgerEntry.created_at)
            )
            return list(result.scalars().all())

    return asyncio.run(fetch())


def auth_headers(
    client: TestClient,
    email: str,
    password: str = "long-secure-password",
) -> dict[str, str]:
    response = client.post("/api/v1/auth/login", json={"email": email, "password": password})
    assert response.status_code == 200
    return {"Authorization": f"Bearer {response.json()['access_token']}"}
