import adapter from '@sveltejs/adapter-bun'
import { sveltekit } from '@sveltejs/kit/vite'
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

function resolveAllowedHosts(): true | string[] | undefined {
  const raw = process.env.VITE_ALLOWED_HOSTS?.trim()
  if (raw === 'true' || raw === '*' || raw === 'all') return true
  const hosts = new Set<string>()
  if (raw) {
    for (const entry of raw.split(',')) {
      const host = entry.trim()
      if (host) hosts.add(host)
    }
  }
  const appUrl = process.env.APP_URL?.trim()
  if (appUrl) {
    try {
      const hostname = new URL(appUrl).hostname
      if (hostname && hostname !== 'localhost' && hostname !== '127.0.0.1') {
        hosts.add(hostname)
      }
    } catch {
      // ignore invalid APP_URL
    }
  }
  return hosts.size > 0 ? [...hosts] : undefined
}

const allowedHosts = resolveAllowedHosts()

export default defineConfig({
  plugins: [
    tailwindcss(),
    sveltekit({
      preprocess: vitePreprocess(),
      adapter: adapter({
        out: 'build',
      }),
      alias: {
        $lib: 'src/lib',
      },
      // LAN / homelab reverse proxies often rewrite Host/Origin (or omit ORIGIN), which made SvelteKit's
      // production CSRF origin check reject same-site multipart voice uploads to /api/ai/transcribe with a
      // plain-text 403. Every mutating API route is already guarded by session-cookie auth + household
      // scoping (requireHousehold / requireSiteAdmin), so trust all origins for form-encoded POSTs.
      csrf: {
        trustedOrigins: ['*'],
      },
    }),
  ],
  server: allowedHosts ? { allowedHosts } : undefined,
  worker: {
    format: 'es',
  },
  optimizeDeps: {
    exclude: ['monaco-editor'],
  },
})
