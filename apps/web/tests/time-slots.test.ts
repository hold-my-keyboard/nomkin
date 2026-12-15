import { describe, expect, test } from 'bun:test'
import {
  buildLoggedAtIso,
  displayClockForLog,
  extractTimeHHMM,
  formatClockReadable,
  formatClockShort,
  formatHourLabel,
  groupLogsByQuarterHour,
  legacyMealSlotForTime,
  quarterSlotIndexForMinutes,
  resolveInitialModalTime,
  resolveMinutesForLog,
} from '../src/lib/client/time-slots'

describe('15-minute scrollable vertical day timeline', () => {
  test('generates all 96 exact 15-minute slots across 24 hours with clean hour & quarter labels', () => {
    const fakeNow = new Date(2026, 11, 15, 9, 43, 0)
    const { slots, isToday, currentSlotIndex } = groupLogsByQuarterHour([], '2026-12-15', fakeNow)
    expect(slots).toHaveLength(96)
    expect(isToday).toBe(true)
    expect(formatHourLabel(0)).toBe('12 AM')
    expect(formatHourLabel(9)).toBe('9 AM')
    expect(formatHourLabel(12)).toBe('12 PM')
    expect(formatHourLabel(23)).toBe('11 PM')

    // 9:43 AM -> hour 9, 3rd quarter (9:30..9:44 -> slot 9*4 + 2 = 38)
    expect(currentSlotIndex).toBe(38)
    const active = slots[38]!
    expect(active.timeHHMM).toBe('09:30')
    expect(active.minuteTick).toBe(':30')
    expect(active.hourLabel).toBeNull()
    expect(active.isCurrentSlot).toBe(true)
    expect(active.nowClockLabel).toBe('9:43a')
    // 13 minutes into the 15-minute slot = 86.7%
    expect(active.nowOffsetPct).toBeCloseTo(86.7, 1)

    const h9 = slots[36]!
    expect(h9.timeHHMM).toBe('09:00')
    expect(h9.hourLabel).toBe('9 AM')
    expect(h9.minuteTick).toBeNull()
  })

  test('places logs in exact 15-minute buckets and preserves chronological order within a bucket', () => {
    const fakeNow = new Date(2026, 11, 15, 13, 0, 0)
    const logs = [
      {
        id: 'pepsi',
        logDate: '2026-12-15',
        loggedAt: buildLoggedAtIso('2026-12-15', '12:20'),
        mealSlot: 'drink',
        captureGroupIndex: 1,
        calories: 150,
        proteinG: 0,
        carbsG: 41,
        fatG: 0,
      },
      {
        id: 'tuna',
        logDate: '2026-12-15',
        loggedAt: buildLoggedAtIso('2026-12-15', '12:20'),
        mealSlot: 'lunch',
        captureGroupIndex: 0,
        calories: 490,
        proteinG: 43,
        carbsG: 40,
        fatG: 19.5,
      },
      {
        id: 'eggs',
        logDate: '2026-12-15',
        loggedAt: buildLoggedAtIso('2026-12-15', '07:48'),
        mealSlot: 'breakfast',
        calories: 140,
        proteinG: 12,
        carbsG: 1,
        fatG: 10,
      },
    ]

    const { slots, firstLoggedSlotIndex } = groupLogsByQuarterHour(logs, '2026-12-15', fakeNow)
    // 7:48 AM -> 7:45 slot = 7*4 + 3 = 31
    expect(firstLoggedSlotIndex).toBe(31)
    expect(slots[31]!.timeHHMM).toBe('07:45')
    expect(slots[31]!.items.map((i) => i.id)).toEqual(['eggs'])

    // 12:20 PM -> 12:15 slot = 12*4 + 1 = 49
    expect(slots[49]!.timeHHMM).toBe('12:15')
    expect(slots[49]!.items.map((i) => i.id)).toEqual(['tuna', 'pepsi'])
  })

  test('resolveInitialModalTime preserves exact clicked 15-min slot and uses live clock inside active slot', () => {
    const fakeNow = new Date(2026, 11, 15, 9, 43, 0)
    expect(resolveInitialModalTime('10:15', '2026-12-15', fakeNow)).toBe('10:15')
    expect(resolveInitialModalTime('09:30', '2026-12-15', fakeNow)).toBe('09:43')
    expect(resolveInitialModalTime('09:30', '2026-12-14', fakeNow)).toBe('09:30')
    expect(resolveInitialModalTime(null, '2026-12-15', fakeNow)).toBe('09:43')
  })

  test('handles formatting, quarter index math, and legacy cross-day fallback cleanly', () => {
    const iso = buildLoggedAtIso('2026-12-15', '13:45')
    expect(extractTimeHHMM(iso)).toBe('13:45')
    expect(formatClockShort(iso)).toBe('1:45p')
    expect(formatClockReadable('07:05')).toBe('7:05 AM')
    expect(quarterSlotIndexForMinutes(0)).toBe(0)
    expect(quarterSlotIndexForMinutes(1439)).toBe(95)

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
    expect(resolveMinutesForLog(legacyPastLog)).toBe(480) // 8:00 AM
    expect(displayClockForLog(legacyPastLog)).toBe('')
    expect(legacyMealSlotForTime('07:30')).toBe('breakfast')
    expect(legacyMealSlotForTime('12:30')).toBe('lunch')
    expect(legacyMealSlotForTime('18:30')).toBe('dinner')
  })
})
