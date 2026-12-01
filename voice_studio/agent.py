import asyncio
import json
import logging
import os

from dotenv import load_dotenv
from livekit import rtc
from livekit.agents import (
    Agent,
    AgentServer,
    AgentSession,
    AutoSubscribe,
    JobContext,
    JobProcess,
    TurnHandlingOptions,
    cli,
    inference,
    room_io,
)
from livekit.agents.voice.events import ConversationItemAddedEvent, ErrorEvent
from livekit.plugins import silero
from livekit.rtc.participant import PublishDataError

from .catalog import AGENT_NAME, CATALOG, LANGUAGES, MAX_SESSION_SECONDS, Dispatch
from .review import Review, review_conversation

load_dotenv()
logger = logging.getLogger("saywell")
DEFAULT_MODEL = "openai/gpt-5.4-mini"
COMPARISON_MODEL = "google/gemini-3.5-flash-lite"
STOCK_VOICES = {
    "en": "9626c31c-bec5-4cca-baa8-f8ba9e84c8bc",
    "es": "846fa30b-6e1a-49b9-b7df-6be47092a09a",
    "fr": "a249eaff-1e96-4d2c-b23b-12efa4f66f41",
}


def warmup(process: JobProcess) -> None:
    process.userdata["vad"] = silero.VAD.load()


server = AgentServer(
    setup_fnc=warmup, host="127.0.0.1", num_idle_processes=1, log_level="INFO"
)


def create_voice_model() -> inference.LLM:
    model = os.getenv("VOICE_MODEL", DEFAULT_MODEL)
    if model == DEFAULT_MODEL:
        return inference.LLM(
            model, reasoning="none", extra_kwargs={"max_completion_tokens": 120}
        )
    if model == COMPARISON_MODEL:
        return inference.LLM(model, extra_kwargs={"max_completion_tokens": 120})
    raise ValueError(f"VOICE_MODEL must be {DEFAULT_MODEL} or {COMPARISON_MODEL}")


def create_session(dispatch: Dispatch, vad: silero.VAD) -> AgentSession:
    return AgentSession(
        vad=vad,
        stt=inference.STT(
            "deepgram/flux-general-multi",
            language="multi",
            extra_kwargs={
                "language_hint": [dispatch.locale],
                "eager_eot_threshold": 0.5,
                "eot_threshold": 0.75,
                "eot_timeout_ms": 3000,
            },
        ),
        llm=create_voice_model(),
        tts=inference.TTS(
            "cartesia/sonic-3.6-2026-08-27",
            voice=STOCK_VOICES[dispatch.locale],
            language=dispatch.locale,
            extra_kwargs={"speed": 0.95},
            disable_system_default_fallback=True,
        ),
        turn_handling=TurnHandlingOptions(
            turn_detection="stt",
            interruption={"mode": "adaptive", "resume_false_interruption": True},
            preemptive_generation={"enabled": True, "preemptive_tts": False},
        ),
        use_tts_aligned_transcript=True,
    )


@server.rtc_session(agent_name=AGENT_NAME)
async def practice(ctx: JobContext) -> None:
    dispatch = Dispatch.model_validate_json(ctx.job.metadata)
    scenario = CATALOG[dispatch.scenario]
    translation = scenario["translations"][dispatch.locale]
    role = translation["partner"]
    language = LANGUAGES[dispatch.locale]
    instructions = (
        f"You are playing the {role} in a language practice scene. Speak only {language}. "
        f"Use this scene: {scenario['rules']} "
        "Stay in character and use accessible, natural language for an intermediate adult. "
        "Speak in one or two short sentences. Ask at most one question at a time. "
        "If the learner asks you to repeat or clarify, do so naturally. If they are misunderstood, "
        "ask for clarification. Let them rephrase. Offer help in the scene without taking over. "
        "Give coaching after the call only. Stay within the fictional practice scene."
    )

    await ctx.connect(auto_subscribe=AutoSubscribe.AUDIO_ONLY)
    session = create_session(dispatch, ctx.proc.userdata["vad"])
    turns: list[dict[str, str]] = []
    review: Review | None = None
    review_lock = asyncio.Lock()
    session_tasks: set[asyncio.Task] = set()

    async def send(topic: str, payload: dict) -> None:
        try:
            await ctx.room.local_participant.publish_data(
                json.dumps(payload), reliable=True, destination_identities=[dispatch.learner],
                topic=topic,
            )
        except PublishDataError:
            logger.debug("Could not send %s to the learner", topic)

    def background(coroutine) -> None:
        task = asyncio.create_task(coroutine)
        session_tasks.add(task)
        task.add_done_callback(session_tasks.discard)

    @session.on("conversation_item_added")
    def item_added(event: ConversationItemAddedEvent) -> None:
        item = event.item
        if item.type == "message" and item.role in {"user", "assistant"} and item.text_content:
            turns.append({"role": item.role, "text": item.text_content})
            if item.metrics:
                data = {key: value for key, value in item.metrics.items() if isinstance(value, (float, int))}
                if data:
                    logger.info("Turn timing locale=%s role=%s %s", dispatch.locale, item.role, data)
                    background(send("saywell.metrics", {"role": item.role, **data}))

    @session.on("error")
    def provider_error(event: ErrorEvent) -> None:
        if not event.error.recoverable:
            background(send("saywell.status", {"reason": "provider"}))

    @ctx.room.local_participant.register_rpc_method("saywell.finish")
    async def finish(invocation: rtc.RpcInvocationData) -> str:
        nonlocal review
        if invocation.caller_identity != dispatch.learner:
            raise rtc.RpcError(1403, "This session belongs to another participant.")
        async with review_lock:
            if review is None:
                session.input.set_audio_enabled(False)
                await session.interrupt(force=True)
                try:
                    async with asyncio.timeout(10):
                        review = await review_conversation(dispatch, scenario["rules"], list(turns))
                except Exception as error:
                    logger.warning("Review unavailable (%s)", type(error).__name__)
                    review = Review(status="unavailable")
        return review.model_dump_json()

    async def expire() -> None:
        await asyncio.sleep(MAX_SESSION_SECONDS)
        await send("saywell.status", {"reason": "limit"})
        ctx.shutdown(reason="practice time limit reached")

    @session.on("close")
    def closed(_event) -> None:
        ctx.shutdown(reason="practice session closed")

    async def cleanup() -> None:
        tasks = list(session_tasks)
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        await session.aclose()

    ctx.add_shutdown_callback(cleanup)
    background(expire())
    await session.start(
        Agent(instructions=instructions),
        room=ctx.room,
        room_options=room_io.RoomOptions(participant_identity=dispatch.learner, text_input=False),
        record=False,
    )
    session.say(translation["opening"], allow_interruptions=True)


if __name__ == "__main__":
    cli.run_app(server)
