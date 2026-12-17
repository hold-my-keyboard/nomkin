import { describe, expect, test } from 'bun:test'
import {
  COMPANION_SHOP_ITEMS,
  computeCompanionVitals,
  computeMacroTetrisSuggestions,
  evaluateNewBadges,
  levelForXp,
  xpFloorForLevel,
} from '../src/index'

describe('Phase 4 Gamification, Tamagotchi-Lite & Macro Tetris', () => {
  test('levelForXp progresses monotonically and calculates level progress cleanly', () => {
    expect(levelForXp(0)).toEqual({
      level: 1,
      xpTotal: 0,
      currentLevelFloorXp: 0,
      nextLevelXp: xpFloorForLevel(2),
      progressPct: 0,
    })

    const lv2Xp = xpFloorForLevel(2)
    expect(levelForXp(lv2Xp).level).toBe(2)
    expect(levelForXp(lv2Xp + 15).progressPct).toBeGreaterThan(0)
    expect(levelForXp(-50).level).toBe(1)
  })

  test('computeCompanionVitals is non-punishing and responds to meals, workouts, petting & night sleep', () => {
    const nightIdle = computeCompanionVitals({
      mealsToday: 0,
      workoutsToday: 0,
      habitsToday: 0,
      localHour: 23,
    })
    expect(nightIdle.mood).toBe('sleep')
    expect(nightIdle.energyPct).toBeGreaterThanOrEqual(45)
    expect(nightIdle.happinessPct).toBeGreaterThanOrEqual(50)

    const petted = computeCompanionVitals({
      mealsToday: 1,
      workoutsToday: 0,
      habitsToday: 1,
      lastPettedHoursAgo: 0.02,
      localHour: 14,
    })
    expect(petted.mood).toBe('petted')
    expect(petted.happinessPct).toBeGreaterThan(nightIdle.happinessPct)

    const activeAll = computeCompanionVitals({
      mealsToday: 3,
      workoutsToday: 1,
      habitsToday: 2,
      localHour: 17,
    })
    expect(activeAll.mood).toBe('celebrate')
    expect(activeAll.energyPct).toBeGreaterThan(80)
  })

  test('evaluateNewBadges & COMPANION_SHOP_ITEMS are well-formed', () => {
    expect(COMPANION_SHOP_ITEMS.length).toBeGreaterThanOrEqual(5)
    const badges = evaluateNewBadges({
      totalMealsLogged: 4,
      totalWorkoutsLogged: 2,
      totalHabitsCompleted: 6,
      bestStreakDays: 7,
      waterGoalHit: true,
      familyQuestCompleted: true,
    })
    const codes = badges.map((b) => b.badgeCode)
    expect(codes).toContain('first-bite')
    expect(codes).toContain('first-sweat')
    expect(codes).toContain('streak-3')
    expect(codes).toContain('streak-7')
    expect(codes).toContain('hydration-hero')
    expect(codes).toContain('family-team')
  })

  test('computeMacroTetrisSuggestions ranks protein/fiber fits for adults and stays growth-positive for kids', () => {
    const candidates = [
      { id: 'c1', kind: 'product' as const, title: 'Greek Yogurt', calories: 120, proteinG: 18, carbsG: 7, fatG: 0, fiberG: 0, novaGroup: 1 },
      { id: 'c2', kind: 'product' as const, title: 'Raspberries & Chia', calories: 130, proteinG: 3, carbsG: 20, fatG: 4, fiberG: 9, novaGroup: 1 },
      { id: 'c3', kind: 'recipe' as const, title: 'Huge Pasta', calories: 850, proteinG: 25, carbsG: 110, fatG: 30, fiberG: 4, novaGroup: 1 },
    ]

    const adult = computeMacroTetrisSuggestions({
      remaining: { calories: 350, proteinG: 30, fiberG: 10 },
      candidates,
      isChild: false,
      limit: 4,
    })
    expect(adult.map((a) => a.id)).not.toContain('c3')
    expect(adult.length).toBe(2)

    const kid = computeMacroTetrisSuggestions({
      remaining: { calories: 200, proteinG: 15, fiberG: 5 },
      candidates,
      isChild: true,
      limit: 4,
    })
    expect(kid.every((k) => !k.fitReason.includes('kcal'))).toBe(true)
  })
})
