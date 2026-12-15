import type { RequestHandler } from './$types'
import { cookbookRecipes, cookbooks, cookbookShares, recipes } from '@meal-plan/db'
import { and, asc, desc, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { assertAdultOrAdmin } from '$lib/server/auth-guards'
import {
  createCookbookWithRevision,
  ensureDefaultHouseholdCookbook,
} from '$lib/server/cookbooks'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, parseJsonBody } from '$lib/server/http'

const CreateCookbookSchema = z.object({
  scope: z.enum(['global', 'household', 'personal']).default('household'),
  title: z.string().trim().min(1, 'Cookbook title is required').max(180),
  slug: z.string().trim().max(90).optional(),
  description: z.string().max(2000).nullable().optional(),
  coverImageUrl: z.string().url().nullable().optional(),
  coverTheme: z.string().trim().max(64).nullable().optional(),
  chaptersJson: z.array(z.string().trim().min(1).max(120)).max(50).default([]),
  wikiMarkdown: z.string().max(100_000).default(''),
  visibility: z.enum(['private', 'household', 'shared_link', 'public_homelab']).optional(),
  ownerMemberId: z.string().uuid().nullable().optional(),
  summary: z.string().max(300).optional(),
})

export const GET: RequestHandler = async ({ locals, url }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    const db = getDb()

    // Ensure household always has its default Family Cookbook
    await ensureDefaultHouseholdCookbook(db, householdId, user.id)

    const scopeParam = url.searchParams.get('scope')?.trim() || 'all'
    const includeArchived = url.searchParams.get('includeArchived') === 'true'
    const archivedCond = includeArchived ? undefined : isNull(cookbooks.archivedAt)

    const whereConds = []
    if (archivedCond) whereConds.push(archivedCond)

    if (scopeParam === 'global') {
      whereConds.push(eq(cookbooks.scope, 'global'))
    } else if (scopeParam === 'household') {
      whereConds.push(
        and(eq(cookbooks.householdId, householdId), eq(cookbooks.scope, 'household'))!,
      )
    } else if (scopeParam === 'personal') {
      whereConds.push(
        and(eq(cookbooks.householdId, householdId), eq(cookbooks.scope, 'personal'))!,
      )
    } else {
      whereConds.push(or(eq(cookbooks.scope, 'global'), eq(cookbooks.householdId, householdId))!)
    }

    const now = new Date()
    const [ownAndGlobal, sharedGrants] = await Promise.all([
      scopeParam === 'shared'
        ? Promise.resolve([])
        : db
            .select()
            .from(cookbooks)
            .where(and(...whereConds))
            .orderBy(desc(cookbooks.isDefault), asc(cookbooks.title)),
      scopeParam === 'all' || scopeParam === 'shared'
        ? db
            .select({
              share: cookbookShares,
              cookbook: cookbooks,
            })
            .from(cookbookShares)
            .innerJoin(cookbooks, eq(cookbooks.id, cookbookShares.cookbookId))
            .where(
              and(
                eq(cookbookShares.shareKind, 'household'),
                eq(cookbookShares.targetHouseholdId, householdId),
                isNull(cookbookShares.revokedAt),
                or(isNull(cookbookShares.expiresAt), gt(cookbookShares.expiresAt, now))!,
                isNull(cookbooks.archivedAt),
              ),
            )
            .orderBy(desc(cookbookShares.createdAt))
        : Promise.resolve([]),
    ])

    const allCbIds = [
      ...new Set([
        ...ownAndGlobal.map((c) => c.id),
        ...sharedGrants.map((g) => g.cookbook.id),
      ]),
    ]

    const countMap = new Map<string, number>()
    if (allCbIds.length > 0) {
      const countRows = await db
        .select({
          cookbookId: cookbookRecipes.cookbookId,
          cnt: sql<number>`count(*)::int`,
        })
        .from(cookbookRecipes)
        .innerJoin(recipes, eq(recipes.id, cookbookRecipes.recipeId))
        .where(
          and(inArray(cookbookRecipes.cookbookId, allCbIds), isNull(recipes.archivedAt)),
        )
        .groupBy(cookbookRecipes.cookbookId)
      for (const row of countRows) countMap.set(row.cookbookId, Number(row.cnt ?? 0))
    }

    const enriched = ownAndGlobal.map((c) => ({
      ...c,
      recipeCount: countMap.get(c.id) ?? 0,
    }))

    const sharedWithUs = sharedGrants.map((g) => ({
      id: g.cookbook.id,
      slug: g.cookbook.slug,
      title: g.cookbook.title,
      description: g.cookbook.description,
      coverImageUrl: g.cookbook.coverImageUrl,
      coverTheme: g.cookbook.coverTheme,
      chaptersJson: g.cookbook.chaptersJson,
      wikiMarkdown: g.cookbook.wikiMarkdown,
      currentRevision: g.cookbook.currentRevision,
      recipeCount: countMap.get(g.cookbook.id) ?? 0,
      shareId: g.share.id,
      permission: g.share.permission,
      allowFork: g.share.allowFork,
      label: g.share.label,
    }))

    return apiOk({
      cookbooks: scopeParam === 'shared' ? sharedWithUs : enriched,
      sharedWithUs,
      total: scopeParam === 'shared' ? sharedWithUs.length : enriched.length,
    })
  } catch (err) {
    return handleApiError(err, 'GET /api/cookbooks')
  }
}

export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    const auth = await assertAdultOrAdmin(locals)
    const body = await parseJsonBody(request, CreateCookbookSchema)

    if (body.scope === 'global' && !auth.isSiteAdmin) {
      throw new ApiError(403, 'Only site administrators can create Global Official cookbooks.', {
        code: 'FORBIDDEN',
      })
    }

    const { cookbook, revision } = await createCookbookWithRevision(getDb(), {
      scope: body.scope,
      householdId: body.scope === 'global' ? null : auth.householdId,
      ownerUserId: auth.user.id,
      ownerMemberId: body.ownerMemberId ?? null,
      title: body.title,
      slug: body.slug,
      description: body.description ?? null,
      coverImageUrl: body.coverImageUrl ?? null,
      coverTheme: body.coverTheme ?? null,
      chaptersJson: body.chaptersJson,
      wikiMarkdown: body.wikiMarkdown,
      visibility: body.visibility,
      authorUserId: auth.user.id,
      summary: body.summary,
    })

    return apiOk({ cookbook: { ...cookbook, recipeCount: 0 }, revision }, 201)
  } catch (err) {
    return handleApiError(err, 'POST /api/cookbooks')
  }
}
