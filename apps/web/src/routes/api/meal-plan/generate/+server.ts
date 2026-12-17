import type { RequestHandler } from './$types'
import { householdMembers, households, recipes, storeDeals } from '@meal-plan/db'
import { formatLocalDateKey } from '@meal-plan/domain'
import { getSeasonalProduceForMonth } from '@meal-plan/stores'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { callAgentsJson } from '$lib/server/agents-proxy'
import { requireHousehold } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { apiError, apiOk, handleApiError, parseOptionalJsonBody } from '$lib/server/http'
import { householdScope } from '$lib/server/providers'
import { sanitizeSessionOverrides } from '$lib/server/session-overrides'

const GenerateMealPlanSchema = z.object({
  weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  days: z.number().int().min(1).max(14).default(7),
  notes: z.string().max(2000).optional(),
  kidFriendly: z.boolean().optional(),
  sessionOverrides: z.record(z.string(), z.unknown()).optional(),
})

export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    const body = await parseOptionalJsonBody(request, GenerateMealPlanSchema)
    const safeOverrides = sanitizeSessionOverrides(body.sessionOverrides, { isSiteAdmin: user.isAdmin })
    const db = getDb()

    const [householdRow, members, cookbook, deals] = await Promise.all([
      body.weekStart
        ? Promise.resolve([] as Array<{ timezone: string | null }>)
        : Promise.resolve()
            .then(() =>
              db
                .select({ timezone: households.timezone })
                .from(households)
                .where(eq(households.id, householdId))
                .limit(1),
            )
            .catch(() => [] as Array<{ timezone: string | null }>),
      db
        .select({
          displayName: householdMembers.displayName,
          role: householdMembers.role,
          goalKind: householdMembers.goalKind,
          dailyCalorieTarget: householdMembers.dailyCalorieTarget,
          dailyProteinTargetG: householdMembers.dailyProteinTargetG,
          allergies: householdMembers.allergies,
          dislikes: householdMembers.dislikes,
        })
        .from(householdMembers)
        .where(eq(householdMembers.householdId, householdId)),
      db
        .select({
          title: recipes.title,
          effortLevel: recipes.effortLevel,
          caloriesPerServing: recipes.caloriesPerServing,
          proteinPerServingG: recipes.proteinPerServingG,
        })
        .from(recipes)
        .where(eq(recipes.householdId, householdId)),
      db
        .select({
          title: storeDeals.title,
          dealPriceCents: storeDeals.dealPriceCents,
        })
        .from(storeDeals)
        .where(eq(storeDeals.householdId, householdId)),
    ])

    const weekStart = body.weekStart ?? formatLocalDateKey(new Date(), householdRow[0]?.timezone)
    const seasonalProduce = getSeasonalProduceForMonth(new Date().getMonth() + 1)

    const promptLines = [
      `Build a modular ${body.days}-day family meal plan starting ${weekStart}.`,
      `Family members: ${members
        .map(
          (m) =>
            `${m.displayName} (${m.role}, goal=${m.goalKind}, target=${m.dailyCalorieTarget ?? 'auto'} kcal / ${m.dailyProteinTargetG ?? 'auto'}g protein, allergies=[${(m.allergies ?? []).join(',')}], dislikes=[${(m.dislikes ?? []).join(',')}])`,
        )
        .join('; ') || 'Default adult profile'}.`,
      cookbook.length
        ? `Saved household recipes: ${cookbook
            .slice(0, 15)
            .map((r) => `${r.title} (${r.effortLevel}, ${r.caloriesPerServing} kcal / ${r.proteinPerServingG}g P)`)
            .join(', ')}.`
        : '',
      deals.length
        ? `Active store deals: ${deals
            .slice(0, 10)
            .map((d) => `${d.title}${d.dealPriceCents ? ` ($${(d.dealPriceCents / 100).toFixed(2)})` : ''}`)
            .join(', ')}.`
        : '',
      `In-season produce right now: ${seasonalProduce.join(', ')}.`,
      body.kidFriendly ? 'Ensure every dinner has an easy, kid-friendly plating option.' : '',
      body.notes ? `Additional family requests: ${body.notes}` : '',
      'Use one shared base dinner with adult high-protein tweaks and growth-positive kid plating (never calorie deficits for children). Save entries via save_meal_plan.',
    ].filter(Boolean)

    const agentRes = await callAgentsJson<Record<string, unknown>>('/api/agents/meal-planner/turn', {
      method: 'POST',
      body: {
        householdId,
        scope: householdScope(householdId),
        message: promptLines.join('\n'),
        sessionOverrides: safeOverrides,
      },
      timeoutMs: 90_000,
    })

    if (!agentRes.ok) {
      return apiError(
        agentRes.error ?? 'Meal planner agent is currently unavailable.',
        agentRes.status,
        { agentsOffline: Boolean(agentRes.offline), seasonalProduce },
      )
    }

    return apiOk({
      weekStart,
      seasonalProduce,
      ...(agentRes.data ?? {}),
    })
  } catch (err) {
    return handleApiError(err, 'POST /api/meal-plan/generate')
  }
}
