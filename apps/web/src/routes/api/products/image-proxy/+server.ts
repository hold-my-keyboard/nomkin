import type { RequestHandler } from './$types'
import { safePublicFetch } from '@meal-plan/crawler'
import { requireUser } from '$lib/server/auth'
import { ApiError, handleApiError } from '$lib/server/http'

/**
 * Safe product image proxy: GET /api/products/image-proxy?url=https://...
 *
 * Retailer / OpenFoodFacts / manufacturer CDNs frequently block hotlinking or omit CORS headers.
 * This proxy fetches the image server-side via `@meal-plan/crawler`'s `safePublicFetch()`
 * (`redirect: 'manual'`, DNS-validated per hop rejecting single-label Docker hosts & private IPs),
 * enforces `image/*` (no SVG) and an 8 MB cap, and serves it with a 24h public cache.
 */

const MAX_IMAGE_BYTES = 8 * 1024 * 1024
const MAX_REDIRECTS = 4
const FETCH_TIMEOUT_MS = 12_000
const PROXY_UA = 'Mozilla/5.0 (compatible; MealPlanOS/0.1; +https://home.lab) product-image-proxy'

export const GET: RequestHandler = async ({ locals, url }) => {
  try {
    requireUser(locals ?? ({} as App.Locals))
    const target = url.searchParams.get('url')?.trim()
    if (!target) throw new ApiError(400, 'Missing ?url= parameter')
    if (target.length > 4096) throw new ApiError(400, 'Image URL is too long')

    const res = await safePublicFetch(target, {
      method: 'GET',
      headers: {
        'User-Agent': PROXY_UA,
        Accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8',
      },
      timeoutMs: FETCH_TIMEOUT_MS,
      maxRedirects: MAX_REDIRECTS,
      maxBytes: MAX_IMAGE_BYTES,
      responseMode: 'bytes',
    })

    if (!res.ok) {
      if (res.blocked && res.status === 400) {
        throw new ApiError(400, `Blocked image URL: ${res.reason}`, { code: 'SSRF_BLOCKED' })
      }
      if (res.status === 404) {
        throw new ApiError(404, `Image host responded with HTTP 404`)
      }
      if (res.reason.toLowerCase().includes('timeout') || res.reason.toLowerCase().includes('aborted')) {
        throw new ApiError(504, 'Timed out fetching image')
      }
      throw new ApiError(502, `Image host failed: ${res.reason}`)
    }

    const contentType = res.contentType.split(';')[0]!.trim().toLowerCase()
    if (!contentType.startsWith('image/') || contentType.includes('svg')) {
      throw new ApiError(415, `Upstream content is not a raster image (${contentType || 'unknown'})`)
    }

    const declaredLength = Number(res.headers.get('content-length') ?? '0')
    if (declaredLength > MAX_IMAGE_BYTES || res.truncated) {
      throw new ApiError(413, 'Image exceeds 8 MB limit')
    }

    const bodyBytes = new Uint8Array(res.bytes)
    return new Response(bodyBytes, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Content-Length': String(bodyBytes.byteLength),
        'Cache-Control': 'public, max-age=86400, stale-while-revalidate=604800',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'Cross-Origin-Resource-Policy': 'same-origin',
      },
    })
  } catch (err) {
    if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      return handleApiError(new ApiError(504, 'Timed out fetching image'), 'GET /api/products/image-proxy')
    }
    return handleApiError(err, 'GET /api/products/image-proxy')
  }
}
