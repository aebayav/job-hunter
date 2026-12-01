import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import express from 'express';
import { serveClientIfBuilt } from '../../src/server/clientStatic.js';

describe('serveClientIfBuilt (npm start production serving)', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jh-client-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('serves the built SPA and its assets when index.html exists, without touching /api routes', async () => {
    fs.writeFileSync(path.join(tmpDir, 'index.html'), '<!doctype html><html><body>job-hunter-spa</body></html>');
    fs.writeFileSync(path.join(tmpDir, 'app.js'), 'console.log("ok");');

    const app = express();
    app.get('/api/status', (_req, res) => {
      res.json({ ok: true });
    });
    serveClientIfBuilt(app, tmpDir);
    // Routes registered after the SPA middleware must still work: the
    // fallback skips /api paths entirely.
    app.get('/api/late-route', (_req, res) => {
      res.json({ late: true });
    });

    const spa = await request(app).get('/');
    expect(spa.status).toBe(200);
    expect(spa.text).toContain('job-hunter-spa');

    const deepLink = await request(app).get('/onay-kuyrugu/42');
    expect(deepLink.status).toBe(200);
    expect(deepLink.text).toContain('job-hunter-spa');

    const asset = await request(app).get('/app.js');
    expect(asset.status).toBe(200);
    expect(asset.text).toContain('console.log');

    const apiBefore = await request(app).get('/api/status');
    expect(apiBefore.status).toBe(200);
    expect(apiBefore.body).toEqual({ ok: true });

    const apiAfter = await request(app).get('/api/late-route');
    expect(apiAfter.status).toBe(200);
    expect(apiAfter.body).toEqual({ late: true });
  });

  it('no-ops when no build exists so dev mode stays untouched', async () => {
    const app = express();
    serveClientIfBuilt(app, tmpDir); // empty dir → nothing mounted
    app.get('/api/status', (_req, res) => {
      res.json({ ok: true });
    });

    const res = await request(app).get('/');
    expect(res.status).toBe(404);
    const api = await request(app).get('/api/status');
    expect(api.status).toBe(200);
  });

  it('package.json defines npm start for production mode', () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts.start).toBeTruthy();
  });
});
