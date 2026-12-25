import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { createApp } from './backend/src/app.js';
import { errorHandler } from './backend/src/middleware/errorHandler.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PREVIEW_PORT = Number(process.env.PREVIEW_PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

async function startPreviewServer() {
  const app = createApp({ attachNotFound: false });

  if (!isProduction) {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true',
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Frontend build not found. Run npm run build first.');
      }
    });
  }

  app.use(errorHandler);

  app.listen(PREVIEW_PORT, '0.0.0.0', () => {
    console.log(`RouteWise Bengaluru full-stack server running on http://localhost:${PREVIEW_PORT}`);
  });
}

startPreviewServer().catch((err) => {
  console.error('Failed to start RouteWise preview server:', err);
  process.exit(1);
});
