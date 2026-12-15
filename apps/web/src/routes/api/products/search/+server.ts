import type { RequestHandler } from './$types'
import { ProductKindSchema, type ProductKind } from '@meal-plan/domain'
import { requireUser } from '$lib/server/auth'
import { apiOk, handleApiError } from '$lib/server/http'
import { searchProductsCatalog } from '$lib/server/products'

function parseOptNum(value: string | null): number | undefined {
  if (!value || !value.trim()) return undefined
  const n = Number(value)
  return Number.isFinite(n) ? n : undefined
}

export const GET: RequestHandler = async ({ locals, url }) => {
  try {
    requireUser(locals ?? ({} as App.Locals))
    const rawKind = url.searchParams.get('productKind')?.trim()
    const productKind: ProductKind | undefined =
      rawKind && ProductKindSchema.safeParse(rawKind).success ? (rawKind as ProductKind) : undefined

    const result = await searchProductsCatalog({
      q: url.searchParams.get('q') ?? undefined,
      householdId: locals.householdId ?? null,
      productKind,
      source: url.searchParams.get('source')?.trim() || undefined,
      store: url.searchParams.get('store')?.trim() || undefined,
      flag: url.searchParams.get('flag')?.trim() || undefined,
      maxCal: parseOptNum(url.searchParams.get('maxCal')),
      minProtein: parseOptNum(url.searchParams.get('minProtein')),
      novaGroup: parseOptNum(url.searchParams.get('novaGroup')),
      upc: url.searchParams.get('upc')?.trim() || undefined,
      limit: parseOptNum(url.searchParams.get('limit')),
      offset: parseOptNum(url.searchParams.get('offset')),
    })

    return apiOk({
      products: result.products,
      total: result.total,
      engine: result.engine,
    })
  } catch (err) {
    return handleApiError(err, 'GET /api/products/search')
  }
}
