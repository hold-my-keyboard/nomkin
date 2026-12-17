import type { RequestHandler } from './$types'
import { foodLogItems, foodLogs, households, products } from '@meal-plan/db'
import {
  UserMacroLocksSchema,
  computeTotalsFromPerServing,
  constraintsToUserMacroLocks,
  exponentialMovingAverage,
  extractUserStatedConstraints,
  formatLocalDateKey,
  heuristicDecomposeCapture,
  multiplyServingMacros,
  normalizeCanonicalIngredientKey,
  reconcileComponentMacros,
  recomputeFoodLogRollup,
  resolveProductServingMultiplier,
  scaleMacros,
  sumMacros,
  type UserMacroLocks,
} from '@meal-plan/domain'
import { and, asc, eq, gte, inArray, lte } from 'drizzle-orm'
import { z } from 'zod'
import { triggerSolidifyAsync } from '$lib/server/agents-proxy'
import { requireHousehold } from '$lib/server/auth'
import { assertActiveProduct, assertRecipeReadable } from '$lib/server/auth-guards'
import { awardMemberXp } from '$lib/server/companion'
import { getDb } from '$lib/server/db'
import {
  hydrateFoodLogsWithItems,
  hydrateSingleFoodLog,
  instantiateRecipeFoodLogItems,
  resolveMemberForHousehold,
} from '$lib/server/food-logs'
import { ApiError, apiOk, handleApiError, parseJsonBody } from '$lib/server/http'
import { householdScope } from '$lib/server/providers'

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function getTodayDateString(timeZone?: string | null): string {
  return formatLocalDateKey(new Date(), timeZone)
}

async function resolveHouseholdTimeZone(
  db: ReturnType<typeof getDb>,
  householdId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ timezone: households.timezone })
    .from(households)
    .where(eq(households.id, householdId))
    .limit(1)
  return row?.timezone ?? null
}

function buildTrailingDates(endDate: string, count: number): string[] {
  const [y, m, d] = endDate.split('-').map(Number) as [number, number, number]
  const out: string[] = []
  for (let offset = count - 1; offset >= 0; offset--) {
    const dt = new Date(Date.UTC(y, m - 1, d - offset))
    out.push(dt.toISOString().slice(0, 10))
  }
  return out
}

const CreateFoodLogItemInputSchema = z.object({
  productId: z.string().uuid().nullable().optional(),
  recipeIngredientId: z.string().uuid().nullable().optional(),
  name: z.string().trim().min(1).max(250),
  canonicalKey: z.string().trim().max(160).nullable().optional(),
  rawText: z.string().max(1000).nullable().optional(),
  quantity: z.number().positive().max(10000).default(1),
  unit: z.string().trim().max(48).nullable().optional(),
  servings: z.number().positive().max(100).optional(),
  grams: z.number().min(0).max(50000).nullable().optional(),
  calories: z.number().min(0).max(20000).optional(),
  proteinG: z.number().min(0).max(2000).optional(),
  carbsG: z.number().min(0).max(2000).optional(),
  fatG: z.number().min(0).max(2000).optional(),
  fiberG: z.number().min(0).max(500).optional(),
  sugarG: z.number().min(0).max(1000).optional(),
  addedSugarG: z.number().min(0).max(1000).optional(),
  saturatedFatG: z.number().min(0).max(1000).optional(),
  sodiumMg: z.number().min(0).max(50000).optional(),
  cholesterolMg: z.number().min(0).max(10000).optional(),
  enrichmentStatus: z.enum(['verified', 'queued', 'researching', 'needs_confirm', 'estimated']).optional(),
  matchConfidence: z.enum(['exact', 'high', 'medium', 'low', 'unresolved']).optional(),
  isAmbiguous: z.boolean().optional(),
  ambiguityReason: z.string().max(500).nullable().optional(),
  clarifyingQuestion: z.string().max(500).nullable().optional(),
  userLocksJson: UserMacroLocksSchema.optional(),
  notes: z.string().max(1000).nullable().optional(),
})

const CreateFoodLogSchema = z.object({
  memberId: z.string().uuid().nullable().optional(),
  logDate: z.string().regex(ISO_DATE_RE, 'logDate must be YYYY-MM-DD').optional(),
  loggedAt: z.string().datetime({ offset: true }).optional(),
  mealSlot: z.enum(['breakfast', 'lunch', 'dinner', 'snack', 'drink']).optional(),
  productId: z.string().uuid().nullable().optional(),
  recipeId: z.string().uuid().nullable().optional(),
  captureGroupId: z.string().uuid().nullable().optional(),
  captureGroupIndex: z.number().int().min(0).nullable().optional(),
  entryKind: z.enum(['product', 'meal', 'recipe', 'quick_manual']).optional(),
  title: z.string().trim().min(1, 'Food item title is required').max(300),
  rawInputText: z.string().max(4000).nullable().optional(),
  photoUrl: z.string().max(2000).nullable().optional(),
  captureMethod: z
    .enum(['manual', 'db_search', 'barcode', 'photo', 'voice', 'planned_meal', 'routine'])
    .default('manual'),
  enrichmentStatus: z
    .enum(['verified', 'queued', 'researching', 'needs_confirm', 'estimated'])
    .optional(),
  enrichmentNotes: z.string().max(4000).nullable().optional(),
  calibrationJson: z.record(z.string(), z.unknown()).nullable().optional(),
  servings: z.number().positive().max(100).default(1),
  grams: z.number().min(0).max(50000).nullable().optional(),
  calories: z.number().min(0).max(20000).optional(),
  proteinG: z.number().min(0).max(2000).optional(),
  carbsG: z.number().min(0).max(2000).optional(),
  fatG: z.number().min(0).max(2000).optional(),
  fiberG: z.number().min(0).max(500).optional(),
  sugarG: z.number().min(0).max(1000).optional(),
  addedSugarG: z.number().min(0).max(1000).optional(),
  saturatedFatG: z.number().min(0).max(1000).optional(),
  sodiumMg: z.number().min(0).max(50000).optional(),
  cholesterolMg: z.number().min(0).max(10000).optional(),
  userLocksJson: UserMacroLocksSchema.optional(),
  items: z.array(CreateFoodLogItemInputSchema).max(60).optional(),
  enqueueSolidify: z.boolean().optional(),
  /**
   * 'total' (default, backwards compatible): supplied macros/grams are already the total eaten.
   * 'per_serving': supplied macros/grams are for ONE serving and get multiplied by `servings`.
   */
  macroInputMode: z.enum(['per_serving', 'total']).default('total'),
})

export const GET: RequestHandler = async ({ locals, url }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    const db = getDb()
    const explicitDate = url.searchParams.get('date')?.trim()
    const tz = explicitDate ? null : await resolveHouseholdTimeZone(db, householdId)
    const dateParam = explicitDate || getTodayDateString(tz)
    if (!ISO_DATE_RE.test(dateParam)) {
      throw new ApiError(400, 'date query param must be formatted as YYYY-MM-DD')
    }

    const member = await resolveMemberForHousehold(
      householdId,
      user.id,
      url.searchParams.get('memberId'),
    )
    const trailingDates = buildTrailingDates(dateParam, 7)
    const startDate = trailingDates[0]!

    const [dayLogRows, weekLogs, pendingRows] = await Promise.all([
      db
        .select()
        .from(foodLogs)
        .where(
          and(
            eq(foodLogs.householdId, householdId),
            eq(foodLogs.memberId, member.id),
            eq(foodLogs.logDate, dateParam),
          ),
        )
        .orderBy(asc(foodLogs.loggedAt), asc(foodLogs.captureGroupIndex)),
      db
        .select()
        .from(foodLogs)
        .where(
          and(
            eq(foodLogs.householdId, householdId),
            eq(foodLogs.memberId, member.id),
            gte(foodLogs.logDate, startDate),
            lte(foodLogs.logDate, dateParam),
          ),
        ),
      db
        .select({ id: foodLogs.id, status: foodLogs.enrichmentStatus })
        .from(foodLogs)
        .where(
          and(
            eq(foodLogs.householdId, householdId),
            inArray(foodLogs.enrichmentStatus, ['queued', 'researching', 'needs_confirm']),
          ),
        ),
    ])

    const dayLogs = await hydrateFoodLogsWithItems(db, dayLogRows)

    const toMacroProfile = (l: typeof foodLogs.$inferSelect) => ({
      calories: Number(l.calories ?? 0),
      proteinG: Number(l.proteinG ?? 0),
      carbsG: Number(l.carbsG ?? 0),
      fatG: Number(l.fatG ?? 0),
      fiberG: Number(l.fiberG ?? 0),
      sugarG: Number(l.sugarG ?? 0),
      addedSugarG: Number(l.addedSugarG ?? 0),
      saturatedFatG: Number(l.saturatedFatG ?? 0),
      sodiumMg: Number(l.sodiumMg ?? 0),
      cholesterolMg: Number(l.cholesterolMg ?? 0),
    })

    // Daily totals ALWAYS sum food_logs directly (zero double-counting!)
    const totals = sumMacros(dayLogRows.map(toMacroProfile))

    // 7-day rolling breakdown
    const byDate = new Map<string, Array<typeof foodLogs.$inferSelect>>()
    for (const row of weekLogs) {
      const list = byDate.get(row.logDate) ?? []
      list.push(row)
      byDate.set(row.logDate, list)
    }

    const days = trailingDates.map((d) => {
      const entries = byDate.get(d) ?? []
      const sum = sumMacros(entries.map(toMacroProfile))
      return {
        date: d,
        calories: sum.calories,
        proteinG: sum.proteinG,
        carbsG: sum.carbsG,
        fatG: sum.fatG,
        fiberG: sum.fiberG,
        count: entries.length,
      }
    })

    const loggedDays = days.filter((d) => d.count > 0)
    const denom = Math.max(1, loggedDays.length)
    const avgCalories = Math.round(loggedDays.reduce((s, d) => s + d.calories, 0) / denom)
    const avgProteinG = Math.round((loggedDays.reduce((s, d) => s + d.proteinG, 0) / denom) * 10) / 10
    const avgCarbsG = Math.round((loggedDays.reduce((s, d) => s + d.carbsG, 0) / denom) * 10) / 10
    const avgFatG = Math.round((loggedDays.reduce((s, d) => s + d.fatG, 0) / denom) * 10) / 10
    const avgFiberG = Math.round((loggedDays.reduce((s, d) => s + d.fiberG, 0) / denom) * 10) / 10
    const emaSeries = exponentialMovingAverage(loggedDays.map((d) => d.calories))

    const isPediatric = member.role === 'child' || member.goalKind === 'child_growth'
    const target = {
      calories: member.dailyCalorieTarget ?? (isPediatric ? 1600 : 2000),
      proteinG: member.dailyProteinTargetG ?? (isPediatric ? 45 : 140),
      carbsG: member.dailyCarbsTargetG ?? (isPediatric ? 200 : 200),
      fatG: member.dailyFatTargetG ?? (isPediatric ? 55 : 65),
      fiberG: member.dailyFiberTargetG ?? (isPediatric ? 15 : 32),
      mode: isPediatric ? 'pediatric_growth' : 'adult',
      goalKind: member.goalKind,
    }

    const daysWithTarget = days.map((d) => ({
      ...d,
      targetCalories: target.calories,
    }))

    return apiOk({
      date: dateParam,
      memberId: member.id,
      member,
      logs: dayLogs,
      totals,
      target,
      targets: target,
      rolling7Days: daysWithTarget,
      rolling7d: {
        days: daysWithTarget,
        daysLogged: loggedDays.length,
        avgCalories,
        avgProteinG,
        avgCarbsG,
        avgFatG,
        avgFiberG,
        emaCalories: emaSeries.length ? emaSeries[emaSeries.length - 1] : 0,
      },
      pendingQueueCount: pendingRows.length,
      pendingSolidifyCount: pendingRows.length,
    })
  } catch (err) {
    return handleApiError(err, 'GET /api/logs')
  }
}

export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    const body = await parseJsonBody(request, CreateFoodLogSchema)
    const member = await resolveMemberForHousehold(householdId, user.id, body.memberId)
    const db = getDb()
    const tz = body.logDate ? null : await resolveHouseholdTimeZone(db, householdId)
    const logDate = body.logDate ?? getTodayDateString(tz)
    const parsedLoggedAt = body.loggedAt ? new Date(body.loggedAt) : undefined
    const effectiveLoggedAt =
      parsedLoggedAt && !Number.isNaN(parsedLoggedAt.getTime()) ? parsedLoggedAt : undefined
    const inferredSlot = ((): 'breakfast' | 'lunch' | 'dinner' | 'snack' | 'drink' => {
      if (body.mealSlot) return body.mealSlot
      const refDate = effectiveLoggedAt ?? new Date()
      const h = refDate.getHours()
      if (h >= 5 && h < 11) return 'breakfast'
      if (h >= 11 && h < 15) return 'lunch'
      if (h >= 17 && h < 21) return 'dinner'
      return 'snack'
    })()
    const shouldQueue = Boolean(body.enqueueSolidify)

    // --- PATH 1: Recipe Instantiation (`recipeId` with 5-tier household bindings) ---
    if (body.recipeId && (!body.items || body.items.length === 0)) {
      const recipe = await assertRecipeReadable(db, body.recipeId, householdId)
      const { itemsToInsert, rollup } = await instantiateRecipeFoodLogItems(db, {
        recipe,
        householdId,
        servings: body.servings,
      })

      const created = await db.transaction(async (tx) => {
        const [logRow] = await tx
          .insert(foodLogs)
          .values({
            householdId,
            memberId: member.id,
            logDate,
            mealSlot: inferredSlot,
            ...(effectiveLoggedAt ? { loggedAt: effectiveLoggedAt } : {}),
            productId: null,
            recipeId: recipe.id,
            recipeRevisionUsed: recipe.currentRevision,
            captureGroupId: body.captureGroupId ?? null,
            captureGroupIndex: body.captureGroupIndex ?? null,
            entryKind: 'recipe',
            title: body.title || recipe.title,
            rawInputText: body.rawInputText ?? null,
            photoUrl: body.photoUrl ?? recipe.imageUrl ?? null,
            captureMethod: body.captureMethod,
            enrichmentStatus: body.enrichmentStatus ?? 'verified',
            enrichmentNotes: body.enrichmentNotes ?? `Logged from recipe "${recipe.title}"`,
            calibrationJson: body.calibrationJson ?? null,
            servings: body.servings,
            grams: rollup.effectiveMacros.grams,
            calories: rollup.effectiveMacros.calories,
            proteinG: rollup.effectiveMacros.proteinG,
            carbsG: rollup.effectiveMacros.carbsG,
            fatG: rollup.effectiveMacros.fatG,
            fiberG: rollup.effectiveMacros.fiberG,
            sugarG: rollup.effectiveMacros.sugarG,
            addedSugarG: rollup.effectiveMacros.addedSugarG,
            saturatedFatG: rollup.effectiveMacros.saturatedFatG,
            sodiumMg: rollup.effectiveMacros.sodiumMg,
            cholesterolMg: rollup.effectiveMacros.cholesterolMg,
            userLocksJson: body.userLocksJson ?? {},
            computedMacrosJson: rollup.computedMacros,
            hasAmbiguousItems: rollup.hasAmbiguousItems,
          })
          .returning()

        if (itemsToInsert.length > 0 && logRow) {
          await tx.insert(foodLogItems).values(
            itemsToInsert.map((it) => ({
              ...it,
              foodLogId: logRow.id,
            })),
          )
        }
        return logRow!
      })

      const hydrated = await hydrateSingleFoodLog(db, created)
      try {
        await awardMemberXp({
          db,
          householdId,
          memberId: member.id,
          eventKey: `meal:${created.id}`,
          category: 'meal',
          xpDelta: 15,
          coinsDelta: 5,
          label: `Logged ${created.title}`,
          activityDate: logDate,
        })
      } catch {
        // non-fatal XP hook
      }
      return apiOk({ log: hydrated, solidifyQueued: false }, 201)
    }

    // --- PATH 2: Composed Meal with explicit `items[]` (from manual builder, Plate Photo, or Voice) ---
    if (body.items && body.items.length > 0) {
      // Validate every attached productId is `status === 'active'` (`400 PRODUCT_NOT_ACTIVE`)
      const activeProductsById = new Map<string, typeof products.$inferSelect>()
      for (const item of body.items) {
        if (item.productId && !activeProductsById.has(item.productId)) {
          const prod = await assertActiveProduct(db, item.productId, householdId)
          activeProductsById.set(prod.id, prod)
        }
      }

      const normalizedItems: Array<Omit<typeof foodLogItems.$inferInsert, 'foodLogId'>> = body.items.map(
        (item, idx) => {
          const prod = item.productId ? activeProductsById.get(item.productId) : undefined
          const explicitItemMacros =
            item.calories !== undefined ||
            item.proteinG !== undefined ||
            item.carbsG !== undefined ||
            item.fatG !== undefined

          let baseMacros = {
            calories: item.calories ?? 0,
            proteinG: item.proteinG ?? 0,
            carbsG: item.carbsG ?? 0,
            fatG: item.fatG ?? 0,
            fiberG: item.fiberG ?? 0,
            sugarG: item.sugarG ?? 0,
            addedSugarG: item.addedSugarG ?? 0,
            saturatedFatG: item.saturatedFatG ?? 0,
            sodiumMg: item.sodiumMg ?? 0,
            cholesterolMg: item.cholesterolMg ?? 0,
          }
          let servings = item.servings ?? item.quantity
          let grams = item.grams ?? null

          if (prod && !explicitItemMacros) {
            const mult = resolveProductServingMultiplier(prod, item.quantity, item.unit, item.grams)
            servings = mult.servings
            grams = mult.grams
            const scaled = multiplyServingMacros(
              {
                calories: prod.calories,
                proteinG: prod.proteinG,
                carbsG: prod.carbsG,
                fatG: prod.fatG,
                fiberG: prod.fiberG,
                sugarG: prod.sugarG,
                addedSugarG: prod.addedSugarG,
                saturatedFatG: prod.saturatedFatG,
                sodiumMg: prod.sodiumMg,
                cholesterolMg: prod.cholesterolMg,
                grams: prod.servingWeightGrams,
              },
              mult.servings,
            )
            baseMacros = {
              calories: scaled.calories,
              proteinG: scaled.proteinG,
              carbsG: scaled.carbsG,
              fatG: scaled.fatG,
              fiberG: scaled.fiberG,
              sugarG: scaled.sugarG ?? 0,
              addedSugarG: scaled.addedSugarG,
              saturatedFatG: scaled.saturatedFatG ?? 0,
              sodiumMg: scaled.sodiumMg,
              cholesterolMg: scaled.cholesterolMg ?? 0,
            }
          }

          const itemLocks: UserMacroLocks = {
            ...constraintsToUserMacroLocks(
              extractUserStatedConstraints(item.rawText ?? item.name),
              'utterance',
            ),
            ...(item.userLocksJson ?? {}),
          }
          const reconciled = reconcileComponentMacros(baseMacros, itemLocks, {
            quantity: item.quantity,
            productId: prod?.id ?? null,
            productName: prod ? (prod.brand ? `${prod.brand} ${prod.name}` : prod.name) : item.name,
          })

          return {
            sortOrder: idx,
            productId: prod?.id ?? null,
            recipeIngredientId: item.recipeIngredientId ?? null,
            name: item.name,
            canonicalKey: item.canonicalKey?.trim().toLowerCase() || normalizeCanonicalIngredientKey(item.name) || null,
            rawText: item.rawText ?? item.name,
            quantity: item.quantity,
            unit: item.unit ?? 'serving',
            servings: servings > 0 ? servings : 1,
            grams,
            calories: reconciled.effectiveMacros.calories,
            proteinG: reconciled.effectiveMacros.proteinG,
            carbsG: reconciled.effectiveMacros.carbsG,
            fatG: reconciled.effectiveMacros.fatG,
            fiberG: reconciled.effectiveMacros.fiberG,
            sugarG: reconciled.effectiveMacros.sugarG,
            addedSugarG: reconciled.effectiveMacros.addedSugarG,
            saturatedFatG: reconciled.effectiveMacros.saturatedFatG,
            sodiumMg: reconciled.effectiveMacros.sodiumMg,
            cholesterolMg: reconciled.effectiveMacros.cholesterolMg,
            enrichmentStatus: item.enrichmentStatus ?? (prod ? 'verified' : shouldQueue ? 'queued' : 'estimated'),
            matchConfidence: item.matchConfidence ?? (prod ? 'high' : 'medium'),
            isAmbiguous: Boolean(item.isAmbiguous),
            ambiguityReason: item.ambiguityReason ?? null,
            clarifyingQuestion: item.clarifyingQuestion ?? null,
            officialLabelMacrosJson: reconciled.officialLabelNotice,
            userLocksJson: reconciled.userLocks,
            notes: item.notes ?? null,
          }
        },
      )

      const parentLocks = body.userLocksJson ?? {}
      const rollup = recomputeFoodLogRollup(
        { servings: body.servings, userLocksJson: parentLocks },
        normalizedItems.map((it) => ({
          quantity: it.quantity ?? 1,
          unit: it.unit,
          servings: it.servings ?? 1,
          grams: it.grams ?? null,
          calories: it.calories ?? 0,
          proteinG: it.proteinG ?? 0,
          carbsG: it.carbsG ?? 0,
          fatG: it.fatG ?? 0,
          fiberG: it.fiberG ?? 0,
          sugarG: it.sugarG ?? 0,
          addedSugarG: it.addedSugarG ?? 0,
          saturatedFatG: it.saturatedFatG ?? 0,
          sodiumMg: it.sodiumMg ?? 0,
          cholesterolMg: it.cholesterolMg ?? 0,
          isAmbiguous: Boolean(it.isAmbiguous),
          userLocksJson: it.userLocksJson,
        })),
      )

      const enrichmentStatus = shouldQueue
        ? 'queued'
        : (body.enrichmentStatus ?? (rollup.hasAmbiguousItems ? 'needs_confirm' : 'verified'))

      const created = await db.transaction(async (tx) => {
        const [logRow] = await tx
          .insert(foodLogs)
          .values({
            householdId,
            memberId: member.id,
            logDate,
            mealSlot: inferredSlot,
            ...(effectiveLoggedAt ? { loggedAt: effectiveLoggedAt } : {}),
            productId: null,
            recipeId: body.recipeId ?? null,
            captureGroupId: body.captureGroupId ?? null,
            captureGroupIndex: body.captureGroupIndex ?? null,
            entryKind: body.entryKind ?? 'meal',
            title: body.title,
            rawInputText: body.rawInputText ?? null,
            photoUrl: body.photoUrl ?? null,
            captureMethod: body.captureMethod,
            enrichmentStatus,
            enrichmentNotes: body.enrichmentNotes ?? null,
            calibrationJson: body.calibrationJson ?? null,
            servings: body.servings,
            grams: rollup.effectiveMacros.grams,
            calories: rollup.effectiveMacros.calories,
            proteinG: rollup.effectiveMacros.proteinG,
            carbsG: rollup.effectiveMacros.carbsG,
            fatG: rollup.effectiveMacros.fatG,
            fiberG: rollup.effectiveMacros.fiberG,
            sugarG: rollup.effectiveMacros.sugarG,
            addedSugarG: rollup.effectiveMacros.addedSugarG,
            saturatedFatG: rollup.effectiveMacros.saturatedFatG,
            sodiumMg: rollup.effectiveMacros.sodiumMg,
            cholesterolMg: rollup.effectiveMacros.cholesterolMg,
            userLocksJson: parentLocks,
            computedMacrosJson: rollup.computedMacros,
            hasAmbiguousItems: rollup.hasAmbiguousItems,
          })
          .returning()

        if (logRow) {
          await tx.insert(foodLogItems).values(
            normalizedItems.map((it) => ({
              ...it,
              foodLogId: logRow.id,
            })),
          )
        }
        return logRow!
      })

      if (shouldQueue) {
        triggerSolidifyAsync(created.id, {
          householdId,
          memberId: member.id,
          scope: householdScope(householdId),
          title: (body.rawInputText || body.title).trim().slice(0, 80),
        })
      }

      const hydrated = await hydrateSingleFoodLog(db, created)
      try {
        await awardMemberXp({
          db,
          householdId,
          memberId: member.id,
          eventKey: `meal:${created.id}`,
          category: 'meal',
          xpDelta: 15,
          coinsDelta: 5,
          label: `Logged ${created.title}`,
          activityDate: logDate,
        })
      } catch {
        // non-fatal XP hook
      }
      return apiOk({ log: hydrated, solidifyQueued: shouldQueue }, 201)
    }

    // --- PATH 3: Standalone Product, Manual Entry, or Queued Capture ---
    let activeProduct: typeof products.$inferSelect | null = null
    if (body.productId) {
      // Strictly reject quarantined / archived products (`400 PRODUCT_NOT_ACTIVE`)
      activeProduct = await assertActiveProduct(db, body.productId, householdId)
    }

    let calories = body.calories ?? 0
    let proteinG = body.proteinG ?? 0
    let carbsG = body.carbsG ?? 0
    let fatG = body.fatG ?? 0
    let fiberG = body.fiberG ?? 0
    let sugarG = body.sugarG ?? 0
    let addedSugarG = body.addedSugarG ?? 0
    let saturatedFatG = body.saturatedFatG ?? 0
    let sodiumMg = body.sodiumMg ?? 0
    let cholesterolMg = body.cholesterolMg ?? 0
    let grams = body.grams ?? null

    const macrosProvided =
      body.calories !== undefined ||
      body.proteinG !== undefined ||
      body.carbsG !== undefined ||
      body.fatG !== undefined

    if (macrosProvided && body.macroInputMode === 'per_serving' && body.servings !== 1) {
      const totals = computeTotalsFromPerServing(
        { calories, proteinG, carbsG, fatG, fiberG, sugarG, addedSugarG, saturatedFatG, sodiumMg, cholesterolMg, grams },
        body.servings,
      )
      calories = totals.calories
      proteinG = totals.proteinG
      carbsG = totals.carbsG
      fatG = totals.fatG
      fiberG = totals.fiberG
      sugarG = totals.sugarG ?? 0
      addedSugarG = totals.addedSugarG
      saturatedFatG = totals.saturatedFatG ?? 0
      sodiumMg = totals.sodiumMg
      cholesterolMg = totals.cholesterolMg ?? 0
      grams = totals.grams
    }

    if (activeProduct && !macrosProvided) {
      const multiplier =
        body.grams && activeProduct.servingWeightGrams > 0
          ? body.grams / activeProduct.servingWeightGrams
          : body.servings
      const scaled = scaleMacros(
        {
          calories: activeProduct.calories,
          proteinG: activeProduct.proteinG,
          carbsG: activeProduct.carbsG,
          fatG: activeProduct.fatG,
          fiberG: activeProduct.fiberG,
          sugarG: activeProduct.sugarG,
          addedSugarG: activeProduct.addedSugarG,
          saturatedFatG: activeProduct.saturatedFatG,
          sodiumMg: activeProduct.sodiumMg,
          cholesterolMg: activeProduct.cholesterolMg,
        },
        multiplier,
      )
      calories = scaled.calories
      proteinG = scaled.proteinG
      carbsG = scaled.carbsG
      fatG = scaled.fatG
      fiberG = scaled.fiberG
      sugarG = scaled.sugarG
      addedSugarG = scaled.addedSugarG
      saturatedFatG = scaled.saturatedFatG
      sodiumMg = scaled.sodiumMg
      cholesterolMg = scaled.cholesterolMg
      if (grams === null && activeProduct.servingWeightGrams > 0) {
        grams = Math.round(activeProduct.servingWeightGrams * body.servings * 10) / 10
      }
    }

    const rawCaptureText = body.rawInputText ?? (shouldQueue ? body.title : null)

    // Pre-extract structured `userLocksJson` on single-item captures (for compound multi-item captures,
    // keep constraints in `rawInputText` so Stage 0+A+C binds them onto the exact component/sibling
    // instead of polluting parent meal total!).
    let userLocksJson: UserMacroLocks = { ...(body.userLocksJson ?? {}) }
    if (shouldQueue && rawCaptureText && Object.keys(userLocksJson).length === 0) {
      const preview = heuristicDecomposeCapture(rawCaptureText)
      const isSingleItem =
        preview.classification === 'single_product' &&
        preview.entries.length === 1 &&
        preview.entries[0]!.components.length <= 1
      if (isSingleItem) {
        const extracted = extractUserStatedConstraints(rawCaptureText)
        if (extracted.length > 0) {
          userLocksJson = constraintsToUserMacroLocks(extracted, 'utterance')
        }
      }
    }

    const entryKind =
      body.entryKind ??
      (activeProduct ? 'product' : body.recipeId ? 'recipe' : 'quick_manual')
    const enrichmentStatus = shouldQueue ? 'queued' : (body.enrichmentStatus ?? 'verified')

    const [created] = await db
      .insert(foodLogs)
      .values({
        householdId,
        memberId: member.id,
        logDate,
        mealSlot: inferredSlot,
        ...(effectiveLoggedAt ? { loggedAt: effectiveLoggedAt } : {}),
        productId: activeProduct?.id ?? null,
        recipeId: body.recipeId ?? null,
        captureGroupId: body.captureGroupId ?? null,
        captureGroupIndex: body.captureGroupIndex ?? null,
        entryKind,
        title: body.title,
        rawInputText: rawCaptureText,
        photoUrl: body.photoUrl ?? null,
        captureMethod: body.captureMethod,
        enrichmentStatus,
        enrichmentNotes: body.enrichmentNotes ?? null,
        calibrationJson: body.calibrationJson ?? null,
        servings: body.servings,
        grams,
        calories,
        proteinG,
        carbsG,
        fatG,
        fiberG,
        sugarG,
        addedSugarG,
        saturatedFatG,
        sodiumMg,
        cholesterolMg,
        userLocksJson,
      })
      .returning()

    if (shouldQueue && created) {
      triggerSolidifyAsync(created.id, {
        householdId,
        memberId: member.id,
        scope: householdScope(householdId),
        title: (rawCaptureText || body.title).trim().slice(0, 80),
      })
    }

    const hydrated = await hydrateSingleFoodLog(db, created!)
    if (created) {
      try {
        await awardMemberXp({
          db,
          householdId,
          memberId: member.id,
          eventKey: `meal:${created.id}`,
          category: 'meal',
          xpDelta: 15,
          coinsDelta: 5,
          label: `Logged ${created.title}`,
          activityDate: logDate,
        })
      } catch {
        // non-fatal XP hook
      }
    }

    return apiOk(
      {
        log: hydrated,
        solidifyQueued: shouldQueue,
      },
      201,
    )
  } catch (err) {
    return handleApiError(err, 'POST /api/logs')
  }
}
