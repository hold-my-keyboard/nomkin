import type { RequestHandler } from './$types'
import { householdInvites, householdMembers, households } from '@meal-plan/db'
import { inferCountryFromTimeZone, isValidIanaTimeZone, normalizeCountryCode } from '@meal-plan/domain'
import { and, asc, desc, eq, gt, isNull } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold, requireHouseholdAdmin } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { getAppUrl } from '$lib/server/env'
import { ApiError, apiOk, handleApiError, parseJsonBody } from '$lib/server/http'
import { geocodeZipCode } from '$lib/server/stores'

const DinnerwareItemSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().trim().min(1).max(100),
  kind: z.enum(['dinner_plate', 'salad_plate', 'bowl', 'mug', 'glass', 'container']),
  diameterCm: z.number().positive().max(100),
  depthCm: z.number().positive().max(50).optional(),
  capacityMl: z.number().positive().max(10000).optional(),
})

const ShoppingBoundarySchema = z
  .object({
    mode: z.enum(['circle', 'polygon']),
    radiusMiles: z.number().positive().max(100).optional(),
    polygon: z
      .array(
        z.object({
          lat: z.number().min(-90).max(90),
          lng: z.number().min(-180).max(180),
        }),
      )
      .max(500)
      .optional(),
  })
  .nullable()

const UpdateHouseholdSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  timezone: z.string().trim().min(1).max(100).optional(),
  countryCode: z.string().trim().max(10).nullable().optional(),
  zipCode: z.string().trim().max(20).nullable().optional(),
  latitude: z.number().min(-90).max(90).nullable().optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
  maxTravelMiles: z.number().positive().max(100).optional(),
  shoppingBoundary: ShoppingBoundarySchema.optional(),
  weeklyGroceryBudgetCents: z.number().int().min(0).max(10_000_000).nullable().optional(),
  kitchenEquipment: z.array(z.string().trim().min(1).max(64)).max(50).optional(),
  dinnerwareProfiles: z.array(DinnerwareItemSchema).max(40).optional(),
})

export const GET: RequestHandler = async ({ locals, request }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    const db = getDb()

    const [household] = await db
      .select()
      .from(households)
      .where(eq(households.id, householdId))
      .limit(1)

    if (!household) {
      throw new ApiError(404, 'Household not found')
    }

    const [members, invites] = await Promise.all([
      db
        .select()
        .from(householdMembers)
        .where(eq(householdMembers.householdId, householdId))
        .orderBy(asc(householdMembers.createdAt)),
      db
        .select()
        .from(householdInvites)
        .where(
          and(
            eq(householdInvites.householdId, householdId),
            isNull(householdInvites.acceptedAt),
            gt(householdInvites.expiresAt, new Date()),
          ),
        )
        .orderBy(desc(householdInvites.createdAt)),
    ])

    const appUrl = getAppUrl(request)
    return apiOk({
      household,
      members,
      invites: invites.map((inv) => ({
        ...inv,
        inviteUrl: `${appUrl}/invite/${inv.token}`,
      })),
    })
  } catch (err) {
    return handleApiError(err, 'GET /api/household')
  }
}

export const PATCH: RequestHandler = async ({ locals, request }) => {
  try {
    const { householdId } = await requireHouseholdAdmin(locals)
    const body = await parseJsonBody(request, UpdateHouseholdSchema)
    const db = getDb()

    const updates: Partial<typeof households.$inferInsert> = {
      updatedAt: new Date(),
    }

    if (body.name !== undefined) updates.name = body.name
    if (body.timezone !== undefined) {
      if (!isValidIanaTimeZone(body.timezone)) {
        throw new ApiError(400, 'Invalid IANA timezone identifier')
      }
      updates.timezone = body.timezone
    }
    if (body.countryCode !== undefined) {
      if (body.countryCode === null || body.countryCode === '') {
        updates.countryCode = null
      } else {
        const normalizedCountry = normalizeCountryCode(body.countryCode)
        if (!normalizedCountry) {
          throw new ApiError(400, 'Invalid ISO country code (use a 2-letter code such as MX or US)')
        }
        updates.countryCode = normalizedCountry
      }
    }
    if (body.zipCode !== undefined) updates.zipCode = body.zipCode
    if (body.latitude !== undefined) updates.latitude = body.latitude
    if (body.longitude !== undefined) updates.longitude = body.longitude
    if (body.maxTravelMiles !== undefined) updates.maxTravelMiles = body.maxTravelMiles
    if (body.shoppingBoundary !== undefined) updates.shoppingBoundary = body.shoppingBoundary
    if (body.weeklyGroceryBudgetCents !== undefined) {
      updates.weeklyGroceryBudgetCents = body.weeklyGroceryBudgetCents
    }
    if (body.kitchenEquipment !== undefined) updates.kitchenEquipment = body.kitchenEquipment
    if (body.dinnerwareProfiles !== undefined) updates.dinnerwareProfiles = body.dinnerwareProfiles

    // Auto-geocode postal/ZIP code if user updated it without providing explicit lat/lng
    if (body.zipCode && body.latitude === undefined && body.longitude === undefined) {
      let effectiveCountry = updates.countryCode !== undefined ? updates.countryCode : null
      let effectiveTimezone = updates.timezone ?? null
      if (!effectiveCountry) {
        const [existingHh] = await db
          .select({ countryCode: households.countryCode, timezone: households.timezone })
          .from(households)
          .where(eq(households.id, householdId))
          .limit(1)
        if (updates.countryCode === undefined) {
          effectiveCountry = existingHh?.countryCode ?? null
        }
        effectiveTimezone = effectiveTimezone ?? existingHh?.timezone ?? null
      }
      const geocodeCountry = effectiveCountry ?? inferCountryFromTimeZone(effectiveTimezone)
      const geo = await geocodeZipCode(body.zipCode, { countryCode: geocodeCountry })
      if (geo) {
        updates.latitude = geo.lat
        updates.longitude = geo.lng
      }
    }

    const [updated] = await db
      .update(households)
      .set(updates)
      .where(eq(households.id, householdId))
      .returning()

    if (!updated) {
      throw new ApiError(404, 'Household not found')
    }

    return apiOk({ household: updated })
  } catch (err) {
    return handleApiError(err, 'PATCH /api/household')
  }
}
