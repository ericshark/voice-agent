import { useEffect, useRef, useState, type CSSProperties } from 'react';
import {
  ArrowDown, ArrowRight, AudioLines, Check, ChevronRight, ClosedCaption, Coffee, Globe2, Headphones,
  Mic, MicOff, Pause, Play, RotateCcw, Square, TrainFront, Volume2, X,
} from 'lucide-react';
import {
  buildDemo, languages, locales, scenarioIds, scenarios,
  type DemoCue, type Locale, type Review, type ScenarioId, type Turn,
} from './catalog';
import { useDemoAudio } from './demoAudio';
import type { LiveCall, LiveStatus } from './live';

type Phase = 'idle' | 'demo' | 'live' | 'finishing' | 'review';

const wave = [8, 14, 11, 24, 39, 26, 54, 78, 55, 33, 66, 97, 123, 87, 59, 108, 150, 116,
  71, 48, 95, 122, 86, 62, 44, 81, 52, 28, 45, 30, 17, 10, 7];
const statusText: Record<LiveStatus, string> = {
  connecting: 'Connecting…', listening: 'Listening', thinking: 'Thinking…',
  speaking: 'Partner speaking', reconnecting: 'Reconnecting…',
};
const endedMessages = {
  provider: 'The voice service stopped responding. Start a new session or try the demo.',
  limit: 'Your five-minute session ended. You can start the scene again.',
  disconnected: 'The connection ended. Check your network and start a new session.',
  microphone: 'Your microphone disconnected. Reconnect it and start a new session.',
};

export function App() {
  const [locale, setLocale] = useState<Locale>('en');
  const [scenario, setScenario] = useState<ScenarioId>('cafe');
  const [liveAvailable, setLiveAvailable] = useState(false);
  const [phase, setPhase] = useState<Phase>('idle');
  const [status, setStatus] = useState<LiveStatus>('connecting');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [review, setReview] = useState<Review>();
  const [error, setError] = useState('');
  const [muted, setMuted] = useState(false);
  const [playbackBlocked, setPlaybackBlocked] = useState(false);
  const [captions, setCaptions] = useState(true);
  const [demoReview, setDemoReview] = useState(false);
  const [englishHelp, setEnglishHelp] = useState(false);
  const request = useRef<AbortController | null>(null);
  const call = useRef<LiveCall | null>(null);
  const waveform = useRef<HTMLDivElement>(null);
  const about = useRef<HTMLDialogElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const scene = scenarios[scenario];
  const translation = scene.translations[locale];
  const demoAudio = useDemoAudio({ locale, scenario });
  const showEnglish = locale !== 'en' && englishHelp;
  const inDemo = phase === 'demo' || demoReview;
  const busy = phase === 'live' || phase === 'demo' || phase === 'finishing';

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/config', { signal: controller.signal }).then(async (result) => {
      if (result.ok) setLiveAvailable((await result.json()).liveAvailable === true);
    }).catch(() => undefined);
    return () => {
      controller.abort();
      request.current?.abort();
    };
  }, []);

  const lastTurn = turns.at(-1)?.id;
  useEffect(() => {
    const panel = transcript.current;
    if (panel) panel.scrollTop = panel.scrollHeight;
  }, [lastTurn, captions, showEnglish]);

  useEffect(() => {
    if (phase === 'review' && review) reviewHeading.current?.focus();
  }, [phase, review]);

  function reset() {
    demoAudio.stop();
    request.current?.abort();
    request.current = null;
    call.current = null;
    waveform.current?.style.removeProperty('--level');
    setTurns([]);
    setReview(undefined);
    setError('');
    setMuted(false);
    setPlaybackBlocked(false);
    setDemoReview(false);
    setPhase('idle');
  }

  function addTurn(turn: Turn) {
    setTurns((existing) => {
      const index = existing.findIndex(({ id }) => id === turn.id);
      if (index < 0) return [...existing, turn];
      if (existing[index].final || (existing[index].text === turn.text && !turn.final)) return existing;
      return existing.map((item, i) => i === index ? turn : item);
    });
  }

  async function startLive() {
    reset();
    const controller = new AbortController();
    request.current = controller;
    setPhase('live');
    setStatus('connecting');
    try {
      const { connectLive } = await import('./live');
      controller.signal.throwIfAborted();
      const connection = await connectLive({
        selection: { locale, scenario }, signal: controller.signal,
        onStatus: setStatus, onTurn: addTurn, onPlaybackBlocked: setPlaybackBlocked,
        onLevel: (level) => waveform.current?.style.setProperty('--level', String(Math.min(level * 3, 0.6))),
        onEnd: (reason) => {
          controller.abort();
          call.current = null;
          setPlaybackBlocked(false);
          setError(endedMessages[reason]);
          setReview({ status: 'unavailable' });
          setPhase('review');
        },
      });
      if (controller.signal.aborted) await connection.close();
      else call.current = connection;
    } catch (issue) {
      if (controller.signal.aborted) return;
      setError(issue instanceof DOMException && ['NotAllowedError', 'SecurityError'].includes(issue.name)
        ? 'Allow microphone access in your browser, then try again.'
        : issue instanceof DOMException && ['NotFoundError', 'NotReadableError'].includes(issue.name)
          ? 'Your microphone is unavailable. Connect one and try again.'
          : issue instanceof Error ? issue.message : 'The voice session could not start. Try again.');
      setPlaybackBlocked(false);
      setPhase('idle');
    }
  }

  function startDemo() {
    reset();
    setCaptions(true);
    setTurns(buildDemo({ locale, scenario }).turns.slice(0, 1));
    setPhase('demo');
    demoAudio.play('opening');
  }

  function advanceDemo() {
    const demo = buildDemo({ locale, scenario });
    if (turns.length >= demo.turns.length) {
      demoAudio.stop();
      setReview(demo.review);
      setDemoReview(true);
      setPhase('review');
    } else {
      const next = demo.turns.slice(0, turns.length + 2);
      setTurns(next);
      demoAudio.play(next[next.length - 1].cue);
    }
  }

  async function finishLive() {
    const connection = call.current;
    if (!connection || status === 'connecting') {
      reset();
      return;
    }
    setPhase('finishing');
    setPlaybackBlocked(false);
    const controller = request.current;
    const result = await connection.finish().catch((): Review => ({ status: 'unavailable' }));
    if (controller?.signal.aborted) return;
    call.current = null;
    setReview(result);
    setPhase('review');
  }

  async function toggleMic() {
    const connection = call.current;
    if (!connection) return;
    try {
      await connection.setMuted(!muted);
      if (call.current === connection) setMuted(!muted);
    } catch {
      if (call.current === connection) setError('The microphone could not change state. Try again.');
    }
  }

  const liveStatus = phase === 'finishing' ? 'Preparing feedback…' : phase === 'live'
    ? status === 'listening' && muted ? 'Microphone muted' : statusText[status]
    : phase === 'demo' ? 'Scripted demo' : phase === 'review' ? 'Session complete' : 'Ready to practice';
  const useLive = liveAvailable && !demoReview;
  const primary = useLive ? startLive : startDemo;
  const demoPlaying = demoAudio.playback?.status === 'playing';
  const activeCue = demoAudio.playback?.cue ?? turns.at(-1)?.cue ?? 'opening';
  const demoAudioLabel = demoAudio.playback?.status === 'paused' ? 'Resume audio'
    : demoAudio.playback ? 'Pause audio' : 'Replay last line';

  function cueAction(cue: DemoCue, label: string) {
    if (demoAudio.playback?.cue !== cue) return `Play ${label}`;
    return `${demoAudio.playback.status === 'paused' ? 'Resume' : 'Pause'} ${label}`;
  }

  const canMute = phase === 'live' && status !== 'connecting' && status !== 'reconnecting';

  return (
    <>
      <header className="site-header">
        <div className="header-inner">
          <div className="brand"><img src="/mark.svg" width="36" height="36" alt="" /> Saywell<span>.</span></div>
          <button className="about-button" onClick={() => about.current?.showModal()}><Headphones size={17} /> How it works</button>
        </div>
      </header>

      <main className="page">
        <section className="intro" aria-labelledby="page-title">
          <div>
            <h1 id="page-title">Conversation practice<span>.</span></h1>
            <p>Rehearse everyday conversations in English, Spanish, and French.</p>
          </div>
          <fieldset className="languages" disabled={busy}>
            <legend><Globe2 size={15} /> Practice language</legend>
            <div className="language-options">
              {locales.map((key) => (
                <label key={key} className={locale === key ? 'selected' : ''}>
                  <input type="radio" name="language" value={key} checked={locale === key} onChange={() => { reset(); setLocale(key); }} />
                  <span lang={key}>{languages[key].native}</span>
                </label>
              ))}
            </div>
          </fieldset>
        </section>

        <div className="workspace">
          <aside className="scenes" aria-labelledby="scenes-title">
            <h2 id="scenes-title">Choose a scenario</h2>
            <div className="scene-list" role="group" aria-label="Scenarios">
              {scenarioIds.map((key) => {
                const item = scenarios[key];
                const Icon = key === 'cafe' ? Coffee : TrainFront;
                return (
                  <button key={key} className="scene-card" aria-pressed={key === scenario} disabled={busy}
                    onClick={() => { if (key !== scenario) { reset(); setScenario(key); } }}>
                    <span className={`scene-image ${key}`}><img src={item.image} alt="" /><span className="scene-icon"><Icon size={19} /></span></span>
                    <span className="scene-card-copy">
                      <span className="category">{item.category}</span><strong>{item.name}</strong>
                      <span className="scene-arrow">{key === scenario ? <Check size={16} /> : <ChevronRight size={17} />}</span>
                    </span>
                  </button>
                );
              })}
            </div>
            <div className="practice-tip"><Headphones size={19} /><p>{inDemo || !liveAvailable
              ? 'Replay or slow a line whenever you need another listen.'
              : 'For live practice, wear headphones and speak when you’re ready.'}</p></div>
          </aside>
          <div className="main-column">
            <section className="studio" aria-label="Voice studio">
              <div className="voice-stage" data-status={phase === 'live' ? status : demoPlaying ? 'speaking' : phase}>
                <div className="stage-top">
                  <span className="voice-label"><AudioLines size={17} /> Voice studio</span>
                  <span className="status" role="status"><span />{liveStatus}</span>
                </div>
                <div className="sound-art" aria-hidden="true">
                  <div className="ring ring-outer" /><div className="ring ring-middle" /><div className="ring ring-inner" />
                  <div className="waveform" ref={waveform}>
                    {wave.map((height, index) => (
                      <i key={index} style={{ '--height': `${height}px`, '--index': index } as CSSProperties} />
                    ))}
                  </div>
                </div>
                <div className="stage-bottom"><span>{languages[locale].name}</span><span>{scene.role}</span></div>
              </div>
              <div className="stage-controls">
                <div className="scene-context">
                  <h2>{scene.name}</h2>
                  <p lang={locale}>{translation.goal}</p>
                  {showEnglish && <p className="english-gloss" lang="en">{scene.translations.en.goal}</p>}
                  {locale !== 'en' && (
                    <button className="caption-toggle english-toggle" aria-pressed={englishHelp}
                      onClick={() => setEnglishHelp(!englishHelp)}>{englishHelp ? 'Hide English help' : 'Show English help'}</button>
                  )}
                </div>
                <div className="call-controls">
                  {(phase === 'idle' || phase === 'review') && (
                    <button className="primary-button" onClick={primary}>
                      {useLive ? <Mic size={18} /> : <Play size={17} />}
                      {phase === 'review' ? 'Try again' : liveAvailable ? 'Start practice' : 'Try the demo'}
                    </button>
                  )}
                  {phase === 'idle' && liveAvailable && <button className="text-button" onClick={startDemo}>Try the demo</button>}
                  {phase === 'demo' && (
                    <>
                      <button className="primary-button" onClick={advanceDemo}>
                        {turns.length >= 5 ? 'See feedback' : 'Use sample reply'} <ArrowRight size={17} />
                      </button>
                      <button className="text-button" onClick={reset}>Exit demo</button>
                    </>
                  )}
                  {(phase === 'live' || phase === 'finishing') && (
                    <>
                      <button className="icon-button" disabled={!canMute} aria-label={muted ? 'Unmute microphone' : 'Mute microphone'}
                        title={muted ? 'Unmute microphone' : 'Mute microphone'} onClick={() => void toggleMic()}>
                        {muted ? <MicOff size={19} /> : <Mic size={19} />}
                      </button>
                      <button className="finish-button" disabled={phase === 'finishing'} onClick={() => void finishLive()}>
                        <Square size={15} /> {status === 'connecting' ? 'Cancel' : 'Finish session'}
                      </button>
                    </>
                  )}
                </div>
              </div>
              {inDemo && (
                <div className="demo-audio-bar" role="group" aria-label="Demo audio">
                  <button className="audio-action" onClick={() => demoAudio.toggle(activeCue)}>
                    {demoAudio.playback && demoAudio.playback.status !== 'paused' ? <Pause size={16} /> : <Volume2 size={17} />}
                    {demoAudioLabel}
                  </button>
                  <button className="audio-action speed-button" aria-pressed={demoAudio.slow}
                    onClick={demoAudio.toggleSpeed}>Slower audio</button>
                </div>
              )}
            </section>

            {demoAudio.failed && inDemo && <p className="notice" role="status">Audio couldn’t play. Try the play button again or continue with the transcript.</p>}
            {error && <p className="notice" role="alert">{error}</p>}
            {playbackBlocked && phase === 'live' && (
              <div className="notice playback-notice">
                Your browser blocked the partner’s audio.
                <button className="text-button" onClick={() => void call.current?.enableAudio().catch(() => setError('Audio is still blocked. Check your browser’s sound permissions.'))}>Enable sound</button>
              </div>
            )}

            {review && (
              <section className="review" aria-labelledby="review-title">
                <div className="section-heading"><h2 tabIndex={-1} ref={reviewHeading} id="review-title">{demoReview ? 'Sample feedback' : 'Your feedback'}</h2><RotateCcw size={19} /></div>
                {review.status === 'ready' ? (
                  <>
                    <p className="accomplishment"><Check size={17} /> {review.accomplishment}</p>
                    <div className="review-grid">
                      <div><h3>You said</h3><blockquote lang={locale}>{review.quote}</blockquote></div>
                      <div>
                        <h3>Try saying</h3>
                        <blockquote lang={locale}>{review.alternative}</blockquote>
                        {demoReview && showEnglish && <p className="english-gloss" lang="en">{scene.translations.en.alternative}</p>}
                        {demoReview && (
                          <button className="audio-action review-audio" onClick={() => demoAudio.toggle('alternative')}>
                            {demoAudio.playback?.cue === 'alternative' && demoAudio.playback.status !== 'paused' ? <Pause size={15} /> : <Volume2 size={16} />}
                            {cueAction('alternative', 'suggested phrase')}
                          </button>
                        )}
                      </div>
                    </div>
                    <p>{review.explanation}</p>
                  </>
                ) : <p>{review.status === 'insufficient'
                  ? 'There wasn’t enough speech for feedback. Try a longer exchange in your next session.'
                  : 'Feedback is unavailable for this session. You can review the transcript or try the scene again.'}</p>}
              </section>
            )}

            <section className="transcript" aria-labelledby="transcript-title">
              <div className="section-heading">
                <h2 id="transcript-title"><ClosedCaption size={20} /> Transcript</h2>
                <button className="caption-toggle" aria-pressed={captions} onClick={() => setCaptions(!captions)}>{captions ? 'Hide' : 'Show'} captions</button>
              </div>
              {captions && (turns.length ? (
                <div className="turns" ref={transcript} tabIndex={0} role="region" aria-label="Conversation transcript">
                  <ol>
                    {turns.map((turn, index) => {
                      const cue = turn.cue;
                      const speaker = turn.role === 'learner' ? inDemo ? 'Sample learner' : 'You' : translation.partner;
                      const active = Boolean(cue && demoAudio.playback?.cue === cue && demoAudio.playback.status !== 'paused');
                      return (
                        <li key={turn.id} className={turn.role} data-playing={active}>
                          <div>
                            <span>{speaker}</span>
                            <p lang={locale} className={turn.final ? undefined : 'partial'}>{turn.text}</p>
                            {showEnglish && turn.english && <p className="english-gloss" lang="en">{turn.english}</p>}
                          </div>
                          {cue && (
                            <button className="line-audio" aria-label={cueAction(cue, `line ${index + 1}, ${speaker}`)}
                              onClick={() => demoAudio.toggle(cue)}>
                              {active ? <Pause size={17} /> : <Volume2 size={17} />}
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ol>
                </div>
              ) : <p className="empty-transcript">{phase === 'idle' ? 'Your conversation will appear here when you start.' : 'Waiting for speech…'}</p>)}
            </section>
          </div>

        </div>
      </main>

      <dialog ref={about} className="about-dialog" aria-labelledby="about-title">
        <div className="section-heading"><h2 id="about-title">How it works</h2><button className="icon-button" aria-label="Close" onClick={() => about.current?.close()}><X size={20} /></button></div>
        <ol>
          <li><Globe2 size={20} /><span><strong>Pick a language and a scene.</strong> Read the goal before you start.</span></li>
          <li><Mic size={20} /><span><strong>Talk through the situation.</strong> In live practice, the AI partner listens and answers out loud. You can interrupt if you need to.</span></li>
          <li><ArrowDown size={20} /><span><strong>Review and repeat.</strong> Finish to see one phrase to try in your next conversation.</span></li>
        </ol>
        <p className="dialog-note">In the demo, listen to each line and replay it at your own pace. The demo works without microphone access.</p>
      </dialog>
    </>
  );
}
