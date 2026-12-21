import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const LOCALE_FILE = /[\\/]src[\\/]renderer[\\/]locales[\\/][^\\/]+\.json$/i;

export function shouldReloadForLocaleFile(file) {
  return LOCALE_FILE.test(String(file ?? ''));
}

function localeFullReloadPlugin() {
  return {
    name: 'voxsub-locale-full-reload',
    hotUpdate({ file, server }) {
      if (!shouldReloadForLocaleFile(file)) return undefined;
      server.ws.send({ type: 'full-reload' });
      return [];
    },
  };
}

export default defineConfig({
  plugins: [react(), localeFullReloadPlugin()],
  base: './',
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
