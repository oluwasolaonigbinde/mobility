
from pydantic import BaseModel, ConfigDict, Field, field_validator


class ReportArtifactDownloadRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: str = Field(min_length=10, max_length=500)

    @field_validator("reason")
    @classmethod
    def normalize_reason(cls, value: str) -> str:
        normalized = " ".join(value.split())
        if len(normalized) < 10:
            raise ValueError("A specific report-access reason is required")
        return normalized


class ReportArtifactDownloadRead(BaseModel):
    url: str
    expires_in_seconds: int
    filename: str
    content_type: str
    size_bytes: int
    checksum_sha256: str
