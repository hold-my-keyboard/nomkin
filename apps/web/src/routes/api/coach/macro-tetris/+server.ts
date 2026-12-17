import type { RequestHandler } from './$types'
import { foodLogs, products, recipes } from '@meal-plan/db'
import {
  computeMacroTetrisSuggestions,
  type MacroTetrisCandidate,
} from '@meal-plan/domain'
import { and, desc, eq, isNull, or } from 'drizzle-orm'
import { requireHousehold } from '$lib/server/auth'
import {
  getTodayDateString,
  isPediatricMember,
  resolveHouseholdTimeZone,
} from '$lib/server/companion'
import { getDb } from '$lib/server/db'
import { resolveMemberForHousehold } from '$lib/server/food-logs'
import { apiOk, handleApiError } from '$lib/server/http'

export const GET: RequestHandler = async ({ locals, url }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    const member = await resolveMemberForHousehold(householdId, user.id, url.searchParams.get('memberId') ?? undefined)
    const db = getDb()
    const tz = await resolveHouseholdTimeZone(db, householdId)
    const today = getTodayDateString(tz)
    const isChild = isPediatricMember(member)

    const [todayLogs, catProducts, hhRecipes] = await Promise.all([
      db
        .select()
        .from(foodLogs)
        .where(and(eq(foodLogs.householdId, householdId), eq(foodLogs.memberId, member.id), eq(foodLogs.logDate, today))),
      db
        .select()
        .from(products)
        .where(and(eq(products.status, 'active'), or(isNull(products.householdId), eq(products.householdId, householdId))))
        .orderBy(desc(products.verified), desc(products.proteinG))
        .limit(60),
      db
        .select()
        .from(recipes)
        .where(and(isNull(recipes.archivedAt), or(eq(recipes.scope, 'global'), eq(recipes.householdId, householdId))))
        .orderBy(desc(recipes.proteinPerServingG))
        .limit(30),
    ])

    const calConsumed = todayLogs.reduce((s, r) => s + (r.calories || 0), 0)
    const pConsumed = todayLogs.reduce((s, r) => s + (r.proteinG || 0), 0)
    const fConsumed = todayLogs.reduce((s, r) => s + (r.fiberG || 0), 0)

    const calTarget = member.dailyCalorieTarget ?? (isChild ? 1600 : 2000)
    const pTarget = member.dailyProteinTargetG ?? (isChild ? 45 : 140)
    const fTarget = member.dailyFiberTargetG ?? (isChild ? 15 : 32)

    const remaining = {
      calories: Math.max(0, Math.round(calTarget - calConsumed)),
      proteinG: Math.max(0, Math.round(pTarget - pConsumed)),
      fiberG: Math.max(0, Math.round(fTarget - fConsumed)),
    }

    const candidates: MacroTetrisCandidate[] = [
      ...catProducts.map((p) => ({
        id: p.id,
        kind: 'product' as const,
        title: p.name,
        brand: p.brand,
        calories: p.calories,
        proteinG: p.proteinG,
        carbsG: p.carbsG,
        fatG: p.fatG,
        fiberG: p.fiberG,
        novaGroup: p.novaGroup,
      })),
      ...hhRecipes.map((r) => ({
        id: r.id,
        kind: 'recipe' as const,
        title: r.title,
        brand: 'Cookbook Recipe',
        calories: r.caloriesPerServing,
        proteinG: r.proteinPerServingG,
        carbsG: r.carbsPerServingG,
        fatG: r.fatPerServingG,
        fiberG: r.fiberPerServingG,
        novaGroup: 1,
      })),
    ]

    const suggestions = computeMacroTetrisSuggestions({
      remaining,
      candidates,
      isChild,
      limit: 4,
    })

    return apiOk({
      memberId: member.id,
      isChild,
      remaining: isChild ? null : remaining,
      suggestions,
    })
  } catch (err) {
    return handleApiError(err, 'GET /api/coach/macro-tetris')
  }
}
