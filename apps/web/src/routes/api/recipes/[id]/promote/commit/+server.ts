/**
 * POST /api/recipes/[id]/promote/commit
 *
 * STRICT COPY-ON-PROMOTE (Section 1 & Section 4.3 of cookbook-wiki-smart-meals.md):
 * NEVER flips household recipe `H1`'s `scope` in place!
 *
 * - `new_canonical` / `linked_variant`:
 *   1. Inserts a brand-new sanitized Global recipe `G1` (`scope = 'global'`,
 *      `householdId = NULL`, `originType = 'promoted'`, `memberTweaksJson = {}`,
 *      `sourceFoodLogId = NULL`, `estimatedCostPerServingCents = NULL`, rev #1).
 *   2. Inserts brand-free `recipe_ingredients` for `G1` (`defaultProductId = NULL`).
 *   3. Places `G1` into the `Global Official Cookbook` (`cookbook_recipes`).
 *   4. Keeps household recipe `H1` completely intact, setting ONLY `H1.canonicalRecipeId`.
 *   5. Clones `H1`'s `household_recipe_bindings` (for active products) onto `G1`'s ingredients.
 *   6. Records `recipe_promotions` audit row & syncs Meilisearch (clean Global doc).
 *
 * - `wiki_merge`:
 *   1. Acquires `SELECT ... FOR UPDATE` on target Global recipe `T`.
 *   2. Enforces optimistic concurrency (`expectedRevision` -> `409 REVISION_CONFLICT`).
 *   3. Appends user's edited wiki tip cleanly as a new immutable `recipe_revisions` row.
 *   4. Links `H1.canonicalRecipeId`, records `recipe_promotions`, syncs Meilisearch.
 */

import type { RequestHandler } from './$types'
import {
  cookbookRecipes,
  dishFamilies,
  householdRecipeBindings,
  products,
  recipeCategoryLinks,
  recipeIngredients,
  recipePromotions,
  recipeRevisions,
  recipes,
} from '@meal-plan/db'
import {
  computeRecipeFingerprint,
  isStapleIngredientKey,
  normalizeCanonicalIngredientKey,
} from '@meal-plan/domain'
import { and, asc, eq, isNull, sql } from 'drizzle-orm'
import { z } from 'zod'
import { assertAdultOrAdmin, requireHousehold } from '$lib/server/auth-guards'
import { getDb, syncRecipeToMeili } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'
import {
  ensureGlobalMasterCookbookTx,
  generateUniqueRecipeSlugTx,
  stripBrandsFromIngredientWeb,
  stripPossessiveTitleWeb,
} from '$lib/server/recipes'

const PromoteIngredientOverrideSchema = z.object({
  sourceIngredientId: z.string().uuid().nullable().optional(),
  sortOrder: z.number().int().min(0).optional(),
  groupName: z.string().trim().max(120).nullable().optional(),
  canonicalName: z.string().trim().min(1).max(240),
  canonicalKey: z.string().trim().max(120).optional(),
  quantity: z.number().positive().nullable().optional(),
  quantityMax: z.number().positive().nullable().optional(),
  unit: z.string().trim().max(60).nullable().optional(),
  amountText: z.string().trim().max(120).optional(),
  packageSizeText: z.string().trim().max(120).nullable().optional(),
  grams: z.number().min(0).nullable().optional(),
  prepNote: z.string().trim().max(240).nullable().optional(),
  isOptional: z.boolean().optional(),
  isStaple: z.boolean().optional(),
  fallbackCalories: z.number().min(0).optional(),
  fallbackProteinG: z.number().min(0).optional(),
  fallbackCarbsG: z.number().min(0).optional(),
  fallbackFatG: z.number().min(0).optional(),
  fallbackFiberG: z.number().min(0).optional(),
  fallbackSugarG: z.number().min(0).optional(),
  fallbackAddedSugarG: z.number().min(0).optional(),
  fallbackSaturatedFatG: z.number().min(0).optional(),
  fallbackSodiumMg: z.number().min(0).optional(),
  fallbackSource: z.string().trim().max(120).nullable().optional(),
})

const PromoteCommitSchema = z.object({
  decision: z.enum(['new_canonical', 'linked_variant', 'wiki_merge']),
  canonicalTitle: z.string().trim().min(1).max(240).optional(),
  summary: z.string().trim().max(1000).nullable().optional(),
  dishFamilyId: z.string().uuid().nullable().optional(),
  targetGlobalRecipeId: z.string().uuid().nullable().optional(),
  variantDiffSummary: z.string().trim().max(400).nullable().optional(),
  wikiMarkdown: z.string().max(40_000).optional(),
  wikiTipMarkdown: z.string().trim().max(12_000).optional(),
  expectedRevision: z.number().int().min(1).optional(),
  decisionReason: z.string().trim().max(800).nullable().optional(),
  ingredients: z.array(PromoteIngredientOverrideSchema).optional(),
  matchedCandidates: z.array(z.unknown()).optional(),
})

export const POST: RequestHandler = async ({ locals, params, request }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    if (!user.isAdmin) {
      await assertAdultOrAdmin(locals)
    }

    const sourceRecipeId = params.id
    if (!isUuid(sourceRecipeId)) {
      throw new ApiError(400, 'Invalid recipe ID', { code: 'INVALID_ID' })
    }

    const body = await parseJsonBody(request, PromoteCommitSchema)
    const db = getDb()

    // =========================================================================
    // PATH B: WIKI MERGE (FOR UPDATE + expectedRevision -> 409)
    // =========================================================================
    if (body.decision === 'wiki_merge') {
      if (!body.targetGlobalRecipeId) {
        throw new ApiError(400, 'targetGlobalRecipeId is required for wiki_merge', {
          code: 'MISSING_TARGET_GLOBAL',
        })
      }
      if (typeof body.expectedRevision !== 'number') {
        throw new ApiError(400, 'expectedRevision is required for wiki_merge', {
          code: 'MISSING_EXPECTED_REVISION',
        })
      }
      const tip = (body.wikiTipMarkdown ?? body.wikiMarkdown ?? '').trim()
      if (!tip) {
        throw new ApiError(400, 'wikiTipMarkdown is required for wiki_merge', {
          code: 'EMPTY_WIKI_TIP',
        })
      }

      const txResult = await db.transaction(async (tx) => {
        // Verify source household recipe ownership
        const [source] = await tx
          .select()
          .from(recipes)
          .where(and(eq(recipes.id, sourceRecipeId), isNull(recipes.archivedAt)))
          .limit(1)
        if (!source || source.householdId !== householdId) {
          throw new ApiError(404, 'Source household recipe not found', { code: 'NOT_FOUND' })
        }
        if (source.scope === 'global' || source.householdId === null) {
          throw new ApiError(400, 'Source recipe is already Global', { code: 'ALREADY_GLOBAL' })
        }

        // Acquire row-level lock FOR UPDATE on target Global recipe
        const [target] = await tx
          .select()
          .from(recipes)
          .where(
            and(
              eq(recipes.id, body.targetGlobalRecipeId!),
              eq(recipes.scope, 'global'),
              isNull(recipes.archivedAt),
            ),
          )
          .for('update')
          .limit(1)

        if (!target) {
          throw new ApiError(404, 'Target Global recipe not found', { code: 'TARGET_NOT_FOUND' })
        }

        if (target.currentRevision !== body.expectedRevision) {
          throw new ApiError(
            409,
            `Target Global recipe "${target.title}" was updated to revision ${target.currentRevision} (expected ${body.expectedRevision}). Reload and retry.`,
            {
              code: 'REVISION_CONFLICT',
              extra: {
                currentRevision: target.currentRevision,
                expectedRevision: body.expectedRevision,
                targetRecipeId: target.id,
              },
            },
          )
        }

        const now = new Date()
        const existingWiki = (target.wikiMarkdown ?? '').trim()
        const mergedWiki = existingWiki ? `${existingWiki}\n\n---\n\n${tip}` : tip
        const nextRev = target.currentRevision + 1

        const [updatedTarget] = await tx
          .update(recipes)
          .set({
            wikiMarkdown: mergedWiki,
            currentRevision: nextRev,
            updatedByUserId: user.id,
            updatedAt: now,
          })
          .where(eq(recipes.id, target.id))
          .returning()

        await tx.insert(recipeRevisions).values({
          recipeId: target.id,
          revisionNumber: nextRev,
          authorUserId: user.id,
          authorType: 'user',
          changeType: 'wiki_merge',
          summary: body.decisionReason?.trim() || `Merged wiki tip from "${source.title}"`,
          snapshotJson: {
            title: updatedTarget!.title,
            servings: updatedTarget!.servings,
            ingredients: updatedTarget!.ingredientsJson,
            stepsJson: updatedTarget!.stepsJson,
          },
          wikiMarkdown: mergedWiki,
          diffMetaJson: {
            mergedFromRecipeId: source.id,
            addedChars: tip.length,
          },
        })

        // Keep H1 intact as a household recipe; link H1.canonicalRecipeId to canonical root
        const canonicalRootId = target.canonicalRecipeId ?? target.id
        const [updatedSource] = await tx
          .update(recipes)
          .set({
            canonicalRecipeId: canonicalRootId,
            dishFamilyId: source.dishFamilyId ?? target.dishFamilyId ?? null,
            updatedByUserId: user.id,
            updatedAt: now,
          })
          .where(eq(recipes.id, source.id))
          .returning()

        const [promo] = await tx
          .insert(recipePromotions)
          .values({
            sourceRecipeId: source.id,
            sourceHouseholdId: householdId,
            initiatedByUserId: user.id,
            sourceFingerprint: source.ingredientFingerprint ?? null,
            matchedCandidatesJson: body.matchedCandidates ?? [],
            decision: 'wiki_merge',
            targetGlobalRecipeId: target.id,
            targetDishFamilyId: target.dishFamilyId ?? null,
            mergedRevisionNumber: nextRev,
            strippedLocalProductCount: 0,
            decisionReason: body.decisionReason ?? 'Merged variation notes into Global Wiki',
            decidedAt: now,
          })
          .returning()

        const globalCookbookId = await ensureGlobalMasterCookbookTx(tx)
        const famRow = updatedTarget!.dishFamilyId
          ? (
              await tx
                .select({ name: dishFamilies.name, path: dishFamilies.path })
                .from(dishFamilies)
                .where(eq(dishFamilies.id, updatedTarget!.dishFamilyId))
                .limit(1)
            )[0] ?? null
          : null

        return {
          globalRecipe: updatedTarget!,
          householdRecipe: updatedSource!,
          promotion: promo!,
          globalCookbookId,
          dishFamilyName: famRow?.name ?? null,
          dishFamilyPath: famRow?.path ?? null,
          mergedRevisionNumber: nextRev,
        }
      })

      void syncRecipeToMeili(txResult.globalRecipe, {
        cookbookIds: [txResult.globalCookbookId],
        dishFamilyName: txResult.dishFamilyName,
        dishFamilyPath: txResult.dishFamilyPath,
      })

      return apiOk({
        decision: 'wiki_merge',
        globalRecipe: txResult.globalRecipe,
        householdRecipe: txResult.householdRecipe,
        mergedRevisionNumber: txResult.mergedRevisionNumber,
        promotion: txResult.promotion,
      })
    }

    // =========================================================================
    // PATH A: NEW CANONICAL OR LINKED VARIANT (STRICT COPY-ON-PROMOTE)
    // =========================================================================
    if (body.decision === 'linked_variant' && !body.targetGlobalRecipeId) {
      throw new ApiError(400, 'targetGlobalRecipeId is required for linked_variant', {
        code: 'MISSING_TARGET_GLOBAL',
      })
    }

    const txResult = await db.transaction(async (tx) => {
      const [source] = await tx
        .select()
        .from(recipes)
        .where(and(eq(recipes.id, sourceRecipeId), isNull(recipes.archivedAt)))
        .limit(1)

      if (!source || source.householdId !== householdId) {
        throw new ApiError(404, 'Source household recipe not found', { code: 'NOT_FOUND' })
      }
      if (source.scope === 'global' || source.householdId === null) {
        throw new ApiError(400, 'Source recipe is already published in the Global Official Cookbook.', {
          code: 'ALREADY_GLOBAL',
        })
      }

      let canonicalParentId: string | null = null
      let inheritedDishFamilyId: string | null = null
      if (body.decision === 'linked_variant') {
        const [targetGlobal] = await tx
          .select()
          .from(recipes)
          .where(
            and(
              eq(recipes.id, body.targetGlobalRecipeId!),
              eq(recipes.scope, 'global'),
              isNull(recipes.archivedAt),
            ),
          )
          .limit(1)
        if (!targetGlobal) {
          throw new ApiError(404, 'Target Global canonical recipe not found', {
            code: 'TARGET_NOT_FOUND',
          })
        }
        canonicalParentId = targetGlobal.canonicalRecipeId ?? targetGlobal.id
        inheritedDishFamilyId = targetGlobal.dishFamilyId ?? null
      }

      let validDishFamilyId: string | null = null
      let dishFamilyName: string | null = null
      let dishFamilyPath: string | null = null
      const requestedFamilyId = body.dishFamilyId ?? source.dishFamilyId ?? inheritedDishFamilyId
      if (requestedFamilyId && isUuid(requestedFamilyId)) {
        const [fam] = await tx
          .select({ id: dishFamilies.id, name: dishFamilies.name, path: dishFamilies.path })
          .from(dishFamilies)
          .where(eq(dishFamilies.id, requestedFamilyId))
          .limit(1)
        if (fam) {
          validDishFamilyId = fam.id
          dishFamilyName = fam.name
          dishFamilyPath = fam.path
        }
      }

      const [sourceIngRows, sourceBindings] = await Promise.all([
        tx
          .select()
          .from(recipeIngredients)
          .where(eq(recipeIngredients.recipeId, source.id))
          .orderBy(asc(recipeIngredients.sortOrder)),
        tx
          .select()
          .from(householdRecipeBindings)
          .where(
            and(
              eq(householdRecipeBindings.householdId, householdId),
              eq(householdRecipeBindings.recipeId, source.id),
            ),
          ),
      ])

      const sourceIngById = new Map(sourceIngRows.map((i) => [i.id, i]))
      const sourceBindingByIngId = new Map(sourceBindings.map((b) => [b.recipeIngredientId, b]))

      // Load bound products to verify active status & strip brand names
      const allProductIds = new Set<string>()
      for (const b of sourceBindings) allProductIds.add(b.productId)
      for (const i of sourceIngRows) if (i.defaultProductId) allProductIds.add(i.defaultProductId)
      const validProdIds = [...allProductIds].filter(isUuid)
      const prodRows =
        validProdIds.length > 0
          ? await tx.select().from(products).where(sql`${products.id} = ANY(${validProdIds})`)
          : []
      const prodById = new Map(prodRows.map((p) => [p.id, p]))

      // Build sanitized brand-free Global ingredients while preserving sourceIngredientId for binding cloning!
      const globalIngInputs =
        body.ingredients && body.ingredients.length > 0
          ? body.ingredients.map((item, idx) => {
              const srcIng = item.sourceIngredientId ? sourceIngById.get(item.sourceIngredientId) : sourceIngRows[idx]
              const binding = srcIng ? sourceBindingByIngId.get(srcIng.id) : undefined
              const prodId = binding?.productId ?? srcIng?.defaultProductId ?? null
              const prod = prodId ? prodById.get(prodId) : undefined
              const stripped = stripBrandsFromIngredientWeb(item.canonicalName, prod?.brand)
              const key = item.canonicalKey?.trim().toLowerCase() || stripped.canonicalKey
              return {
                sourceIngredientId: srcIng?.id ?? null,
                sortOrder: item.sortOrder ?? idx,
                groupName: item.groupName ?? srcIng?.groupName ?? null,
                canonicalName: stripped.canonicalName,
                canonicalKey: key,
                quantity: item.quantity ?? srcIng?.quantity ?? null,
                quantityMax: item.quantityMax ?? srcIng?.quantityMax ?? null,
                unit: item.unit ?? srcIng?.unit ?? null,
                amountText: item.amountText?.trim() || srcIng?.amountText || '1',
                packageSizeText: item.packageSizeText ?? srcIng?.packageSizeText ?? null,
                grams: item.grams ?? srcIng?.grams ?? null,
                prepNote: item.prepNote ?? srcIng?.prepNote ?? null,
                isOptional: item.isOptional ?? Boolean(srcIng?.isOptional),
                isStaple: item.isStaple ?? (Boolean(srcIng?.isStaple) || isStapleIngredientKey(key)),
                fallbackCalories: item.fallbackCalories ?? Number(srcIng?.fallbackCalories ?? prod?.calories ?? 0),
                fallbackProteinG: item.fallbackProteinG ?? Number(srcIng?.fallbackProteinG ?? prod?.proteinG ?? 0),
                fallbackCarbsG: item.fallbackCarbsG ?? Number(srcIng?.fallbackCarbsG ?? prod?.carbsG ?? 0),
                fallbackFatG: item.fallbackFatG ?? Number(srcIng?.fallbackFatG ?? prod?.fatG ?? 0),
                fallbackFiberG: item.fallbackFiberG ?? Number(srcIng?.fallbackFiberG ?? prod?.fiberG ?? 0),
                fallbackSugarG: item.fallbackSugarG ?? Number(srcIng?.fallbackSugarG ?? prod?.sugarG ?? 0),
                fallbackAddedSugarG:
                  item.fallbackAddedSugarG ?? Number(srcIng?.fallbackAddedSugarG ?? prod?.addedSugarG ?? 0),
                fallbackSaturatedFatG:
                  item.fallbackSaturatedFatG ?? Number(srcIng?.fallbackSaturatedFatG ?? prod?.saturatedFatG ?? 0),
                fallbackSodiumMg: item.fallbackSodiumMg ?? Number(srcIng?.fallbackSodiumMg ?? prod?.sodiumMg ?? 0),
                fallbackSource: item.fallbackSource ?? srcIng?.fallbackSource ?? 'promoted_baseline',
              }
            })
          : sourceIngRows.map((srcIng, idx) => {
              const binding = sourceBindingByIngId.get(srcIng.id)
              const prodId = binding?.productId ?? srcIng.defaultProductId ?? null
              const prod = prodId ? prodById.get(prodId) : undefined
              const stripped = stripBrandsFromIngredientWeb(srcIng.canonicalName, prod?.brand)
              const key = srcIng.canonicalKey?.trim().toLowerCase() || stripped.canonicalKey
              return {
                sourceIngredientId: srcIng.id,
                sortOrder: srcIng.sortOrder ?? idx,
                groupName: srcIng.groupName ?? null,
                canonicalName: stripped.canonicalName,
                canonicalKey: key,
                quantity: srcIng.quantity ?? null,
                quantityMax: srcIng.quantityMax ?? null,
                unit: srcIng.unit ?? null,
                amountText: srcIng.amountText || '1',
                packageSizeText: srcIng.packageSizeText ?? null,
                grams: srcIng.grams ?? null,
                prepNote: srcIng.prepNote ?? null,
                isOptional: Boolean(srcIng.isOptional),
                isStaple: Boolean(srcIng.isStaple) || isStapleIngredientKey(key),
                fallbackCalories: Number(srcIng.fallbackCalories ?? 0) || Number(prod?.calories ?? 0),
                fallbackProteinG: Number(srcIng.fallbackProteinG ?? 0) || Number(prod?.proteinG ?? 0),
                fallbackCarbsG: Number(srcIng.fallbackCarbsG ?? 0) || Number(prod?.carbsG ?? 0),
                fallbackFatG: Number(srcIng.fallbackFatG ?? 0) || Number(prod?.fatG ?? 0),
                fallbackFiberG: Number(srcIng.fallbackFiberG ?? 0) || Number(prod?.fiberG ?? 0),
                fallbackSugarG: Number(srcIng.fallbackSugarG ?? 0) || Number(prod?.sugarG ?? 0),
                fallbackAddedSugarG: Number(srcIng.fallbackAddedSugarG ?? 0) || Number(prod?.addedSugarG ?? 0),
                fallbackSaturatedFatG: Number(srcIng.fallbackSaturatedFatG ?? 0) || Number(prod?.saturatedFatG ?? 0),
                fallbackSodiumMg: Number(srcIng.fallbackSodiumMg ?? 0) || Number(prod?.sodiumMg ?? 0),
                fallbackSource: srcIng.fallbackSource ?? 'promoted_baseline',
              }
            })

      const fp = computeRecipeFingerprint(
        globalIngInputs.map((i) => ({
          canonicalName: i.canonicalName,
          canonicalKey: i.canonicalKey,
          isStaple: i.isStaple,
          isOptional: i.isOptional,
        })),
      )

      const canonicalTitle =
        body.canonicalTitle?.trim() || stripPossessiveTitleWeb(source.title).canonicalTitle
      const globalSlug = await generateUniqueRecipeSlugTx(tx, 'global', null, canonicalTitle)
      const globalWiki = body.wikiMarkdown !== undefined ? body.wikiMarkdown : (source.wikiMarkdown ?? '')
      const legacyGlobalIngJson = globalIngInputs.map((i) => ({
        name: i.canonicalName,
        amount: i.amountText,
        ...(i.grams !== null ? { grams: i.grams } : {}),
        // Explicitly NO productId on Global recipes!
      }))

      const now = new Date()

      // 1. Insert brand-new sanitized Global recipe G1 (NEVER mutating H1.scope!)
      const [globalRecipe] = await tx
        .insert(recipes)
        .values({
          householdId: null,
          scope: 'global',
          slug: globalSlug,
          title: canonicalTitle,
          summary: body.summary !== undefined ? body.summary : (source.summary ?? null),
          dishFamilyId: validDishFamilyId,
          canonicalRecipeId: body.decision === 'linked_variant' ? canonicalParentId : null,
          variantDiffSummary:
            body.decision === 'linked_variant' ? (body.variantDiffSummary ?? null) : null,
          forkedFromRecipeId: null,
          forkedViaShareId: null,
          sourceFoodLogId: null, // Strictly stripped on Global!
          originType: 'promoted',
          sourceName: source.sourceName ?? 'Community Promoted',
          sourceAuthor: source.sourceAuthor ?? null,
          sourceUrl: source.sourceUrl ?? null,
          imageUrl: source.imageUrl ?? null,
          servings: source.servings,
          prepMinutes: source.prepMinutes,
          cookMinutes: source.cookMinutes,
          effortLevel: source.effortLevel,
          equipmentTags: source.equipmentTags ?? [],
          kidFriendlyScore: source.kidFriendlyScore ?? null,
          ingredientsJson: legacyGlobalIngJson,
          stepsJson: source.stepsJson ?? [],
          memberTweaksJson: {}, // Strictly empty on Global!
          ingredientFingerprint: fp.ingredientFingerprint,
          anchorFingerprint: fp.anchorFingerprint,
          ingredientCoreKeys: fp.coreKeys,
          tags: source.tags ?? [],
          allergens: source.allergens ?? [],
          caloriesPerServing: source.caloriesPerServing,
          proteinPerServingG: source.proteinPerServingG,
          carbsPerServingG: source.carbsPerServingG,
          fatPerServingG: source.fatPerServingG,
          fiberPerServingG: source.fiberPerServingG,
          sugarPerServingG: source.sugarPerServingG,
          addedSugarPerServingG: source.addedSugarPerServingG,
          saturatedFatPerServingG: source.saturatedFatPerServingG,
          sodiumPerServingMg: source.sodiumPerServingMg,
          totalWeightGrams: source.totalWeightGrams,
          macroSource: 'computed_ingredients',
          estimatedCostPerServingCents: null, // Store-agnostic Global!
          wikiMarkdown: globalWiki,
          currentRevision: 1,
          createdByUserId: user.id,
          updatedByUserId: user.id,
          createdAt: now,
          updatedAt: now,
        })
        .returning()

      const g1 = globalRecipe!

      // 2. Insert brand-free Global recipe_ingredients (defaultProductId strictly NULL!)
      let insertedGlobalIngs: Array<typeof recipeIngredients.$inferSelect> = []
      if (globalIngInputs.length > 0) {
        insertedGlobalIngs = await tx
          .insert(recipeIngredients)
          .values(
            globalIngInputs.map((i) => ({
              recipeId: g1.id,
              sortOrder: i.sortOrder,
              groupName: i.groupName,
              canonicalName: i.canonicalName,
              canonicalKey: i.canonicalKey,
              quantity: i.quantity,
              quantityMax: i.quantityMax,
              unit: i.unit,
              amountText: i.amountText,
              packageSizeText: i.packageSizeText,
              grams: i.grams,
              prepNote: i.prepNote,
              isOptional: i.isOptional,
              isStaple: i.isStaple,
              defaultProductId: null, // Enforced NULL by DB trigger on scope = 'global'
              fallbackCalories: i.fallbackCalories,
              fallbackProteinG: i.fallbackProteinG,
              fallbackCarbsG: i.fallbackCarbsG,
              fallbackFatG: i.fallbackFatG,
              fallbackFiberG: i.fallbackFiberG,
              fallbackSugarG: i.fallbackSugarG,
              fallbackAddedSugarG: i.fallbackAddedSugarG,
              fallbackSaturatedFatG: i.fallbackSaturatedFatG,
              fallbackSodiumMg: i.fallbackSodiumMg,
              fallbackSource: i.fallbackSource,
            })),
          )
          .returning()
      }

      // 3. Initial immutable revision #1 on G1
      await tx.insert(recipeRevisions).values({
        recipeId: g1.id,
        revisionNumber: 1,
        authorUserId: user.id,
        authorType: 'user',
        changeType: 'promote',
        summary:
          body.decision === 'linked_variant'
            ? `Promoted as Global Variant: ${canonicalTitle}`
            : `Promoted as Global Canonical Recipe: ${canonicalTitle}`,
        snapshotJson: {
          title: g1.title,
          servings: g1.servings,
          ingredients: legacyGlobalIngJson,
          stepsJson: g1.stepsJson,
          canonicalRecipeId: g1.canonicalRecipeId,
          dishFamilyId: g1.dishFamilyId,
        },
        wikiMarkdown: globalWiki,
      })

      // 4. Place G1 into Global Official Cookbook + optional category link
      const globalCookbookId = await ensureGlobalMasterCookbookTx(tx)
      await tx
        .insert(cookbookRecipes)
        .values({
          cookbookId: globalCookbookId,
          recipeId: g1.id,
          sortOrder: 0,
          pinned: false,
          addedByUserId: user.id,
        })
        .onConflictDoNothing()

      if (validDishFamilyId) {
        await tx
          .insert(recipeCategoryLinks)
          .values({ recipeId: g1.id, dishFamilyId: validDishFamilyId })
          .onConflictDoNothing()
      }

      // 5. Keep H1 intact in household scope; link H1.canonicalRecipeId = G1.canonicalRecipeId ?? G1.id
      const linkedCanonicalId = g1.canonicalRecipeId ?? g1.id
      const [updatedSource] = await tx
        .update(recipes)
        .set({
          canonicalRecipeId: linkedCanonicalId,
          dishFamilyId: source.dishFamilyId ?? validDishFamilyId,
          updatedByUserId: user.id,
          updatedAt: now,
        })
        .where(eq(recipes.id, source.id))
        .returning()

      // 6. Clone H1's household_recipe_bindings onto G1's newly inserted ingredients!
      let clonedBindingsCount = 0
      let strippedLocalProductCount = 0
      const globalIngBySort = new Map(insertedGlobalIngs.map((g) => [g.sortOrder, g]))

      for (let idx = 0; idx < globalIngInputs.length; idx++) {
        const spec = globalIngInputs[idx]!
        const newGlobalIng = globalIngBySort.get(spec.sortOrder) ?? insertedGlobalIngs[idx]
        if (!newGlobalIng) continue

        const srcIngId = spec.sourceIngredientId
        const srcBinding = srcIngId ? sourceBindingByIngId.get(srcIngId) : undefined
        const srcIngRow = srcIngId ? sourceIngById.get(srcIngId) : undefined
        const productId = srcBinding?.productId ?? srcIngRow?.defaultProductId ?? null
        if (!productId) continue

        strippedLocalProductCount++
        const prod = prodById.get(productId)
        if (!prod || prod.status !== 'active') continue

        await tx
          .insert(householdRecipeBindings)
          .values({
            householdId,
            recipeId: g1.id,
            recipeIngredientId: newGlobalIng.id,
            productId: prod.id,
            preferredStoreId: srcBinding?.preferredStoreId ?? null,
            storeListingId: srcBinding?.storeListingId ?? null,
            overrideQuantity: srcBinding?.overrideQuantity ?? null,
            overrideUnit: srcBinding?.overrideUnit ?? null,
            overrideGrams: srcBinding?.overrideGrams ?? null,
            substitutionNote: srcBinding?.substitutionNote ?? null,
            bindingSource: srcBinding?.bindingSource ?? 'prior_binding',
            confidence: srcBinding?.confidence ?? 1,
            lockedByUser: srcBinding?.lockedByUser ?? false,
            updatedAt: now,
          })
          .onConflictDoNothing()
        clonedBindingsCount++
      }

      // 7. Record immutable promotion audit row
      const [promotion] = await tx
        .insert(recipePromotions)
        .values({
          sourceRecipeId: source.id,
          sourceHouseholdId: householdId,
          initiatedByUserId: user.id,
          sourceFingerprint: fp.ingredientFingerprint,
          matchedCandidatesJson: body.matchedCandidates ?? [],
          decision: body.decision,
          targetGlobalRecipeId: g1.id,
          targetDishFamilyId: validDishFamilyId,
          mergedRevisionNumber: 1,
          strippedLocalProductCount,
          decisionReason:
            body.decisionReason ??
            (body.decision === 'linked_variant'
              ? `Promoted as Variant of canonical recipe ${linkedCanonicalId}`
              : `Promoted as new Global Canonical Recipe`),
          decidedAt: now,
        })
        .returning()

      return {
        globalRecipe: g1,
        globalIngredients: insertedGlobalIngs,
        householdRecipe: updatedSource!,
        promotion: promotion!,
        clonedBindingsCount,
        strippedLocalProductCount,
        globalCookbookId,
        dishFamilyName,
        dishFamilyPath,
      }
    })

    // Sync brand-new Global recipe G1 (strictly Global cookbook ID ONLY!) & updated H1 to Meilisearch
    void syncRecipeToMeili(txResult.globalRecipe, {
      cookbookIds: [txResult.globalCookbookId],
      dishFamilyName: txResult.dishFamilyName,
      dishFamilyPath: txResult.dishFamilyPath,
      ingredientNames: txResult.globalIngredients.map((i) => i.canonicalName),
    })
    void syncRecipeToMeili(txResult.householdRecipe, {
      dishFamilyName: txResult.dishFamilyName,
      dishFamilyPath: txResult.dishFamilyPath,
    })

    return apiOk(
      {
        decision: body.decision,
        globalRecipe: txResult.globalRecipe,
        globalIngredients: txResult.globalIngredients,
        householdRecipe: txResult.householdRecipe,
        clonedBindingsCount: txResult.clonedBindingsCount,
        strippedLocalProductCount: txResult.strippedLocalProductCount,
        promotion: txResult.promotion,
      },
      201,
    )
  } catch (err) {
    return handleApiError(err, 'POST /api/recipes/[id]/promote/commit')
  }
}
