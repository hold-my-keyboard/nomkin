import type { RequestHandler } from './$types'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { assertAdultOrAdmin } from '$lib/server/auth-guards'
import { getDb } from '$lib/server/db'
import { createDishFamily, listDishFamilyTree } from '$lib/server/dish-families'
import { apiOk, handleApiError, parseJsonBody } from '$lib/server/http'

const CreateDishFamilySchema = z.object({
  parentId: z.string().uuid().nullable().optional(),
  nodeKind: z.enum(['category', 'dish_family']).optional(),
  name: z.string().trim().min(1, 'Name is required').max(120),
  slug: z.string().trim().max(90).optional(),
  aliases: z.array(z.string().trim().min(1).max(80)).max(30).default([]),
  description: z.string().max(1000).nullable().optional(),
  icon: z.string().trim().max(32).nullable().optional(),
  coverImageUrl: z.string().url().nullable().optional(),
  wikiMarkdown: z.string().max(50_000).default(''),
  sortOrder: z.number().int().min(0).max(10_000).default(0),
  isSystem: z.boolean().default(false),
})

export const GET: RequestHandler = async ({ locals, url }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    const q = url.searchParams.get('q')?.trim() || undefined
    const { tree, families } = await listDishFamilyTree(getDb(), householdId, { q })
    return apiOk({ tree, families, total: families.length })
  } catch (err) {
    return handleApiError(err, 'GET /api/dish-families')
  }
}

export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    const { isSiteAdmin } = await assertAdultOrAdmin(locals)
    const body = await parseJsonBody(request, CreateDishFamilySchema)
    const family = await createDishFamily(getDb(), body, { isSiteAdmin })
    return apiOk({ family }, 201)
  } catch (err) {
    return handleApiError(err, 'POST /api/dish-families')
  }
}
