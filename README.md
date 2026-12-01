# Saywell

Saywell is a voice practice studio for intermediate learners of English, Spanish, and French. Work through a café order mix-up or a delayed train, then try the scene again with one phrase from the review.

## Run locally

Install Node.js 24+, Python 3.12, and [uv](https://docs.astral.sh/uv/). Install the project dependencies from the repository root.

```sh
npm ci
uv sync
```

Run the API and frontend in separate terminals.

```sh
uv run uvicorn voice_studio.api:app --host 127.0.0.1 --port 8000
```

```sh
npm run dev
```

Open [http://127.0.0.1:5173](http://127.0.0.1:5173) and choose **Try the demo** for a scripted walkthrough. The demo runs without a microphone or provider credentials. Listen to the partner, replay individual lines or coaching phrases, and slow the audio when needed. Spanish and French include optional English help.

### Live conversations

1. Create a [LiveKit Cloud project](https://cloud.livekit.io/) with Inference access. Copy `.env.example` to `.env` and set `LIVEKIT_URL`, `LIVEKIT_API_KEY`, and `LIVEKIT_API_SECRET`. Keep these values on the local server.
2. Restart the API after changing `.env`. In a third terminal, start the named worker with `uv run python -m voice_studio.agent dev`.
3. Choose **Start practice** and allow microphone access. Headphones help prevent echo. Saywell plays the opening prompt, responds to speech, and yields if interrupted. Use **Finish session** for feedback. Live sessions are capped at five minutes.

LiveKit transports browser audio over WebRTC. The Python worker streams Deepgram Flux Multilingual (recognition and end of turn), GPT-5.4 mini (text), and Cartesia Sonic 3.6 (speech). A validated text review runs after the learner finishes. Individual provider accounts are unnecessary with LiveKit Inference. See [LiveKit pricing](https://livekit.com/pricing) for allowances and usage.

Scenario text and transcripts are held in memory. The app disables LiveKit Agent session recordings and does not save raw audio or transcripts. Live audio and text are processed by the configured cloud services. This project binds to loopback for local use. Public hosting would require authenticated token issuance and usage limits.

## Verify the project

```sh
uv run ruff check voice_studio tests scripts
uv run pytest -q
npm run build
npx playwright install chromium
PW_HEADLESS=true npm test
```

The Playwright suite starts and stops its own local services. Stop other copies first to free ports 5173 and 8000.

## Measure live latency

Start the API, frontend, and live worker first. Install eSpeak NG to generate an annotated synthetic fixture set, or supply your own human recordings.

```sh
uv run python scripts/make-fixtures.py
PW_HEADLESS=true npm run benchmark -- benchmark-results/fixtures/manifest.json
```

A custom manifest has a `source` of `human` or `synthetic`, and a `fixtures` array. Each fixture has a unique `id`, relative WAV `file`, `locale` (`en`, `es`, or `fr`), `scenario` (`cafe` or `station`), `kind` (`normal`, `pause`, or `barge`), and annotated `startMs` and `endMs` relative to the clip. Include at least 20 normal, 10 pause, and 10 barge trials per language. Include a normal trial for each scenario so the runner can open interruption trials with a complete utterance. For a pause trial, put a deliberate silence inside a sentence. For a barge trial, record an unambiguous request to stop or repeat. Use consented speakers with varied accents when assessing how well the app works for people.

The runner publishes each clip through a browser WebRTC participant. It measures the interval from the annotated end of speech to the first sustained reply audio at the browser’s Web Audio render path. Both timings use the same browser audio clock. Headphones, speaker hardware, and room acoustics are outside that measurement. The JSON report includes warm and first-turn results, startup time, cutoffs, timeouts, interruptions, and per-stage timing where available. Synthetic timings are useful for regression checks. Base turn-taking and accessibility conclusions on human clips and live practice.

The acceptance targets are under 1,000 ms median warm-turn latency per language, at most one premature response in ten planned pauses per language, and under 300 ms p95 from deliberate interruption to silence. Report the measured values even if the results miss a target. To compare the supported alternative, set `VOICE_MODEL=google/gemini-3.5-flash-lite` in `.env`, restart the worker, and rerun the same fixture set. Provider-backed results are pending a configured LiveKit project.

## Scenario artwork

The café and station card photos were created with built-in image generation and saved as `public/images/cafe.webp` and `public/images/station.webp`.

- Café prompt. Landscape 3:2 editorial photograph for an adult language practice lesson, close-up of an ivory ceramic cappuccino cup and saucer in the foreground of a real neighborhood café, warm cream plaster wall, muted terracotta bench, walnut counter, soft light entering from left, visible small natural details and tactile materials. Understated magazine travel photography, true to life, subtle grain, warm neutral palette, medium-depth of field, relaxed atmosphere. Designed to crop to a short horizontal card, main cup and counter mid-frame. No identifiable people, text or logos.
- Station prompt. Landscape 3:2 editorial photograph for an adult language practice lesson, eye-level view down a real European intercity railway platform with a muted sage and cream passenger train to the right, arched steel and glass canopy receding into an atmospheric perspective, warm late-afternoon light with cool stone, calm and realistic with subtle grain. Understated magazine travel photography, medium wide framing designed to crop to a short horizontal card. No legible signs, text or logos, no identifiable people.

## Demo audio

The bundled MP3s were synthesized locally with [Kokoro-82M v1.0](https://huggingface.co/hexgrad/Kokoro-82M) (Apache 2.0). The browser loads a clip when it plays. The audio generator is separate from the app runtime.

To regenerate the clips after editing the script, download `kokoro-v1.0.int8.onnx` and `voices-v1.0.bin` from the [Kokoro ONNX model release](https://github.com/thewh1teagle/kokoro-onnx/releases/tag/model-files-v1.1), then run the generator with those files.

```sh
uv run scripts/make-demo-audio.py /path/to/kokoro-v1.0.int8.onnx /path/to/voices-v1.0.bin
```
