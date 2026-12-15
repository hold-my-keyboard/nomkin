import adapter from '@sveltejs/adapter-bun'
import { sveltekit } from '@sveltejs/kit/vite'
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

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
  worker: {
    format: 'es',
  },
  optimizeDeps: {
    exclude: ['monaco-editor'],
  },
})
