import type { RequestHandler } from './$types'
import { agentDocOverrides } from '@meal-plan/db'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { getLocalDocMerged } from '$lib/server/agent-docs'
import { callAgentsJson } from '$lib/server/agents-proxy'
import { requireSiteAdmin } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, parseJsonBody } from '$lib/server/http'

const UpdateDocSchema = z.object({
  markdownContent: z.string().min(1, 'Markdown content cannot be empty').max(200_000),
})

function normalizeDocId(raw: string): string {
  const clean = raw.replace(/^\/+|\/+$/g, '').replace(/\.md$/i, '')
  if (!clean || clean.includes('..')) {
    throw new ApiError(400, 'Invalid document ID')
  }
  return clean
}

export const GET: RequestHandler = async ({ locals, params }) => {
  try {
    requireSiteAdmin(locals)
    const docId = normalizeDocId(params.docId)

    const remote = await callAgentsJson<Record<string, unknown>>(`/api/docs/${docId}`, {
      timeoutMs: 4000,
    })

    if (remote.ok && remote.data && typeof remote.data.effectiveMarkdown === 'string') {
      return apiOk({
        ...remote.data,
        source: 'agents',
      })
    }

    const localDoc = await getLocalDocMerged(docId)
    if (!localDoc) {
      throw new ApiError(404, `Agent doc not found: ${docId}`)
    }

    return apiOk({
      ...localDoc,
      source: 'local',
    })
  } catch (err) {
    return handleApiError(err, 'GET /api/admin/docs/[...docId]')
  }
}

export const PUT: RequestHandler = async ({ locals, params, request }) => {
  try {
    const user = requireSiteAdmin(locals)
    const docId = normalizeDocId(params.docId)
    const body = await parseJsonBody(request, UpdateDocSchema)
    const db = getDb()

    await db
      .insert(agentDocOverrides)
      .values({
        docId,
        markdownContent: body.markdownContent,
        updatedByUserId: user.id,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: agentDocOverrides.docId,
        set: {
          markdownContent: body.markdownContent,
          updatedByUserId: user.id,
          updatedAt: new Date(),
        },
      })

    // Best-effort sync to running agents service
    const remote = await callAgentsJson<Record<string, unknown>>(`/api/docs/${docId}`, {
      method: 'PUT',
      body: { markdownContent: body.markdownContent },
      timeoutMs: 4000,
    })

    if (remote.ok && remote.data && typeof remote.data.effectiveMarkdown === 'string') {
      return apiOk({ ...remote.data, source: 'agents' })
    }

    const merged = await getLocalDocMerged(docId)
    return apiOk({
      ...(merged ?? {
        id: docId,
        title: docId,
        sourceMarkdown: body.markdownContent,
        effectiveMarkdown: body.markdownContent,
        hasOverride: true,
        sections: [],
      }),
      source: 'local',
    })
  } catch (err) {
    return handleApiError(err, 'PUT /api/admin/docs/[...docId]')
  }
}

export const DELETE: RequestHandler = async ({ locals, params }) => {
  try {
    requireSiteAdmin(locals)
    const docId = normalizeDocId(params.docId)

    await getDb().delete(agentDocOverrides).where(eq(agentDocOverrides.docId, docId))

    const remote = await callAgentsJson<Record<string, unknown>>(`/api/docs/${docId}`, {
      method: 'DELETE',
      timeoutMs: 4000,
    })

    if (remote.ok && remote.data && typeof remote.data.effectiveMarkdown === 'string') {
      return apiOk({ ...remote.data, reset: true, source: 'agents' })
    }

    const merged = await getLocalDocMerged(docId)
    return apiOk({
      ...(merged ?? {
        id: docId,
        title: docId,
        sourceMarkdown: '',
        effectiveMarkdown: '',
        hasOverride: false,
        sections: [],
      }),
      reset: true,
      source: 'local',
    })
  } catch (err) {
    return handleApiError(err, 'DELETE /api/admin/docs/[...docId]')
  }
}
