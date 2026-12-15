import type { RequestHandler } from './$types'
import { cookbookShares } from '@meal-plan/db'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { assertAdultOrAdmin } from '$lib/server/auth-guards'
import { forkSharedCookbookOrRecipe } from '$lib/server/cookbooks'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, parseOptionalJsonBody } from '$lib/server/http'

const ForkShareSchema = z.object({
  targetCookbookId: z.string().uuid().nullable().optional(),
  recipeId: z.string().uuid().nullable().optional(),
})

export const POST: RequestHandler = async ({ locals, params, request }) => {
  try {
    // Requires authenticated adult/owner (401 unauth, 403 managed child)
    const { user, householdId } = await assertAdultOrAdmin(locals)
    const token = params.token?.trim()
    if (!token || token.length < 8 || token.length > 160) {
      throw new ApiError(404, 'Share link not found', { code: 'NOT_FOUND' })
    }

    const body = await parseOptionalJsonBody(request, ForkShareSchema)
    const db = getDb()

    const [share] = await db
      .select()
      .from(cookbookShares)
      .where(and(eq(cookbookShares.shareKind, 'link'), eq(cookbookShares.shareToken, token)))
      .limit(1)

    const now = new Date()
    if (!share || share.revokedAt !== null || (share.expiresAt && share.expiresAt <= now)) {
      throw new ApiError(404, 'Share link not found', { code: 'NOT_FOUND' })
    }
    if (!share.allowFork) {
      throw new ApiError(403, 'Forking is disabled for this share link', { code: 'FORK_DISABLED' })
    }

    const result = await forkSharedCookbookOrRecipe(
      db,
      share,
      householdId,
      user.id,
      body.targetCookbookId ?? null,
      body.recipeId ?? null,
    )

    return apiOk({ ...result }, 201)
  } catch (err) {
    return handleApiError(err, 'POST /api/share/cookbooks/[token]/fork')
  }
}
