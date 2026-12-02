import fs from 'node:fs';
import path from 'node:path';
import { AppDatabase } from './db/database.js';
import { createApp } from './app.js';
import { serveClientIfBuilt } from './clientStatic.js';
import { seedTechnoparksIfEmpty } from './browser/adapters/teknokentDirectory.js';
import { TailoredPdfCompiler } from './cv/tailoredPdfCompiler.js';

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
db.failInterruptedScanRuns('Sunucu yeniden başlatıldığı için tarama yarıda kaldı.');
db.failInterruptedTailoring('Sunucu yeniden başlatıldığı için terzi işi CV yarıda kaldı; "Terzi İşi CV Yenile" ile yeniden üretebilirsiniz.');

// Owned here (not inside createApp) so the process shutdown hooks below can
// close the lazy headless Chromium that compiled the tailored CVs.
const tailoredPdfCompiler = new TailoredPdfCompiler({ outputDir: tailoredCvsDir });

const app = createApp({
  db,
  storageDir: cvStorageDir,
  tailoredCvsDir,
  profileDir: browserProfileDir,
  tailoredPdfCompiler,
});

serveClientIfBuilt(app, path.join(process.cwd(), 'dist', 'client'));

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void tailoredPdfCompiler.close().finally(() => process.exit(0));
  });
}

app.listen(port, () => {
  console.log(`Job Hunter API: http://localhost:${port} (veri: ${dataDir})`);
});
