import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const ISOLATION_HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
} as const;

function visionWorkerCspPlugin(): Plugin {
  const applyWorkerCsp = (
    req: { url?: string },
    res: { setHeader: (name: string, value: string) => void },
    next: () => void,
  ) => {
    if (req.url && req.url.includes('vision.worker')) {
      res.setHeader('Content-Security-Policy', "connect-src 'self'");
    }
    next();
  };

  return {
    name: 'vision-worker-csp',
    configureServer(server) {
      server.middlewares.use(applyWorkerCsp);
    },
    configurePreviewServer(server) {
      server.middlewares.use(applyWorkerCsp);
    },
  };
}

export default defineConfig({
  plugins: [react(), visionWorkerCspPlugin()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    headers: {
      ...ISOLATION_HEADERS,
    },
  },
  preview: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    headers: {
      ...ISOLATION_HEADERS,
    },
  },
  worker: {
    format: 'es',
  },
  build: {
    target: 'esnext',
    sourcemap: false,
  },
});
