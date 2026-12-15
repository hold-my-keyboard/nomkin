import type { RequestHandler } from './$types'
import { cookbookRecipes, cookbooks, cookbookShares, recipes } from '@meal-plan/db'
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { hydrateRecipesForHousehold } from '$lib/server/cookbook-recipes'
import {
  assertCookbookMutable,
  assertCookbookReadable,
  updateCookbookWithRevision,
} from '$lib/server/cookbooks'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, parseJsonBody } from '$lib/server/http'

const UpdateCookbookSchema = z.object({
  expectedRevision: z.number().int().min(1),
  title: z.string().trim().min(1).max(180).optional(),
  description: z.string().max(2000).nullable().optional(),
  coverImageUrl: z.string().url().nullable().optional(),
  coverTheme: z.string().trim().max(64).nullable().optional(),
  chaptersJson: z.array(z.string().trim().min(1).max(120)).max(50).optional(),
  wikiMarkdown: z.string().max(100_000).optional(),
  visibility: z.enum(['private', 'household', 'shared_link', 'public_homelab']).optional(),
  summary: z.string().max(300).optional(),
})

export const GET: RequestHandler = async ({ locals, params }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    const db = getDb()
    const { cookbook, viaShare } = await assertCookbookReadable(db, params.id, householdId)

    const placements = await db
      .select()
      .from(cookbookRecipes)
      .where(eq(cookbookRecipes.cookbookId, cookbook.id))
      .orderBy(desc(cookbookRecipes.pinned), asc(cookbookRecipes.sortOrder), asc(cookbookRecipes.addedAt))

    const recipeIds = placements.map((p) => p.recipeId)
    const placementByRecipeId = new Map(placements.map((p) => [p.recipeId, p]))

    const rawRecipes =
      recipeIds.length > 0
        ? await db
            .select()
            .from(recipes)
            .where(and(inArray(recipes.id, recipeIds), isNull(recipes.archivedAt)))
        : []

    // Preserve placement order
    const rawById = new Map(rawRecipes.map((r) => [r.id, r]))
    const orderedRows = recipeIds
      .map((id) => rawById.get(id))
      .filter((r): r is typeof recipes.$inferSelect => Boolean(r))

    const hydrated = await hydrateRecipesForHousehold(db, orderedRows, householdId)
    const recipesWithPlacement = hydrated.map((r) => {
      const p = placementByRecipeId.get(r.id)
      return {
        ...r,
        sectionName: p?.sectionName ?? null,
        sortOrder: p?.sortOrder ?? 0,
        pinned: Boolean(p?.pinned),
      }
    })

    const isOwnHousehold = cookbook.householdId === householdId
    const isAdultOrAdmin =
      !locals.isManagedProfile &&
      (locals.householdRole === 'owner' || locals.householdRole === 'adult' || Boolean(user.isAdmin))

    const shares =
      isOwnHousehold && isAdultOrAdmin
        ? await db
            .select()
            .from(cookbookShares)
            .where(
              and(
                eq(cookbookShares.cookbookId, cookbook.id),
                eq(cookbookShares.sourceHouseholdId, householdId),
              ),
            )
            .orderBy(desc(cookbookShares.createdAt))
        : []

    return apiOk({
      cookbook: {
        ...cookbook,
        recipeCount: recipesWithPlacement.length,
      },
      recipes: recipesWithPlacement,
      shares,
      viaShare: viaShare
        ? { id: viaShare.id, permission: viaShare.permission, allowFork: viaShare.allowFork }
        : null,
      canEdit:
        cookbook.scope === 'global'
          ? Boolean(user.isAdmin)
          : isOwnHousehold && isAdultOrAdmin,
      canEditWiki:
        cookbook.scope === 'global'
          ? isAdultOrAdmin
          : isOwnHousehold && isAdultOrAdmin,
      canDelete:
        !cookbook.isDefault &&
        (cookbook.scope === 'global' ? Boolean(user.isAdmin) : isOwnHousehold && isAdultOrAdmin),
    })
  } catch (err) {
    return handleApiError(err, 'GET /api/cookbooks/[id]')
  }
}

export const PATCH: RequestHandler = async ({ locals, params, request }) => {
  try {
    const body = await parseJsonBody(request, UpdateCookbookSchema)
    const db = getDb()

    const structuralKeys = ['title', 'description', 'coverImageUrl', 'coverTheme', 'chaptersJson', 'visibility'] as const
    const hasStructuralChange = structuralKeys.some((k) => body[k] !== undefined)
    const isWikiOnly = !hasStructuralChange && body.wikiMarkdown !== undefined

    const { cookbook, user } = await assertCookbookMutable(db, params.id, locals, {
      wikiOnly: isWikiOnly,
    })

    const { cookbook: updated, revision } = await updateCookbookWithRevision(db, {
      cookbookId: cookbook.id,
      expectedRevision: body.expectedRevision,
      title: body.title,
      description: body.description,
      coverImageUrl: body.coverImageUrl,
      coverTheme: body.coverTheme,
      chaptersJson: body.chaptersJson,
      wikiMarkdown: body.wikiMarkdown,
      visibility: body.visibility,
      authorUserId: user.id,
      summary: body.summary,
      wikiOnly: isWikiOnly,
    })

    return apiOk({ cookbook: updated, revision })
  } catch (err) {
    return handleApiError(err, 'PATCH /api/cookbooks/[id]')
  }
}

export const DELETE: RequestHandler = async ({ locals, params }) => {
  try {
    const db = getDb()
    const { cookbook } = await assertCookbookMutable(db, params.id, locals, { wikiOnly: false })

    if (cookbook.isDefault) {
      throw new ApiError(400, 'Default cookbooks cannot be archived or deleted.', {
        code: 'CANNOT_DELETE_DEFAULT_COOKBOOK',
      })
    }

    const [archived] = await db
      .update(cookbooks)
      .set({ archivedAt: new Date(), updatedAt: new Date() })
      .where(eq(cookbooks.id, cookbook.id))
      .returning()

    return apiOk({ archivedId: cookbook.id, cookbook: archived })
  } catch (err) {
    return handleApiError(err, 'DELETE /api/cookbooks/[id]')
  }
}
