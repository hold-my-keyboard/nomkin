import type { RequestHandler } from './$types'
import { nutritionKnowledgeDocs } from '@meal-plan/db'
import { SEED_NUTRITION_KB } from '@meal-plan/nutrition'
import { and, eq, ilike, or, sql, type SQL } from 'drizzle-orm'
import { getDb } from '$lib/server/db'
import { apiOk, handleApiError } from '$lib/server/http'
import { ensureSeeded } from '$lib/server/seed'

function filterSeedKb(q: string, topic: string, tag: string) {
  let docs = [...SEED_NUTRITION_KB]
  if (topic) {
    const t = topic.toLowerCase()
    docs = docs.filter((d) => d.topic.toLowerCase() === t)
  }
  if (tag) {
    const tg = tag.toLowerCase()
    docs = docs.filter((d) => d.tags.some((x) => x.toLowerCase() === tg))
  }
  if (q) {
    const needle = q.toLowerCase()
    docs = docs.filter((d) =>
      [d.title, d.topic, d.citation, d.summary, d.bodyMarkdown, ...d.tags].some((field) =>
        field.toLowerCase().includes(needle),
      ),
    )
  }
  return docs
}

export const GET: RequestHandler = async ({ url }) => {
  try {
    const q = url.searchParams.get('q')?.trim() ?? ''
    const topic = url.searchParams.get('topic')?.trim() ?? ''
    const tag = url.searchParams.get('tag')?.trim() ?? ''

    await ensureSeeded()

    try {
      const db = getDb()
      const conditions: SQL[] = []
      if (topic) conditions.push(eq(nutritionKnowledgeDocs.topic, topic))
      if (tag) {
        conditions.push(sql`${nutritionKnowledgeDocs.tags} @> ${JSON.stringify([tag])}::jsonb`)
      }
      if (q) {
        const pattern = `%${q}%`
        const textMatch = or(
          ilike(nutritionKnowledgeDocs.title, pattern),
          ilike(nutritionKnowledgeDocs.topic, pattern),
          ilike(nutritionKnowledgeDocs.summary, pattern),
          ilike(nutritionKnowledgeDocs.bodyMarkdown, pattern),
          ilike(nutritionKnowledgeDocs.citation, pattern),
        )
        if (textMatch) conditions.push(textMatch)
      }

      const docs = await db
        .select()
        .from(nutritionKnowledgeDocs)
        .where(conditions.length ? and(...conditions) : undefined)

      if (docs.length > 0 || q || topic || tag) {
        return apiOk({ docs, total: docs.length, source: 'postgres' })
      }
    } catch {
      // Fall back cleanly to curated in-memory clinical KB when Postgres is offline
    }

    const fallbackDocs = filterSeedKb(q, topic, tag)
    return apiOk({ docs: fallbackDocs, total: fallbackDocs.length, source: 'seed' })
  } catch (err) {
    return handleApiError(err, 'GET /api/nutrition-kb')
  }
}
