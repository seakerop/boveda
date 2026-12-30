import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { BadRequest, yahooProxy } from './api/_lib/yahoo.js';

// En local, el mismo código de api/_lib sirve /api/yahoo (en producción lo hace la
// función de Vercel api/yahoo.js). `vite preview` lleva además las cabeceras de
// vercel.json, para probar el build con la misma CSP que en producción.
function apiMiddleware() {
  const api = async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const data = await yahooProxy(Object.fromEntries(url.searchParams));
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(data));
    } catch (e) {
      res.statusCode = e instanceof BadRequest ? 400 : 502;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: String(e.message || e) }));
    }
  };
  return {
    name: 'boveda-api-middleware',
    configureServer: (server) => void server.middlewares.use('/api/yahoo', api),
    configurePreviewServer(server) {
      const all = JSON.parse(readFileSync(new URL('./vercel.json', import.meta.url), 'utf8')).headers[0].headers;
      server.middlewares.use((req, res, next) => {
        for (const h of all) res.setHeader(h.key, h.value.replace('; upgrade-insecure-requests', ''));
        // Un trozo que no existe es un 404, no la página.
        if (req.url.startsWith('/assets/') && !existsSync(resolve(server.config.build.outDir, req.url.slice(1).split('?')[0]))) {
          res.statusCode = 404;
          return res.end();
        }
        next();
      });
      server.middlewares.use('/api/yahoo', api);
    },
  };
}

// La fuente trae siete alfabetos y el service worker los descargaba todos. La app
// está en español: con latin y latin-ext (nombres de empresas europeas) sobra.
function latinOnly() {
  return {
    name: 'boveda-fuente-latina',
    enforce: 'pre',
    transform(code, id) {
      if (!/@fontsource-variable[\\/]inter[\\/]index\.css/.test(id)) return;
      const faces = code.match(/@font-face\s*{[^}]*}/g).filter((f) => /inter-latin(-ext)?-wght/.test(f));
      return faces.join('\n');
    },
  };
}

// Sella el service worker con un id de build (cada despliegue tiene su caché) y
// con la lista de archivos de esa versión, que el SW precarga al instalarse.
function stampServiceWorker() {
  let outDir = 'dist';
  return {
    name: 'boveda-sw-stamp',
    apply: 'build',
    configResolved(cfg) {
      outDir = resolve(cfg.root, cfg.build.outDir);
    },
    closeBundle() {
      const file = resolve(outDir, 'sw.js');
      if (!existsSync(file)) return;
      const id = Date.now().toString(36);
      const assetsDir = resolve(outDir, 'assets');
      const assets = existsSync(assetsDir) ? readdirSync(assetsDir).map((f) => `/assets/${f}`) : [];
      writeFileSync(
        file,
        readFileSync(file, 'utf8')
          .replaceAll('__BUILD_ID__', id)
          .replace('const ASSETS = __ASSETS__;', `const ASSETS = ${JSON.stringify(assets)};`)
      );
    },
  };
}

export default defineConfig({
  plugins: [react(), latinOnly(), apiMiddleware(), stampServiceWorker()],
  server: { port: 5175, strictPort: true },
  build: {
    chunkSizeWarningLimit: 700,
    rolldownOptions: {
      output: {
        // Las librerías cambian poco: en su propio archivo, una versión nueva de la
        // app no obliga a volver a bajarlas.
        codeSplitting: {
          groups: [
            { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
            { name: 'graficas', test: /node_modules[\\/](lightweight-charts|fancy-canvas)[\\/]/ },
          ],
        },
      },
    },
  },
});
