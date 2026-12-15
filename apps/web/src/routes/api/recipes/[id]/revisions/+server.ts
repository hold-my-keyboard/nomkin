import type { RequestHandler } from './$types'
import { recipeRevisions, users } from '@meal-plan/db'
import { desc, eq } from 'drizzle-orm'
import { requireHousehold } from '$lib/server/auth'
import { assertRecipeReadable } from '$lib/server/auth-guards'
import { computeLineDiff } from '$lib/server/cookbooks'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError } from '$lib/server/http'

function summarizeIngredientDiff(
  fromSnap: Record<string, unknown>,
  toSnap: Record<string, unknown>,
): { added: string[]; removed: string[] } {
  const extract = (snap: Record<string, unknown>): string[] => {
    if (Array.isArray(snap.ingredients)) {
      return snap.ingredients
        .map((i) => {
          const obj = i as { canonicalName?: string; amountText?: string }
          return `${obj.amountText ?? ''} ${obj.canonicalName ?? ''}`.trim()
        })
        .filter(Boolean)
    }
    if (Array.isArray(snap.ingredientsJson)) {
      return snap.ingredientsJson
        .map((i) => {
          const obj = i as { name?: string; amount?: string }
          return `${obj.amount ?? ''} ${obj.name ?? ''}`.trim()
        })
        .filter(Boolean)
    }
    return []
  }

  const fromList = extract(fromSnap)
  const toList = extract(toSnap)
  const fromSet = new Set(fromList)
  const toSet = new Set(toList)

  return {
    added: toList.filter((x) => !fromSet.has(x)),
    removed: fromList.filter((x) => !toSet.has(x)),
  }
}

export const GET: RequestHandler = async ({ locals, params, url }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    const db = getDb()
    const recipe = await assertRecipeReadable(db, params.id, householdId)

    const rows = await db
      .select({
        revision: recipeRevisions,
        authorName: users.name,
      })
      .from(recipeRevisions)
      .leftJoin(users, eq(users.id, recipeRevisions.authorUserId))
      .where(eq(recipeRevisions.recipeId, recipe.id))
      .orderBy(desc(recipeRevisions.revisionNumber))
      .limit(100)

    const revisions = rows.map((r) => ({
      ...r.revision,
      authorName: r.authorName ?? (r.revision.authorType === 'system' ? 'System' : 'AI'),
    }))

    const compareParam = url.searchParams.get('compare')?.trim()
    let comparison: Record<string, unknown> | null = null

    if (compareParam) {
      const parts = compareParam.split(',').map((s) => Number(s.trim()))
      if (parts.length !== 2 || !parts.every((n) => Number.isInteger(n) && n >= 1)) {
        throw new ApiError(400, 'compare parameter must be formatted as revA,revB (e.g. 1,2)')
      }
      const [revA, revB] = parts as [number, number]
      const a = revisions.find((r) => r.revisionNumber === revA)
      const b = revisions.find((r) => r.revisionNumber === revB)
      if (!a || !b) {
        throw new ApiError(404, `Revisions ${revA} and/or ${revB} not found`)
      }

      const fromSnap = (a.snapshotJson ?? {}) as Record<string, unknown>
      const toSnap = (b.snapshotJson ?? {}) as Record<string, unknown>
      const fromSteps = Array.isArray(fromSnap.stepsJson)
        ? (fromSnap.stepsJson as string[]).join('\n')
        : ''
      const toSteps = Array.isArray(toSnap.stepsJson)
        ? (toSnap.stepsJson as string[]).join('\n')
        : ''

      comparison = {
        fromRevision: revA,
        toRevision: revB,
        wikiDiff: computeLineDiff(a.wikiMarkdown ?? '', b.wikiMarkdown ?? ''),
        stepsDiff: computeLineDiff(fromSteps, toSteps),
        ingredientDiff: summarizeIngredientDiff(fromSnap, toSnap),
        macroDelta: {
          calories:
            Number(toSnap.caloriesPerServing ?? 0) - Number(fromSnap.caloriesPerServing ?? 0),
          proteinG:
            Math.round(
              (Number(toSnap.proteinPerServingG ?? 0) - Number(fromSnap.proteinPerServingG ?? 0)) *
                10,
            ) / 10,
          carbsG:
            Math.round(
              (Number(toSnap.carbsPerServingG ?? 0) - Number(fromSnap.carbsPerServingG ?? 0)) * 10,
            ) / 10,
          fatG:
            Math.round(
              (Number(toSnap.fatPerServingG ?? 0) - Number(fromSnap.fatPerServingG ?? 0)) * 10,
            ) / 10,
        },
        fromSnapshot: fromSnap,
        toSnapshot: toSnap,
      }
    }

    return apiOk({
      recipeId: recipe.id,
      currentRevision: recipe.currentRevision,
      revisions,
      comparison,
    })
  } catch (err) {
    return handleApiError(err, 'GET /api/recipes/[id]/revisions')
  }
}
