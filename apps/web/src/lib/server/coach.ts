import { and, desc, eq, gte } from 'drizzle-orm'
import {
  foodLogs,
  habitCompletions,
  habitDefinitions,
  mealPlanEntries,
  memberBodyMetrics,
  memberCompanionProfiles,
  workoutSessions,
  type MealPlanDb,
} from '@meal-plan/db'
import { computeStreakWithGrace } from '@meal-plan/domain'

export interface UsualFoodSuggestion {
  key: string
  title: string
  mealSlot: 'breakfast' | 'lunch' | 'dinner' | 'snack' | 'drink'
  productId: string | null
  recipeId: string | null
  servings: number
  grams: number | null
  calories: number
  proteinG: number
  carbsG: number
  fatG: number
  fiberG: number
  addedSugarG: number
  sodiumMg: number
  frequency: number
  lastLoggedDate: string
}

/**
 * Aggregates real frequently logged foods for 1-tap "Your Usuals" quick-relogging.
 * Zero synthetic placeholders: returns [] until the member has logged real items.
 */
export async function getMemberUsuals(
  db: MealPlanDb,
  householdId: string,
  memberId: string,
  limit = 8,
): Promise<UsualFoodSuggestion[]> {
  const cutoff = new Date(Date.now() - 45 * 86_400_000)
  const cutoffIso = cutoff.toISOString().slice(0, 10)

  const recentLogs = await db
    .select()
    .from(foodLogs)
    .where(
      and(
        eq(foodLogs.householdId, householdId),
        eq(foodLogs.memberId, memberId),
        gte(foodLogs.logDate, cutoffIso),
      ),
    )
    .orderBy(desc(foodLogs.loggedAt))
    .limit(180)

  const buckets = new Map<string, UsualFoodSuggestion>()
  for (const row of recentLogs) {
    const cleanTitle = (row.title ?? '').trim()
    if (!cleanTitle) continue
    const key = cleanTitle.toLowerCase().replace(/\s+/g, ' ')
    const existing = buckets.get(key)
    if (!existing) {
      buckets.set(key, {
        key,
        title: cleanTitle,
        mealSlot: row.mealSlot,
        productId: row.productId,
        recipeId: row.recipeId,
        servings: row.servings,
        grams: row.grams,
        calories: Math.round(row.calories),
        proteinG: Math.round(row.proteinG * 10) / 10,
        carbsG: Math.round(row.carbsG * 10) / 10,
        fatG: Math.round(row.fatG * 10) / 10,
        fiberG: Math.round(row.fiberG * 10) / 10,
        addedSugarG: Math.round((row.addedSugarG ?? 0) * 10) / 10,
        sodiumMg: Math.round(row.sodiumMg ?? 0),
        frequency: 1,
        lastLoggedDate: row.logDate,
      })
    } else {
      existing.frequency += 1
    }
  }

  return [...buckets.values()]
    .sort((a, b) => b.frequency - a.frequency || b.lastLoggedDate.localeCompare(a.lastLoggedDate))
    .slice(0, limit)
}

export interface DeterministicBriefing {
  date: string
  headline: string
  summary: string
  highlights: string[]
  tonightDinnerTitle: string | null
  stats: {
    mealsCount: number
    calories: number
    proteinG: number
    fiberG: number
    workoutMinutes: number
    habitsDone: number
    habitsTotal: number
    waterMl: number
    bestHabitStreak: number
    companionLevel: number
  }
}

/**
 * Generates a crisp, zero-hallucination Daily Pulse briefing grounded in today's real DB state.
 * Strictly growth-positive and free of calorie-deficit messaging when `isChild === true`.
 */
export async function buildDeterministicBriefing(params: {
  db: MealPlanDb
  householdId: string
  memberId: string
  memberName: string
  todayDate: string
  calorieTarget: number
  proteinTargetG: number
  fiberTargetG: number
  isChild: boolean
}): Promise<DeterministicBriefing> {
  const { db, householdId, memberId, todayDate, isChild } = params

  const [todayLogs, todayWorkouts, todayMetricRows, habits, completions, todayPlanRows, companionRows] =
    await Promise.all([
      db
        .select()
        .from(foodLogs)
        .where(
          and(
            eq(foodLogs.householdId, householdId),
            eq(foodLogs.memberId, memberId),
            eq(foodLogs.logDate, todayDate),
          ),
        ),
      db
        .select()
        .from(workoutSessions)
        .where(
          and(
            eq(workoutSessions.householdId, householdId),
            eq(workoutSessions.memberId, memberId),
            eq(workoutSessions.workoutDate, todayDate),
          ),
        ),
      db
        .select()
        .from(memberBodyMetrics)
        .where(and(eq(memberBodyMetrics.memberId, memberId), eq(memberBodyMetrics.metricDate, todayDate)))
        .limit(1),
      db
        .select()
        .from(habitDefinitions)
        .where(eq(habitDefinitions.householdId, householdId)),
      db
        .select()
        .from(habitCompletions)
        .where(and(eq(habitCompletions.householdId, householdId), eq(habitCompletions.memberId, memberId))),
      db
        .select()
        .from(mealPlanEntries)
        .where(and(eq(mealPlanEntries.householdId, householdId), eq(mealPlanEntries.planDate, todayDate))),
      db
        .select()
        .from(memberCompanionProfiles)
        .where(eq(memberCompanionProfiles.memberId, memberId))
        .limit(1),
    ])

  const calories = Math.round(todayLogs.reduce((s, r) => s + (r.calories || 0), 0))
  const proteinG = Math.round(todayLogs.reduce((s, r) => s + (r.proteinG || 0), 0))
  const fiberG = Math.round(todayLogs.reduce((s, r) => s + (r.fiberG || 0), 0))
  const workoutMinutes = todayWorkouts.reduce((s, w) => s + (w.durationMinutes || 0), 0)
  const waterMl = todayMetricRows[0]?.waterMl ?? 0

  const activeHabits = habits.filter((h) => !h.archivedAt && (h.isFamilyShared || h.memberId === memberId))
  const doneIdsToday = new Set(
    completions.filter((c) => c.completedDate === todayDate).map((c) => c.habitId),
  )
  let bestStreak = 0
  for (const h of activeHabits) {
    const dates = completions.filter((c) => c.habitId === h.id).map((c) => c.completedDate)
    const st = computeStreakWithGrace({ completedDates: dates, todayDate })
    if (st.currentStreak > bestStreak) bestStreak = st.currentStreak
  }

  const dinner = todayPlanRows.find((e) => e.mealSlot === 'dinner')?.title ?? null
  const companionLevel = companionRows[0]?.level ?? 1

  const highlights: string[] = []
  if (isChild) {
    highlights.push(
      todayLogs.length > 0
        ? `Logged ${todayLogs.length} balanced ${todayLogs.length === 1 ? 'meal' : 'meals'} today.`
        : 'Ready for a colorful breakfast and bright produce today!',
    )
    highlights.push(
      workoutMinutes > 0
        ? `${workoutMinutes} minutes of active play & movement logged with Bolt!`
        : 'Grab 20+ minutes of outdoor play or sports today!',
    )
  } else {
    const pRem = Math.max(0, Math.round(params.proteinTargetG - proteinG))
    const fRem = Math.max(0, Math.round(params.fiberTargetG - fiberG))
    if (todayLogs.length === 0) {
      highlights.push(`Daily anchor: aim for ~${params.proteinTargetG}g protein & ${params.fiberTargetG}g fiber.`)
    } else {
      highlights.push(`${calories} / ${params.calorieTarget} kcal · ${proteinG}g protein logged (${pRem}g left), ${fRem}g fiber left.`)
    }
    highlights.push(
      workoutMinutes > 0
        ? `${workoutMinutes} min movement completed today — great momentum!`
        : 'Even a brisk 15-minute walk or quick strength set unlocks +30 XP with Bolt.',
    )
  }

  if (activeHabits.length > 0) {
    highlights.push(`${doneIdsToday.size}/${activeHabits.length} daily quests checked off with Tally.`)
  }
  if (dinner) {
    highlights.push(`Tonight’s family plan: ${dinner}.`)
  }

  const firstName = params.memberName.split(/\s+/)[0] || 'Friend'
  const headline =
    workoutMinutes > 0 && todayLogs.length > 0
      ? `Strong rhythm today, ${firstName}!`
      : todayLogs.length > 0 || doneIdsToday.size > 0
        ? `You’re rolling cleanly today, ${firstName}.`
        : `Fresh day ahead, ${firstName}!`

  const summary = dinner
    ? `Your Hearth crew is synced — ${dinner} is lined up tonight.`
    : `Tap a Usual below to log in one second, check off a quest, or ask Bolt for a quick routine.`

  return {
    date: todayDate,
    headline,
    summary,
    highlights,
    tonightDinnerTitle: dinner,
    stats: {
      mealsCount: todayLogs.length,
      calories,
      proteinG,
      fiberG,
      workoutMinutes,
      habitsDone: doneIdsToday.size,
      habitsTotal: activeHabits.length,
      waterMl,
      bestHabitStreak: bestStreak,
      companionLevel,
    },
  }
}
