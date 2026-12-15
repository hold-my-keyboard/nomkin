import type { RequestHandler } from './$types'
import { safePublicFetch } from '@meal-plan/crawler'
import { cookbookRecipes, cookbooks, cookbookShares, recipes } from '@meal-plan/db'
import { and, eq, isNull } from 'drizzle-orm'
import { getDb } from '$lib/server/db'
import { apiError, handleApiError, isUuid } from '$lib/server/http'

const MAX_IMAGE_BYTES = 8 * 1024 * 1024

const SECURITY_HEADERS: Record<string, string> = {
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; sandbox",
  'Cross-Origin-Resource-Policy': 'same-origin',
}

function notFound(): Response {
  return apiError('Image not found', 404, { code: 'NOT_FOUND' }, {
    ...SECURITY_HEADERS,
    'Cache-Control': 'no-store',
  })
}

/**
 * Scoped, non-arbitrary public image proxy for shared cookbooks & recipes.
 * NEVER accepts an arbitrary `?url=` query param — only fetches DB-stored
 * `recipes.imageUrl` (or `cookbooks.coverImageUrl`) for an active share token via `safePublicFetch()`.
 */
export const GET: RequestHandler = async ({ params, url }) => {
  try {
    const token = params.token?.trim()
    if (!token || token.length < 8 || token.length > 160) {
      return notFound()
    }

    const db = getDb()
    const [share] = await db
      .select()
      .from(cookbookShares)
      .where(and(eq(cookbookShares.shareKind, 'link'), eq(cookbookShares.shareToken, token)))
      .limit(1)

    const now = new Date()
    if (!share || share.revokedAt !== null || (share.expiresAt && share.expiresAt <= now)) {
      return notFound()
    }

    const target = url.searchParams.get('target')?.trim()
    const recipeIdParam = url.searchParams.get('recipeId')?.trim()

    let dbImageUrl: string | null = null

    if (target === 'cover' && share.cookbookId) {
      const [cb] = await db
        .select({ coverImageUrl: cookbooks.coverImageUrl })
        .from(cookbooks)
        .where(and(eq(cookbooks.id, share.cookbookId), isNull(cookbooks.archivedAt)))
        .limit(1)
      dbImageUrl = cb?.coverImageUrl ?? null
    } else {
      const targetRecipeId = recipeIdParam || share.recipeId
      if (!targetRecipeId || !isUuid(targetRecipeId)) {
        return notFound()
      }

      if (share.recipeId && share.recipeId !== targetRecipeId) {
        return notFound()
      }
      if (share.cookbookId) {
        const [membership] = await db
          .select({ recipeId: cookbookRecipes.recipeId })
          .from(cookbookRecipes)
          .where(
            and(
              eq(cookbookRecipes.cookbookId, share.cookbookId),
              eq(cookbookRecipes.recipeId, targetRecipeId),
            ),
          )
          .limit(1)
        if (!membership) return notFound()
      }

      const [rec] = await db
        .select({ imageUrl: recipes.imageUrl })
        .from(recipes)
        .where(and(eq(recipes.id, targetRecipeId), isNull(recipes.archivedAt)))
        .limit(1)
      dbImageUrl = rec?.imageUrl ?? null
    }

    if (!dbImageUrl) {
      return notFound()
    }

    const fetched = await safePublicFetch(dbImageUrl, {
      method: 'GET',
      responseMode: 'bytes',
      maxBytes: MAX_IMAGE_BYTES,
      maxRedirects: 4,
      timeoutMs: 12_000,
      headers: {
        Accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8',
      },
    })

    if (!fetched.ok) {
      return apiError(
        fetched.blocked ? 'Image URL blocked by security policy' : 'Unable to load shared image',
        fetched.blocked ? 403 : 502,
        { code: fetched.blocked ? 'BLOCKED_URL' : 'UPSTREAM_ERROR' },
        { ...SECURITY_HEADERS, 'Cache-Control': 'no-store' },
      )
    }

    if (fetched.truncated) {
      return apiError(
        'Image exceeds 8 MB limit',
        413,
        { code: 'IMAGE_TOO_LARGE' },
        { ...SECURITY_HEADERS, 'Cache-Control': 'no-store' },
      )
    }

    const contentType = fetched.contentType.split(';')[0]!.trim().toLowerCase()
    if (!contentType.startsWith('image/') || contentType.includes('svg')) {
      return apiError(
        'Upstream asset is not a supported raster image',
        415,
        { code: 'UNSUPPORTED_MEDIA_TYPE' },
        { ...SECURITY_HEADERS, 'Cache-Control': 'no-store' },
      )
    }

    return new Response(new Uint8Array(fetched.bytes), {
      status: 200,
      headers: {
        ...SECURITY_HEADERS,
        'Content-Type': contentType,
        'Content-Length': String(fetched.bytes.byteLength),
        'Cache-Control': 'private, max-age=3600',
      },
    })
  } catch (err) {
    return handleApiError(err, 'GET /api/share/cookbooks/[token]/image', {
      ...SECURITY_HEADERS,
      'Cache-Control': 'no-store',
    })
  }
}
