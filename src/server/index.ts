import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { AppDatabase } from './db/database.js';
import { createApp } from './app.js';
import { seedTechnoparksIfEmpty } from './browser/adapters/teknokentDirectory.js';

const DEFAULT_PORT = 3001;
const rawPort = Number(process.env.PORT ?? DEFAULT_PORT);
const port = Number.isInteger(rawPort) && rawPort > 0 ? rawPort : DEFAULT_PORT;

const dataDir = path.resolve(process.cwd(), 'data');
const cvStorageDir = path.join(dataDir, 'cvs');
const browserProfileDir = path.join(dataDir, 'browser-profile');

// AppDatabase does not create parent directories for its file path.
fs.mkdirSync(cvStorageDir, { recursive: true });
fs.mkdirSync(browserProfileDir, { recursive: true });

const db = new AppDatabase(path.join(dataDir, 'job-hunter.sqlite'));
seedTechnoparksIfEmpty(db);

const app = createApp({ db, storageDir: cvStorageDir, profileDir: browserProfileDir });

// In production the built SPA is served from dist/client; API routes always
// take precedence because they are registered inside createApp first.
const clientDir = path.join(process.cwd(), 'dist', 'client');
if (process.env.NODE_ENV === 'production' && fs.existsSync(path.join(clientDir, 'index.html'))) {
  app.use(express.static(clientDir));
  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api/')) {
      next();
      return;
    }
    res.sendFile(path.join(clientDir, 'index.html'));
  });
}

app.listen(port, () => {
  console.log(`Job Hunter API: http://localhost:${port} (veri: ${dataDir})`);
});
