import {
  ConnectionState, LocalAudioTrack, Room, RoomEvent, Track,
  type Participant, type RemoteAudioTrack,
} from 'livekit-client';
import type { Review, Selection, Turn } from './catalog';

export type LiveStatus = 'connecting' | 'listening' | 'thinking' | 'speaking' | 'reconnecting';
type EndReason = 'provider' | 'limit' | 'disconnected' | 'microphone';

type LiveOptions = {
  selection: Selection;
  signal: AbortSignal;
  onStatus: (status: LiveStatus) => void;
  onTurn: (turn: Turn) => void;
  onPlaybackBlocked: (blocked: boolean) => void;
  onEnd: (reason: EndReason) => void;
  onLevel?: (level: number) => void;
  onMetrics?: (metrics: Record<string, number | string>) => void;
  input?: MediaStreamTrack;
  output?: (stream: MediaStream) => void;
};

export type LiveCall = {
  finish: () => Promise<Review>;
  close: () => Promise<void>;
  setMuted: (muted: boolean) => Promise<void>;
  enableAudio: () => Promise<void>;
};

const unavailable: Review = { status: 'unavailable' };

export async function connectLive(options: LiveOptions): Promise<LiveCall> {
  const { signal } = options;
  const audio = new Audio();
  audio.autoplay = true;
  const room = new Room({ disconnectOnPageLeave: true });
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
  let mic: LocalAudioTrack | undefined;
  let remoteAudio: RemoteAudioTrack | undefined;
  let agent: Participant | undefined;
  let closed = false;
  let disconnected: Promise<void> | undefined;
  let finishing = false;
  let ready = false;
  let resolveAgent: (() => void) | undefined;
  let animationFrame: number | undefined;

  const stopMic = () => mic?.stop();
  async function close() {
    if (disconnected) return disconnected;
    closed = true;
    signal.removeEventListener('abort', abort);
    if (animationFrame !== undefined) cancelAnimationFrame(animationFrame);
    stopMic();
    remoteAudio?.detach(audio);
    audio.pause();
    audio.srcObject = null;
    room.unregisterTextStreamHandler('lk.transcription');
    room.removeAllListeners();
    disconnected = room.disconnect();
    return disconnected;
  }
  const abort = () => { void close().catch(() => undefined); };
  signal.addEventListener('abort', abort, { once: true });

  function syncAgent(participant: Participant) {
    if (!participant.isAgent || closed) return;
    agent = participant;
    const state = participant.attributes['lk.agent.state'];
    if (state !== 'listening' && state !== 'thinking' && state !== 'speaking') return;
    resolveAgent?.();
    if (ready && !finishing && room.state === ConnectionState.Connected) options.onStatus(state);
  }

  const level = () => {
    if (closed) return;
    options.onLevel?.(Math.max(room.localParticipant.audioLevel, agent?.audioLevel ?? 0));
    animationFrame = requestAnimationFrame(level);
  };

  room.on(RoomEvent.ParticipantConnected, syncAgent)
    .on(RoomEvent.ParticipantAttributesChanged, (_changes, participant) => syncAgent(participant))
    .on(RoomEvent.Reconnecting, () => { if (!finishing) options.onStatus('reconnecting'); })
    .on(RoomEvent.Reconnected, () => {
      if (agent) syncAgent(agent);
    })
    .on(RoomEvent.Disconnected, () => {
      if (!closed && !finishing) options.onEnd('disconnected');
    })
    .on(RoomEvent.ParticipantDisconnected, (participant) => {
      if (participant.identity === agent?.identity && !closed && !finishing) options.onEnd('disconnected');
    })
    .on(RoomEvent.AudioPlaybackStatusChanged, (playing) => options.onPlaybackBlocked(!playing))
    .on(RoomEvent.TrackSubscribed, (track, _publication, participant) => {
      if (track.kind !== Track.Kind.Audio || !participant.isAgent) return;
      remoteAudio = track as RemoteAudioTrack;
      if (options.output) {
        // Chromium needs a playing media element alongside Web Audio for a remote WebRTC track.
        audio.muted = true;
      }
      remoteAudio.attach(audio);
      if (options.output && audio.srcObject instanceof MediaStream) options.output(audio.srcObject);
    })
    .on(RoomEvent.TrackUnsubscribed, (track) => {
      if (track === remoteAudio) {
        remoteAudio?.detach(audio);
        remoteAudio = undefined;
      }
    })
    .on(RoomEvent.DataReceived, (data, participant, _kind, topic) => {
      if (!participant?.isAgent || closed) return;
      if (topic !== 'saywell.status' && topic !== 'saywell.metrics') return;
      try {
        const payload = JSON.parse(new TextDecoder().decode(data));
        if (topic === 'saywell.metrics') options.onMetrics?.(payload);
        else if (payload.reason === 'limit' || (payload.reason === 'provider' && !finishing)) {
          options.onEnd(payload.reason);
        }
      } catch {
        // Ignore malformed messages.
      }
    });
  room.registerTextStreamHandler('lk.transcription', async (reader, sender) => {
    const attributes = reader.info.attributes;
    const id = attributes?.['lk.segment_id'];
    const role = sender.identity === room.localParticipant.identity ? 'learner' : 'partner';
    if (!id || (role === 'partner' && sender.identity !== agent?.identity)) return;
    const final = attributes?.['lk.transcription_final'] === 'true';
    let text = '';
    try {
      for await (const chunk of reader) {
        text += chunk;
        if (!closed && text.trim()) options.onTurn({ id: `${role}:${id}`, role, text, final: false });
      }
      if (!closed && text.trim()) options.onTurn({ id: `${role}:${id}`, role, text, final });
    } catch {
      // A dropped stream can be replaced by the next update for the same segment.
    }
  });

  deadline.addEventListener('abort', abort, { once: true });
  try {
    const response = await fetch('/api/session', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(options.selection), signal: deadline,
    });
    if (!response.ok) {
      if (response.status === 503) throw new Error('Live voice needs a configured LiveKit project. Try the demo now.');
      throw new Error('The session could not start. Try again.');
    }
    const { serverUrl, participantToken } = await response.json();
    deadline.throwIfAborted();
    const capture = options.input ?? (await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    })).getAudioTracks()[0];
    if (!capture) throw new Error('No microphone was found. Connect one and try again.');
    if (deadline.aborted) capture.stop();
    deadline.throwIfAborted();
    mic = new LocalAudioTrack(capture, undefined, true);
    capture.addEventListener('ended', () => {
      if (!closed && !finishing) options.onEnd('microphone');
    });
    await room.connect(serverUrl, participantToken, { maxRetries: 1, websocketTimeout: 12_000 });
    deadline.throwIfAborted();
    await room.localParticipant.publishTrack(mic, { source: Track.Source.Microphone });
    deadline.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const timedOut = () => reject(deadline.reason);
      deadline.addEventListener('abort', timedOut, { once: true });
      resolveAgent = () => {
        deadline.removeEventListener('abort', timedOut);
        resolveAgent = undefined;
        resolve();
      };
      room.remoteParticipants.forEach(syncAgent);
    });
    deadline.throwIfAborted();
    ready = true;
    room.remoteParticipants.forEach(syncAgent);
    if (options.onLevel) level();
  } catch (error) {
    await close();
    if (deadline.aborted && !signal.aborted) throw new Error('The connection timed out. Start a new session.');
    throw error;
  } finally {
    deadline.removeEventListener('abort', abort);
  }

  return {
    async finish() {
      finishing = true;
      stopMic();
      try {
        if (!agent || closed) return unavailable;
        const payload = await room.localParticipant.performRpc({
          destinationIdentity: agent.identity, method: 'saywell.finish', payload: '', responseTimeout: 12_000,
        });
        return JSON.parse(payload) as Review;
      } catch {
        return unavailable;
      } finally {
        await close();
      }
    },
    close,
    async setMuted(muted) {
      if (muted) await mic?.mute();
      else await mic?.unmute();
    },
    async enableAudio() {
      await room.startAudio();
      options.onPlaybackBlocked(false);
    },
  };
}
