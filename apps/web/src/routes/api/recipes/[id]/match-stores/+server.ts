import type { RequestHandler } from './$types'
import { z } from 'zod'
import { callAgentsJson } from '$lib/server/agents-proxy'
import { assertAdultOrAdmin, assertRecipeReadable, requireHousehold } from '$lib/server/auth-guards'
import { getDb } from '$lib/server/db'
import { getAgentsAuthHeaders, getAgentsUrl } from '$lib/server/env'
import { apiOk, handleApiError, parseOptionalJsonBody } from '$lib/server/http'
import { createJob, serializeJob } from '$lib/server/jobs'
import { createSseResponse } from '$lib/server/sse'

const MatchStoresRequestSchema = z.object({
  force: z.boolean().default(false),
  allowResearch: z.boolean().default(true),
  maxResearchItems: z.number().int().min(0).max(12).default(12),
  stream: z.boolean().optional(),
  memberId: z.string().uuid().nullable().optional(),
})

const STREAM_HANDOFF_MS = 145_000

export const POST: RequestHandler = async ({ locals, params, request, url }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    if (!user.isAdmin) {
      await assertAdultOrAdmin(locals)
    }

    const db = getDb()
    const recipe = await assertRecipeReadable(db, params.id, householdId)
    const body = await parseOptionalJsonBody(request, MatchStoresRequestSchema)
    const wantStream = url.searchParams.get('stream') === 'true' || body.stream === true

    const upstreamPayload = {
      householdId,
      memberId: body.memberId ?? undefined,
      force: body.force,
      allowResearch: body.allowResearch,
      maxResearchItems: body.maxResearchItems,
      streamDeadlineMs: STREAM_HANDOFF_MS,
    }

    // 1. Streaming SSE mode (?stream=true) with 145s background handoff + request.signal abort plumbing
    if (wantStream) {
      return createSseResponse(
        async (writer) => {
          const upstreamAbort = new AbortController()
          const onClientAbort = () => upstreamAbort.abort(new Error('Client closed store-matcher stream'))
          writer.signal.addEventListener('abort', onClientAbort, { once: true })

          let handedOff = false
          const handoffTimer = setTimeout(() => {
            if (!writer.isClosed() && !handedOff) {
              handedOff = true
              writer.send('handoff', {
                recipeId: recipe.id,
                message: 'Continuing remaining local store matches in background AI Jobs...',
              })
              // Close the HTTP SSE connection cleanly without killing background ai_jobs work
              writer.close()
            }
          }, STREAM_HANDOFF_MS + 5_000)

          try {
            const upstreamUrl = `${getAgentsUrl()}/api/recipes/${encodeURIComponent(recipe.id)}/match-stores?stream=true`
            const res = await fetch(upstreamUrl, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Accept: 'text/event-stream, application/json',
                ...getAgentsAuthHeaders(),
              },
              body: JSON.stringify({ ...upstreamPayload, stream: true }),
              signal: upstreamAbort.signal,
            })

            if (!res.ok) {
              const text = await res.text().catch(() => '')
              let message = `Store matcher service returned HTTP ${res.status}`
              try {
                const parsed = JSON.parse(text) as { error?: string }
                if (parsed.error) message = parsed.error
              } catch {
                if (text.trim()) message = text.trim().slice(0, 240)
              }
              writer.send('error', { status: res.status, message })
              return
            }

            const ct = (res.headers.get('content-type') ?? '').toLowerCase()
            if (ct.includes('text/event-stream') && res.body) {
              const reader = res.body.getReader()
              const decoder = new TextDecoder()
              try {
                while (!writer.isClosed()) {
                  const { done, value } = await reader.read()
                  if (done) break
                  if (!value || value.byteLength === 0) continue
                  const chunk = decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n')
                  if (chunk && !writer.raw(chunk)) break
                }
                const tail = decoder.decode().replace(/\r\n/g, '\n')
                if (tail && !writer.isClosed()) writer.raw(tail)
              } finally {
                await reader.cancel().catch(() => {})
                reader.releaseLock()
              }
            } else {
              const jsonBody = await res.json().catch(() => ({ ok: false, error: 'Invalid response' }))
              writer.send('done', jsonBody)
            }
          } catch (err) {
            if (!writer.isClosed() && !handedOff) {
              writer.send('error', {
                message: err instanceof Error ? err.message : 'Local store auto-matcher stream failed',
              })
            }
          } finally {
            clearTimeout(handoffTimer)
            writer.signal.removeEventListener('abort', onClientAbort)
            writer.close()
          }
        },
        {
          signal: request.signal,
          keepaliveMs: 10_000,
        },
      )
    }

    // 2. Async JSON mode -> 202 + jobId
    const proxyRes = await callAgentsJson<{
      ok?: boolean
      jobId?: string | null
      job?: Record<string, unknown>
      status?: string
    }>(`/api/recipes/${encodeURIComponent(recipe.id)}/match-stores`, {
      method: 'POST',
      timeoutMs: 15_000,
      body: {
        ...upstreamPayload,
        background: true,
      },
    })

    if (proxyRes.ok && proxyRes.data) {
      return apiOk(
        {
          recipeId: recipe.id,
          jobId: proxyRes.data.jobId ?? (proxyRes.data.job?.id as string | undefined) ?? null,
          job: proxyRes.data.job ?? null,
          status: proxyRes.data.status ?? 'queued',
        },
        202,
      )
    }

    // Fallback: record queued job locally in Postgres ai_jobs so UI Job Queue tracks it cleanly
    const queuedJob = await createJob({
      householdId,
      memberId: body.memberId ?? null,
      jobType: 'match_recipe_stores',
      title: `Matching local store products: ${recipe.title.slice(0, 70)}`,
      status: 'queued',
      payload: { recipeId: recipe.id, force: body.force, allowResearch: body.allowResearch },
      entityType: 'recipe',
      entityId: recipe.id,
    })

    return apiOk(
      {
        recipeId: recipe.id,
        jobId: queuedJob.id,
        job: serializeJob(queuedJob),
        status: 'queued',
        agentsOffline: Boolean(proxyRes.offline),
      },
      202,
    )
  } catch (err) {
    return handleApiError(err, 'POST /api/recipes/[id]/match-stores')
  }
}
