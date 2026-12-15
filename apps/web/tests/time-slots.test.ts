import { describe, expect, test } from 'bun:test'
import {
  DAY_TIME_SLOTS,
  buildLoggedAtIso,
  defaultTimeForSlot,
  displayClockForLog,
  extractTimeHHMM,
  formatClockReadable,
  formatClockShort,
  groupLogsByTimeSlots,
  legacyMealSlotForTime,
  resolveTimeSlotForLog,
  timeSlotForHour,
} from '../src/lib/client/time-slots'

describe('Daily chronological time slots', () => {
  test('maps all 24 hours cleanly into the 6 ordered time slots', () => {
    expect(DAY_TIME_SLOTS).toHaveLength(6)
    expect(timeSlotForHour(5)).toBe('early_morning')
    expect(timeSlotForHour(8)).toBe('early_morning')
    expect(timeSlotForHour(9)).toBe('late_morning')
    expect(timeSlotForHour(11)).toBe('late_morning')
    expect(timeSlotForHour(12)).toBe('midday')
    expect(timeSlotForHour(14)).toBe('midday')
    expect(timeSlotForHour(15)).toBe('afternoon')
    expect(timeSlotForHour(17)).toBe('afternoon')
    expect(timeSlotForHour(18)).toBe('evening')
    expect(timeSlotForHour(20)).toBe('evening')
    expect(timeSlotForHour(21)).toBe('late_night')
    expect(timeSlotForHour(23)).toBe('late_night')
    expect(timeSlotForHour(0)).toBe('late_night')
    expect(timeSlotForHour(4)).toBe('late_night')
  })

  test('buildLoggedAtIso and extractTimeHHMM round-trip local date and time accurately', () => {
    const iso = buildLoggedAtIso('2026-12-15', '13:45')
    expect(extractTimeHHMM(iso)).toBe('13:45')
    expect(formatClockShort(iso)).toBe('1:45p')
    expect(formatClockReadable('07:05')).toBe('7:05 AM')
    expect(formatClockReadable('00:15')).toBe('12:15 AM')
    expect(formatClockReadable('12:00')).toBe('12:00 PM')
  })

  test('defaultTimeForSlot returns live time when today and inside slot, else slot midpoint', () => {
    const fakeNow = new Date(2026, 11, 15, 13, 18, 0) // Dec 15, 2026 1:18 PM local
    expect(defaultTimeForSlot('midday', '2026-12-15', fakeNow)).toBe('13:18')
    expect(defaultTimeForSlot('early_morning', '2026-12-15', fakeNow)).toBe('07:30')
    expect(defaultTimeForSlot('midday', '2026-12-14', fakeNow)).toBe('12:30')
    expect(defaultTimeForSlot(null, '2026-12-15', fakeNow)).toBe('13:18')
  })

  test('groupLogsByTimeSlots orders chronologically, computes rollups, and flags current window', () => {
    const fakeNow = new Date(2026, 11, 15, 13, 10, 0) // Midday
    const logs = [
      {
        id: 'b',
        logDate: '2026-12-15',
        loggedAt: buildLoggedAtIso('2026-12-15', '12:30'),
        mealSlot: 'lunch',
        captureGroupIndex: 1,
        enrichmentStatus: 'verified',
        calories: 150,
        proteinG: 0,
        carbsG: 41,
        fatG: 0,
      },
      {
        id: 'a',
        logDate: '2026-12-15',
        loggedAt: buildLoggedAtIso('2026-12-15', '12:30'),
        mealSlot: 'lunch',
        captureGroupIndex: 0,
        enrichmentStatus: 'needs_confirm',
        calories: 490,
        proteinG: 43,
        carbsG: 40,
        fatG: 19.5,
      },
      {
        id: 'c',
        logDate: '2026-12-15',
        loggedAt: buildLoggedAtIso('2026-12-15', '07:45'),
        mealSlot: 'breakfast',
        enrichmentStatus: 'verified',
        calories: 320,
        proteinG: 24,
        carbsG: 20,
        fatG: 15,
      },
    ]

    const buckets = groupLogsByTimeSlots(logs, '2026-12-15', fakeNow)
    const early = buckets.find((b) => b.def.id === 'early_morning')!
    const midday = buckets.find((b) => b.def.id === 'midday')!
    const evening = buckets.find((b) => b.def.id === 'evening')!

    expect(early.items.map((i) => i.id)).toEqual(['c'])
    expect(early.totalCalories).toBe(320)
    expect(early.isCurrentWindow).toBe(false)

    expect(midday.items.map((i) => i.id)).toEqual(['a', 'b'])
    expect(midday.totalCalories).toBe(640)
    expect(midday.totalProteinG).toBe(43)
    expect(midday.needsConfirmCount).toBe(1)
    expect(midday.isCurrentWindow).toBe(true)

    expect(evening.items).toHaveLength(0)
    expect(evening.totalCalories).toBe(0)
  })

  test('falls back gracefully to legacy mealSlot for historical logs stamped on another day', () => {
    const legacyPastLog = {
      id: 'legacy-1',
      logDate: '2026-12-10',
      loggedAt: buildLoggedAtIso('2026-12-14', '22:15'),
      mealSlot: 'breakfast',
      calories: 400,
      proteinG: 25,
      carbsG: 30,
      fatG: 15,
    }
    expect(resolveTimeSlotForLog(legacyPastLog)).toBe('early_morning')
    expect(displayClockForLog(legacyPastLog)).toBe('')
    expect(legacyMealSlotForTime('07:30')).toBe('breakfast')
    expect(legacyMealSlotForTime('12:30')).toBe('lunch')
    expect(legacyMealSlotForTime('18:30')).toBe('dinner')
    expect(legacyMealSlotForTime('21:45')).toBe('snack')
  })
})
