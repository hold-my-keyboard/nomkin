import type { RequestHandler } from './$types'
import { households } from '@meal-plan/db'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { callAgentsJson } from '$lib/server/agents-proxy'
import { requireHousehold } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { ApiError, apiError, apiOk, handleApiError, parseJsonBody } from '$lib/server/http'
import { householdScope } from '$lib/server/providers'
import { sanitizeSessionOverrides } from '$lib/server/session-overrides'

const MAX_PHOTO_BYTES = 15 * 1024 * 1024

function assertImagePayloadValid(bytes: Uint8Array, mimeType: string): void {
  if (bytes.byteLength === 0) throw new ApiError(400, 'Uploaded image file is empty')
  if (bytes.byteLength > MAX_PHOTO_BYTES) throw new ApiError(413, 'Image file exceeds 15 MB limit')
  if (!mimeType.toLowerCase().startsWith('image/')) {
    throw new ApiError(415, 'Only image uploads are supported')
  }
}

const PhotoJsonSchema = z.object({
  imageBase64: z.string().min(20, 'Image data is required').max(22_000_000),
  mimeType: z.string().trim().min(3).max(80).default('image/jpeg'),
  dinnerwareId: z.string().trim().max(80).nullable().optional(),
  scaleReference: z
    .enum([
      'dinnerware',
      'credit_card',
      'us_quarter',
      'standard_fork',
      'ruler_cm',
      'ruler_in',
      'kitchen_scale_readout',
      'none',
    ])
    .optional(),
  notes: z.string().max(2000).nullable().optional(),
  sessionOverrides: z.record(z.string(), z.unknown()).optional(),
})

export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    const contentType = request.headers.get('content-type') ?? ''

    let imageBase64 = ''
    let mimeType = 'image/jpeg'
    let dinnerwareId: string | null | undefined
    let scaleReference: string | undefined
    let notes: string | null | undefined
    let sessionOverrides: Record<string, unknown> | undefined

    if (contentType.includes('multipart/form-data')) {
      const form = await request.formData()
      const fileEntry = form.get('image') ?? form.get('file') ?? form.get('photo')
      if (!(fileEntry instanceof File)) {
        throw new ApiError(400, 'Multipart request must include an "image" or "file" upload')
      }
      const bytes = new Uint8Array(await fileEntry.arrayBuffer())
      mimeType = fileEntry.type || 'image/jpeg'
      assertImagePayloadValid(bytes, mimeType)
      imageBase64 = Buffer.from(bytes).toString('base64')
      const dw = form.get('dinnerwareId')
      dinnerwareId = typeof dw === 'string' && dw.trim() ? dw.trim() : null
      const sr = form.get('scaleReference')
      scaleReference = typeof sr === 'string' && sr.trim() ? sr.trim() : undefined
      const n = form.get('notes')
      notes = typeof n === 'string' && n.trim() ? n.trim() : null
      const ov = form.get('sessionOverrides')
      if (typeof ov === 'string' && ov.trim()) {
        try {
          sessionOverrides = JSON.parse(ov) as Record<string, unknown>
        } catch {
          // ignore malformed overrides
        }
      }
    } else {
      const body = await parseJsonBody(request, PhotoJsonSchema)
      const cleaned = body.imageBase64.replace(/^data:[^;]+;base64,/, '')
      const decodedBytes = new Uint8Array(Buffer.from(cleaned, 'base64'))
      assertImagePayloadValid(decodedBytes, body.mimeType)
      imageBase64 = cleaned
      mimeType = body.mimeType
      dinnerwareId = body.dinnerwareId
      scaleReference = body.scaleReference
      notes = body.notes
      sessionOverrides = body.sessionOverrides
    }

    const safeOverrides = sanitizeSessionOverrides(sessionOverrides, { isSiteAdmin: user.isAdmin })

    // Look up matching household dinnerware calibration profile if selected
    let dinnerwareProfile: Record<string, unknown> | null = null
    try {
      const [household] = await getDb()
        .select({ dinnerwareProfiles: households.dinnerwareProfiles })
        .from(households)
        .where(eq(households.id, householdId))
        .limit(1)

      if (household?.dinnerwareProfiles?.length && dinnerwareId) {
        dinnerwareProfile =
          household.dinnerwareProfiles.find((d) => d.id === dinnerwareId) ?? null
      }
    } catch {
      dinnerwareProfile = null
    }

    const effectiveScaleRef = scaleReference ?? (dinnerwareId ? 'dinnerware' : 'none')

    const agentRes = await callAgentsJson<Record<string, unknown>>('/api/vision/analyze-meal', {
      method: 'POST',
      body: {
        imageBase64,
        mimeType,
        householdId,
        scope: householdScope(householdId),
        dinnerwareId: dinnerwareId ?? undefined,
        dinnerwareProfile: dinnerwareProfile ?? undefined,
        scaleReference: effectiveScaleRef,
        notes: notes ?? undefined,
        sessionOverrides: safeOverrides,
      },
      timeoutMs: 90_000,
    })

    if (!agentRes.ok) {
      return apiError(
        agentRes.error ?? 'Vision analysis failed. Verify your Grok/Vision provider key in Admin › AI Providers.',
        agentRes.status,
        {
          agentsOffline: Boolean(agentRes.offline),
          calibration: {
            dinnerwareId: dinnerwareId ?? null,
            dinnerwareProfile,
            scaleReference: effectiveScaleRef,
          },
        },
      )
    }

    const data = agentRes.data ?? {}
    const agentCalibration =
      data.calibration && typeof data.calibration === 'object'
        ? (data.calibration as Record<string, unknown>)
        : {}
    const items = Array.isArray(data.items) ? data.items : []
    const components = Array.isArray(data.components) ? data.components : []
    const mealTitle =
      typeof data.mealTitle === 'string' && data.mealTitle.trim()
        ? data.mealTitle.trim()
        : items.length > 1
          ? 'Meal Photo'
          : typeof (items[0] as { name?: unknown } | undefined)?.name === 'string'
            ? String((items[0] as { name: string }).name)
            : 'Meal Photo'
    const recommendedGrouping =
      data.recommendedGrouping === 'meal' || data.recommendedGrouping === 'separate'
        ? data.recommendedGrouping
        : items.length > 1
          ? 'meal'
          : 'separate'

    return apiOk({
      ...data,
      mealTitle,
      recommendedGrouping,
      components,
      items,
      calibration: {
        ...agentCalibration,
        dinnerwareId: dinnerwareId ?? null,
        dinnerwareProfile: dinnerwareProfile ?? (agentCalibration.dinnerwareProfile ?? null),
        scaleReference: effectiveScaleRef,
      },
    })
  } catch (err) {
    return handleApiError(err, 'POST /api/logs/photo')
  }
}
