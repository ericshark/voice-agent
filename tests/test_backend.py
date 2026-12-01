import json
from base64 import urlsafe_b64decode

from fastapi.testclient import TestClient

from voice_studio.api import app
from voice_studio.catalog import AGENT_NAME, CATALOG, LANGUAGES, Selection
from voice_studio.review import CoachingNotes, validated_review

client = TestClient(app, base_url="http://127.0.0.1:8000")


def test_all_locale_and_scenario_pairs_are_complete():
    for key, scenario in CATALOG.items():
        assert set(scenario["translations"]) == set(LANGUAGES)
        for locale, translation in scenario["translations"].items():
            assert Selection(locale=locale, scenario=key)
            assert len(translation) == 8
            assert all(translation.values())


def test_unavailable_session_does_not_issue_token(monkeypatch):
    monkeypatch.setenv("LIVEKIT_URL", "")
    assert client.get("/api/config").json() == {"liveAvailable": False}
    assert client.post("/api/session", json={"locale": "fr", "scenario": "cafe"}).status_code == 503


def test_dispatch_token_is_room_scoped_and_short_lived(monkeypatch):
    monkeypatch.setenv("LIVEKIT_URL", "wss://example.invalid")
    monkeypatch.setenv("LIVEKIT_API_KEY", "test-key")
    monkeypatch.setenv("LIVEKIT_API_SECRET", "test-signing-secret-with-32-bytes")
    response = client.post("/api/session", json={"locale": "fr", "scenario": "station"})
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    payload = response.json()["participantToken"].split(".")[1]
    claims = json.loads(urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
    assert claims["exp"] - claims["nbf"] <= 120
    assert claims["video"]["room"].startswith("saywell-")
    assert claims["video"]["canPublishSources"] == ["microphone"]
    dispatch = claims["roomConfig"]["agents"][0]
    assert dispatch["agentName"] == AGENT_NAME
    assert json.loads(dispatch["metadata"]) == {
        "locale": "fr", "scenario": "station", "learner": claims["sub"],
    }
    assert client.post("/api/session", json={"locale": "de", "scenario": "station"}).status_code == 422
    assert client.get("/api/config", headers={"origin": "https://example.invalid"}).status_code == 403


def test_feedback_requires_a_verbatim_quote_from_the_learner():
    notes = CoachingNotes(
        accomplishment="You corrected the order.", quote="du lait d'avoine",
        alternative="Pourriez-vous le refaire ?", explanation="This makes the request polite.",
    )
    turns = ["J'avais demandé du lait d'avoine."]
    assert validated_review(notes, turns).status == "ready"
    assert validated_review(notes.model_copy(update={"quote": "du lait entier"}), turns).status == "unavailable"
    assert validated_review(notes.model_copy(update={"quote": ""}), turns).status == "unavailable"
