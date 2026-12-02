from fastapi import APIRouter

from app.api.v1.dependencies import CurrentUserDependency, SessionDependency
from app.core.staff_access import Capability, StaffDepartment, capabilities_of, sorted_departments
from app.models.user import UserRole
from app.schemas.organizations import MeAdvertiserOrganization, MeResponse
from app.schemas.users import MeStaffAccess, UserRead
from app.services.organizations import get_advertiser_organization_for_user

router = APIRouter(tags=["Auth"])


@router.get(
    "/me",
    response_model=MeResponse,
    summary="Get current user context",
    description="Return the authenticated user and advertiser organization context when present.",
)
async def me(user: CurrentUserDependency, session: SessionDependency) -> MeResponse:
    organization_context = await get_advertiser_organization_for_user(session, user.id)
    advertiser_organization = None
    if organization_context is not None:
        organization, membership = organization_context
        advertiser_organization = MeAdvertiserOrganization(
            id=organization.id,
            name=organization.name,
            currency=organization.currency,
            membership_role=membership.role,
            membership_status=membership.status,
        )

    staff = None
    if user.role == UserRole.ADMIN:
        departments = sorted_departments(user.staff_departments)
        staff = MeStaffAccess(
            departments=[StaffDepartment(value) for value in departments],
            capabilities=[
                capability
                for capability in Capability
                if capability in capabilities_of(user.staff_departments)
            ],
        )
    return MeResponse(
        user=UserRead.model_validate(user),
        advertiser_organization=advertiser_organization,
        staff=staff,
    )
