import type { RequestHandler } from './$types'
import { dishFamilies } from '@meal-plan/db'
import { asc, eq } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { assertAdultOrAdmin } from '$lib/server/auth-guards'
import { getDb } from '$lib/server/db'
import {
  deleteDishFamily,
  getAccessibleRecipeCountsByFamily,
  updateDishFamily,
} from '$lib/server/dish-families'
import { ApiError, apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'

const UpdateDishFamilySchema = z.object({
  parentId: z.string().uuid().nullable().optional(),
  nodeKind: z.enum(['category', 'dish_family']).optional(),
  name: z.string().trim().min(1).max(120).optional(),
  slug: z.string().trim().max(90).optional(),
  aliases: z.array(z.string().trim().min(1).max(80)).max(30).optional(),
  description: z.string().max(1000).nullable().optional(),
  icon: z.string().trim().max(32).nullable().optional(),
  coverImageUrl: z.string().url().nullable().optional(),
  wikiMarkdown: z.string().max(50_000).optional(),
  sortOrder: z.number().int().min(0).max(10_000).optional(),
})

export const GET: RequestHandler = async ({ locals, params }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid dish family ID', { code: 'INVALID_ID' })
    const db = getDb()

    const [family] = await db
      .select()
      .from(dishFamilies)
      .where(eq(dishFamilies.id, params.id))
      .limit(1)
    if (!family) throw new ApiError(404, 'Dish family not found', { code: 'NOT_FOUND' })

    const [children, counts] = await Promise.all([
      db
        .select()
        .from(dishFamilies)
        .where(eq(dishFamilies.parentId, family.id))
        .orderBy(asc(dishFamilies.sortOrder), asc(dishFamilies.name)),
      getAccessibleRecipeCountsByFamily(db, householdId),
    ])

    return apiOk({
      family: {
        ...family,
        recipeCount: counts.get(family.id) ?? 0,
      },
      children: children.map((c) => ({ ...c, recipeCount: counts.get(c.id) ?? 0 })),
    })
  } catch (err) {
    return handleApiError(err, 'GET /api/dish-families/[id]')
  }
}

export const PATCH: RequestHandler = async ({ locals, params, request }) => {
  try {
    const { isSiteAdmin } = await assertAdultOrAdmin(locals)
    const body = await parseJsonBody(request, UpdateDishFamilySchema)
    const { family, updatedDescendantCount } = await updateDishFamily(getDb(), params.id, body, {
      isSiteAdmin,
    })
    return apiOk({ family, updatedDescendantCount })
  } catch (err) {
    return handleApiError(err, 'PATCH /api/dish-families/[id]')
  }
}

export const DELETE: RequestHandler = async ({ locals, params }) => {
  try {
    const { isSiteAdmin } = await assertAdultOrAdmin(locals)
    const result = await deleteDishFamily(getDb(), params.id, { isSiteAdmin })
    return apiOk(result)
  } catch (err) {
    return handleApiError(err, 'DELETE /api/dish-families/[id]')
  }
}
