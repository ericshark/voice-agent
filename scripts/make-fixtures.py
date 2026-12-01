"""Generate synthetic voice regression fixtures with eSpeak NG."""
import argparse
import json
import shutil
import subprocess
import tempfile
import wave
from array import array
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CATALOG = json.loads((ROOT / "content/scenarios.json").read_text())
PAUSES = {
    "cafe": {
        "en": ("I asked for coffee with", "oat milk. Could you remake it?"),
        "es": ("Pedí el café con leche de", "avena. ¿Podrías prepararlo de nuevo?"),
        "fr": ("J'avais demandé un café avec du lait", "d'avoine. Pourriez-vous le refaire ?"),
    },
    "station": {
        "en": ("I have to get there before", "six. Is there an earlier train?"),
        "es": ("Tengo que llegar antes de las", "seis. ¿Puedo tomar otro tren?"),
        "fr": ("Je dois arriver avant", "dix-huit heures. Y a-t-il un autre train ?"),
    },
}
BARGE = {
    "en": "Wait, could you repeat that more slowly?",
    "es": "Un momento, ¿podrías repetir eso más despacio?",
    "fr": "Attendez, vous pourriez répéter plus lentement ?",
}
VOICES = {"en": "en-us", "es": "es", "fr": "fr-fr"}


def synthesize(engine, scratch, locale, text, speed):
    path = scratch / "speech.wav"
    subprocess.run([engine, "-v", VOICES[locale], "-s", str(speed), "-w", str(path), text], check=True)
    with wave.open(str(path)) as audio:
        assert audio.getnchannels() == 1 and audio.getsampwidth() == 2
        rate = audio.getframerate()
        samples = array("h", audio.readframes(audio.getnframes()))
    voiced = [index for index, sample in enumerate(samples) if abs(sample) >= 200]
    return rate, samples[voiced[0]:voiced[-1] + 1]


def generate(engine, output):
    output.mkdir(parents=True, exist_ok=True)
    fixtures = []
    with tempfile.TemporaryDirectory(prefix="saywell-speech-") as tmp:
        for scenario, scene in CATALOG.items():
            for locale, translation in scene["translations"].items():
                for kind, count in (("normal", 10), ("pause", 5), ("barge", 5)):
                    for index in range(count):
                        speed = 145 + (index % 5) * 8
                        if kind == "normal":
                            key = "learner" if index < 5 else "confirmation"
                            parts = (translation[key],)
                        elif kind == "pause":
                            parts = PAUSES[scenario][locale]
                        else:
                            parts = (BARGE[locale],)
                        audio = [synthesize(engine, Path(tmp), locale, part, speed) for part in parts]
                        rate = audio[0][0]
                        samples = audio[0][1]
                        for part_rate, part in audio[1:]:
                            assert part_rate == rate
                            samples.extend([0] * round(rate * (0.45 + index * 0.075)))
                            samples.extend(part)
                        name = f"{locale}-{scenario}-{kind}-{index + 1}"
                        file = f"{name}.wav"
                        with wave.open(str(output / file), "wb") as target:
                            target.setparams((1, 2, rate, 0, "NONE", "not compressed"))
                            target.writeframes(samples.tobytes())
                        fixtures.append(dict(
                            id=name, file=file, locale=locale, scenario=scenario,
                            kind=kind, startMs=0, endMs=1000 * len(samples) / rate,
                        ))
    manifest = output / "manifest.json"
    manifest.write_text(json.dumps({"source": "synthetic", "fixtures": fixtures}, indent=2) + "\n")
    return manifest


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "benchmark-results" / "fixtures")
    parser.add_argument("--engine", default="espeak-ng")
    args = parser.parse_args()
    engine = shutil.which(args.engine)
    if not engine:
        parser.error("Install eSpeak NG or pass --engine with the path to its executable.")
    print(generate(engine, args.output))
