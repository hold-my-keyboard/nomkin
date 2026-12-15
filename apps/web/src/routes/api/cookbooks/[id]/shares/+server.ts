import { randomBytes } from 'node:crypto'
import type { RequestHandler } from './$types'
import { cookbookRecipes, cookbookShares, households } from '@meal-plan/db'
import { and, desc, eq } from 'drizzle-orm'
import { z } from 'zod'
import { assertAdultOrAdmin, assertRecipeReadable } from '$lib/server/auth-guards'
import { assertCookbookMutable } from '$lib/server/cookbooks'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'

const CreateShareSchema = z.object({
  shareKind: z.enum(['link', 'household']).default('link'),
  targetHouseholdId: z.string().uuid().nullable().optional(),
  /** Optional: share a single recipe from this cookbook instead of the full cookbook. */
  recipeId: z.string().uuid().nullable().optional(),
  permission: z.enum(['read', 'fork', 'collaborate']).default('read'),
  allowFork: z.boolean().default(true),
  label: z.string().trim().max(120).nullable().optional(),
  expiresInDays: z.number().int().min(1).max(365).nullable().optional(),
  expiresAt: z.string().datetime().nullable().optional(),
})

export const GET: RequestHandler = async ({ locals, params }) => {
  try {
    const db = getDb()
    const { cookbook, householdId } = await assertCookbookMutable(db, params.id, locals, {
      wikiOnly: false,
    })

    const shares = await db
      .select()
      .from(cookbookShares)
      .where(
        and(
          eq(cookbookShares.cookbookId, cookbook.id),
          eq(cookbookShares.sourceHouseholdId, householdId),
        ),
      )
      .orderBy(desc(cookbookShares.createdAt))

    return apiOk({ shares })
  } catch (err) {
    return handleApiError(err, 'GET /api/cookbooks/[id]/shares')
  }
}

export const POST: RequestHandler = async ({ locals, params, request, url }) => {
  try {
    const body = await parseJsonBody(request, CreateShareSchema)
    const db = getDb()

    // Verify caller is adult/owner (401 unauth, 403 managed child) and owns/can manage the cookbook
    const auth = await assertAdultOrAdmin(locals)
    const { cookbook } = await assertCookbookMutable(db, params.id, locals, { wikiOnly: false })

    // If sharing a single recipe from this cookbook, verify recipe belongs to this cookbook & is readable
    let targetCookbookId: string | null = cookbook.id
    let targetRecipeId: string | null = null
    if (body.recipeId) {
      await assertRecipeReadable(db, body.recipeId, auth.householdId)
      const [link] = await db
        .select({ recipeId: cookbookRecipes.recipeId })
        .from(cookbookRecipes)
        .where(
          and(
            eq(cookbookRecipes.cookbookId, cookbook.id),
            eq(cookbookRecipes.recipeId, body.recipeId),
          ),
        )
        .limit(1)
      if (!link) {
        throw new ApiError(404, 'Recipe is not part of this cookbook', { code: 'NOT_FOUND' })
      }
      targetCookbookId = null
      targetRecipeId = body.recipeId
    }

    let targetHouseholdId: string | null = null
    let shareToken: string | null = null

    if (body.shareKind === 'household') {
      if (!body.targetHouseholdId || !isUuid(body.targetHouseholdId)) {
        throw new ApiError(400, 'targetHouseholdId is required for household shares')
      }
      if (body.targetHouseholdId === auth.householdId) {
        throw new ApiError(400, 'Cannot share a cookbook with your own household')
      }
      const [hh] = await db
        .select({ id: households.id })
        .from(households)
        .where(eq(households.id, body.targetHouseholdId))
        .limit(1)
      if (!hh) throw new ApiError(404, 'Target household not found')
      targetHouseholdId = hh.id
    } else {
      shareToken = randomBytes(24).toString('base64url')
    }

    let expiresAt: Date | null = null
    if (body.expiresAt) {
      expiresAt = new Date(body.expiresAt)
      if (Number.isNaN(expiresAt.getTime()) || expiresAt <= new Date()) {
        throw new ApiError(400, 'expiresAt must be a valid future ISO timestamp')
      }
    } else if (body.expiresInDays) {
      expiresAt = new Date(Date.now() + body.expiresInDays * 24 * 60 * 60 * 1000)
    }

    const [created] = await db
      .insert(cookbookShares)
      .values({
        sourceHouseholdId: auth.householdId,
        cookbookId: targetCookbookId,
        recipeId: targetRecipeId,
        shareKind: body.shareKind,
        targetHouseholdId,
        shareToken,
        permission: body.permission,
        allowFork: body.allowFork,
        label: body.label ?? null,
        createdByUserId: auth.user.id,
        expiresAt,
      })
      .returning()

    const shareUrl =
      created?.shareToken ? `${url.origin}/share/cookbook/${created.shareToken}` : null

    return apiOk({ share: created, shareUrl }, 201)
  } catch (err) {
    return handleApiError(err, 'POST /api/cookbooks/[id]/shares')
  }
}
