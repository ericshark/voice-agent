# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = ["kokoro-onnx==0.6.0", "soundfile==0.13.1"]
# ///
"""Render the scripted dialogue and coaching phrases with Kokoro v1.0."""

import argparse
import json
from pathlib import Path

import soundfile
from kokoro_onnx import Kokoro

ROOT = Path(__file__).resolve().parents[1]
VOICES = {
    "en": ("en-us", "af_heart", "am_adam"),
    "es": ("es", "ef_dora", "em_alex"),
    "fr": ("fr-fr", "ff_siwis", "ff_siwis"),
}
CUES = ("opening", "learner", "followup", "confirmation", "closing", "alternative")


def generate(model: Path, voices: Path) -> None:
    engine = Kokoro(str(model), str(voices))
    catalog = json.loads((ROOT / "content/scenarios.json").read_text(encoding="utf-8"))
    for name, scene in catalog.items():
        for locale, translation in scene["translations"].items():
            language, partner, learner = VOICES[locale]
            directory = ROOT / "public/audio/demo" / locale / name
            directory.mkdir(parents=True, exist_ok=True)
            for cue in CUES:
                is_learner = cue in {"learner", "confirmation", "alternative"}
                samples, rate = engine.create(
                    translation[cue],
                    voice=learner if is_learner else partner,
                    speed=0.89 if is_learner else 0.96,
                    lang=language,
                )
                path = directory / f"{cue}.mp3"
                soundfile.write(path, samples, rate, format="MP3", bitrate_mode="VARIABLE")
                print(path.relative_to(ROOT), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("model", type=Path)
    parser.add_argument("voices", type=Path)
    args = parser.parse_args()
    generate(args.model, args.voices)
