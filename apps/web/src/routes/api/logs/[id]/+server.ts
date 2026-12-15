import type { RequestHandler } from './$types'
import { foodLogItems, foodLogs, householdMembers, products, type UserMacroLocks } from '@meal-plan/db'
import {
  LockableNutritionFieldSchema,
  recomputeFoodLogRollup,
  rescaleMacrosForServings,
  scaleMacros,
  scaleMealItemsForServings,
} from '@meal-plan/domain'
import { and, asc, eq } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { assertActiveProduct } from '$lib/server/auth-guards'
import { getDb } from '$lib/server/db'
import {
  applyLocksToStandaloneMacros,
  computeDirtyUpdatedLocks,
  hydrateSingleFoodLog,
} from '$lib/server/food-logs'
import { ApiError, apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

const UpdateFoodLogSchema = z.object({
  memberId: z.string().uuid().optional(),
  logDate: z.string().regex(ISO_DATE_RE, 'logDate must be YYYY-MM-DD').optional(),
  loggedAt: z.string().datetime({ offset: true }).optional(),
  mealSlot: z.enum(['breakfast', 'lunch', 'dinner', 'snack', 'drink']).optional(),
  productId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1).max(300).optional(),
  rawInputText: z.string().max(4000).nullable().optional(),
  enrichmentStatus: z
    .enum(['verified', 'queued', 'researching', 'needs_confirm', 'estimated'])
    .optional(),
  enrichmentNotes: z.string().max(4000).nullable().optional(),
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
  recalculateFromProduct: z.boolean().optional(),
  /**
   * When servings change and macros were not explicitly supplied, proportionally rescale the
   * stored totals (and grams), or scale unlocked meal items. Defaults to true.
   */
  rescaleOnServingChange: z.boolean().optional(),
  /** Explicit fields to lock (in addition to genuinely changed macro fields). */
  lockFields: z.array(LockableNutritionFieldSchema).optional(),
  lockMode: z.enum(['total', 'per_unit']).optional(),
  /** Remove locks from specific fields. */
  unlockFields: z.array(LockableNutritionFieldSchema).optional(),
  /** Clear all user locks on this log. */
  clearLocks: z.boolean().optional(),
  /** Switch to the stored `officialLabelMacrosJson` values and unlock those fields. */
  acceptOfficialLabel: z.boolean().optional(),
})

export const GET: RequestHandler = async ({ locals, params }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid food log ID')

    const db = getDb()
    const [log] = await db
      .select()
      .from(foodLogs)
      .where(and(eq(foodLogs.id, params.id), eq(foodLogs.householdId, householdId)))
      .limit(1)

    if (!log) throw new ApiError(404, 'Food log entry not found')
    const hydrated = await hydrateSingleFoodLog(db, log)
    return apiOk({ log: hydrated })
  } catch (err) {
    return handleApiError(err, 'GET /api/logs/[id]')
  }
}

export const PATCH: RequestHandler = async ({ locals, params, request }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid food log ID')
    const body = await parseJsonBody(request, UpdateFoodLogSchema)
    const db = getDb()

    const [existing] = await db
      .select()
      .from(foodLogs)
      .where(and(eq(foodLogs.id, params.id), eq(foodLogs.householdId, householdId)))
      .limit(1)

    if (!existing) throw new ApiError(404, 'Food log entry not found')

    if (body.memberId && body.memberId !== existing.memberId) {
      const [member] = await db
        .select({ id: householdMembers.id })
        .from(householdMembers)
        .where(
          and(
            eq(householdMembers.id, body.memberId),
            eq(householdMembers.householdId, householdId),
          ),
        )
        .limit(1)
      if (!member) throw new ApiError(404, 'Target household member not found')
    }

    // Block attaching a non-active product on swap (`400 PRODUCT_NOT_ACTIVE`)
    if (body.productId !== undefined && body.productId !== null && body.productId !== existing.productId) {
      await assertActiveProduct(db, body.productId, householdId)
    }

    const updatedRow = await db.transaction(async (tx) => {
      const [lockedExisting] = await tx
        .select()
        .from(foodLogs)
        .where(and(eq(foodLogs.id, params.id), eq(foodLogs.householdId, householdId)))
        .for('update')
        .limit(1)

      if (!lockedExisting) throw new ApiError(404, 'Food log entry not found')

      const existingItems = await tx
        .select()
        .from(foodLogItems)
        .where(eq(foodLogItems.foodLogId, lockedExisting.id))
        .orderBy(asc(foodLogItems.sortOrder))

      const now = new Date()
      const updates: Partial<typeof foodLogs.$inferInsert> = {
        updatedAt: now,
      }

      if (body.memberId !== undefined) updates.memberId = body.memberId
      if (body.logDate !== undefined) updates.logDate = body.logDate
      if (body.loggedAt !== undefined) {
        const dt = new Date(body.loggedAt)
        if (!Number.isNaN(dt.getTime())) updates.loggedAt = dt
      }
      if (body.mealSlot !== undefined) updates.mealSlot = body.mealSlot
      if (body.productId !== undefined) updates.productId = body.productId
      if (body.title !== undefined) updates.title = body.title
      if (body.rawInputText !== undefined) updates.rawInputText = body.rawInputText
      if (body.enrichmentStatus !== undefined) updates.enrichmentStatus = body.enrichmentStatus
      if (body.enrichmentNotes !== undefined) updates.enrichmentNotes = body.enrichmentNotes
      if (body.servings !== undefined) updates.servings = body.servings
      if (body.grams !== undefined) updates.grams = body.grams

      const nextServings = body.servings ?? lockedExisting.servings
      const servingsChanged =
        body.servings !== undefined &&
        Math.abs(body.servings - lockedExisting.servings) > 0.001

      // 1. Accept Official Label shortcut (`acceptOfficialLabel: true`)
      if (body.acceptOfficialLabel && lockedExisting.officialLabelMacrosJson) {
        const notice = lockedExisting.officialLabelMacrosJson
        const nextLocks: UserMacroLocks = { ...(lockedExisting.userLocksJson ?? {}) }
        for (const f of notice.userLockedFields ?? []) {
          delete nextLocks[f]
        }
        delete nextLocks.calories
        delete nextLocks.proteinG
        delete nextLocks.carbsG
        delete nextLocks.fatG
        updates.calories = notice.labelCalories
        updates.proteinG = notice.labelProteinG
        updates.carbsG = notice.labelCarbsG
        updates.fatG = notice.labelFatG
        if (notice.labelFiberG !== undefined) updates.fiberG = notice.labelFiberG
        if (notice.labelSugarG !== undefined) updates.sugarG = notice.labelSugarG
        if (notice.labelAddedSugarG !== undefined) updates.addedSugarG = notice.labelAddedSugarG
        if (notice.labelSaturatedFatG !== undefined) updates.saturatedFatG = notice.labelSaturatedFatG
        if (notice.labelSodiumMg !== undefined) updates.sodiumMg = notice.labelSodiumMg
        if (notice.labelCholesterolMg !== undefined) updates.cholesterolMg = notice.labelCholesterolMg
        updates.userLocksJson = nextLocks
        updates.officialLabelMacrosJson = null

        const [saved] = await tx
          .update(foodLogs)
          .set(updates)
          .where(eq(foodLogs.id, lockedExisting.id))
          .returning()
        return saved!
      }

      const explicitMacros =
        body.calories !== undefined ||
        body.proteinG !== undefined ||
        body.carbsG !== undefined ||
        body.fatG !== undefined ||
        body.fiberG !== undefined ||
        body.sugarG !== undefined ||
        body.addedSugarG !== undefined ||
        body.saturatedFatG !== undefined ||
        body.sodiumMg !== undefined ||
        body.cholesterolMg !== undefined

      // Dirty-only lock update: ONLY lock explicitly listed lockFields or genuinely changed macro fields!
      const nextLocks = computeDirtyUpdatedLocks({
        existingLocks: lockedExisting.userLocksJson,
        existingValues: {
          calories: lockedExisting.calories,
          proteinG: lockedExisting.proteinG,
          carbsG: lockedExisting.carbsG,
          fatG: lockedExisting.fatG,
          fiberG: lockedExisting.fiberG,
          sugarG: lockedExisting.sugarG,
          addedSugarG: lockedExisting.addedSugarG,
          saturatedFatG: lockedExisting.saturatedFatG,
          sodiumMg: lockedExisting.sodiumMg,
          cholesterolMg: lockedExisting.cholesterolMg,
          grams: lockedExisting.grams,
        },
        incomingPatch: {
          calories: body.calories,
          proteinG: body.proteinG,
          carbsG: body.carbsG,
          fatG: body.fatG,
          fiberG: body.fiberG,
          sugarG: body.sugarG,
          addedSugarG: body.addedSugarG,
          saturatedFatG: body.saturatedFatG,
          sodiumMg: body.sodiumMg,
          cholesterolMg: body.cholesterolMg,
          grams: body.grams,
        },
        unitCount: nextServings,
        lockFields: body.lockFields,
        lockMode: body.lockMode,
        unlockFields: body.unlockFields,
        clearLocks: body.clearLocks,
      })
      updates.userLocksJson = nextLocks

      // 2. Composed meal (`existingItems.length > 0`): rescale unlocked items cleanly (scaling `per_unit` locks!)
      if (existingItems.length > 0 && !explicitMacros) {
        let itemsForRollup = existingItems
        if (servingsChanged && body.rescaleOnServingChange !== false && lockedExisting.servings > 0) {
          const scaledItems = scaleMealItemsForServings(existingItems, lockedExisting.servings, nextServings)
          for (const si of scaledItems) {
            await tx
              .update(foodLogItems)
              .set({
                quantity: si.quantity,
                servings: si.servings,
                grams: si.grams,
                calories: si.calories,
                proteinG: si.proteinG,
                carbsG: si.carbsG,
                fatG: si.fatG,
                fiberG: si.fiberG,
                sugarG: si.sugarG,
                addedSugarG: si.addedSugarG,
                saturatedFatG: si.saturatedFatG,
                sodiumMg: si.sodiumMg,
                cholesterolMg: si.cholesterolMg,
                updatedAt: now,
              })
              .where(eq(foodLogItems.id, si.id))
          }
          itemsForRollup = scaledItems
        }

        // Recompute parent rollup if servings changed or locks were cleared/unlocked
        if (servingsChanged || body.clearLocks || (body.unlockFields && body.unlockFields.length > 0)) {
          const rollup = recomputeFoodLogRollup(
            { servings: nextServings, userLocksJson: nextLocks },
            itemsForRollup,
          )
          updates.calories = rollup.effectiveMacros.calories
          updates.proteinG = rollup.effectiveMacros.proteinG
          updates.carbsG = rollup.effectiveMacros.carbsG
          updates.fatG = rollup.effectiveMacros.fatG
          updates.fiberG = rollup.effectiveMacros.fiberG
          updates.sugarG = rollup.effectiveMacros.sugarG
          updates.addedSugarG = rollup.effectiveMacros.addedSugarG
          updates.saturatedFatG = rollup.effectiveMacros.saturatedFatG
          updates.sodiumMg = rollup.effectiveMacros.sodiumMg
          updates.cholesterolMg = rollup.effectiveMacros.cholesterolMg
          if (body.grams === undefined) updates.grams = rollup.effectiveMacros.grams
          updates.computedMacrosJson = rollup.computedMacros
          updates.hasAmbiguousItems = rollup.hasAmbiguousItems
        }
      } else {
        // 3. Standalone entry rescale (Product or Manual)
        const targetProductId =
          body.productId !== undefined ? body.productId : lockedExisting.productId
        const portionChanged = servingsChanged || body.grams !== undefined

        let activeProdForRescale: typeof products.$inferSelect | null = null
        if (targetProductId && !explicitMacros && (body.recalculateFromProduct || portionChanged)) {
          const [prod] = await tx
            .select()
            .from(products)
            .where(eq(products.id, targetProductId))
            .limit(1)
          // Legacy quarantined/archived product logs are treated as MANUAL on rescale!
          if (prod && prod.status === 'active') {
            activeProdForRescale = prod
          }
        }

        if (activeProdForRescale) {
          const nextGrams = body.grams !== undefined ? body.grams : lockedExisting.grams
          const multiplier =
            body.grams !== undefined && nextGrams !== null && activeProdForRescale.servingWeightGrams > 0
              ? nextGrams / activeProdForRescale.servingWeightGrams
              : nextServings

          const scaledRaw = scaleMacros(
            {
              calories: activeProdForRescale.calories,
              proteinG: activeProdForRescale.proteinG,
              carbsG: activeProdForRescale.carbsG,
              fatG: activeProdForRescale.fatG,
              fiberG: activeProdForRescale.fiberG,
              sugarG: activeProdForRescale.sugarG,
              addedSugarG: activeProdForRescale.addedSugarG,
              saturatedFatG: activeProdForRescale.saturatedFatG,
              sodiumMg: activeProdForRescale.sodiumMg,
              cholesterolMg: activeProdForRescale.cholesterolMg,
            },
            multiplier,
          )
          const effective = applyLocksToStandaloneMacros(
            {
              ...scaledRaw,
              grams:
                body.grams !== undefined
                  ? nextGrams
                  : activeProdForRescale.servingWeightGrams > 0
                    ? Math.round(activeProdForRescale.servingWeightGrams * multiplier * 10) / 10
                    : lockedExisting.grams,
            },
            nextLocks,
            nextServings,
          )
          updates.calories = effective.calories
          updates.proteinG = effective.proteinG
          updates.carbsG = effective.carbsG
          updates.fatG = effective.fatG
          updates.fiberG = effective.fiberG
          updates.sugarG = effective.sugarG ?? 0
          updates.addedSugarG = effective.addedSugarG
          updates.saturatedFatG = effective.saturatedFatG ?? 0
          updates.sodiumMg = effective.sodiumMg
          updates.cholesterolMg = effective.cholesterolMg ?? 0
          if (body.grams === undefined) updates.grams = effective.grams
        } else if (
          !explicitMacros &&
          body.rescaleOnServingChange !== false &&
          servingsChanged &&
          lockedExisting.servings > 0
        ) {
          // Manual entry (or legacy quarantined product log treated as manual!)
          const scaledRaw = rescaleMacrosForServings(
            {
              calories: lockedExisting.calories,
              proteinG: lockedExisting.proteinG,
              carbsG: lockedExisting.carbsG,
              fatG: lockedExisting.fatG,
              fiberG: lockedExisting.fiberG,
              sugarG: lockedExisting.sugarG,
              addedSugarG: lockedExisting.addedSugarG,
              saturatedFatG: lockedExisting.saturatedFatG,
              sodiumMg: lockedExisting.sodiumMg,
              cholesterolMg: lockedExisting.cholesterolMg,
              grams: lockedExisting.grams,
            },
            lockedExisting.servings,
            nextServings,
          )
          const effective = applyLocksToStandaloneMacros(scaledRaw, nextLocks, nextServings)
          updates.calories = effective.calories
          updates.proteinG = effective.proteinG
          updates.carbsG = effective.carbsG
          updates.fatG = effective.fatG
          updates.fiberG = effective.fiberG
          updates.sugarG = effective.sugarG ?? 0
          updates.addedSugarG = effective.addedSugarG
          updates.saturatedFatG = effective.saturatedFatG ?? 0
          updates.sodiumMg = effective.sodiumMg
          updates.cholesterolMg = effective.cholesterolMg ?? 0
          if (body.grams === undefined) updates.grams = effective.grams
        }
      }

      if (body.calories !== undefined) updates.calories = body.calories
      if (body.proteinG !== undefined) updates.proteinG = body.proteinG
      if (body.carbsG !== undefined) updates.carbsG = body.carbsG
      if (body.fatG !== undefined) updates.fatG = body.fatG
      if (body.fiberG !== undefined) updates.fiberG = body.fiberG
      if (body.sugarG !== undefined) updates.sugarG = body.sugarG
      if (body.addedSugarG !== undefined) updates.addedSugarG = body.addedSugarG
      if (body.saturatedFatG !== undefined) updates.saturatedFatG = body.saturatedFatG
      if (body.sodiumMg !== undefined) updates.sodiumMg = body.sodiumMg
      if (body.cholesterolMg !== undefined) updates.cholesterolMg = body.cholesterolMg

      const [saved] = await tx
        .update(foodLogs)
        .set(updates)
        .where(and(eq(foodLogs.id, lockedExisting.id), eq(foodLogs.householdId, householdId)))
        .returning()
      return saved!
    })

    const hydrated = await hydrateSingleFoodLog(db, updatedRow)
    return apiOk({ log: hydrated })
  } catch (err) {
    return handleApiError(err, 'PATCH /api/logs/[id]')
  }
}

/** PUT is accepted as an alias of PATCH (partial update semantics). */
export const PUT: RequestHandler = (event) => PATCH(event)

export const DELETE: RequestHandler = async ({ locals, params }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid food log ID')

    const deleted = await getDb()
      .delete(foodLogs)
      .where(and(eq(foodLogs.id, params.id), eq(foodLogs.householdId, householdId)))
      .returning({ id: foodLogs.id })

    if (deleted.length === 0) throw new ApiError(404, 'Food log entry not found')
    return apiOk({ deletedId: params.id })
  } catch (err) {
    return handleApiError(err, 'DELETE /api/logs/[id]')
  }
}
