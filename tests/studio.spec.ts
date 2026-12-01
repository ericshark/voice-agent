import { expect, test } from '@playwright/test';
import { languages, locales, scenarioIds, scenarios } from '../src/catalog';

for (const locale of locales) {
  test(`both scripted scenes and feedback in ${languages[locale].name}`, async ({ page }) => {
    const pageErrors: Error[] = [];
    page.on('pageerror', (error) => pageErrors.push(error));
    await page.setViewportSize(locale === 'en' ? { width: 1440, height: 900 } : { width: 390, height: 844 });
    await page.goto('/');
    await page.getByRole('radio', { name: languages[locale].native }).check();
    for (const key of scenarioIds) {
      const scene = scenarios[key];
      const translation = scene.translations[locale];
      await page.getByRole('button', { name: new RegExp(scene.name) }).click();
      await expect(page.getByText(translation.goal)).toBeVisible();
      await page.getByRole('button', { name: 'Try the demo' }).click();
      const transcript = page.getByRole('region', { name: 'Conversation transcript' });
      await expect(transcript.getByText(translation.opening)).toBeVisible();
      await expect(page.locator('.voice-stage')).toHaveAttribute('data-status', 'speaking');
      await page.getByRole('button', { name: 'Use sample reply' }).click();
      await page.getByRole('button', { name: 'Use sample reply' }).click();
      await page.getByRole('button', { name: 'See feedback' }).click();
      await expect(page.getByRole('heading', { name: 'Sample feedback' })).toBeFocused();
      await expect(page.getByText(translation.alternative)).toBeVisible();
      await expect(transcript.getByText(translation.closing)).toBeVisible();
      await page.getByRole('button', { name: 'Hide captions' }).click();
      await expect(transcript).toHaveCount(0);
      await page.getByRole('button', { name: 'Show captions' }).click();
      await expect(transcript).toBeVisible();
      await page.getByRole('button', { name: 'Try again' }).click();
      await expect(transcript.getByRole('listitem')).toHaveCount(1);
      await page.getByRole('button', { name: 'Exit demo' }).click();
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
    expect(pageErrors).toEqual([]);
  });
}

test('permission denial has a recovery path', async ({ page }) => {
  await page.route('**/api/config', (route) => route.fulfill({ json: { liveAvailable: true } }));
  await page.route('**/api/session', (route) => route.fulfill({ json: { serverUrl: 'ws://127.0.0.1', participantToken: 'unused' } }));
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('denied', 'NotAllowedError'); };
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Start practice' }).click();
  await expect(page.getByRole('alert')).toContainText('Allow microphone access');
  await page.getByRole('button', { name: 'Try the demo' }).click();
  await expect(page.getByRole('status')).toHaveText('Scripted demo');
  await page.getByRole('button', { name: 'Use sample reply' }).click();
  await page.getByRole('button', { name: 'Use sample reply' }).click();
  await page.getByRole('button', { name: 'See feedback' }).click();
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('status')).toHaveText('Scripted demo');
});

test('a cancelled connection stops a late microphone stream', async ({ page }) => {
  await page.route('**/api/config', (route) => route.fulfill({ json: { liveAvailable: true } }));
  await page.route('**/api/session', (route) => route.fulfill({ json: { serverUrl: 'ws://127.0.0.1', participantToken: 'unused' } }));
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => new Promise<MediaStream>((resolve) => {
      document.body.dataset.capture = 'pending';
      document.addEventListener('grant-test-mic', () => {
        const context = new AudioContext();
        const stream = context.createMediaStreamDestination().stream;
        const track = stream.getAudioTracks()[0];
        const stop = track.stop.bind(track);
        track.stop = () => {
          stop();
          document.body.dataset.capture = track.readyState;
          void context.close();
        };
        resolve(stream);
      }, { once: true });
    });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Start practice' }).click();
  await expect(page.locator('body')).toHaveAttribute('data-capture', 'pending');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.evaluate(() => document.dispatchEvent(new Event('grant-test-mic')));
  await expect(page.locator('body')).toHaveAttribute('data-capture', 'ended');
  await expect(page.getByRole('status')).toHaveText('Ready to practice');
});

test('the help dialog is keyboard dismissible', async ({ page }) => {
  await page.goto('/');
  const help = page.getByRole('button', { name: 'How it works' });
  await help.click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).not.toBeVisible();
  await expect(help).toBeFocused();
});

test('the local session route accepts same-origin requests through Vite', async ({ page }) => {
  await page.goto('/');
  const status = await page.evaluate(async () => (await fetch('/api/session', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ locale: 'en', scenario: 'cafe' }),
  })).status);
  expect(status).toBe(503);
});

test('demo audio can pause, resume, slow down, and switch lines', async ({ page }) => {
  await page.addInitScript(() => {
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      this.addEventListener('ratechange', () => {
        document.body.dataset.demoRate = String(this.playbackRate);
      });
      return play.call(this);
    };
  });
  await page.goto('/');
  await page.getByRole('radio', { name: 'Français' }).check();
  await page.getByRole('button', { name: 'Show English help' }).click();
  await expect(page.getByText(scenarios.cafe.translations.en.goal)).toBeVisible();
  await page.getByRole('button', { name: 'Try the demo' }).click();

  const audio = page.getByRole('group', { name: 'Demo audio' });
  const transcript = page.getByRole('region', { name: 'Conversation transcript' });
  const stage = page.locator('.voice-stage');
  await expect(stage).toHaveAttribute('data-status', 'speaking');
  await expect(transcript.getByText(scenarios.cafe.translations.en.opening)).toBeVisible();
  await audio.getByRole('button', { name: 'Pause audio' }).click();
  await expect(stage).toHaveAttribute('data-status', 'demo');
  await audio.getByRole('button', { name: 'Slower audio' }).click();
  await audio.getByRole('button', { name: 'Resume audio' }).click();
  await expect(page.locator('body')).toHaveAttribute('data-demo-rate', '0.8');
  await expect(stage).toHaveAttribute('data-status', 'speaking');

  await page.getByRole('button', { name: 'Use sample reply' }).click();
  await transcript.getByRole('button', { name: 'Play line 2, Sample learner' }).click();
  await expect(transcript.getByRole('button', { name: 'Pause line 2, Sample learner' })).toBeVisible();
  await expect(transcript.getByRole('button', { name: 'Play line 3, Barista' })).toBeVisible();
  await page.getByRole('button', { name: 'Use sample reply' }).click();
  await page.getByRole('button', { name: 'See feedback' }).click();
  await page.getByRole('button', { name: 'Play suggested phrase' }).click();
  await expect(stage).toHaveAttribute('data-status', 'speaking');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(transcript.getByRole('listitem')).toHaveCount(1);
  await page.getByRole('button', { name: 'Exit demo' }).click();
  await expect(stage).toHaveAttribute('data-status', 'idle');
});

test('a missing audio clip keeps the scripted conversation usable', async ({ page }) => {
  await page.route('**/audio/demo/en/cafe/opening.mp3', (route) => route.fulfill({ status: 404 }));
  await page.goto('/');
  await page.getByRole('button', { name: 'Try the demo' }).click();
  await expect(page.getByText('Audio couldn’t play.', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Use sample reply' }).click();
  await expect(page.locator('.voice-stage')).toHaveAttribute('data-status', 'speaking');
  await expect(page.getByText('Audio couldn’t play.', { exact: false })).toHaveCount(0);
});
