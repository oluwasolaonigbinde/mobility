from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.models.organization import MembershipRole, MembershipStatus, OrganizationStatus
from app.schemas.users import MeStaffAccess, UserRead
from app.services.users import normalize_email


class AdvertiserOrganizationCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=255)
    billing_email: str | None = Field(default=None, max_length=255)
    country_code: str | None = Field(default=None, min_length=2, max_length=2)
    currency: str | None = Field(default=None, min_length=3, max_length=3)
    status: OrganizationStatus = OrganizationStatus.ACTIVE
    owner_user_id: UUID | None = None

    @field_validator("country_code", "currency")
    @classmethod
    def uppercase_optional_code(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return value.upper()


class AdvertiserOrganizationRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    name: str
    billing_email: str | None
    country_code: str | None
    currency: str
    status: OrganizationStatus


class AdminOrganizationCreate(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: str = Field(min_length=1, max_length=255)
    email: str = Field(min_length=3, max_length=254, pattern=r"^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$")
    currency: str | None = Field(default=None, min_length=3, max_length=3)


# One line of text: control characters have no place in a name or phone number.
_OneLine = Annotated[str, Field(min_length=1, max_length=255, pattern=r"^[^\x00-\x1f\x7f]+$")]


class CompanyRegistrationCreate(BaseModel):
    """What an advertiser or a fleet owner gives to register their company (REQ-406)."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    company_name: _OneLine
    contact_name: _OneLine
    # Exactly one plain address: a comma or quote could smuggle a second recipient
    # past the per-email limit.
    email: str = Field(
        max_length=254,
        pattern=r"^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$",
    )
    # Written any usual way, local or international, as long as it can be called.
    phone: str = Field(max_length=32, pattern=r"^\+?([ ()./-]*[0-9]){7,15}$")

    @field_validator("email")
    @classmethod
    def normalize(cls, value: str) -> str:
        return normalize_email(value)


class OrganizationMembershipRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    role: MembershipRole
    status: MembershipStatus


class OutstandingInvoiceAmountRead(BaseModel):
    currency: str
    amount: str


class CompanyLoginRead(BaseModel):
    # The login's own state: the record's login actions read it.
    status: Literal["none", "invited", "expired", "active", "suspended"]
    company_status: Literal["none", "invited", "expired", "active", "suspended", "disabled"] = (
        Field(
            description="The one status word staff see: the company's own state first "
            "(suspended, disabled), then its login (REQ-359 V)"
        )
    )
    email: str | None
    invite_expires_at: datetime | None


class AdminOrganizationListItemRead(AdvertiserOrganizationRead):
    login: CompanyLoginRead
    member_count: int = Field(ge=0)
    # Running campaigns: Active, not paused, not past their end (REQ-359 V).
    live_campaign_count: int = Field(ge=0)
    # Unpaid balance of issued invoices per currency; empty when none are issued.
    outstanding: list[OutstandingInvoiceAmountRead]
    billing_contact_name: str | None
    operational_contact_name: str | None
    operational_contact_email: str | None


class CompanyCampaignCounts(BaseModel):
    draft: int
    in_review: int
    approved: int
    active: int
    paused: int
    ended: int
    cancelled: int
    rejected: int


class CompanyRecordRead(BaseModel):
    """A company's record: login, campaigns by state, what it owes and the
    queues holding one of its records now (REQ-346 round 3)."""

    id: UUID
    name: str
    status: OrganizationStatus
    created_at: datetime
    joined: Literal["registered_online", "added_by_staff"]
    login: CompanyLoginRead
    campaigns: CompanyCampaignCounts
    owing: list[OutstandingInvoiceAmountRead]
    open_conversations: int
    queues: list[str]


class AdminOrganizationListResponse(BaseModel):
    items: list[AdminOrganizationListItemRead]
    total: int
    limit: int
    offset: int


class AdminOrganizationMemberRead(BaseModel):
    user: UserRead
    membership: OrganizationMembershipRead


class AdminOrganizationMemberListResponse(BaseModel):
    items: list[AdminOrganizationMemberRead]
    total: int
    limit: int
    offset: int
    login_invite_available: bool


class AdvertiserLoginInviteCreate(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    email: str = Field(min_length=3, max_length=254, pattern=r"^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$")


class AdvertiserLoginInviteRead(BaseModel):
    message: str = "Login invite sent. It works once, for 7 days."


class AdminOrganizationCreateResponse(BaseModel):
    organization: AdvertiserOrganizationRead
    login_invite_sent: bool


class AdvertiserOrganizationContextResponse(BaseModel):
    organization: AdvertiserOrganizationRead
    membership: OrganizationMembershipRead


class MeAdvertiserOrganization(BaseModel):
    id: UUID
    name: str
    currency: str
    membership_role: MembershipRole
    membership_status: MembershipStatus


class MeResponse(BaseModel):
    user: UserRead
    advertiser_organization: MeAdvertiserOrganization | None
    # REQ-346: the signed-in staff member's departments and capabilities; null
    # for drivers and advertisers.
    staff: MeStaffAccess | None = None
