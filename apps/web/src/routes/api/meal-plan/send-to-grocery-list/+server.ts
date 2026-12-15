import type { RequestHandler } from './$types'
import {
  localStores,
  productStoreListings,
  shoppingListItems,
  shoppingLists,
} from '@meal-plan/db'
import {
  isCookingMeasurementUnit,
  normalizeUnit,
  type NeedSourceProvenance,
} from '@meal-plan/domain'
import { and, desc, eq, inArray } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, parseJsonBody } from '$lib/server/http'
import {
  ISO_DATE_RE,
  addDaysIso,
  computeMealPlanNeeds,
  type HydratedMealPlanNeed,
} from '$lib/server/meal-plan-needs'

const SendToGroceryListSchema = z.object({
  weekStart: z.string().regex(ISO_DATE_RE, 'weekStart must be YYYY-MM-DD'),
  endDate: z.string().regex(ISO_DATE_RE, 'endDate must be YYYY-MM-DD').optional(),
  listId: z.union([z.literal('__new__'), z.string().uuid()]).optional(),
  listTitle: z.string().trim().min(1).max(160).optional(),
  needKeys: z.array(z.string().min(1)).max(500).optional(),
  includeStaples: z.boolean().default(true),
  includeOptional: z.boolean().default(false),
  onlyUnsent: z.boolean().default(false),
})

const PACKAGE_COUNT_UNITS = new Set([
  'each',
  'whole',
  'item',
  'pkg',
  'package',
  'can',
  'bottle',
  'jar',
  'pack',
  'box',
  'bag',
  'carton',
  'bunch',
  'loaf',
  'dozen',
])

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const

function formatSourceLabel(src: NeedSourceProvenance): string {
  if (src.planDate && src.mealSlot) {
    const [y, m, d] = src.planDate.split('-').map(Number) as [number, number, number]
    const dayName = WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] ?? src.planDate
    const slotLabel = src.mealSlot.charAt(0).toUpperCase() + src.mealSlot.slice(1)
    return `${dayName} ${slotLabel}`
  }
  return src.mealTitle
}

function buildProvenanceSummary(sources: readonly NeedSourceProvenance[]): string {
  const labels = [...new Set(sources.map(formatSourceLabel).filter(Boolean))]
  if (labels.length === 0) return ''
  if (labels.length <= 3) return labels.join(', ')
  return `${labels.slice(0, 3).join(', ')} +${labels.length - 3} more`
}

function buildShoppingListPayloadForNeed(need: HydratedMealPlanNeed): {
  quantity: number
  unit: string
  estimatedPriceCents: number | null
  notes: string | null
} {
  const provenance = buildProvenanceSummary(need.sources)
  const normUnit = normalizeUnit(need.effectiveUnit)
  const isCooking = isCookingMeasurementUnit(need.effectiveUnit, need.effectiveQuantity)

  const noteParts: string[] = []
  if (isCooking) {
    const qtyLabel = `${need.effectiveQuantity}${need.effectiveUnit ? ` ${need.effectiveUnit}` : ''}`
    noteParts.push(`Need: ${qtyLabel}`)
  }
  if (provenance) {
    noteParts.push(`For: ${provenance}`)
  }
  if (need.notes?.trim()) {
    noteParts.push(need.notes.trim())
  }
  const notes = noteParts.length > 0 ? noteParts.join(' · ').slice(0, 500) : null

  if (isCooking) {
    return {
      quantity: 1,
      unit: 'item',
      estimatedPriceCents: need.estimatedPriceCents,
      notes,
    }
  }

  const quantity = Math.max(0.25, Math.round(need.effectiveQuantity * 100) / 100)
  const unit = need.effectiveUnit?.trim() || 'each'
  const isPackageCount = !normUnit || PACKAGE_COUNT_UNITS.has(normUnit)

  return {
    quantity,
    unit,
    estimatedPriceCents: isPackageCount ? need.estimatedPriceCents : null,
    notes,
  }
}

export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    const body = await parseJsonBody(request, SendToGroceryListSchema)
    const db = getDb()

    const weekEnd = body.endDate ?? addDaysIso(body.weekStart, 6)
    const { needs } = await computeMealPlanNeeds(db, householdId, body.weekStart, weekEnd)

    let targetList: typeof shoppingLists.$inferSelect | undefined
    if (body.listId && body.listId !== '__new__') {
      const [found] = await db
        .select()
        .from(shoppingLists)
        .where(and(eq(shoppingLists.id, body.listId), eq(shoppingLists.householdId, householdId)))
        .limit(1)
      if (!found) {
        throw new ApiError(404, 'Shopping list not found')
      }
      targetList = found
    } else if (body.listId !== '__new__') {
      const [weekActive] = await db
        .select()
        .from(shoppingLists)
        .where(
          and(
            eq(shoppingLists.householdId, householdId),
            eq(shoppingLists.status, 'active'),
            eq(shoppingLists.weekStartDate, body.weekStart),
          ),
        )
        .orderBy(desc(shoppingLists.createdAt))
        .limit(1)
      if (weekActive) {
        targetList = weekActive
      } else {
        const [anyActive] = await db
          .select()
          .from(shoppingLists)
          .where(and(eq(shoppingLists.householdId, householdId), eq(shoppingLists.status, 'active')))
          .orderBy(desc(shoppingLists.createdAt))
          .limit(1)
        targetList = anyActive
      }
    }

    if (!targetList) {
      const [created] = await db
        .insert(shoppingLists)
        .values({
          householdId,
          title: body.listTitle?.trim() || `Groceries · Week of ${body.weekStart}`,
          status: 'active',
          weekStartDate: body.weekStart,
        })
        .returning()
      if (!created) throw new ApiError(500, 'Failed to create shopping list')
      targetList = created
    }

    const needKeySet = body.needKeys ? new Set(body.needKeys) : null
    const selectedNeeds = needs.filter((n) => {
      if (n.status !== 'needed') return false
      if (needKeySet) {
        if (!needKeySet.has(n.needKey)) return false
      } else {
        if (n.isStaple && !body.includeStaples) return false
        if (n.isOptional && !body.includeOptional) return false
      }
      if (body.onlyUnsent && n.onShoppingList) return false
      return true
    })

    const [existingListItems, approvedStores] = await Promise.all([
      db.select().from(shoppingListItems).where(eq(shoppingListItems.listId, targetList.id)),
      db
        .select()
        .from(localStores)
        .where(and(eq(localStores.householdId, householdId), eq(localStores.approved, true))),
    ])

    const approvedStoreById = new Map(approvedStores.map((s) => [s.id, s]))
    const approvedChainSet = new Set(approvedStores.map((s) => s.chainSlug.toLowerCase()))

    const productIds = [
      ...new Set(selectedNeeds.map((n) => n.productId).filter((id): id is string => Boolean(id))),
    ]
    const listings =
      productIds.length > 0
        ? await db
            .select()
            .from(productStoreListings)
            .where(inArray(productStoreListings.productId, productIds))
        : []

    const listingsByProduct = new Map<string, Array<typeof productStoreListings.$inferSelect>>()
    for (const l of listings) {
      const arr = listingsByProduct.get(l.productId) ?? []
      arr.push(l)
      listingsByProduct.set(l.productId, arr)
    }

    // Strict idempotency index: ONLY unchecked items on targetList with exact (sourceWeekStartDate === weekStart && sourceNeedKey)
    const exactMatchByNeedKey = new Map<string, typeof shoppingListItems.$inferSelect>()
    for (const item of existingListItems) {
      if (item.checked) continue
      if (item.sourceWeekStartDate === body.weekStart && item.sourceNeedKey) {
        exactMatchByNeedKey.set(item.sourceNeedKey, item)
      }
    }

    let addedCount = 0
    let updatedCount = 0
    const touchedItems: Array<typeof shoppingListItems.$inferSelect> = []

    for (const need of selectedNeeds) {
      const normalized = buildShoppingListPayloadForNeed(need)

      let assignedStoreId: string | null =
        need.preferredStoreId && approvedStoreById.has(need.preferredStoreId)
          ? need.preferredStoreId
          : null
      let storeItemUrl: string | null = null
      let storeSku: string | null = null

      if (need.productId) {
        const prodListings = listingsByProduct.get(need.productId) ?? []
        const preferredListing =
          (assignedStoreId
            ? prodListings.find((l) => l.storeId === assignedStoreId)
            : undefined) ??
          prodListings.find(
            (l) =>
              (l.storeId && approvedStoreById.has(l.storeId)) ||
              (l.storeId === null &&
                (approvedChainSet.size === 0 || approvedChainSet.has(l.chainSlug.toLowerCase()))),
          )
        if (preferredListing) {
          if (!assignedStoreId && preferredListing.storeId && approvedStoreById.has(preferredListing.storeId)) {
            assignedStoreId = preferredListing.storeId
          }
          storeItemUrl = preferredListing.productUrl ?? null
          storeSku = preferredListing.storeProductId ?? null
        }
      }

      const sourceEntryId = need.sources.find((s) => s.entryId)?.entryId ?? null
      const existingExact = exactMatchByNeedKey.get(need.needKey)

      if (existingExact) {
        const [updated] = await db
          .update(shoppingListItems)
          .set({
            productId: need.productId,
            assignedStoreId: existingExact.assignedStoreId ?? assignedStoreId,
            canonicalKey: need.canonicalKey,
            name: need.name,
            quantity: normalized.quantity,
            unit: normalized.unit,
            aisle: existingExact.aisle || need.aisle,
            estimatedPriceCents: normalized.estimatedPriceCents,
            storeItemUrl: existingExact.storeItemUrl ?? storeItemUrl,
            storeSku: existingExact.storeSku ?? storeSku,
            notes: normalized.notes,
            sourceMealPlanEntryId: existingExact.sourceMealPlanEntryId ?? sourceEntryId,
          })
          .where(eq(shoppingListItems.id, existingExact.id))
          .returning()
        if (updated) {
          touchedItems.push(updated)
          updatedCount++
        }
      } else {
        const [inserted] = await db
          .insert(shoppingListItems)
          .values({
            listId: targetList.id,
            productId: need.productId,
            assignedStoreId,
            sourceMealPlanEntryId: sourceEntryId,
            sourceNeedKey: need.needKey,
            sourceWeekStartDate: body.weekStart,
            canonicalKey: need.canonicalKey,
            name: need.name,
            quantity: normalized.quantity,
            unit: normalized.unit,
            aisle: need.aisle,
            estimatedPriceCents: normalized.estimatedPriceCents,
            storeItemUrl,
            storeSku,
            checked: false,
            notes: normalized.notes,
          })
          .returning()
        if (inserted) {
          exactMatchByNeedKey.set(need.needKey, inserted)
          touchedItems.push(inserted)
          addedCount++
        }
      }
    }

    return apiOk({
      listId: targetList.id,
      listTitle: targetList.title,
      addedCount,
      updatedCount,
      items: touchedItems,
    })
  } catch (err) {
    return handleApiError(err, 'POST /api/meal-plan/send-to-grocery-list')
  }
}
