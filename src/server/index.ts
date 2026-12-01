import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { AppDatabase } from './db/database.js';
import { createApp } from './app.js';
import { serveClientIfBuilt } from './clientStatic.js';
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

// Serve the built SPA whenever dist/client exists (no NODE_ENV needed on
// Windows PowerShell); API routes registered inside createApp always take
// precedence, and dev mode is unaffected because Vite serves the client
// itself and dist/client only exists after a build.
serveClientIfBuilt(app, path.join(process.cwd(), 'dist', 'client'));

app.listen(port, () => {
  console.log(`Job Hunter API: http://localhost:${port} (veri: ${dataDir})`);
});
