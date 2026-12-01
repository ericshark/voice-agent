import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  use: { baseURL: 'http://127.0.0.1:5173', headless: process.env.PW_HEADLESS !== 'false' },
  webServer: [
    {
      command: 'uv run uvicorn voice_studio.api:app --host 127.0.0.1 --port 8000',
      url: 'http://127.0.0.1:8000/api/config',
      env: { LIVEKIT_URL: ' ', LIVEKIT_API_KEY: ' ', LIVEKIT_API_SECRET: ' ' },
    },
    { command: 'npm run dev', url: 'http://127.0.0.1:5173' },
  ],
});
