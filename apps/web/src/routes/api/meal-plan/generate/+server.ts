import type { RequestHandler } from './$types'
import { householdMembers, households, recipes, storeDeals } from '@meal-plan/db'
import {
  DIABETES_TYPE_LABELS,
  formatLocalDateKey,
  hasDiabetesManagement,
  normalizeDiabetesProfile,
} from '@meal-plan/domain'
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
          id: householdMembers.id,
          displayName: householdMembers.displayName,
          role: householdMembers.role,
          goalKind: householdMembers.goalKind,
          dailyCalorieTarget: householdMembers.dailyCalorieTarget,
          dailyProteinTargetG: householdMembers.dailyProteinTargetG,
          dailyCarbsTargetG: householdMembers.dailyCarbsTargetG,
          dailyFiberTargetG: householdMembers.dailyFiberTargetG,
          allergies: householdMembers.allergies,
          dislikes: householdMembers.dislikes,
          medicalNotes: householdMembers.medicalNotes,
          dietaryPreferences: householdMembers.dietaryPreferences,
          diabetesProfileJson: householdMembers.diabetesProfileJson,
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

    const weekStart = body.weekStart ?? formatLocalDateKey(new Date(), householdRow[0]?.timezone)
    const seasonalProduce = getSeasonalProduceForMonth(new Date().getMonth() + 1)

    const diabeticMembers = members.filter((m) => hasDiabetesManagement(m))

    const memberSummaries = members.map((m) => {
      const parts = [
        `${m.displayName} (id=${m.id}, role=${m.role}, goal=${m.goalKind}`,
        `targets=${m.dailyCalorieTarget ?? 'auto'} kcal / ${m.dailyProteinTargetG ?? 'auto'}g P / ${m.dailyCarbsTargetG ?? 'auto'}g C / ${m.dailyFiberTargetG ?? 'auto'}g fiber`,
        `allergies=[${(m.allergies ?? []).join(', ')}]`,
        `dislikes=[${(m.dislikes ?? []).join(', ')}]`,
      ]
      if ((m.dietaryPreferences ?? []).length > 0) {
        parts.push(`dietaryPrefs=[${m.dietaryPreferences.join(', ')}]`)
      }
      if ((m.medicalNotes ?? []).length > 0) {
        parts.push(`medicalNotes=[${m.medicalNotes.join('; ')}]`)
      }
      return `${parts.join(', ')})`
    })

    const diabetesGuidanceLines: string[] = []
    if (diabeticMembers.length > 0) {
      diabetesGuidanceLines.push(
        'CLINICAL & DIABETES DIFFERENTIATION REQUIREMENTS (CRITICAL):',
      )
      for (const m of diabeticMembers) {
        const p = normalizeDiabetesProfile(m.diabetesProfileJson)
        const typeLabel = DIABETES_TYPE_LABELS[p.diabetesType] ?? p.diabetesType
        const constraints = [
          `target BG ${p.targetLowMgDl}-${p.targetHighMgDl} mg/dL (pre-meal <=${p.preMealTargetHighMgDl}, post-meal <=${p.postMealTargetHighMgDl})`,
          p.perMealCarbTargetG != null ? `per-meal carb budget <=${p.perMealCarbTargetG}g` : null,
          p.snackCarbTargetG != null ? `snack carb budget <=${p.snackCarbTargetG}g` : null,
          m.dailyCarbsTargetG != null ? `daily carbs ~${m.dailyCarbsTargetG}g` : null,
          m.dailyFiberTargetG != null ? `daily fiber >=${m.dailyFiberTargetG}g` : null,
          p.maxAddedSugarG != null ? `daily added sugar cap <=${p.maxAddedSugarG}g` : null,
          `1 carb choice = ${p.carbChoiceGrams}g`,
          p.careTeamRefNotes ? `care-team reference notes (info only): ${p.careTeamRefNotes}` : null,
        ].filter(Boolean)
        diabetesGuidanceLines.push(
          `- ${m.displayName} (memberId=${m.id}, ${typeLabel}): ${constraints.join('; ')}.`,
        )
      }
      diabetesGuidanceLines.push(
        '- Differentiated family plating: keep ONE shared family base meal whenever possible, and populate `memberTweaksJson` keyed by `memberId` (with `portionMultiplier`, `platingNote`, `carbSwap`, and `targetCarbsG`) so each diabetic member gets predictable, measured carbs / lower-glycemic side swaps (e.g., cauliflower rice, extra roasted vegetables, smaller starch portion) while non-diabetic family members get full-carb/growth-appropriate portions.',
        '- Include accurate total carbs, fiber, net carbs, and added sugar estimates in meal descriptions/notes; prioritize high-fiber complex carbs, minimize added sugars, and flag high-fat + high-protein meals that may cause delayed post-meal glucose rise.',
        '- STRICT SAFETY RULE (NON-NEGOTIABLE): NEVER calculate, prescribe, suggest, or adjust insulin doses, bolus units, carb-to-insulin ratios, or correction factors. All insulin dosing decisions belong exclusively to the person with diabetes and their endocrinology care team.',
      )
    }

    const promptLines = [
      `Build a modular ${body.days}-day family meal plan starting ${weekStart}.`,
      `Family members: ${memberSummaries.join('; ') || 'Default adult profile'}.`,
      ...diabetesGuidanceLines,
      cookbook.length
        ? `Saved household recipes: ${cookbook
            .slice(0, 15)
            .map(
              (r) =>
                `${r.title} (${r.effortLevel}, ${r.caloriesPerServing} kcal / ${r.proteinPerServingG}g P / ${r.carbsPerServingG}g C / ${r.fiberPerServingG}g fiber${r.addedSugarPerServingG ? ` / ${r.addedSugarPerServingG}g added sugar` : ''})`,
            )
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
      'Use one shared base dinner with per-member tweaks in memberTweaksJson (adult high-protein, diabetes carb-budget swaps where applicable, and growth-positive kid plating — never calorie deficits for children). Save entries via save_meal_plan.',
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
