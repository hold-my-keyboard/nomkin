import type { RequestHandler } from './$types'
import {
  habitCompletions,
  habitDefinitions,
  memberBadges,
  memberDailyActivityRollup,
} from '@meal-plan/db'
import {
  COMPANION_SHOP_ITEMS,
  computeCompanionVitals,
  computeStreakWithGrace,
  getLocalMondayDateKey,
  levelForXp,
  type HabitCadence,
} from '@meal-plan/domain'
import { and, desc, eq, isNull, or } from 'drizzle-orm'
import { requireHousehold } from '$lib/server/auth'
import {
  ensureCompanionProfile,
  ensureWeeklyFamilyQuests,
  getMemberXpHistory,
  getTodayDateString,
  resolveHouseholdTimeZone,
} from '$lib/server/companion'
import { getDb } from '$lib/server/db'
import { resolveMemberForHousehold } from '$lib/server/food-logs'
import { apiOk, handleApiError } from '$lib/server/http'

export const GET: RequestHandler = async ({ locals, url }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    const member = await resolveMemberForHousehold(householdId, user.id, url.searchParams.get('memberId') ?? undefined)
    const db = getDb()
    const tz = await resolveHouseholdTimeZone(db, householdId)
    const today = getTodayDateString(tz)
    const weekStart = getLocalMondayDateKey(new Date())

    const [profile, todayRollupRows, badges, quests, xpHistory, habits, completions] =
      await Promise.all([
        ensureCompanionProfile(db, householdId, member.id),
        db
          .select()
          .from(memberDailyActivityRollup)
          .where(
            and(
              eq(memberDailyActivityRollup.memberId, member.id),
              eq(memberDailyActivityRollup.activityDate, today),
            ),
          )
          .limit(1),
        db
          .select()
          .from(memberBadges)
          .where(and(eq(memberBadges.householdId, householdId), eq(memberBadges.memberId, member.id)))
          .orderBy(desc(memberBadges.earnedAt)),
        ensureWeeklyFamilyQuests(db, householdId, weekStart),
        getMemberXpHistory(db, member.id, 12),
        db
          .select()
          .from(habitDefinitions)
          .where(
            and(
              eq(habitDefinitions.householdId, householdId),
              isNull(habitDefinitions.archivedAt),
              or(eq(habitDefinitions.memberId, member.id), eq(habitDefinitions.isFamilyShared, true)),
            ),
          ),
        db
          .select()
          .from(habitCompletions)
          .where(and(eq(habitCompletions.householdId, householdId), eq(habitCompletions.memberId, member.id))),
      ])

    let bestStreak = 0
    for (const h of habits) {
      const dates = completions.filter((c) => c.habitId === h.id).map((c) => c.completedDate)
      const st = computeStreakWithGrace({
        completedDates: dates,
        todayDate: today,
        cadence: h.cadence as HabitCadence,
      })
      if (st.currentStreak > bestStreak) bestStreak = st.currentStreak
    }

    const todayRollup = todayRollupRows[0]
    const lastPettedHoursAgo = profile.lastPettedAt
      ? (Date.now() - profile.lastPettedAt.getTime()) / 3_600_000
      : null

    let localHour = new Date().getHours()
    try {
      localHour = Number(
        new Intl.DateTimeFormat('en-US', {
          timeZone: tz ?? undefined,
          hour: 'numeric',
          hour12: false,
        }).format(new Date()),
      )
    } catch {
      localHour = new Date().getHours()
    }
    const vitals = computeCompanionVitals({
      mealsToday: todayRollup?.mealsLogged ?? 0,
      workoutsToday: todayRollup?.workoutsLogged ?? 0,
      habitsToday: todayRollup?.habitsCompleted ?? 0,
      checklistsToday: todayRollup?.checklistsCompleted ?? 0,
      lastPettedHoursAgo,
      localHour: Number.isFinite(localHour) ? localHour : 12,
    })

    const levelProgress = levelForXp(profile.xpTotal)

    return apiOk({
      memberId: member.id,
      today,
      profile: {
        ...profile,
        mood: vitals.mood,
        energyPct: vitals.energyPct,
        happinessPct: vitals.happinessPct,
        statusLine: vitals.statusLine,
      },
      levelProgress,
      bestStreak,
      badges,
      familyQuests: quests,
      shopItems: COMPANION_SHOP_ITEMS,
      xpHistory,
    })
  } catch (err) {
    return handleApiError(err, 'GET /api/companion')
  }
}
