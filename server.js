import express from 'express';
import fs from 'fs';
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

// In-memory fallback map if container filesystem is read-only
const inMemoryBundles = new Map();

function needsRebuild(entryPath, outPath) {
  try {
    if (!fs.existsSync(outPath)) return true;
    const outStat = fs.statSync(outPath);
    if (outStat.size < 100) return true;
    const entryStat = fs.statSync(entryPath);
    if (entryStat.mtimeMs > outStat.mtimeMs) return true;
    const sharedPath = path.join(__dirname, 'src', 'firebase-client.ts');
    if (fs.existsSync(sharedPath) && fs.statSync(sharedPath).mtimeMs > outStat.mtimeMs) {
      return true;
    }
    return false;
  } catch {
    return true;
  }
}

async function ensureBundlesReady() {
  const start = Date.now();
  let builtCount = 0;

  await Promise.all(
    BUNDLES.map(async ({ entry, outfile }) => {
      const entryPath = path.join(__dirname, entry);
      const outPath = path.join(__dirname, outfile);
      if (!needsRebuild(entryPath, outPath)) return;

      const result = await esbuild.build({
        entryPoints: [entryPath],
        bundle: true,
        format: 'iife',
        target: 'es2020',
        minify: true,
        write: false,
      });
      const code = result.outputFiles?.[0]?.text || '';
      inMemoryBundles.set(`/${outfile}`, code);
      try {
        fs.writeFileSync(outPath, code, 'utf8');
      } catch {
        // Read-only container: served cleanly from inMemoryBundles
      }
      builtCount += 1;
    })
  );

  if (builtCount > 0) {
    console.log(`Built ${builtCount} client bundle(s) in ${Date.now() - start}ms`);
  }
}

async function startServer() {
  try {
    await ensureBundlesReady();
  } catch (err) {
    console.error('Client bundle startup build warning:', err);
  }

  const app = express();
  const PORT = process.env.PORT || 3000;

  // Allow Google Sign-In popups to communicate cleanly across origins on the web
  app.use((req, res, next) => {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    next();
  });

  // Serve in-memory bundles if built without write access
  app.use((req, res, next) => {
    const mem = inMemoryBundles.get(req.path);
    if (typeof mem === 'string' && mem.length > 0) {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.send(mem);
      return;
    }
    next();
  });

  app.use(
    express.static(__dirname, {
      setHeaders: (res, filePath) => {
        if (
          filePath.endsWith('.html') ||
          filePath.endsWith('.bundle.js') ||
          filePath.endsWith('.mjs') ||
          filePath.endsWith('sw.js')
        ) {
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
