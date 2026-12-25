import type { RequestHandler } from './$types'
import { householdInvites, householdMembers, households } from '@meal-plan/db'
import {
  inferCountryFromTimeZone,
  isValidIanaTimeZone,
  normalizeCountryCode,
  resolveHouseholdPantryLocations,
} from '@meal-plan/domain'
import { and, asc, desc, eq, gt, isNull } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold, requireHouseholdAdmin } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { getAppUrl } from '$lib/server/env'
import { ApiError, apiOk, handleApiError, parseJsonBody } from '$lib/server/http'
import { geocodePostalCode } from '$lib/server/stores'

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

const PantryLocationSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1)
    .max(48)
    .regex(/^[a-z0-9][a-z0-9_-]*$/, 'Location ID must use lowercase letters, numbers, dashes, or underscores'),
  label: z.string().trim().min(1).max(60),
  kind: z.enum(['fridge', 'freezer', 'pantry', 'counter', 'other']).optional(),
})

const UpdateHouseholdSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  timezone: z.string().trim().min(1).max(100).optional(),
  countryCode: z.string().trim().max(10).nullable().optional(),
  zipCode: z.string().trim().max(20).nullable().optional(),
  homeAddress: z.string().trim().max(240).nullable().optional(),
  latitude: z.number().min(-90).max(90).nullable().optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
  maxTravelMiles: z.number().positive().max(100).optional(),
  shoppingBoundary: ShoppingBoundarySchema.optional(),
  weeklyGroceryBudgetCents: z.number().int().min(0).max(10_000_000).nullable().optional(),
  pantryEnabled: z.boolean().optional(),
  pantryLocations: z.array(PantryLocationSchema).min(1).max(20).optional(),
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

    let isHouseholdAdmin = false
    try {
      await requireHouseholdAdmin(locals)
      isHouseholdAdmin = true
    } catch (err) {
      if (!(err instanceof ApiError) || err.status !== 403) {
        throw err
      }
    }

    const [members, invites] = await Promise.all([
      db
        .select()
        .from(householdMembers)
        .where(eq(householdMembers.householdId, householdId))
        .orderBy(asc(householdMembers.createdAt)),
      isHouseholdAdmin
        ? db
            .select()
            .from(householdInvites)
            .where(
              and(
                eq(householdInvites.householdId, householdId),
                isNull(householdInvites.acceptedAt),
                gt(householdInvites.expiresAt, new Date()),
              ),
            )
            .orderBy(desc(householdInvites.createdAt))
        : Promise.resolve([]),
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
    if (body.homeAddress !== undefined) updates.homeAddress = body.homeAddress || null
    if (body.latitude !== undefined) updates.latitude = body.latitude
    if (body.longitude !== undefined) updates.longitude = body.longitude
    if (body.maxTravelMiles !== undefined) updates.maxTravelMiles = body.maxTravelMiles
    if (body.shoppingBoundary !== undefined) updates.shoppingBoundary = body.shoppingBoundary
    if (body.weeklyGroceryBudgetCents !== undefined) {
      updates.weeklyGroceryBudgetCents = body.weeklyGroceryBudgetCents
    }
    if (body.pantryEnabled !== undefined) updates.pantryEnabled = body.pantryEnabled
    if (body.pantryLocations !== undefined) {
      const normalized = resolveHouseholdPantryLocations(body.pantryLocations)
      if (normalized.length !== body.pantryLocations.length) {
        throw new ApiError(400, 'Duplicate or invalid pantry storage location IDs')
      }
      updates.pantryLocations = normalized
    }
    if (body.kitchenEquipment !== undefined) updates.kitchenEquipment = body.kitchenEquipment
    if (body.dinnerwareProfiles !== undefined) updates.dinnerwareProfiles = body.dinnerwareProfiles

    // Auto-geocode postal/ZIP code only when no explicit lat/lng was provided AND
    // either the household has no home pin yet or the postal code / country changed.
    // This keeps unrelated Family Settings saves from overwriting a custom home pin.
    if (body.zipCode && body.latitude === undefined && body.longitude === undefined) {
      const [existingHh] = await db
        .select({
          zipCode: households.zipCode,
          countryCode: households.countryCode,
          timezone: households.timezone,
          latitude: households.latitude,
          longitude: households.longitude,
        })
        .from(households)
        .where(eq(households.id, householdId))
        .limit(1)

      const existingZip = existingHh?.zipCode?.trim() || null
      const nextZip = body.zipCode.trim() || null
      const existingCountry = normalizeCountryCode(existingHh?.countryCode)
      const nextCountry =
        updates.countryCode !== undefined ? updates.countryCode : existingCountry
      const hasExistingPin =
        typeof existingHh?.latitude === 'number' &&
        Number.isFinite(existingHh.latitude) &&
        typeof existingHh?.longitude === 'number' &&
        Number.isFinite(existingHh.longitude)
      const zipChanged = nextZip !== existingZip
      const countryChanged = updates.countryCode !== undefined && nextCountry !== existingCountry

      if (!hasExistingPin || zipChanged || countryChanged) {
        const effectiveTimezone = updates.timezone ?? existingHh?.timezone ?? null
        const geocodeCountry = nextCountry ?? inferCountryFromTimeZone(effectiveTimezone)
        const geo = await geocodePostalCode(body.zipCode, { countryCode: geocodeCountry }).catch(() => null)
        if (geo) {
          updates.latitude = geo.lat
          updates.longitude = geo.lng
          if (body.homeAddress === undefined) {
            updates.homeAddress = geo.displayName?.trim().slice(0, 240) || null
          }
        }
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
