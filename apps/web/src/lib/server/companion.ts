import { and, desc, eq, gte, sql } from 'drizzle-orm'
import {
  familyQuests,
  foodLogs,
  habitCompletions,
  households,
  memberBadges,
  memberBodyMetrics,
  memberCompanionProfiles,
  memberDailyActivityRollup,
  workoutSessions,
  xpLedgerEvents,
  type MealPlanDb,
} from '@meal-plan/db'
import {
  computeAgeYearsFromBirthDate,
  evaluateNewBadges,
  formatLocalDateKey,
  getLocalMondayDateKey,
  levelForXp,
} from '@meal-plan/domain'

export function getTodayDateString(timeZone?: string | null): string {
  return formatLocalDateKey(new Date(), timeZone)
}

export async function resolveHouseholdTimeZone(
  db: MealPlanDb,
  householdId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ timezone: households.timezone })
    .from(households)
    .where(eq(households.id, householdId))
    .limit(1)
  return row?.timezone ?? null
}

export function isPediatricMember(member: {
  role?: string | null
  goalKind?: string | null
  birthYear?: number | null
  birthDate?: string | null
}): boolean {
  if (member.role === 'child' || member.goalKind === 'child_growth') return true
  const bAge = computeAgeYearsFromBirthDate(member.birthDate)
  if (bAge !== null) return bAge < 18
  if (typeof member.birthYear === 'number' && Number.isFinite(member.birthYear)) {
    return new Date().getFullYear() - member.birthYear < 18
  }
  return false
}

export async function ensureCompanionProfile(
  db: MealPlanDb,
  householdId: string,
  memberId: string,
) {
  await db
    .insert(memberCompanionProfiles)
    .values({
      householdId,
      memberId,
      companionName: 'Pip',
      species: 'sprout',
      xpTotal: 0,
      level: 1,
      coins: 0,
      mood: 'idle',
      energyPct: 80,
      happinessPct: 80,
      unlockedAccessoriesJson: [],
    })
    .onConflictDoNothing()

  const [row] = await db
    .select()
    .from(memberCompanionProfiles)
    .where(eq(memberCompanionProfiles.memberId, memberId))
    .limit(1)

  return row!
}

export async function ensureWeeklyFamilyQuests(
  db: MealPlanDb,
  householdId: string,
  weekStart: string,
) {
  const existing = await db
    .select()
    .from(familyQuests)
    .where(and(eq(familyQuests.householdId, householdId), eq(familyQuests.weekStart, weekStart)))

  if (existing.length > 0) return existing

  const defaults = [
    {
      householdId,
      weekStart,
      title: 'Shared Family Table',
      description: 'Log 15 nourishing meals across the household this week.',
      metricKind: 'family_meals',
      targetValue: 15,
      rewardCoins: 60,
    },
    {
      householdId,
      weekStart,
      title: 'Household Movement Spark',
      description: 'Complete 6 movement sessions together this week.',
      metricKind: 'family_workouts',
      targetValue: 6,
      rewardCoins: 75,
    },
    {
      householdId,
      weekStart,
      title: 'Quest Keepers Unite',
      description: 'Finish 12 daily habits or checklists as a family.',
      metricKind: 'family_habits',
      targetValue: 12,
      rewardCoins: 50,
    },
  ]

  await db.insert(familyQuests).values(defaults)

  return await db
    .select()
    .from(familyQuests)
    .where(and(eq(familyQuests.householdId, householdId), eq(familyQuests.weekStart, weekStart)))
}

export interface AwardXpInput {
  db: MealPlanDb
  householdId: string
  memberId: string
  eventKey: string
  category: 'meal' | 'workout' | 'habit' | 'checklist' | 'hydration' | 'quest' | 'pet' | 'bonus'
  xpDelta: number
  coinsDelta: number
  label: string
  activityDate: string
  workoutMinutes?: number
  incrementFamilyQuest?: boolean
}

/**
 * Idempotently awards XP & coins via unique `(member_id, event_key)`, updates companion level/mood,
 * daily activity rollup, badges, and weekly family village quests.
 */
export async function awardMemberXp(input: AwardXpInput): Promise<{
  awarded: boolean
  xpTotal: number
  level: number
  coins: number
}> {
  const { db, householdId, memberId } = input
  const profile = await ensureCompanionProfile(db, householdId, memberId)

  const inserted = await db
    .insert(xpLedgerEvents)
    .values({
      householdId,
      memberId,
      eventKey: input.eventKey,
      category: input.category,
      xpDelta: Math.max(0, Math.round(input.xpDelta)),
      coinsDelta: Math.max(0, Math.round(input.coinsDelta)),
      label: input.label,
    })
    .onConflictDoNothing()
    .returning({ id: xpLedgerEvents.id })

  if (inserted.length === 0) {
    return {
      awarded: false,
      xpTotal: profile.xpTotal,
      level: profile.level,
      coins: profile.coins,
    }
  }

  const nextXp = Math.max(0, profile.xpTotal + Math.max(0, Math.round(input.xpDelta)))
  const nextCoins = Math.max(0, profile.coins + Math.max(0, Math.round(input.coinsDelta)))
  const prog = levelForXp(nextXp)
  const nextMood =
    input.category === 'workout'
      ? 'workout'
      : input.category === 'meal'
        ? 'eating'
        : input.category === 'pet'
          ? 'petted'
          : 'celebrate'

  await db
    .update(memberCompanionProfiles)
    .set({
      xpTotal: nextXp,
      level: prog.level,
      coins: nextCoins,
      mood: nextMood,
      lastFedAt: input.category === 'meal' ? new Date() : profile.lastFedAt,
      lastPettedAt: input.category === 'pet' ? new Date() : profile.lastPettedAt,
      updatedAt: new Date(),
    })
    .where(eq(memberCompanionProfiles.id, profile.id))

  // Update daily activity rollup
  await db
    .insert(memberDailyActivityRollup)
    .values({
      householdId,
      memberId,
      activityDate: input.activityDate,
      mealsLogged: input.category === 'meal' ? 1 : 0,
      workoutsLogged: input.category === 'workout' ? 1 : 0,
      workoutMinutes: input.category === 'workout' ? Math.max(0, Math.round(input.workoutMinutes ?? 0)) : 0,
      habitsCompleted: input.category === 'habit' ? 1 : 0,
      checklistsCompleted: input.category === 'checklist' ? 1 : 0,
      xpEarned: Math.max(0, Math.round(input.xpDelta)),
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [memberDailyActivityRollup.memberId, memberDailyActivityRollup.activityDate],
      set: {
        mealsLogged:
          input.category === 'meal'
            ? sql`${memberDailyActivityRollup.mealsLogged} + 1`
            : memberDailyActivityRollup.mealsLogged,
        workoutsLogged:
          input.category === 'workout'
            ? sql`${memberDailyActivityRollup.workoutsLogged} + 1`
            : memberDailyActivityRollup.workoutsLogged,
        workoutMinutes:
          input.category === 'workout'
            ? sql`${memberDailyActivityRollup.workoutMinutes} + ${Math.max(0, Math.round(input.workoutMinutes ?? 0))}`
            : memberDailyActivityRollup.workoutMinutes,
        habitsCompleted:
          input.category === 'habit'
            ? sql`${memberDailyActivityRollup.habitsCompleted} + 1`
            : memberDailyActivityRollup.habitsCompleted,
        checklistsCompleted:
          input.category === 'checklist'
            ? sql`${memberDailyActivityRollup.checklistsCompleted} + 1`
            : memberDailyActivityRollup.checklistsCompleted,
        xpEarned: sql`${memberDailyActivityRollup.xpEarned} + ${Math.max(0, Math.round(input.xpDelta))}`,
        updatedAt: new Date(),
      },
    })

  // Advance matching weekly family quests if applicable
  if (input.incrementFamilyQuest !== false) {
    const metricKind =
      input.category === 'meal'
        ? 'family_meals'
        : input.category === 'workout'
          ? 'family_workouts'
          : input.category === 'habit' || input.category === 'checklist'
            ? 'family_habits'
            : null
    if (metricKind) {
      const weekStart = getLocalMondayDateKey(new Date())
      await ensureWeeklyFamilyQuests(db, householdId, weekStart)
      const matching = await db
        .select()
        .from(familyQuests)
        .where(
          and(
            eq(familyQuests.householdId, householdId),
            eq(familyQuests.weekStart, weekStart),
            eq(familyQuests.metricKind, metricKind),
          ),
        )
      for (const q of matching) {
        const nextVal = q.currentValue + 1
        const completedNow = !q.completedAt && nextVal >= q.targetValue
        await db
          .update(familyQuests)
          .set({
            currentValue: nextVal,
            ...(completedNow ? { completedAt: new Date() } : {}),
          })
          .where(eq(familyQuests.id, q.id))
      }
    }
  }

  // Evaluate milestone badges
  const [mealCountRow] = await db
    .select({ c: sql<number>`count(*)::int` })
    .from(foodLogs)
    .where(and(eq(foodLogs.householdId, householdId), eq(foodLogs.memberId, memberId)))
  const [workoutCountRow] = await db
    .select({ c: sql<number>`count(*)::int` })
    .from(workoutSessions)
    .where(and(eq(workoutSessions.householdId, householdId), eq(workoutSessions.memberId, memberId)))
  const [habitCountRow] = await db
    .select({ c: sql<number>`count(*)::int` })
    .from(habitCompletions)
    .where(and(eq(habitCompletions.householdId, householdId), eq(habitCompletions.memberId, memberId)))
  const [maxWaterRow] = await db
    .select({ w: sql<number>`coalesce(max(${memberBodyMetrics.waterMl}), 0)::int` })
    .from(memberBodyMetrics)
    .where(and(eq(memberBodyMetrics.householdId, householdId), eq(memberBodyMetrics.memberId, memberId)))
  const completedQuests = await db
    .select({ id: familyQuests.id })
    .from(familyQuests)
    .where(and(eq(familyQuests.householdId, householdId), gte(familyQuests.currentValue, familyQuests.targetValue)))
    .limit(1)

  const candidates = evaluateNewBadges({
    totalMealsLogged: Number(mealCountRow?.c ?? 0),
    totalWorkoutsLogged: Number(workoutCountRow?.c ?? 0),
    totalHabitsCompleted: Number(habitCountRow?.c ?? 0),
    bestStreakDays: Math.min(7, Number(habitCountRow?.c ?? 0)),
    waterGoalHit: Number(maxWaterRow?.w ?? 0) >= 2000,
    familyQuestCompleted: completedQuests.length > 0,
  })

  for (const b of candidates) {
    await db
      .insert(memberBadges)
      .values({
        householdId,
        memberId,
        badgeCode: b.badgeCode,
        title: b.title,
        description: b.description,
        icon: b.icon,
      })
      .onConflictDoNothing()
  }

  return {
    awarded: true,
    xpTotal: nextXp,
    level: prog.level,
    coins: nextCoins,
  }
}

export async function getMemberXpHistory(db: MealPlanDb, memberId: string, limit = 15) {
  return await db
    .select()
    .from(xpLedgerEvents)
    .where(eq(xpLedgerEvents.memberId, memberId))
    .orderBy(desc(xpLedgerEvents.createdAt))
    .limit(limit)
}
