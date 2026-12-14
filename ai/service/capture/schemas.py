"""Shared schemas for capture sessions."""
from __future__ import annotations

from enum import Enum

from pydantic import BaseModel, Field


class JobState(str, Enum):
    QUEUED = "queued"
    CAPTURING = "capturing"
    UPLOADED = "uploaded"
    CLASSIFYING = "classifying"
    GENERATING_RECOMMENDATIONS = "generating_recommendations"
    COMPLETED = "completed"
    FAILED = "failed"
    CANCELLED = "cancelled"


class QualityWarning(BaseModel):
    code: str
    severity: str = Field(pattern="^(info|warning|error)$")
    message: str
