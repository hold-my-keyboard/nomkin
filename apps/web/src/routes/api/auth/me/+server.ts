import type { RequestHandler } from './$types'
import { users } from '@meal-plan/db'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { getUserHouseholdContext, listPendingHouseholdLinksForUser, requireUser, sanitizeUser } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { apiOk, handleApiError, parseJsonBody } from '$lib/server/http'
import { ensureSeeded } from '$lib/server/seed'

type ThemePreferenceWithUnits = {
  mode: 'system' | 'light' | 'dark'
  lightTheme: string
  darkTheme: string
  unitSystem?: 'imperial' | 'metric'
}

const DEFAULT_THEME_PREF: ThemePreferenceWithUnits = {
  mode: 'system',
  lightTheme: 'nomkin-meadow',
  darkTheme: 'nomkin-arcade',
  unitSystem: 'imperial',
}

function resolveUnitSystem(pref: unknown): 'imperial' | 'metric' {
  if (pref && typeof pref === 'object' && 'unitSystem' in pref) {
    const val = (pref as { unitSystem?: unknown }).unitSystem
    if (val === 'metric' || val === 'imperial') return val
  }
  return 'imperial'
}

export const GET: RequestHandler = async ({ locals, url }) => {
  try {
    void ensureSeeded()

    if (!locals.user) {
      return apiOk({
        authenticated: false,
        user: null,
        unitSystem: 'imperial' as const,
        household: null,
        members: [],
        activeMemberId: null,
        householdRole: null,
        isHouseholdAdmin: false,
        pendingHouseholdLinks: [],
      })
    }

    const context = await getUserHouseholdContext(locals.user.id)
    const requestedMemberId = url.searchParams.get('memberId')
    const activeMemberId =
      requestedMemberId && context.members.some((m) => m.id === requestedMemberId)
        ? requestedMemberId
        : context.activeMemberId
    const selfMember = context.members.find((m) => m.userId === locals.user!.id) ?? null
    const householdRole = selfMember?.role ?? locals.householdRole ?? null
    const isHouseholdAdmin = Boolean(
      selfMember
        ? !selfMember.isManagedProfile && (selfMember.role === 'owner' || selfMember.role === 'adult')
        : !locals.isManagedProfile && (householdRole === 'owner' || householdRole === 'adult'),
    )
    const unitSystem = resolveUnitSystem(locals.user.themePreference)
    const pendingHouseholdLinks = await listPendingHouseholdLinksForUser(locals.user.id)

    return apiOk({
      authenticated: true,
      user: locals.user,
      unitSystem,
      household: context.household,
      members: context.members,
      activeMemberId,
      householdRole,
      isHouseholdAdmin,
      pendingHouseholdLinks,
    })
  } catch (err) {
    return handleApiError(err, 'GET /api/auth/me')
  }
}

const UpdateProfileSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  avatarUrl: z.string().url().nullable().optional(),
  unitSystem: z.enum(['imperial', 'metric']).optional(),
  themePreference: z
    .object({
      mode: z.enum(['system', 'light', 'dark']),
      lightTheme: z.string().min(1).max(64),
      darkTheme: z.string().min(1).max(64),
      unitSystem: z.enum(['imperial', 'metric']).optional(),
    })
    .optional(),
})

export const PATCH: RequestHandler = async ({ locals, request }) => {
  try {
    const user = requireUser(locals)
    const body = await parseJsonBody(request, UpdateProfileSchema)
    const db = getDb()

    const updates: Partial<typeof users.$inferInsert> = {
      updatedAt: new Date(),
    }
    if (body.name !== undefined) updates.name = body.name
    if (body.avatarUrl !== undefined) updates.avatarUrl = body.avatarUrl

    if (body.themePreference !== undefined || body.unitSystem !== undefined) {
      const existingPref = (user.themePreference ?? DEFAULT_THEME_PREF) as ThemePreferenceWithUnits
      const nextUnitSystem =
        body.unitSystem ??
        body.themePreference?.unitSystem ??
        resolveUnitSystem(existingPref)

      const mergedPref: ThemePreferenceWithUnits = {
        mode: body.themePreference?.mode ?? existingPref.mode ?? DEFAULT_THEME_PREF.mode,
        lightTheme:
          body.themePreference?.lightTheme ?? existingPref.lightTheme ?? DEFAULT_THEME_PREF.lightTheme,
        darkTheme:
          body.themePreference?.darkTheme ?? existingPref.darkTheme ?? DEFAULT_THEME_PREF.darkTheme,
        unitSystem: nextUnitSystem,
      }
      updates.themePreference = mergedPref as typeof users.$inferInsert['themePreference']
    }

    const [updated] = await db
      .update(users)
      .set(updates)
      .where(eq(users.id, user.id))
      .returning()

    const sanitized = updated ? sanitizeUser(updated) : user
    const unitSystem = resolveUnitSystem(updated?.themePreference ?? updates.themePreference ?? user.themePreference)
    return apiOk({ user: sanitized, unitSystem })
  } catch (err) {
    return handleApiError(err, 'PATCH /api/auth/me')
  }
}
