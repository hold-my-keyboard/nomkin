import { json } from '@sveltejs/kit'
import { ZodError, type z } from 'zod'

export class ApiError extends Error {
  readonly status: number
  readonly code?: string
  readonly extra?: Record<string, unknown>

  constructor(status: number, message: string, opts?: { code?: string; extra?: Record<string, unknown> }) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = opts?.code
    this.extra = opts?.extra
  }
}

export function apiOk<T extends Record<string, unknown>>(
  data: T,
  status = 200,
  headers?: HeadersInit,
): Response {
  return json({ ok: true, ...data }, { status, headers })
}

export function apiError(
  error: string,
  status = 400,
  extra?: Record<string, unknown>,
  headers?: HeadersInit,
): Response {
  return json({ ok: false, error, ...(extra ?? {}) }, { status, headers })
}

export function isUuid(value: string | null | undefined): value is string {
  if (!value) return false
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.trim())
}

export function isDbUnavailableError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const anyErr = err as { code?: string; message?: string; cause?: unknown }
  const code = String(anyErr.code ?? '')
  const msg = String(anyErr.message ?? '').toLowerCase()

  const unavailableCodes = new Set([
    'ECONNREFUSED',
    'ENOTFOUND',
    'ETIMEDOUT',
    'CONNECT_TIMEOUT',
    'ECONNRESET',
    '57P01',
    '57P03',
    '08006',
    '08001',
    '3D000',
    '42P01',
    '28P01',
  ])
  if (unavailableCodes.has(code)) return true
  if (
    msg.includes('econnrefused') ||
    msg.includes('connect_timeout') ||
    msg.includes('connection refused') ||
    msg.includes('does not exist') ||
    msg.includes('failed to connect') ||
    msg.includes('the database system is starting')
  ) {
    return true
  }
  if (anyErr.cause && anyErr.cause !== err) {
    return isDbUnavailableError(anyErr.cause)
  }
  return false
}

export function handleApiError(err: unknown, context?: string, headers?: HeadersInit): Response {
  if (err instanceof ApiError) {
    return apiError(
      err.message,
      err.status,
      { ...(err.code ? { code: err.code } : {}), ...(err.extra ?? {}) },
      headers,
    )
  }

  if (err instanceof ZodError) {
    const first = err.issues[0]
    const path = first?.path?.length ? `${first.path.join('.')}: ` : ''
    return apiError(
      first ? `Validation error — ${path}${first.message}` : 'Invalid request payload',
      400,
      { code: 'VALIDATION_ERROR', issues: err.issues },
      headers,
    )
  }

  if (isDbUnavailableError(err)) {
    return apiError(
      'Database is unavailable or schema is not pushed yet. Start PostgreSQL (`bun run db:up`) and run `bun run db:push`.',
      503,
      {
        code: 'DB_UNAVAILABLE',
        context,
        detail: err instanceof Error ? err.message : String(err),
      },
      headers,
    )
  }

  const message = err instanceof Error ? err.message : 'Internal server error'
  return apiError(message, 500, context ? { context } : undefined, headers)
}

export async function parseJsonBody<T>(request: Request, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown
  try {
    raw = await request.json()
  } catch {
    throw new ApiError(400, 'Request body must be valid JSON', { code: 'INVALID_JSON' })
  }
  return schema.parse(raw)
}

export async function parseOptionalJsonBody<T>(
  request: Request,
  schema: z.ZodType<T>,
  fallback: Record<string, unknown> = {},
): Promise<T> {
  const text = await request.text()
  if (!text.trim()) {
    return schema.parse(fallback)
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new ApiError(400, 'Request body must be valid JSON', { code: 'INVALID_JSON' })
  }
  return schema.parse(raw)
}

export function buildExtensionCorsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get('origin')
  const allowed =
    !origin ||
    origin.startsWith('chrome-extension://') ||
    origin.startsWith('moz-extension://') ||
    origin.startsWith('safari-web-extension://') ||
    /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin) ||
    /^https:\/\/[a-z0-9.-]+\.home\.lab(:\d+)?$/i.test(origin)

  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With',
    Vary: 'Origin',
  }

  if (origin && allowed) {
    headers['Access-Control-Allow-Origin'] = origin
    headers['Access-Control-Allow-Credentials'] = 'true'
  } else {
    headers['Access-Control-Allow-Origin'] = '*'
  }

  return headers
}
