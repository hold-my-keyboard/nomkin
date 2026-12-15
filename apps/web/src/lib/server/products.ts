import { MEILI_INDEXES, products, productStoreListings, type MealPlanDb, type ProductKind } from '@meal-plan/db'
import { proteinPer100Kcal } from '@meal-plan/domain'
import { and, desc, eq, gte, ilike, inArray, isNull, lte, or, sql, type SQL } from 'drizzle-orm'
import { getDb, getMeili } from './db'
import { isUuid } from './http'
import { ensureSeeded } from './seed'

export type ProductRow = typeof products.$inferSelect
export type StoreListingRow = typeof productStoreListings.$inferSelect

export interface ProductWithListings extends ProductRow {
  listings: StoreListingRow[]
  proteinPer100Kcal: number
}

export interface ProductSearchFilters {
  q?: string
  householdId?: string | null
  productKind?: ProductKind
  source?: string
  store?: string
  flag?: string
  maxCal?: number
  minProtein?: number
  novaGroup?: number
  upc?: string
  limit?: number
  offset?: number
}

export interface UpsertStoreListingInput {
  storeId?: string | null
  chainSlug: string
  storeProductId?: string | null
  productUrl?: string | null
  priceCents?: number | null
  salePriceCents?: number | null
  inStock?: boolean
  aisleHint?: string | null
}

/**
 * Upserts a `product_store_listings` row using normalized lowercase `chainSlug`
 * and matching the partial unique indexes (`store_id IS NULL` vs `store_id IS NOT NULL`)
 * so concurrent writes never crash with `23505` or overwrite another household's store prices.
 */
export async function upsertProductStoreListing(
  db: MealPlanDb,
  productId: string,
  listing: UpsertStoreListingInput,
): Promise<StoreListingRow | null> {
  const normSlug = listing.chainSlug.trim().toLowerCase()
  const storeId = isUuid(listing.storeId) ? listing.storeId : null
  const now = new Date()

  if (storeId) {
    const [row] = await db
      .insert(productStoreListings)
      .values({
        productId,
        storeId,
        chainSlug: normSlug,
        storeProductId: listing.storeProductId ?? null,
        productUrl: listing.productUrl ?? null,
        priceCents: listing.priceCents ?? null,
        salePriceCents: listing.salePriceCents ?? null,
        inStock: listing.inStock ?? true,
        aisleHint: listing.aisleHint ?? null,
        lastCheckedAt: now,
      })
      .onConflictDoUpdate({
        target: [productStoreListings.productId, productStoreListings.storeId],
        targetWhere: sql`${productStoreListings.storeId} IS NOT NULL`,
        set: {
          chainSlug: normSlug,
          storeProductId: listing.storeProductId ?? null,
          productUrl: listing.productUrl ?? null,
          priceCents: listing.priceCents ?? null,
          salePriceCents: listing.salePriceCents ?? null,
          inStock: listing.inStock ?? true,
          aisleHint: listing.aisleHint ?? null,
          lastCheckedAt: now,
        },
      })
      .returning()
    return row ?? null
  }

  const [row] = await db
    .insert(productStoreListings)
    .values({
      productId,
      storeId: null,
      chainSlug: normSlug,
      storeProductId: listing.storeProductId ?? null,
      productUrl: listing.productUrl ?? null,
      priceCents: listing.priceCents ?? null,
      salePriceCents: listing.salePriceCents ?? null,
      inStock: listing.inStock ?? true,
      aisleHint: listing.aisleHint ?? null,
      lastCheckedAt: now,
    })
    .onConflictDoUpdate({
      target: [productStoreListings.productId, productStoreListings.chainSlug],
      targetWhere: sql`${productStoreListings.storeId} IS NULL`,
      set: {
        storeProductId: listing.storeProductId ?? null,
        productUrl: listing.productUrl ?? null,
        priceCents: listing.priceCents ?? null,
        salePriceCents: listing.salePriceCents ?? null,
        inStock: listing.inStock ?? true,
        aisleHint: listing.aisleHint ?? null,
        lastCheckedAt: now,
      },
    })
    .returning()
  return row ?? null
}

export async function attachListingsToProducts(rows: ProductRow[]): Promise<ProductWithListings[]> {
  if (rows.length === 0) return []
  const ids = rows.map((r) => r.id)
  let listings: StoreListingRow[] = []
  try {
    listings = await getDb()
      .select()
      .from(productStoreListings)
      .where(inArray(productStoreListings.productId, ids))
  } catch {
    listings = []
  }

  const byProduct = new Map<string, StoreListingRow[]>()
  for (const l of listings) {
    const arr = byProduct.get(l.productId) ?? []
    arr.push(l)
    byProduct.set(l.productId, arr)
  }

  return rows.map((row) => ({
    ...row,
    listings: byProduct.get(row.id) ?? [],
    proteinPer100Kcal: proteinPer100Kcal({ calories: row.calories, proteinG: row.proteinG }),
  }))
}

function escapeMeiliFilterValue(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

function buildProductTenantCondition(householdId?: string | null): SQL {
  if (isUuid(householdId)) {
    return or(isNull(products.householdId), eq(products.householdId, householdId))!
  }
  return isNull(products.householdId)
}

/**
 * Active-only barcode lookup (tenant-safe across shared + caller's household).
 */
export async function findActiveProductByBarcode(
  upc: string,
  householdId?: string | null,
): Promise<ProductWithListings | null> {
  const clean = upc.replace(/[^0-9]/g, '')
  if (!clean) return null
  const variants = [...new Set([clean, clean.padStart(13, '0'), clean.replace(/^0+/, '')].filter(Boolean))]
  const db = getDb()
  const [row] = await db
    .select()
    .from(products)
    .where(
      and(
        eq(products.status, 'active'),
        buildProductTenantCondition(householdId),
        inArray(products.upc, variants),
      ),
    )
    .orderBy(desc(products.verified), desc(products.updatedAt))
    .limit(1)

  if (!row) return null
  const enriched = await attachListingsToProducts([row])
  return enriched[0] ?? null
}

export async function searchProductsCatalog(filters: ProductSearchFilters): Promise<{
  products: ProductWithListings[]
  total: number
  engine: 'meilisearch' | 'postgres'
}> {
  const limit = Math.min(100, Math.max(1, filters.limit ?? 24))
  const offset = Math.max(0, filters.offset ?? 0)
  const hhId = isUuid(filters.householdId) ? filters.householdId : null
  await ensureSeeded()

  // 1. Try Meilisearch primary with tenant filter, always re-verifying `status = 'active'` in Postgres
  try {
    const meiliFilters: string[] = []
    if (hhId) {
      meiliFilters.push(`(householdId IS NULL OR householdId = "${escapeMeiliFilterValue(hhId)}")`)
    } else {
      meiliFilters.push('householdId IS NULL')
    }
    if (filters.productKind) meiliFilters.push(`productKind = "${escapeMeiliFilterValue(filters.productKind)}"`)
    if (filters.source) meiliFilters.push(`source = "${escapeMeiliFilterValue(filters.source)}"`)
    if (filters.store) meiliFilters.push(`stores = "${escapeMeiliFilterValue(filters.store.trim().toLowerCase())}"`)
    if (filters.flag) meiliFilters.push(`ingredientFlags = "${escapeMeiliFilterValue(filters.flag)}"`)
    if (typeof filters.maxCal === 'number') meiliFilters.push(`calories <= ${filters.maxCal}`)
    if (typeof filters.minProtein === 'number') meiliFilters.push(`proteinG >= ${filters.minProtein}`)
    if (typeof filters.novaGroup === 'number') meiliFilters.push(`novaGroup = ${filters.novaGroup}`)
    if (filters.upc) meiliFilters.push(`upc = "${escapeMeiliFilterValue(filters.upc.replace(/[^0-9]/g, ''))}"`)

    const res = await getMeili()
      .index(MEILI_INDEXES.products)
      .search(filters.q?.trim() ?? '', {
        limit,
        offset,
        filter: meiliFilters,
      })

    if (res.hits.length > 0) {
      const hitIds: string[] = (res.hits as Array<{ id?: unknown }>)
        .map((h) => h.id)
        .filter((id): id is string => typeof id === 'string' && isUuid(id))

      if (hitIds.length > 0) {
        const dbRows = await getDb()
          .select()
          .from(products)
          .where(
            and(
              inArray(products.id, hitIds),
              eq(products.status, 'active'),
              buildProductTenantCondition(hhId),
            ),
          )

        const byId = new Map<string, ProductRow>(dbRows.map((r) => [r.id, r]))
        // Check which IDs are actually missing or non-active in Postgres so we can prune stale Meili docs
        const missingOrInactiveIds = hitIds.filter((id) => !byId.has(id))
        if (missingOrInactiveIds.length > 0) {
          const allDbMatches = await getDb()
            .select({ id: products.id, status: products.status })
            .from(products)
            .where(inArray(products.id, missingOrInactiveIds))
          const activeSet = new Set(allDbMatches.filter((r) => r.status === 'active').map((r) => r.id))
          const toPrune = missingOrInactiveIds.filter((id) => !activeSet.has(id))
          if (toPrune.length > 0) {
            void getMeili()
              .index(MEILI_INDEXES.products)
              .deleteDocuments(toPrune)
              .catch(() => {})
          }
        }

        const ordered = hitIds
          .map((id) => byId.get(id))
          .filter((r): r is ProductRow => Boolean(r))

        if (ordered.length > 0 && missingOrInactiveIds.length === 0) {
          return {
            products: await attachListingsToProducts(ordered),
            total: res.estimatedTotalHits ?? ordered.length,
            engine: 'meilisearch',
          }
        }
      }
    }
  } catch {
    // Fall through cleanly to Postgres ILIKE
  }

  // 2. Authoritative Postgres query (`status = 'active'` + tenant isolation ALWAYS enforced)
  const db = getDb()
  const conditions: SQL[] = [
    eq(products.status, 'active'),
    buildProductTenantCondition(hhId),
  ]

  if (filters.q?.trim()) {
    const pattern = `%${filters.q.trim()}%`
    const textCond = or(
      ilike(products.name, pattern),
      ilike(products.brand, pattern),
      ilike(products.canonicalKey, pattern),
      ilike(products.category, pattern),
      ilike(products.upc, pattern),
      ilike(products.ingredientsText, pattern),
    )
    if (textCond) conditions.push(textCond)
  }

  if (filters.productKind) {
    conditions.push(eq(products.productKind, filters.productKind))
  }
  if (filters.source) {
    conditions.push(eq(products.source, filters.source as ProductRow['source']))
  }
  if (typeof filters.maxCal === 'number') {
    conditions.push(lte(products.calories, filters.maxCal))
  }
  if (typeof filters.minProtein === 'number') {
    conditions.push(gte(products.proteinG, filters.minProtein))
  }
  if (typeof filters.novaGroup === 'number') {
    conditions.push(eq(products.novaGroup, filters.novaGroup))
  }
  if (filters.upc) {
    const clean = filters.upc.replace(/[^0-9]/g, '')
    conditions.push(eq(products.upc, clean))
  }
  if (filters.flag) {
    conditions.push(sql`${products.ingredientFlags} @> ${JSON.stringify([filters.flag])}::jsonb`)
  }
  if (filters.store) {
    const storeMatches = await db
      .select({ productId: productStoreListings.productId })
      .from(productStoreListings)
      .where(eq(productStoreListings.chainSlug, filters.store.trim().toLowerCase()))
    const matchIds = storeMatches.map((m) => m.productId)
    if (matchIds.length === 0) {
      return { products: [], total: 0, engine: 'postgres' }
    }
    conditions.push(inArray(products.id, matchIds))
  }

  const whereClause = and(...conditions)

  const [rows, countRows] = await Promise.all([
    db
      .select()
      .from(products)
      .where(whereClause)
      .orderBy(desc(products.verified), desc(products.updatedAt))
      .limit(limit)
      .offset(offset),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(products)
      .where(whereClause),
  ])

  return {
    products: await attachListingsToProducts(rows),
    total: countRows[0]?.count ?? rows.length,
    engine: 'postgres',
  }
}
