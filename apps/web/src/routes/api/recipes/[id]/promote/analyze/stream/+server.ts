import type { RequestHandler } from './$types'
import { recipes } from '@meal-plan/db'
import { and, eq, isNull } from 'drizzle-orm'
import { assertAdultOrAdmin, requireHousehold } from '$lib/server/auth-guards'
import { getDb } from '$lib/server/db'
import { getAgentsAuthHeaders, getAgentsUrl } from '$lib/server/env'
import { ApiError, handleApiError, isUuid } from '$lib/server/http'
import { householdScope } from '$lib/server/providers'
import { runLocalDeterministicPromoteAnalysis } from '$lib/server/recipes'
import { createSseResponse } from '$lib/server/sse'

export const POST: RequestHandler = async ({ locals, params, request }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    if (!user.isAdmin) {
      await assertAdultOrAdmin(locals)
    }

    const recipeId = params.id
    if (!isUuid(recipeId)) {
      throw new ApiError(400, 'Invalid recipe ID', { code: 'INVALID_ID' })
    }

    const db = getDb()
    const [source] = await db
      .select({
        id: recipes.id,
        scope: recipes.scope,
        householdId: recipes.householdId,
        title: recipes.title,
      })
      .from(recipes)
      .where(and(eq(recipes.id, recipeId), isNull(recipes.archivedAt)))
      .limit(1)

    if (!source || source.householdId !== householdId) {
      throw new ApiError(404, 'Recipe not found', { code: 'NOT_FOUND' })
    }
    if (source.scope === 'global' || source.householdId === null) {
      throw new ApiError(400, 'Recipe is already published in the Global Official Cookbook.', {
        code: 'ALREADY_GLOBAL',
      })
    }

    return createSseResponse(
      async (writer) => {
        const upstreamAbort = new AbortController()
        const onAbort = () => upstreamAbort.abort()
        writer.signal.addEventListener('abort', onAbort, { once: true })
        const upstreamTimeout = setTimeout(() => upstreamAbort.abort(), 45_000)

        try {
          writer.send('step', {
            step: 1,
            totalSteps: 3,
            stage: 'normalize',
            label: 'Normalizing recipe & stripping local store brands',
            status: 'running',
          })

          // Try upstream agents `/api/recipes/canonicalize` (supports either SSE stream or JSON)
          let usedUpstream = false
          try {
            const upstreamUrl = `${getAgentsUrl()}/api/recipes/canonicalize`
            const res = await fetch(upstreamUrl, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Accept: 'text/event-stream, application/json',
                ...getAgentsAuthHeaders(),
              },
              body: JSON.stringify({
                recipeId,
                householdId,
                scope: householdScope(householdId),
                stream: true,
              }),
              signal: upstreamAbort.signal,
            })

            if (res.ok && res.body) {
              const contentType = (res.headers.get('content-type') ?? '').toLowerCase()
              if (contentType.includes('text/event-stream')) {
                usedUpstream = true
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
                const payload = (await res.json().catch(() => null)) as
                  | { ok?: boolean; analysis?: Record<string, unknown>; [key: string]: unknown }
                  | null
                if (payload?.ok) {
                  usedUpstream = true
                  const analysis = (payload.analysis ?? payload) as Record<string, unknown>
                  writer.send('step', {
                    step: 1,
                    totalSteps: 3,
                    stage: 'normalize',
                    label: 'Normalized recipe & stripped local store brands',
                    status: 'done',
                  })
                  writer.send('step', {
                    step: 2,
                    totalSteps: 3,
                    stage: 'retrieve',
                    label: 'Searched Global Cookbook & Dish Family taxonomy',
                    status: 'done',
                  })
                  writer.send('step', {
                    step: 3,
                    totalSteps: 3,
                    stage: 'judge',
                    label: 'Promotion analysis ready',
                    status: 'done',
                  })
                  writer.send('analysis', analysis)
                  writer.send('done', { ok: true, analysis })
                }
              }
            }
          } catch {
            // Fall through cleanly to local deterministic canonicalizer
          }

          if (!usedUpstream && !writer.isClosed()) {
            writer.send('activity', {
              stage: 'retrieve',
              message: 'Running local deterministic fingerprint & taxonomy analysis...',
            })
            writer.send('step', {
              step: 1,
              totalSteps: 3,
              stage: 'normalize',
              label: 'Normalized recipe & stripped local store brands',
              status: 'done',
            })
            writer.send('step', {
              step: 2,
              totalSteps: 3,
              stage: 'retrieve',
              label: 'Checking Global Cookbook & Dish Families',
              status: 'running',
            })

            const local = await runLocalDeterministicPromoteAnalysis(db, recipeId, householdId)
            if (!local || 'error' in local) {
              writer.send('error', {
                message: local && 'error' in local ? local.error : 'Recipe not found',
              })
              return
            }

            writer.send('step', {
              step: 2,
              totalSteps: 3,
              stage: 'retrieve',
              label: `Checked ${local.candidates.length} Global candidate(s) & ${local.dishFamilies.length} taxonomy nodes`,
              status: 'done',
            })
            writer.send('step', {
              step: 3,
              totalSteps: 3,
              stage: 'judge',
              label: 'Promotion analysis ready',
              status: 'done',
              detail: `${local.recommendedAction} · ${local.globalPreview.canonicalTitle}`,
            })
            writer.send('analysis', local)
            writer.send('done', { ok: true, analysis: local })
          }
        } catch (err) {
          if (!writer.isClosed()) {
            writer.send('error', {
              message: err instanceof Error ? err.message : 'Promotion analysis failed',
            })
          }
        } finally {
          clearTimeout(upstreamTimeout)
          writer.signal.removeEventListener('abort', onAbort)
          writer.close()
        }
      },
      {
        signal: request.signal,
        keepaliveMs: 10_000,
      },
    )
  } catch (err) {
    return handleApiError(err, 'POST /api/recipes/[id]/promote/analyze/stream')
  }
}
