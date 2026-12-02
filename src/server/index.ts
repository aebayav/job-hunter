import fs from 'node:fs';
import path from 'node:path';
import { AppDatabase } from './db/database.js';
import { createApp } from './app.js';
import { serveClientIfBuilt } from './clientStatic.js';
import { seedTechnoparksIfEmpty } from './browser/adapters/teknokentDirectory.js';

const DEFAULT_PORT = 3001;
const rawPort = Number(process.env.PORT ?? DEFAULT_PORT);
const port = Number.isInteger(rawPort) && rawPort > 0 ? rawPort : DEFAULT_PORT;

const dataDir = path.resolve(process.cwd(), 'data');
const cvStorageDir = path.join(dataDir, 'cvs');
const tailoredCvsDir = path.join(dataDir, 'tailored-cvs');
const browserProfileDir = path.join(dataDir, 'browser-profile');

fs.mkdirSync(cvStorageDir, { recursive: true });
fs.mkdirSync(tailoredCvsDir, { recursive: true });
fs.mkdirSync(browserProfileDir, { recursive: true });

const db = new AppDatabase(path.join(dataDir, 'job-hunter.sqlite'));
seedTechnoparksIfEmpty(db);

const app = createApp({
  db,
  storageDir: cvStorageDir,
  tailoredCvsDir,
  profileDir: browserProfileDir,
});

serveClientIfBuilt(app, path.join(process.cwd(), 'dist', 'client'));

app.listen(port, () => {
  console.log(`Job Hunter API: http://localhost:${port} (veri: ${dataDir})`);
});
