import { connectLive, type LiveCall } from '../src/live';
import type { Selection } from '../src/catalog';
import monitorUrl from './measure-audio.js?url';

type Fixture = { id: string; kind: 'normal' | 'pause' | 'barge'; startMs: number; endMs: number; url: string };
type Edge = { speaking: boolean; timeMs: number };
const context = new AudioContext();
const clock = () => 1000 * context.currentTime;
const edges: Edge[] = [];
const metrics: Record<string, number | string>[] = [];
const setup = context.audioWorklet.addModule(monitorUrl);
let call: LiveCall | undefined;
let controller: AbortController | undefined;
let source: MediaStreamAudioSourceNode | undefined;
let input: MediaStreamAudioDestinationNode | undefined;
let monitor: AudioWorkletNode | undefined;
let disconnectReason = '';

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
async function findEdge(predicate: (edge: Edge) => boolean, timeout = 6500) {
  const stop = performance.now() + timeout;
  do {
    if (disconnectReason) throw new Error(`Live session ended (${disconnectReason}).`);
    const edge = edges.find(predicate);
    if (edge) return edge;
    await pause(15);
  } while (performance.now() < stop);
  return undefined;
}

async function close() {
  controller?.abort();
  await call?.close();
  call = undefined;
  input?.stream.getTracks().forEach((track) => track.stop());
  source?.disconnect();
  monitor?.disconnect();
  if (monitor) monitor.port.onmessage = null;
}

async function open(selection: Selection) {
  await close();
  await setup;
  edges.length = 0;
  metrics.length = 0;
  disconnectReason = '';
  controller = new AbortController();
  input = context.createMediaStreamDestination();
  monitor = new AudioWorkletNode(context, 'speech-monitor', { outputChannelCount: [1] });
  monitor.port.onmessage = (event: MessageEvent<Edge>) => edges.push(event.data);
  monitor.connect(context.destination);
  const start = clock();
  call = await connectLive({
    selection, signal: controller.signal,
    input: input.stream.getAudioTracks()[0],
    output: (stream) => {
      source?.disconnect();
      source = context.createMediaStreamSource(stream);
      source.connect(monitor!);
    },
    onMetrics: (event) => metrics.push(event),
    onStatus: () => undefined,
    onTurn: () => undefined,
    onPlaybackBlocked: () => undefined,
    onEnd: (reason) => { disconnectReason = reason; },
  });
  const greeting = await findEdge((edge) => edge.speaking && edge.timeMs >= start);
  if (!greeting || !await findEdge((edge) => !edge.speaking && edge.timeMs > greeting.timeMs)) {
    throw new Error('The partner greeting did not finish. Check the worker and inference access.');
  }
  return greeting.timeMs - start;
}

async function play(fixture: Fixture, lead?: Fixture) {
  if (!input || !call) throw new Error('Open a benchmark session first.');
  const entries = lead ? [fixture, lead] : [fixture];
  const buffers = await Promise.all(entries.map(async ({ url }) => {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Could not load fixture ${url}.`);
    return context.decodeAudioData(await response.arrayBuffer());
  }));
  function queue(buffer: AudioBuffer) {
    const clip = context.createBufferSource();
    clip.buffer = buffer;
    clip.connect(input!);
    const scheduled = context.currentTime + 0.055;
    clip.start(scheduled);
    clip.onended = () => clip.disconnect();
    return scheduled * 1000;
  }

  // Begin ordinary trials after any prior reply and its data events arrive.
  await pause(600);
  if (edges.at(-1)?.speaking) throw new Error('Previous voice output is still active.');
  const metricStart = metrics.length;
  if (fixture.kind === 'barge') {
    if (!lead) throw new Error('A barge-in trial needs a lead turn.');
    const leadStart = queue(buffers[1]);
    const reply = await findEdge((edge) => edge.speaking && edge.timeMs >= leadStart, lead.endMs + 6500);
    if (reply && reply.timeMs < leadStart + lead.endMs) {
      await findEdge((edge) => !edge.speaking && edge.timeMs > reply.timeMs);
      return { timeout: true, cutoff: true, stages: metrics.slice(metricStart) };
    }
    if (!reply) return { timeout: true, stages: metrics.slice(metricStart) };
    const interruptionStart = queue(buffers[0]) + fixture.startMs;
    const stop = await findEdge((edge) => !edge.speaking && edge.timeMs >= reply.timeMs);
    const earlyStop = stop && stop.timeMs < interruptionStart;
    // Wait for the reply to the interrupt so it cannot contaminate the next trial.
    const followup = stop && await findEdge((edge) => edge.speaking && edge.timeMs >= Math.max(
      stop.timeMs, interruptionStart - fixture.startMs + fixture.endMs,
    ), fixture.endMs + 6500);
    if (followup) await findEdge((edge) => !edge.speaking && edge.timeMs > followup.timeMs);
    return {
      timeout: !stop || earlyStop === true,
      interruptionMs: stop && !earlyStop ? stop.timeMs - interruptionStart : undefined,
      stages: metrics.slice(metricStart),
    };
  }

  const start = queue(buffers[0]);
  const end = start + fixture.endMs;
  const reply = await findEdge((edge) => edge.speaking && edge.timeMs >= start, fixture.endMs + 6500);
  if (reply) await findEdge((edge) => !edge.speaking && edge.timeMs > reply.timeMs);
  const cutoff = !!reply && reply.timeMs < end;
  if (cutoff) {
    // A split turn can produce a second reply after the clip finishes.
    const followup = await findEdge((edge) => edge.speaking && edge.timeMs >= end, 4000);
    if (followup) await findEdge((edge) => !edge.speaking && edge.timeMs > followup.timeMs);
  }
  return {
    timeout: !reply,
    cutoff,
    responseMs: reply && !cutoff ? reply.timeMs - end : undefined,
    earlyByMs: reply && cutoff ? end - reply.timeMs : undefined,
    stages: metrics.slice(metricStart),
  };
}

const arm = document.querySelector<HTMLButtonElement>('#arm')!;
arm.addEventListener('click', () => { void context.resume().then(() => { arm.disabled = true; }); });
Object.assign(window, { saywellBenchmark: { open, play, close } });
