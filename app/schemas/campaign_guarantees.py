from datetime import date

from pydantic import BaseModel, ConfigDict, Field


class CampaignGuaranteeRead(BaseModel):
    """What was promised and what the advertiser may be told was delivered. A car-day is one
    car that drove for the campaign on one Nigeria day."""

    model_config = ConfigDict(from_attributes=True)

    cars: int
    days: int = Field(description="The days promised, fewer once the advertiser asked for less")
    promised_car_days: int
    delivered_car_days: int
    some_days_hidden: bool = Field(
        description="Some days are left out: still being checked, or only one or two cars drove"
    )


class StaffCampaignGuaranteeRead(BaseModel):
    cars: int
    days: int
    promised_car_days: int
    delivered_car_days: int
    counted_to: date | None = Field(description="Null until a car has driven on an earlier day")
    days_being_checked: int = Field(description="Days not counted yet")
    company_sees_less: bool = Field(
        description="Days when only one or two cars drove are left out of the company's number"
    )
