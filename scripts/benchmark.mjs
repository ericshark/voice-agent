import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { chromium } from '@playwright/test';

const studioUrl = (process.env.SAYWELL_URL ?? 'http://127.0.0.1:5173').replace(/\/$/, '');
const manifestFile = process.argv[2];
const locales = ['en', 'es', 'fr'];
const scenarios = ['cafe', 'station'];
if (!manifestFile) throw new Error('Usage: npm run benchmark -- path/to/manifest.json');
const manifestPath = resolve(manifestFile);
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
if (!Array.isArray(manifest.fixtures) || !['synthetic', 'human'].includes(manifest.source)) {
  throw new Error('The manifest needs a source (synthetic or human) and a fixtures array.');
}

const assets = new Map();
const fixtures = await Promise.all(manifest.fixtures.map(async ({ id, file, locale, scenario, kind, startMs, endMs }) => {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(id) || assets.has(id)
    || !locales.includes(locale) || !scenarios.includes(scenario) || !['normal', 'pause', 'barge'].includes(kind)
    || !Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs < 0 || endMs <= startMs) {
    throw new Error(`Invalid fixture ${id}.`);
  }
  const data = readFile(resolve(dirname(manifestPath), file));
  assets.set(id, data);
  await data;
  return { id, locale, scenario, kind, startMs, endMs, url: `/__benchmark_audio/${id}.wav` };
}));
for (const locale of locales) {
  const group = fixtures.filter((item) => item.locale === locale);
  if (group.filter((item) => item.kind === 'normal').length < 20
    || group.filter((item) => item.kind === 'pause').length < 10
    || group.filter((item) => item.kind === 'barge').length < 10
    || scenarios.some((scenario) => !group.some((item) => item.kind === 'normal' && item.scenario === scenario))) {
    throw new Error(`${locale} needs at least 20 normal, 10 pause and 10 barge trials, with both scenes represented.`);
  }
}

const config = await fetch(`${studioUrl}/api/config`).then((response) => response.json());
if (!config.liveAvailable) throw new Error('Configure LiveKit credentials and start the worker before running live audio trials.');

const browser = await chromium.launch({ headless: process.env.PW_HEADLESS !== 'false' });
const trials = [];
const sessions = [];
const output = resolve('benchmark-results', `voice-${new Date().toISOString().replaceAll(':', '-')}.json`);

function stats(all, key) {
  const values = all.map((row) => row[key]).filter(Number.isFinite).sort((a, b) => a - b);
  const percentile = (p) => values.length ? Math.round(values[Math.ceil(p * values.length) - 1]) : null;
  return { attempts: all.length, samples: values.length, p50Ms: percentile(0.5), p95Ms: percentile(0.95),
    timeouts: all.filter((row) => row.timeout).length, cutoffs: all.filter((row) => row.cutoff).length };
}

function report() {
  const summary = Object.fromEntries(locales.map((locale) => {
    const all = trials.filter((row) => row.locale === locale);
    const group = (kind) => all.filter((row) => row.kind === kind);
    const normal = stats(group('normal'), 'responseMs');
    const pause = stats(group('pause'), 'responseMs');
    const barge = stats(group('barge'), 'interruptionMs');
    const meetsTargets = normal.attempts >= 20 && normal.samples === normal.attempts && normal.p50Ms < 1000
      && pause.attempts >= 10 && pause.timeouts === 0 && pause.cutoffs / pause.attempts <= 0.1
      && barge.attempts >= 10 && barge.samples === barge.attempts && barge.p95Ms < 300;
    const stage = (key) => stats(all.flatMap((row) => row.stages ?? [])
      .filter((row) => Number.isFinite(row[key])).map((row) => ({ ms: row[key] * 1000 })), 'ms');
    return [locale, {
      normal, pause, barge, meetsTargets, coldReply: stats(group('cold'), 'responseMs'),
      startup: stats(sessions.filter((row) => row.locale === locale), 'greetingMs'),
      endpointing: stage('end_of_turn_delay'), llmFirstToken: stage('llm_node_ttft'), ttsFirstAudio: stage('tts_node_ttfb'),
    }];
  }));
  return { source: manifest.source, studioUrl, summary, sessions, trials };
}

try {
  const page = await browser.newPage();
  await page.route('**/__benchmark_audio/*.wav', async (route) => {
    const id = new URL(route.request().url()).pathname.split('/').at(-1).slice(0, -4);
    const body = await assets.get(id);
    await route.fulfill(body ? { body, contentType: 'audio/wav' } : { status: 404 });
  });
  await page.goto(`${studioUrl}/benchmark.html`);
  await page.getByRole('button', { name: 'Enable benchmark audio' }).click();
  await page.locator('#arm:disabled').waitFor();
  for (const locale of locales) {
    for (const scenario of scenarios) {
      const group = fixtures.filter((item) => item.locale === locale && item.scenario === scenario);
      const lead = group.find((item) => item.kind === 'normal');
      // Bound each batch to keep measurements away from the five-minute session limit.
      for (let offset = 0; offset < group.length; offset += 6) {
        const greetingMs = await page.evaluate((selection) => window.saywellBenchmark.open(selection), { locale, scenario });
        sessions.push({ locale, scenario, greetingMs });
        const cold = await page.evaluate((fixture) => window.saywellBenchmark.play(fixture), lead);
        trials.push({ locale, scenario, id: lead.id, kind: 'cold', ...cold });
        for (const fixture of group.slice(offset, offset + 6)) {
          const result = await page.evaluate(({ fixture, lead }) => window.saywellBenchmark.play(fixture, lead), { fixture, lead });
          trials.push({ locale, scenario, id: fixture.id, kind: fixture.kind, ...result });
          process.stdout.write(`${locale} ${fixture.id} ${result.timeout ? 'timeout' : result.cutoff ? 'cutoff' : Math.round(result.responseMs ?? result.interruptionMs) + ' ms'}\n`);
        }
        await page.evaluate(() => window.saywellBenchmark.close());
      }
    }
  }
} finally {
  await browser.close();
  await mkdir(dirname(output), { recursive: true });
  const result = report();
  await writeFile(output, JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result.summary, null, 2));
  console.log(`Saved ${output}`);
  if (!Object.values(result.summary).every((locale) => locale.meetsTargets)) process.exitCode = 1;
}
