import { readFileSync, existsSync } from 'node:fs'
import { parseEnv } from 'node:util'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { allowedClient, hostnames, workspacePath } from './dev-access.ts'

export default defineConfig(({ command }) => {
  const local =
    command === 'serve' && existsSync('agent.env.local')
      ? parseEnv(readFileSync('agent.env.local', 'utf8'))
      : {}
  const key = local.DWO_API_KEY
  const allowedHosts = key ? hostnames() : []
  return {
    plugins: [react()],
    build: {
      rolldownOptions: {
        output: {
          // React and the router and query libraries, which every page needs, get their own
          // chunks: each stays under the size warning and stays cached across deploys that only
          // change the app. Libraries only lazy pages use (pdf.js, KaTeX, charts) stay with them.
          codeSplitting: {
            groups: [
              { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
              { name: 'tanstack', test: /node_modules[\\/]@tanstack[\\/](react-)?(router|query)/ },
            ],
          },
        },
      },
    },
    // The PDF viewer loads lazily; bundling it up front avoids a dev reload on the first PDF.
    optimizeDeps: { include: ['pdfjs-dist', 'pdfjs-dist/web/pdf_viewer.mjs'] },
    define: { 'import.meta.env.LOCAL_API': JSON.stringify(Boolean(key)) },
    server: {
      host: '127.0.0.1',
      cors: false,
      allowedHosts,
      fs: {
        deny: [
          '**/*env.local',
          '**/*.env',
          '**/*.env.*',
          '**/.env*',
          '**/*.{crt,pem}',
          '**/.git/**',
          '**/.dwo/**',
          '**/.vercel/**',
        ],
      },
      proxy: key
        ? {
            '/api/v1/': {
              // DWO_URL in the environment points the proxy at another API, such as `pnpm api`.
              target: process.env.DWO_URL || local.DWO_URL,
              changeOrigin: true,
              bypass(req) {
                if (!allowedClient(req, allowedHosts) || !workspacePath(req.url ?? '', req.method))
                  return false
              },
              configure(proxy) {
                proxy.on('proxyReq', (request) => request.setHeader('X-API-Key', key))
              },
            },
          }
        : undefined,
    },
  }
})
