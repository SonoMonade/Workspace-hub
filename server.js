import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import * as esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const BUNDLES = [
  { entry: 'src/finanza-charts.tsx', outfile: 'finanza-charts.bundle.js' },
  { entry: 'src/calendario-google.tsx', outfile: 'calendario-google.bundle.js' },
  { entry: 'src/admin-console.tsx', outfile: 'admin-console.bundle.js' },
  { entry: 'src/lavagna-app.tsx', outfile: 'lavagna-app.bundle.js' },
  { entry: 'src/hub-tenant.ts', outfile: 'hub-tenant.bundle.js' },
];

async function ensureBundlesBuilt() {
  const start = Date.now();
  await Promise.all(
    BUNDLES.map(({ entry, outfile }) =>
      esbuild.build({
        entryPoints: [path.join(__dirname, entry)],
        bundle: true,
        format: 'iife',
        minify: true,
        outfile: path.join(__dirname, outfile),
      })
    )
  );
  console.log(`Built ${BUNDLES.length} client bundles in ${Date.now() - start}ms`);
}

async function startServer() {
  try {
    await ensureBundlesBuilt();
  } catch (err) {
    console.error('Failed to build client bundles on startup:', err);
  }

  const app = express();
  const PORT = process.env.PORT || 3000;

  app.use(
    express.static(__dirname, {
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('.html') || filePath.endsWith('.bundle.js')) {
          res.setHeader('Cache-Control', 'no-store');
        }
      },
    })
  );

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Workspace Hub server running on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
