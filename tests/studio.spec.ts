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
