/**
 * Bounded in-memory sliding-window rate limiter for auth & sensitive endpoints.
 * Bypassed automatically when `NODE_ENV === 'test'`.
 */

export interface RateLimitOptions {
  key: string
  maxAttempts: number
  windowMs: number
}

export interface RateLimitResult {
  allowed: boolean
  remaining: number
  retryAfterSec: number
}

const MAX_BUCKETS = 4096
const buckets = new Map<string, number[]>()

function pruneStaleBuckets(now: number, windowMs: number): void {
  if (buckets.size < MAX_BUCKETS) return
  for (const [k, timestamps] of buckets) {
    const fresh = timestamps.filter((t) => now - t < windowMs)
    if (fresh.length === 0) buckets.delete(k)
    else buckets.set(k, fresh)
  }
  while (buckets.size >= MAX_BUCKETS) {
    const firstKey = buckets.keys().next().value
    if (firstKey === undefined) break
    buckets.delete(firstKey)
  }
}

export function extractClientIp(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for')
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim()
    if (first) return first
  }
  const realIp = request.headers.get('x-real-ip')?.trim()
  if (realIp) return realIp
  return 'unknown'
}

export function checkRateLimit(options: RateLimitOptions): RateLimitResult {
  if (process.env.NODE_ENV === 'test') {
    return { allowed: true, remaining: options.maxAttempts, retryAfterSec: 0 }
  }

  const now = Date.now()
  pruneStaleBuckets(now, options.windowMs)

  const existing = (buckets.get(options.key) ?? []).filter((t) => now - t < options.windowMs)
  if (existing.length >= options.maxAttempts) {
    const oldest = existing[0] ?? now
    const retryAfterSec = Math.max(1, Math.ceil((options.windowMs - (now - oldest)) / 1000))
    buckets.set(options.key, existing)
    return {
      allowed: false,
      remaining: 0,
      retryAfterSec,
    }
  }

  existing.push(now)
  buckets.set(options.key, existing)
  return {
    allowed: true,
    remaining: Math.max(0, options.maxAttempts - existing.length),
    retryAfterSec: 0,
  }
}

export function resetRateLimitsForTests(): void {
  buckets.clear()
}
