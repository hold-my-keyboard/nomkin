import type { RequestHandler } from './$types'
import { householdMembers, households, pantryItems, recipes, storeDeals } from '@meal-plan/db'
import { formatLocalDateKey } from '@meal-plan/domain'
import { getSeasonalProduceForMonth } from '@meal-plan/stores'
import { asc, eq } from 'drizzle-orm'
import { z } from 'zod'
import { callAgentsJson } from '$lib/server/agents-proxy'
import { requireHousehold } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { buildMealPlanGenerationPrompt } from '$lib/server/dietary-instructions'
import { apiError, apiOk, handleApiError, parseOptionalJsonBody } from '$lib/server/http'
import { householdScope } from '$lib/server/providers'
import { sanitizeSessionOverrides } from '$lib/server/session-overrides'

const GenerateMealPlanSchema = z.object({
  weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  days: z.number().int().min(1).max(14).default(7),
  notes: z.string().max(2000).optional(),
  prioritizePantry: z.boolean().optional(),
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
      Promise.resolve()
        .then(() =>
          db
            .select({ timezone: households.timezone, pantryEnabled: households.pantryEnabled })
            .from(households)
            .where(eq(households.id, householdId))
            .limit(1),
        )
        .catch(() => [] as Array<{ timezone: string | null; pantryEnabled: boolean }>),
      db
        .select({
          id: householdMembers.id,
          displayName: householdMembers.displayName,
          role: householdMembers.role,
          goalKind: householdMembers.goalKind,
          birthYear: householdMembers.birthYear,
          isManagedProfile: householdMembers.isManagedProfile,
          dailyCalorieTarget: householdMembers.dailyCalorieTarget,
          dailyProteinTargetG: householdMembers.dailyProteinTargetG,
          dailyCarbsTargetG: householdMembers.dailyCarbsTargetG,
          dailyFiberTargetG: householdMembers.dailyFiberTargetG,
          allergies: householdMembers.allergies,
          dislikes: householdMembers.dislikes,
          dietaryPreferences: householdMembers.dietaryPreferences,
          diabetesProfileJson: householdMembers.diabetesProfileJson,
          dietaryInstructionsJson: householdMembers.dietaryInstructionsJson,
        })
        .from(householdMembers)
        .where(eq(householdMembers.householdId, householdId)),
      db
        .select({
          title: recipes.title,
          effortLevel: recipes.effortLevel,
          caloriesPerServing: recipes.caloriesPerServing,
          proteinPerServingG: recipes.proteinPerServingG,
          carbsPerServingG: recipes.carbsPerServingG,
          fiberPerServingG: recipes.fiberPerServingG,
          addedSugarPerServingG: recipes.addedSugarPerServingG,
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

    const pantryEnabled = Boolean(householdRow[0]?.pantryEnabled)
    const hhPantry = pantryEnabled
      ? await db
          .select({
            name: pantryItems.name,
            quantityText: pantryItems.quantityText,
            percentRemaining: pantryItems.percentRemaining,
            expiresAt: pantryItems.expiresAt,
          })
          .from(pantryItems)
          .where(eq(pantryItems.householdId, householdId))
          .orderBy(asc(pantryItems.expiresAt), asc(pantryItems.name))
      : []

    const weekStart = body.weekStart ?? formatLocalDateKey(new Date(), householdRow[0]?.timezone)
    const seasonalProduce = getSeasonalProduceForMonth(new Date().getMonth() + 1)

    const message = buildMealPlanGenerationPrompt({
      days: body.days,
      weekStart,
      members,
      cookbook,
      deals,
      pantryItems: pantryEnabled ? hhPantry.filter((p) => p.percentRemaining > 0) : undefined,
      prioritizePantry: pantryEnabled && Boolean(body.prioritizePantry),
      seasonalProduce,
      kidFriendly: body.kidFriendly,
      notes: body.notes,
    })

    const agentRes = await callAgentsJson<Record<string, unknown>>('/api/agents/meal-planner/turn', {
      method: 'POST',
      body: {
        householdId,
        scope: householdScope(householdId),
        message,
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
