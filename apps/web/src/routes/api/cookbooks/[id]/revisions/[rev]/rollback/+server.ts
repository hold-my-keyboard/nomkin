import type { RequestHandler } from './$types'
import { z } from 'zod'
import { assertCookbookMutable, rollbackCookbookToRevision } from '$lib/server/cookbooks'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, parseOptionalJsonBody } from '$lib/server/http'

const RollbackSchema = z.object({
  expectedRevision: z.number().int().min(1).optional(),
  wikiOnly: z.boolean().optional(),
  summary: z.string().max(300).optional(),
})

export const POST: RequestHandler = async ({ locals, params, request }) => {
  try {
    const revNum = Number(params.rev)
    if (!Number.isInteger(revNum) || revNum < 1) {
      throw new ApiError(400, 'Invalid revision number')
    }
    const body = await parseOptionalJsonBody(request, RollbackSchema)
    const db = getDb()

    // Check if caller wants full rollback or wiki-only rollback (non-admins on global books can only roll back wiki)
    const wikiOnlyRequested = Boolean(body.wikiOnly)
    const { cookbook, user, isSiteAdmin } = await assertCookbookMutable(db, params.id, locals, {
      wikiOnly: wikiOnlyRequested || !locals.user?.isAdmin,
    })

    const effectiveWikiOnly =
      cookbook.scope === 'global' && !isSiteAdmin ? true : wikiOnlyRequested

    const { cookbook: updated, revision } = await rollbackCookbookToRevision(db, {
      cookbookId: cookbook.id,
      targetRevisionNumber: revNum,
      expectedRevision: body.expectedRevision,
      authorUserId: user.id,
      wikiOnly: effectiveWikiOnly,
      summary: body.summary,
    })

    return apiOk({ cookbook: updated, revision })
  } catch (err) {
    return handleApiError(err, 'POST /api/cookbooks/[id]/revisions/[rev]/rollback')
  }
}
