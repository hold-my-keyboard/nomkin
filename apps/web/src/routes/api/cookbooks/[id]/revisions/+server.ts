import type { RequestHandler } from './$types'
import { cookbookRevisions, users } from '@meal-plan/db'
import { desc, eq } from 'drizzle-orm'
import { requireHousehold } from '$lib/server/auth'
import { assertCookbookReadable, computeLineDiff } from '$lib/server/cookbooks'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError } from '$lib/server/http'

export const GET: RequestHandler = async ({ locals, params, url }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    const db = getDb()
    const { cookbook } = await assertCookbookReadable(db, params.id, householdId)

    const rows = await db
      .select({
        revision: cookbookRevisions,
        authorName: users.name,
      })
      .from(cookbookRevisions)
      .leftJoin(users, eq(users.id, cookbookRevisions.authorUserId))
      .where(eq(cookbookRevisions.cookbookId, cookbook.id))
      .orderBy(desc(cookbookRevisions.revisionNumber))
      .limit(100)

    const revisions = rows.map((r) => ({
      ...r.revision,
      authorName: r.authorName ?? (r.revision.authorType === 'system' ? 'System' : 'AI'),
    }))

    const compareParam = url.searchParams.get('compare')?.trim()
    let comparison: Record<string, unknown> | null = null
    if (compareParam) {
      const parts = compareParam.split(',').map((s) => Number(s.trim()))
      if (parts.length !== 2 || !parts.every((n) => Number.isInteger(n) && n >= 1)) {
        throw new ApiError(400, 'compare parameter must be formatted as revA,revB (e.g. 1,2)')
      }
      const [revA, revB] = parts as [number, number]
      const a = revisions.find((r) => r.revisionNumber === revA)
      const b = revisions.find((r) => r.revisionNumber === revB)
      if (!a || !b) {
        throw new ApiError(404, `Revisions ${revA} and/or ${revB} not found`)
      }
      comparison = {
        fromRevision: revA,
        toRevision: revB,
        wikiDiff: computeLineDiff(a.wikiMarkdown ?? '', b.wikiMarkdown ?? ''),
        fromSnapshot: a.snapshotJson,
        toSnapshot: b.snapshotJson,
      }
    }

    return apiOk({
      cookbookId: cookbook.id,
      currentRevision: cookbook.currentRevision,
      revisions,
      comparison,
    })
  } catch (err) {
    return handleApiError(err, 'GET /api/cookbooks/[id]/revisions')
  }
}
