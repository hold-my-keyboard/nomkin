import type { RequestHandler } from './$types'
import { users } from '@meal-plan/db'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  bindPendingHouseholdMembers,
  createUserSession,
  getUserHouseholdContext,
  sanitizeUser,
  verifyPassword,
} from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, parseJsonBody } from '$lib/server/http'
import { checkRateLimit, extractClientIp } from '$lib/server/rate-limit'
import { ensureSeeded } from '$lib/server/seed'

const LoginSchema = z.object({
  email: z.string().trim().email('Please provide a valid email address'),
  password: z.string().min(1, 'Password is required'),
})

export const POST: RequestHandler = async ({ request, cookies }) => {
  try {
    const body = await parseJsonBody(request, LoginSchema)
    const normalizedEmail = body.email.toLowerCase()
    const ip = extractClientIp(request)
    const rate = checkRateLimit({
      key: `auth-login:${ip}:${normalizedEmail}`,
      maxAttempts: 15,
      windowMs: 5 * 60_000,
    })
    if (!rate.allowed) {
      throw new ApiError(429, `Too many login attempts. Try again in ${rate.retryAfterSec}s`, {
        code: 'RATE_LIMITED',
      })
    }

    const db = getDb()

    const [user] = await db
      .select()
      .from(users)
      .where(sql`lower(${users.email}) = ${normalizedEmail}`)
      .limit(1)

    if (!user || !(await verifyPassword(body.password, user.passwordHash))) {
      throw new ApiError(401, 'Invalid email or password', { code: 'INVALID_CREDENTIALS' })
    }

    // Bind pre-provisioned household slots only when user email is verified
    const boundMembers = user.emailVerified
      ? await bindPendingHouseholdMembers({
          id: user.id,
          email: user.email,
        })
      : []

    await createUserSession({ userId: user.id, request, cookies })
    void ensureSeeded()

    const context = await getUserHouseholdContext(user.id)
    return apiOk({
      user: sanitizeUser(user),
      household: context.household,
      members: context.members,
      activeMemberId: context.activeMemberId,
      autoJoinedHousehold: boundMembers.length > 0,
    })
  } catch (err) {
    return handleApiError(err, 'POST /api/auth/login')
  }
}
