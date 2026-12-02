import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { app } from './helpers.js';

// The built web app is served only when web/dist exists (run `npm run -w web build` first); skip otherwise.
const built = fs.existsSync(path.resolve(__dirname, '../../web/dist/index.html'));

describe.skipIf(!built)('public legal pages', () => {
  for (const [url, heading] of [['/terms', 'Terms of Service for Robokalam OS'], ['/privacy', 'Privacy notice for Robokalam OS'], ['/data-deletion', 'How to delete your data']]) {
    it(`${url} is plain HTML, readable without signing in`, async () => {
      const r = await request(app).get(url);
      expect(r.status).toBe(200);
      expect(r.headers['content-type']).toMatch(/text\/html/);
      expect(r.text).toContain(heading);
      expect(r.text).toContain('info@robokalam.com');
      expect(r.text).not.toContain('<script');
    });
  }
});
