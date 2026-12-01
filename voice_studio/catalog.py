import json
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict

Locale = Literal["en", "es", "fr"]
ScenarioId = Literal["cafe", "station"]


class Selection(BaseModel):
    model_config = ConfigDict(extra="forbid")

    locale: Locale
    scenario: ScenarioId


class Dispatch(Selection):
    learner: str


CATALOG = json.loads(
    (Path(__file__).resolve().parents[1] / "content" / "scenarios.json").read_text(encoding="utf-8")
)
LANGUAGES: dict[Locale, str] = {"en": "English", "es": "Spanish", "fr": "French"}
AGENT_NAME = "saywell-practice"
MAX_SESSION_SECONDS = 300
