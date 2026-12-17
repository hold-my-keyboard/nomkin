import type { RequestHandler } from './$types'
import { memberCompanionProfiles } from '@meal-plan/db'
import { COMPANION_SHOP_ITEMS, levelForXp } from '@meal-plan/domain'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import {
  awardMemberXp,
  ensureCompanionProfile,
  getTodayDateString,
  resolveHouseholdTimeZone,
} from '$lib/server/companion'
import { getDb } from '$lib/server/db'
import { resolveMemberForHousehold } from '$lib/server/food-logs'
import { ApiError, apiOk, handleApiError, parseJsonBody } from '$lib/server/http'

const InteractSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('pet'),
    memberId: z.string().uuid().optional(),
  }),
  z.object({
    action: z.literal('rename'),
    memberId: z.string().uuid().optional(),
    name: z.string().trim().min(1).max(32),
  }),
  z.object({
    action: z.literal('unlock'),
    memberId: z.string().uuid().optional(),
    accessoryId: z.string().trim().min(1).max(40),
  }),
  z.object({
    action: z.literal('equip'),
    memberId: z.string().uuid().optional(),
    accessoryId: z.string().trim().max(40).nullable(),
  }),
])

export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    const body = await parseJsonBody(request, InteractSchema)
    const member = await resolveMemberForHousehold(householdId, user.id, body.memberId)
    const db = getDb()
    const profile = await ensureCompanionProfile(db, householdId, member.id)
    const tz = await resolveHouseholdTimeZone(db, householdId)
    const today = getTodayDateString(tz)

    if (body.action === 'pet') {
      const slot = Math.floor(new Date().getHours() / 4)
      const xpRes = await awardMemberXp({
        db,
        householdId,
        memberId: member.id,
        eventKey: `pet:${today}:slot-${slot}`,
        category: 'pet',
        xpDelta: 10,
        coinsDelta: 3,
        label: `Head pats for ${profile.companionName}`,
        activityDate: today,
        incrementFamilyQuest: false,
      })

      await db
        .update(memberCompanionProfiles)
        .set({ lastPettedAt: new Date(), mood: 'petted', updatedAt: new Date() })
        .where(eq(memberCompanionProfiles.id, profile.id))

      const refreshed = await ensureCompanionProfile(db, householdId, member.id)
      return apiOk({
        profile: refreshed,
        xpAwarded: xpRes.awarded ? 10 : 0,
        coinsAwarded: xpRes.awarded ? 3 : 0,
        levelProgress: levelForXp(refreshed.xpTotal),
      })
    }

    if (body.action === 'rename') {
      const [updated] = await db
        .update(memberCompanionProfiles)
        .set({ companionName: body.name, updatedAt: new Date() })
        .where(eq(memberCompanionProfiles.id, profile.id))
        .returning()
      return apiOk({ profile: updated, levelProgress: levelForXp(updated!.xpTotal) })
    }

    if (body.action === 'unlock') {
      const shopItem = COMPANION_SHOP_ITEMS.find((i) => i.id === body.accessoryId)
      if (!shopItem) throw new ApiError(400, 'Unknown accessory item')
      const unlocked = new Set(profile.unlockedAccessoriesJson ?? [])
      if (unlocked.has(shopItem.id)) {
        return apiOk({ profile, alreadyUnlocked: true, levelProgress: levelForXp(profile.xpTotal) })
      }
      if (profile.level < shopItem.minLevel) {
        throw new ApiError(400, `Requires Companion Level ${shopItem.minLevel}`)
      }
      if (profile.coins < shopItem.costCoins) {
        throw new ApiError(400, `Need ${shopItem.costCoins} Nomkin coins (you have ${profile.coins})`)
      }
      unlocked.add(shopItem.id)
      const [updated] = await db
        .update(memberCompanionProfiles)
        .set({
          coins: profile.coins - shopItem.costCoins,
          unlockedAccessoriesJson: [...unlocked],
          equippedAccessory: shopItem.id,
          updatedAt: new Date(),
        })
        .where(eq(memberCompanionProfiles.id, profile.id))
        .returning()

      return apiOk({ profile: updated, levelProgress: levelForXp(updated!.xpTotal) })
    }

    // Equip / unequip accessory
    const cleanAcc = body.accessoryId ? body.accessoryId.trim() : null
    if (cleanAcc && !(profile.unlockedAccessoriesJson ?? []).includes(cleanAcc)) {
      throw new ApiError(400, 'Accessory must be unlocked first')
    }
    const [updated] = await db
      .update(memberCompanionProfiles)
      .set({ equippedAccessory: cleanAcc, updatedAt: new Date() })
      .where(eq(memberCompanionProfiles.id, profile.id))
      .returning()

    return apiOk({ profile: updated, levelProgress: levelForXp(updated!.xpTotal) })
  } catch (err) {
    return handleApiError(err, 'POST /api/companion/interact')
  }
}
