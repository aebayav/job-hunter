import fs from 'node:fs';
import path from 'node:path';
import type { Express } from 'express';
import express from 'express';

/**
 * Serves the built SPA from `clientDir` whenever `index.html` exists there —
 * regardless of NODE_ENV, since Windows PowerShell users never set it. The
 * `/api/*` routes registered by `createApp` (or registered later) always
 * take precedence: the SPA fallback skips them and `express.static` only
 * serves files that actually exist. Dev mode is unaffected because Vite
 * serves the client itself and `dist/client` only exists after a build.
 */
export function serveClientIfBuilt(app: Express, clientDir: string): void {
  if (!fs.existsSync(path.join(clientDir, 'index.html'))) return;
  app.use(express.static(clientDir));
  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api/')) {
      next();
      return;
    }
    res.sendFile(path.join(clientDir, 'index.html'));
  });
}
