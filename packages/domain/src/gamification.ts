/**
 * Tamagotchi-Lite Companion Loop, XP Levels, Badges, Accessory Shop & Macro-Tetris Engine.
 * Strictly growth-positive and zero-punishment: companions NEVER die or lose progress,
 * and children (<18 / child_growth) NEVER see calorie-deficit suggestions.
 */

export interface LevelProgress {
  level: number
  xpTotal: number
  currentLevelFloorXp: number
  nextLevelXp: number
  progressPct: number
}

export function xpFloorForLevel(level: number): number {
  if (!Number.isFinite(level) || level <= 1) return 0
  const n = Math.floor(level) - 1
  return Math.round(60 * n + 40 * n * n)
}

export function levelForXp(xpTotalRaw: number): LevelProgress {
  const xpTotal = Number.isFinite(xpTotalRaw) && xpTotalRaw > 0 ? Math.floor(xpTotalRaw) : 0
  let level = 1
  while (level < 99 && xpTotal >= xpFloorForLevel(level + 1)) {
    level += 1
  }
  const currentLevelFloorXp = xpFloorForLevel(level)
  const nextLevelXp = xpFloorForLevel(level + 1)
  const span = Math.max(1, nextLevelXp - currentLevelFloorXp)
  const progressPct = Math.min(100, Math.max(0, Math.round(((xpTotal - currentLevelFloorXp) / span) * 100)))
  return {
    level,
    xpTotal,
    currentLevelFloorXp,
    nextLevelXp,
    progressPct,
  }
}

export type CompanionMood =
  | 'idle'
  | 'celebrate'
  | 'eating'
  | 'workout'
  | 'sleep'
  | 'petted'
  | 'dance'

export interface CompanionVitalsInput {
  mealsToday: number
  workoutsToday: number
  habitsToday: number
  checklistsToday?: number
  lastPettedHoursAgo?: number | null
  localHour?: number
}

export interface CompanionVitalsResult {
  mood: CompanionMood
  energyPct: number
  happinessPct: number
  statusLine: string
}

/**
 * Computes cheerful, non-punishing companion vitals.
 * Companions gently rest (`sleep`) late at night or during quiet gaps, and light up with real activity.
 */
export function computeCompanionVitals(input: CompanionVitalsInput): CompanionVitalsResult {
  const meals = Math.max(0, input.mealsToday || 0)
  const workouts = Math.max(0, input.workoutsToday || 0)
  const habits = Math.max(0, input.habitsToday || 0)
  const checklists = Math.max(0, input.checklistsToday || 0)
  const hour = typeof input.localHour === 'number' && Number.isFinite(input.localHour) ? input.localHour : 12

  const energyPct = Math.min(100, Math.max(48, 52 + meals * 10 + workouts * 18 + (hour >= 22 || hour < 6 ? -8 : 6)))
  const petBoost = input.lastPettedHoursAgo != null && input.lastPettedHoursAgo < 4 ? 14 : 0
  const happinessPct = Math.min(100, Math.max(52, 55 + meals * 8 + workouts * 12 + habits * 9 + checklists * 6 + petBoost))

  let mood: CompanionMood = 'idle'
  let statusLine = 'Cozy & cheering you on!'

  if (input.lastPettedHoursAgo != null && input.lastPettedHoursAgo < 0.08) {
    mood = 'petted'
    statusLine = 'Purring with joy from your head pats!'
  } else if (workouts > 0 && workouts >= meals) {
    mood = 'workout'
    statusLine = 'Pumped up from today’s movement!'
  } else if (meals > 0 && habits > 0 && workouts > 0) {
    mood = 'celebrate'
    statusLine = 'Thriving across food, movement & quests!'
  } else if (meals > 0) {
    mood = 'eating'
    statusLine = 'Fueled up from today’s nourishing meals!'
  } else if (habits > 0 || checklists > 0) {
    mood = 'dance'
    statusLine = 'Dancing over your completed quests!'
  } else if (hour >= 22 || hour < 6) {
    mood = 'sleep'
    statusLine = 'Curled up resting for tomorrow!'
  }

  return { mood, energyPct, happinessPct, statusLine }
}

export interface CompanionShopItem {
  id: string
  name: string
  description: string
  costCoins: number
  minLevel: number
}

export const COMPANION_SHOP_ITEMS: readonly CompanionShopItem[] = [
  { id: 'star-pin', name: 'Star Quest Pin', description: 'A shiny golden badge for steady quest finishers.', costCoins: 20, minLevel: 1 },
  { id: 'headband', name: 'Bolt Sweatband', description: 'Crisp athletic headband for movement lovers.', costCoins: 30, minLevel: 1 },
  { id: 'chef-hat', name: 'Miso Chef Toque', description: 'Classic pixel kitchen hat earned through home cooking.', costCoins: 40, minLevel: 2 },
  { id: 'shades', name: 'Cool Pixel Shades', description: 'Effortless sunset shades for high-streak days.', costCoins: 55, minLevel: 2 },
  { id: 'sprout-gold', name: 'Golden Leaf Sprout', description: 'Rare shimmering sprout glow.', costCoins: 80, minLevel: 3 },
  { id: 'crown', name: 'Nomkin Hearth Crown', description: 'Royal crown of household consistency.', costCoins: 120, minLevel: 5 },
]

export interface BadgeEvaluationStats {
  totalMealsLogged: number
  totalWorkoutsLogged: number
  totalHabitsCompleted: number
  bestStreakDays: number
  waterGoalHit: boolean
  familyQuestCompleted: boolean
}

export interface EarnedBadgeCandidate {
  badgeCode: string
  title: string
  description: string
  icon: string
}

export function evaluateNewBadges(stats: BadgeEvaluationStats): EarnedBadgeCandidate[] {
  const badges: EarnedBadgeCandidate[] = []
  if (stats.totalMealsLogged >= 1) {
    badges.push({
      badgeCode: 'first-bite',
      title: 'First Bite',
      description: 'Logged your very first meal in Nomkin.',
      icon: 'utensils',
    })
  }
  if (stats.totalWorkoutsLogged >= 1) {
    badges.push({
      badgeCode: 'first-sweat',
      title: 'In Motion',
      description: 'Logged your first movement session with Bolt.',
      icon: 'dumbbell',
    })
  }
  if (stats.totalHabitsCompleted >= 5) {
    badges.push({
      badgeCode: 'quest-crusher',
      title: 'Quest Starter',
      description: 'Completed 5 daily habits or checklist quests.',
      icon: 'check-circle',
    })
  }
  if (stats.bestStreakDays >= 3) {
    badges.push({
      badgeCode: 'streak-3',
      title: '3-Day Spark',
      description: 'Kept a habit going for 3 scheduled days.',
      icon: 'flame',
    })
  }
  if (stats.bestStreakDays >= 7) {
    badges.push({
      badgeCode: 'streak-7',
      title: 'Week Warrior',
      description: 'Held a 7-day habit streak with grace.',
      icon: 'trophy',
    })
  }
  if (stats.waterGoalHit) {
    badges.push({
      badgeCode: 'hydration-hero',
      title: 'Hydration Hero',
      description: 'Reached 2,000ml+ of daily hydration.',
      icon: 'droplets',
    })
  }
  if (stats.familyQuestCompleted) {
    badges.push({
      badgeCode: 'family-team',
      title: 'Village Builder',
      description: 'Completed a collaborative Family Village Quest.',
      icon: 'sparkles',
    })
  }
  return badges
}

export interface MacroTetrisCandidate {
  id: string
  kind: 'product' | 'recipe'
  title: string
  brand?: string | null
  calories: number
  proteinG: number
  carbsG: number
  fatG: number
  fiberG: number
  novaGroup?: number | null
}

export interface MacroTetrisRemaining {
  calories: number
  proteinG: number
  fiberG: number
}

export interface MacroTetrisSuggestion {
  id: string
  kind: 'product' | 'recipe'
  title: string
  brand?: string | null
  calories: number
  proteinG: number
  fiberG: number
  score: number
  fitReason: string
}

/**
 * Recommends real catalog products or household recipes that neatly close remaining protein/fiber
 * targets without busting daily calories. Strictly skips calorie-deficit math for child profiles.
 */
export function computeMacroTetrisSuggestions(params: {
  remaining: MacroTetrisRemaining
  candidates: readonly MacroTetrisCandidate[]
  isChild: boolean
  limit?: number
}): MacroTetrisSuggestion[] {
  const limit = Math.max(1, Math.min(8, params.limit ?? 4))

  if (params.isChild) {
    // Kids ONLY see whole-food / growth-friendly produce & nutrient-rich snacks (never calorie limits!)
    return params.candidates
      .filter((c) => c.calories > 40 && c.calories <= 450 && (c.fiberG >= 2 || c.proteinG >= 4 || (c.novaGroup ?? 3) <= 2))
      .slice(0, limit)
      .map((c) => ({
        id: c.id,
        kind: c.kind,
        title: c.title,
        brand: c.brand ?? null,
        calories: Math.round(c.calories),
        proteinG: Math.round(c.proteinG * 10) / 10,
        fiberG: Math.round(c.fiberG * 10) / 10,
        score: Math.round(c.proteinG * 2 + c.fiberG * 3),
        fitReason: c.fiberG >= 3 ? `Rich in fiber (${Math.round(c.fiberG)}g)` : `Balanced fuel (${Math.round(c.proteinG)}g protein)`,
      }))
  }

  const calCap = Math.max(180, params.remaining.calories + 75)
  const scored: MacroTetrisSuggestion[] = []

  for (const c of params.candidates) {
    if (!Number.isFinite(c.calories) || c.calories <= 0) continue
    if (c.calories > calCap) continue
    const p = Math.max(0, c.proteinG || 0)
    const f = Math.max(0, c.fiberG || 0)
    const calEfficiency = (p * 4 + f * 6) / Math.max(80, c.calories)
    let score = calEfficiency * 40
    const reasons: string[] = []
    if (params.remaining.proteinG > 10 && p >= 8) {
      score += Math.min(params.remaining.proteinG, p) * 1.4
      reasons.push(`+${Math.round(p)}g protein`)
    }
    if (params.remaining.fiberG > 3 && f >= 3) {
      score += Math.min(params.remaining.fiberG, f) * 2.2
      reasons.push(`+${Math.round(f)}g fiber`)
    }
    if ((c.novaGroup ?? 3) <= 2) {
      score += 8
    }
    if (reasons.length === 0) {
      reasons.push(`${Math.round(c.calories)} kcal clean fit`)
    }
    scored.push({
      id: c.id,
      kind: c.kind,
      title: c.title,
      brand: c.brand ?? null,
      calories: Math.round(c.calories),
      proteinG: Math.round(p * 10) / 10,
      fiberG: Math.round(f * 10) / 10,
      score: Math.round(score),
      fitReason: reasons.join(' · '),
    })
  }

  scored.sort((a, b) => b.score - a.score || b.proteinG - a.proteinG)
  return scored.slice(0, limit)
}
