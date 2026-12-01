import os
from datetime import timedelta
from urllib.parse import urlsplit
from uuid import uuid4

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from livekit import api
from pydantic import BaseModel

from .catalog import AGENT_NAME, Dispatch, Selection

load_dotenv()
app = FastAPI(title="Saywell session service", docs_url=None, redoc_url=None, openapi_url=None)


def credentials() -> tuple[str, str, str]:
    return tuple(os.getenv(name, "").strip() for name in (
        "LIVEKIT_URL", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET",
    ))


class SessionDetails(BaseModel):
    serverUrl: str
    participantToken: str


@app.middleware("http")
async def local_requests(request: Request, call_next):
    origin = request.headers.get("origin")
    host = request.headers.get("host", "")
    if request.url.hostname not in {"127.0.0.1", "localhost", "::1"} or (
        origin and urlsplit(origin).netloc != host
    ):
        return JSONResponse({"detail": "Use the local Saywell studio."}, status_code=403)
    response = await call_next(request)
    response.headers["Cache-Control"] = "no-store"
    return response


@app.get("/api/config")
def config() -> dict[str, bool]:
    return {"liveAvailable": all(credentials())}


@app.post("/api/session", response_model=SessionDetails)
def create_session(selection: Selection) -> SessionDetails:
    url, key, secret = credentials()
    if not all((url, key, secret)):
        raise HTTPException(503, "Live voice needs a configured LiveKit project. Try the demo now.")

    room = f"saywell-{uuid4().hex}"
    learner = f"learner-{uuid4().hex}"
    metadata = Dispatch(**selection.model_dump(), learner=learner).model_dump_json()
    token = (
        api.AccessToken(key, secret)
        .with_identity(learner)
        .with_ttl(timedelta(minutes=2))
        .with_grants(api.VideoGrants(
            room_join=True,
            room=room,
            can_publish_sources=["microphone"],
            can_update_own_metadata=False,
        ))
        .with_room_config(api.RoomConfiguration(
            agents=[api.RoomAgentDispatch(agent_name=AGENT_NAME, metadata=metadata)],
            max_participants=2,
        ))
        .to_jwt()
    )
    return SessionDetails(serverUrl=url, participantToken=token)
