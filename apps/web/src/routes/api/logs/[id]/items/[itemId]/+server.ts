import type { RequestHandler } from './$types'
import { foodLogItems, foodLogs, products, type UserMacroLocks } from '@meal-plan/db'
import {
  LockableNutritionFieldSchema,
  multiplyServingMacros,
  normalizeCanonicalIngredientKey,
  reconcileComponentMacros,
  resolveProductServingMultiplier,
  scaleSingleItemQuantity,
} from '@meal-plan/domain'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { assertActiveProduct } from '$lib/server/auth-guards'
import { getDb } from '$lib/server/db'
import {
  computeDirtyUpdatedLocks,
  hydrateSingleFoodLog,
  recomputeAndPersistLogRollup,
} from '$lib/server/food-logs'
import { ApiError, apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'

const UpdateFoodLogItemSchema = z.object({
  productId: z.string().uuid().nullable().optional(),
  name: z.string().trim().min(1).max(250).optional(),
  canonicalKey: z.string().trim().max(160).nullable().optional(),
  rawText: z.string().max(1000).nullable().optional(),
  quantity: z.number().positive().max(10000).optional(),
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
  clearAmbiguity: z.boolean().optional(),
  notes: z.string().max(1000).nullable().optional(),
  recalculateFromProduct: z.boolean().optional(),
  rescaleOnQuantityChange: z.boolean().optional(),
  lockFields: z.array(LockableNutritionFieldSchema).optional(),
  lockMode: z.enum(['total', 'per_unit']).optional(),
  unlockFields: z.array(LockableNutritionFieldSchema).optional(),
  clearLocks: z.boolean().optional(),
  acceptOfficialLabel: z.boolean().optional(),
})

export const PATCH: RequestHandler = async ({ locals, params, request }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    if (!isUuid(params.id) || !isUuid(params.itemId)) {
      throw new ApiError(400, 'Invalid food log or item ID')
    }
    const body = await parseJsonBody(request, UpdateFoodLogItemSchema)
    const db = getDb()

    // Enforce active-only product swap (`400 PRODUCT_NOT_ACTIVE`)
    let swappedProduct: typeof products.$inferSelect | null = null
    if (body.productId !== undefined && body.productId !== null) {
      swappedProduct = await assertActiveProduct(db, body.productId, householdId)
    }

    const txResult = await db.transaction(async (tx) => {
      // Lock parent log & verify household ownership
      const [parentLog] = await tx
        .select()
        .from(foodLogs)
        .where(and(eq(foodLogs.id, params.id), eq(foodLogs.householdId, householdId)))
        .for('update')
        .limit(1)

      if (!parentLog) throw new ApiError(404, 'Food log entry not found')

      // Verify strict `item.foodLogId === params.id` ownership
      const [existingItem] = await tx
        .select()
        .from(foodLogItems)
        .where(and(eq(foodLogItems.id, params.itemId), eq(foodLogItems.foodLogId, params.id)))
        .limit(1)

      if (!existingItem) throw new ApiError(404, 'Food log item not found')

      const now = new Date()
      const updates: Partial<typeof foodLogItems.$inferInsert> = {
        updatedAt: now,
      }

      if (body.name !== undefined) {
        updates.name = body.name
        if (body.canonicalKey === undefined) {
          updates.canonicalKey = normalizeCanonicalIngredientKey(body.name) || existingItem.canonicalKey
        }
      }
      if (body.canonicalKey !== undefined) {
        updates.canonicalKey = body.canonicalKey?.trim().toLowerCase() || null
      }
      if (body.rawText !== undefined) updates.rawText = body.rawText
      if (body.unit !== undefined) updates.unit = body.unit
      if (body.notes !== undefined) updates.notes = body.notes
      if (body.enrichmentStatus !== undefined) updates.enrichmentStatus = body.enrichmentStatus
      if (body.matchConfidence !== undefined) updates.matchConfidence = body.matchConfidence
      if (body.isAmbiguous !== undefined) updates.isAmbiguous = body.isAmbiguous
      if (body.ambiguityReason !== undefined) updates.ambiguityReason = body.ambiguityReason
      if (body.clarifyingQuestion !== undefined) updates.clarifyingQuestion = body.clarifyingQuestion

      if (body.clearAmbiguity) {
        updates.isAmbiguous = false
        updates.ambiguityReason = null
        updates.clarifyingQuestion = null
        if (body.enrichmentStatus === undefined) updates.enrichmentStatus = 'verified'
      }

      // 1. Accept Official Label shortcut
      if (body.acceptOfficialLabel && existingItem.officialLabelMacrosJson) {
        const notice = existingItem.officialLabelMacrosJson
        const nextLocks: UserMacroLocks = { ...(existingItem.userLocksJson ?? {}) }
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

        const [savedItem] = await tx
          .update(foodLogItems)
          .set(updates)
          .where(eq(foodLogItems.id, existingItem.id))
          .returning()

        const { log: rolledUpLog } = await recomputeAndPersistLogRollup(tx, parentLog.id)
        return { savedItem: savedItem!, rolledUpLog }
      }

      const nextQty = body.quantity ?? existingItem.quantity
      const nextUnit = body.unit !== undefined ? body.unit : existingItem.unit
      const nextGrams = body.grams !== undefined ? body.grams : existingItem.grams
      const qtyChanged = body.quantity !== undefined && Math.abs(body.quantity - existingItem.quantity) > 0.001
      const unitChanged = body.unit !== undefined && body.unit !== existingItem.unit
      const gramsChanged = body.grams !== undefined && body.grams !== existingItem.grams
      const productSwapped = body.productId !== undefined && body.productId !== existingItem.productId

      if (body.productId !== undefined) updates.productId = body.productId
      if (body.quantity !== undefined) updates.quantity = body.quantity
      if (body.servings !== undefined) updates.servings = body.servings
      if (body.grams !== undefined) updates.grams = body.grams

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

      // Dirty-only lock update on the item
      const nextLocks = computeDirtyUpdatedLocks({
        existingLocks: existingItem.userLocksJson,
        existingValues: {
          calories: existingItem.calories,
          proteinG: existingItem.proteinG,
          carbsG: existingItem.carbsG,
          fatG: existingItem.fatG,
          fiberG: existingItem.fiberG,
          sugarG: existingItem.sugarG,
          addedSugarG: existingItem.addedSugarG,
          saturatedFatG: existingItem.saturatedFatG,
          sodiumMg: existingItem.sodiumMg,
          cholesterolMg: existingItem.cholesterolMg,
          grams: existingItem.grams,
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
        unitCount: nextQty,
        lockFields: body.lockFields,
        lockMode: body.lockMode,
        unlockFields: body.unlockFields,
        clearLocks: body.clearLocks,
      })
      updates.userLocksJson = nextLocks

      // Resolve active product for swap or recalculation
      const targetProductId = body.productId !== undefined ? body.productId : existingItem.productId
      let activeProduct: typeof products.$inferSelect | null = swappedProduct
      if (!activeProduct && targetProductId && (body.recalculateFromProduct || unitChanged || gramsChanged || body.clearLocks || (body.unlockFields?.length ?? 0) > 0)) {
        const [p] = await tx.select().from(products).where(eq(products.id, targetProductId)).limit(1)
        if (p && p.status === 'active') activeProduct = p
      }

      if (activeProduct && !explicitMacros && (productSwapped || body.recalculateFromProduct || unitChanged || gramsChanged || body.clearLocks || (body.unlockFields?.length ?? 0) > 0)) {
        const mult = resolveProductServingMultiplier(
          activeProduct,
          nextQty,
          nextUnit,
          gramsChanged ? nextGrams : null,
        )
        const scaled = multiplyServingMacros(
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
            grams: activeProduct.servingWeightGrams,
          },
          mult.servings,
        )
        const cleanBrand = activeProduct.brand?.trim() ?? ''
        const cleanName = activeProduct.name.trim()
        const productName =
          cleanBrand && !cleanName.toLowerCase().startsWith(cleanBrand.toLowerCase())
            ? `${cleanBrand} ${cleanName}`
            : cleanName
        const reconciled = reconcileComponentMacros(scaled, nextLocks, {
          quantity: nextQty,
          productId: activeProduct.id,
          productName,
          sourceLabel: `${productName} (${activeProduct.servingSizeText})`,
        })

        updates.servings = mult.servings
        if (body.grams === undefined) updates.grams = mult.grams
        if (productSwapped && body.name === undefined) {
          updates.name = productName
          updates.canonicalKey = activeProduct.canonicalKey ?? normalizeCanonicalIngredientKey(productName)
        }
        if (productSwapped) {
          updates.isAmbiguous = false
          updates.ambiguityReason = null
          updates.clarifyingQuestion = null
          updates.enrichmentStatus = 'verified'
          updates.matchConfidence = 'exact'
        }
        updates.calories = reconciled.effectiveMacros.calories
        updates.proteinG = reconciled.effectiveMacros.proteinG
        updates.carbsG = reconciled.effectiveMacros.carbsG
        updates.fatG = reconciled.effectiveMacros.fatG
        updates.fiberG = reconciled.effectiveMacros.fiberG
        updates.sugarG = reconciled.effectiveMacros.sugarG
        updates.addedSugarG = reconciled.effectiveMacros.addedSugarG
        updates.saturatedFatG = reconciled.effectiveMacros.saturatedFatG
        updates.sodiumMg = reconciled.effectiveMacros.sodiumMg
        updates.cholesterolMg = reconciled.effectiveMacros.cholesterolMg
        updates.officialLabelMacrosJson = reconciled.officialLabelNotice
      } else if (qtyChanged && !explicitMacros && body.rescaleOnQuantityChange !== false) {
        // Scales `per_unit` locks cleanly (e.g. "100 kcal each" x 2 -> 3 slices = 300 kcal), preserves `total` locks!
        const scaled = scaleSingleItemQuantity(
          {
            ...existingItem,
            userLocksJson: nextLocks,
          },
          nextQty,
        )
        updates.quantity = scaled.quantity
        updates.servings = scaled.servings
        if (body.grams === undefined) updates.grams = scaled.grams
        updates.calories = scaled.calories
        updates.proteinG = scaled.proteinG
        updates.carbsG = scaled.carbsG
        updates.fatG = scaled.fatG
        updates.fiberG = scaled.fiberG
        updates.sugarG = scaled.sugarG
        updates.addedSugarG = scaled.addedSugarG
        updates.saturatedFatG = scaled.saturatedFatG
        updates.sodiumMg = scaled.sodiumMg
        updates.cholesterolMg = scaled.cholesterolMg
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

      const [savedItem] = await tx
        .update(foodLogItems)
        .set(updates)
        .where(and(eq(foodLogItems.id, existingItem.id), eq(foodLogItems.foodLogId, parentLog.id)))
        .returning()

      const { log: rolledUpLog } = await recomputeAndPersistLogRollup(tx, parentLog.id)
      return { savedItem: savedItem!, rolledUpLog }
    })

    const hydrated = await hydrateSingleFoodLog(db, txResult.rolledUpLog)
    const hydratedItem = hydrated.items.find((i) => i.id === txResult.savedItem.id) ?? txResult.savedItem

    return apiOk({ item: hydratedItem, log: hydrated })
  } catch (err) {
    return handleApiError(err, 'PATCH /api/logs/[id]/items/[itemId]')
  }
}

export const DELETE: RequestHandler = async ({ locals, params }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    if (!isUuid(params.id) || !isUuid(params.itemId)) {
      throw new ApiError(400, 'Invalid food log or item ID')
    }
    const db = getDb()

    const rolledUpLog = await db.transaction(async (tx) => {
      const [parentLog] = await tx
        .select()
        .from(foodLogs)
        .where(and(eq(foodLogs.id, params.id), eq(foodLogs.householdId, householdId)))
        .for('update')
        .limit(1)

      if (!parentLog) throw new ApiError(404, 'Food log entry not found')

      const deleted = await tx
        .delete(foodLogItems)
        .where(and(eq(foodLogItems.id, params.itemId), eq(foodLogItems.foodLogId, params.id)))
        .returning({ id: foodLogItems.id })

      if (deleted.length === 0) throw new ApiError(404, 'Food log item not found')

      const { log } = await recomputeAndPersistLogRollup(tx, parentLog.id)
      return log
    })

    const hydrated = await hydrateSingleFoodLog(db, rolledUpLog)
    return apiOk({ deletedItemId: params.itemId, log: hydrated })
  } catch (err) {
    return handleApiError(err, 'DELETE /api/logs/[id]/items/[itemId]')
  }
}
