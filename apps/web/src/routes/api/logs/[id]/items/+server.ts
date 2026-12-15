import type { RequestHandler } from './$types'
import { foodLogItems, foodLogs } from '@meal-plan/db'
import {
  UserMacroLocksSchema,
  constraintsToUserMacroLocks,
  extractUserStatedConstraints,
  multiplyServingMacros,
  normalizeCanonicalIngredientKey,
  reconcileComponentMacros,
  resolveProductServingMultiplier,
  type UserMacroLocks,
} from '@meal-plan/domain'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { assertActiveProduct } from '$lib/server/auth-guards'
import { getDb } from '$lib/server/db'
import {
  hydrateSingleFoodLog,
  materializeStandaloneLogAsItemZero,
  recomputeAndPersistLogRollup,
} from '$lib/server/food-logs'
import { ApiError, apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'

const AddFoodLogItemSchema = z.object({
  productId: z.string().uuid().nullable().optional(),
  recipeIngredientId: z.string().uuid().nullable().optional(),
  name: z.string().trim().min(1, 'Item name is required').max(250),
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
    return apiOk({ items: hydrated.items, log: hydrated })
  } catch (err) {
    return handleApiError(err, 'GET /api/logs/[id]/items')
  }
}

export const POST: RequestHandler = async ({ locals, params, request }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid food log ID')
    const body = await parseJsonBody(request, AddFoodLogItemSchema)
    const db = getDb()

    // Reject quarantined/archived products upfront (`400 PRODUCT_NOT_ACTIVE`)
    const activeProduct = body.productId
      ? await assertActiveProduct(db, body.productId, householdId)
      : null

    const txResult = await db.transaction(async (tx) => {
      const [lockedLog] = await tx
        .select()
        .from(foodLogs)
        .where(and(eq(foodLogs.id, params.id), eq(foodLogs.householdId, householdId)))
        .for('update')
        .limit(1)

      if (!lockedLog) throw new ApiError(404, 'Food log entry not found')

      // CRITICAL P0 FIX: If this log is a standalone product/manual row with 0 items,
      // materialize it as row #0 BEFORE inserting the new item as row #1!
      const { materialized, existingItemCount } = await materializeStandaloneLogAsItemZero(tx, lockedLog)

      const explicitMacros =
        body.calories !== undefined ||
        body.proteinG !== undefined ||
        body.carbsG !== undefined ||
        body.fatG !== undefined

      let baseMacros = {
        calories: body.calories ?? 0,
        proteinG: body.proteinG ?? 0,
        carbsG: body.carbsG ?? 0,
        fatG: body.fatG ?? 0,
        fiberG: body.fiberG ?? 0,
        sugarG: body.sugarG ?? 0,
        addedSugarG: body.addedSugarG ?? 0,
        saturatedFatG: body.saturatedFatG ?? 0,
        sodiumMg: body.sodiumMg ?? 0,
        cholesterolMg: body.cholesterolMg ?? 0,
      }
      let servings = body.servings ?? body.quantity
      let grams = body.grams ?? null

      if (activeProduct && !explicitMacros) {
        const mult = resolveProductServingMultiplier(
          activeProduct,
          body.quantity,
          body.unit,
          body.grams,
        )
        servings = mult.servings
        grams = mult.grams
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
          extractUserStatedConstraints(body.rawText ?? body.name),
          'utterance',
        ),
        ...(body.userLocksJson ?? {}),
      }

      const reconciled = reconcileComponentMacros(baseMacros, itemLocks, {
        quantity: body.quantity,
        productId: activeProduct?.id ?? null,
        productName: activeProduct
          ? activeProduct.brand
            ? `${activeProduct.brand} ${activeProduct.name}`
            : activeProduct.name
          : body.name,
      })

      const now = new Date()
      const [insertedItem] = await tx
        .insert(foodLogItems)
        .values({
          foodLogId: lockedLog.id,
          sortOrder: existingItemCount,
          productId: activeProduct?.id ?? null,
          recipeIngredientId: body.recipeIngredientId ?? null,
          name: body.name,
          canonicalKey:
            body.canonicalKey?.trim().toLowerCase() || normalizeCanonicalIngredientKey(body.name) || null,
          rawText: body.rawText ?? body.name,
          quantity: body.quantity,
          unit: body.unit ?? 'serving',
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
          enrichmentStatus: body.enrichmentStatus ?? (activeProduct ? 'verified' : 'estimated'),
          matchConfidence: body.matchConfidence ?? (activeProduct ? 'exact' : 'medium'),
          isAmbiguous: Boolean(body.isAmbiguous),
          ambiguityReason: body.ambiguityReason ?? null,
          clarifyingQuestion: body.clarifyingQuestion ?? null,
          officialLabelMacrosJson: reconciled.officialLabelNotice,
          userLocksJson: reconciled.userLocks,
          notes: body.notes ?? null,
          createdAt: now,
          updatedAt: now,
        })
        .returning()

      // Ensure parent entryKind is 'meal' (unless already 'recipe')
      if (lockedLog.entryKind !== 'recipe' && lockedLog.entryKind !== 'meal') {
        await tx
          .update(foodLogs)
          .set({ entryKind: 'meal', productId: null, updatedAt: now })
          .where(eq(foodLogs.id, lockedLog.id))
      }

      const { log: rolledUpLog } = await recomputeAndPersistLogRollup(tx, lockedLog.id)
      return { insertedItem: insertedItem!, rolledUpLog, materialized }
    })

    const hydrated = await hydrateSingleFoodLog(db, txResult.rolledUpLog)
    const hydratedItem = hydrated.items.find((i) => i.id === txResult.insertedItem.id) ?? txResult.insertedItem

    return apiOk(
      {
        item: hydratedItem,
        log: hydrated,
        items: hydrated.items,
        materializedStandalone: txResult.materialized,
      },
      201,
    )
  } catch (err) {
    return handleApiError(err, 'POST /api/logs/[id]/items')
  }
}
