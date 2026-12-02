import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': 'http://localhost:3001',
    },
    watch: {
      // Çalışma zamanı verisi (browser profili, CV'ler, derlenen PDF'ler) izlenmez:
      // Chromium kendi profil dosyalarını kilitler, Windows'ta EBUSY izleyici hataları üretir.
      ignored: ['**/data/**'],
    },
  },
  build: {
    outDir: 'dist/client',
  },
});
