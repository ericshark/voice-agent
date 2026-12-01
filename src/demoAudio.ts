import { useEffect, useRef, useState } from 'react';
import type { DemoCue, Selection } from './catalog';

type Playback = { cue: DemoCue; status: 'loading' | 'playing' | 'paused' };

function release(audio: HTMLAudioElement) {
  audio.onended = null;
  audio.onerror = null;
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
}

export function useDemoAudio({ locale, scenario }: Selection) {
  const current = useRef<HTMLAudioElement | null>(null);
  const attempt = useRef(0);
  const [playback, setPlayback] = useState<Playback>();
  const [slow, setSlow] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => () => {
    if (current.current) release(current.current);
    current.current = null;
  }, []);

  function stop() {
    const audio = current.current;
    current.current = null;
    attempt.current += 1;
    if (audio) release(audio);
    setPlayback(undefined);
    setFailed(false);
  }

  function startPlayback(audio: HTMLAudioElement, cue: DemoCue) {
    const id = ++attempt.current;
    const isCurrent = () => current.current === audio && attempt.current === id;
    setFailed(false);
    setPlayback({ cue, status: 'loading' });
    audio.play().then(() => {
      if (isCurrent()) setPlayback({ cue, status: 'playing' });
    }).catch(() => {
      if (isCurrent()) {
        stop();
        setFailed(true);
      }
    });
  }

  function play(cue: DemoCue) {
    stop();
    const audio = new Audio(`${import.meta.env.BASE_URL}audio/demo/${locale}/${scenario}/${cue}.mp3`);
    current.current = audio;
    audio.playbackRate = slow ? 0.8 : 1;
    audio.onended = () => { if (current.current === audio) stop(); };
    audio.onerror = () => {
      if (current.current === audio) {
        stop();
        setFailed(true);
      }
    };
    startPlayback(audio, cue);
  }

  function toggle(cue: DemoCue) {
    const audio = current.current;
    if (!audio || playback?.cue !== cue) {
      play(cue);
    } else if (playback.status === 'paused') {
      startPlayback(audio, cue);
    } else {
      attempt.current += 1;
      audio.pause();
      setPlayback({ cue, status: 'paused' });
    }
  }

  function toggleSpeed() {
    if (current.current) current.current.playbackRate = slow ? 1 : 0.8;
    setSlow(!slow);
  }

  return { playback, slow, failed, play, toggle, stop, toggleSpeed };
}
