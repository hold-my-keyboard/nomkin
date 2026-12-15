import type { MealSlot } from './api'

export const QUICK_TIME_PRESETS: ReadonlyArray<{ label: string; time: string }> = [
  { label: '7a', time: '07:00' },
  { label: '9a', time: '09:00' },
  { label: '12p', time: '12:00' },
  { label: '3p', time: '15:00' },
  { label: '6p', time: '18:00' },
  { label: '9p', time: '21:00' },
]

function pad2(n: number): string {
  return String(Math.max(0, Math.floor(n))).padStart(2, '0')
}

export function formatHourLabel(hour24: number): string {
  const h = ((Math.floor(hour24) % 24) + 24) % 24
  const suffix = h >= 12 ? 'PM' : 'AM'
  const h12 = h % 12 === 0 ? 12 : h % 12
  return `${h12} ${suffix}`
}

export function formatSlotShort(hour24: number, minute: number): string {
  const h = ((Math.floor(hour24) % 24) + 24) % 24
  const m = Math.max(0, Math.min(59, Math.floor(minute)))
  const suffix = h >= 12 ? 'p' : 'a'
  const h12 = h % 12 === 0 ? 12 : h % 12
  return `${h12}:${pad2(m)}${suffix}`
}

export function toLocalIsoDate(d: Date = new Date()): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

export function extractTimeHHMM(input: string | Date | null | undefined, fallback = '12:00'): string {
  if (!input) return fallback
  const dt = input instanceof Date ? input : new Date(input)
  if (Number.isNaN(dt.getTime())) return fallback
  return `${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`
}

export function formatClockShort(input: string | Date | null | undefined): string {
  if (!input) return ''
  const dt = input instanceof Date ? input : new Date(input)
  if (Number.isNaN(dt.getTime())) return ''
  return formatSlotShort(dt.getHours(), dt.getMinutes())
}

export function formatClockReadable(timeHHMM: string): string {
  const [hRaw, mRaw] = timeHHMM.split(':').map(Number)
  if (!Number.isFinite(hRaw) || !Number.isFinite(mRaw)) return timeHHMM
  const h24 = ((Math.floor(hRaw!) % 24) + 24) % 24
  const mins = Math.max(0, Math.min(59, Math.floor(mRaw!)))
  const suffix = h24 >= 12 ? 'PM' : 'AM'
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12
  return `${h12}:${pad2(mins)} ${suffix}`
}

/**
 * Quietly maps an HH:MM local time to a legacy MealSlot enum for DB backwards-compatibility
 * without exposing Breakfast / Lunch / Dinner labels in the UI.
 */
export function legacyMealSlotForTime(timeHHMM: string): MealSlot {
  const [hRaw] = timeHHMM.split(':').map(Number)
  const h = Number.isFinite(hRaw) ? ((Math.floor(hRaw!) % 24) + 24) % 24 : 12
  if (h >= 5 && h < 11) return 'breakfast'
  if (h >= 11 && h < 15) return 'lunch'
  if (h >= 17 && h < 21) return 'dinner'
  return 'snack'
}

function legacyMealSlotDefaultMinutes(mealSlot: MealSlot | string | null | undefined): number {
  switch (mealSlot) {
    case 'breakfast':
      return 8 * 60
    case 'lunch':
      return 12 * 60
    case 'dinner':
      return 18 * 60
    case 'drink':
      return 10 * 60
    default:
      return 15 * 60
  }
}

/**
 * Constructs a timezone-aware ISO-8601 timestamp string for a given YYYY-MM-DD local date and HH:MM local time.
 */
export function buildLoggedAtIso(logDate: string, timeHHMM: string): string {
  const [y, m, d] = logDate.split('-').map(Number)
  const [hh, mm] = timeHHMM.split(':').map(Number)
  const dt = new Date(
    Number.isFinite(y) ? y! : new Date().getFullYear(),
    Number.isFinite(m) ? m! - 1 : new Date().getMonth(),
    Number.isFinite(d) ? d! : new Date().getDate(),
    Number.isFinite(hh) ? hh! : 12,
    Number.isFinite(mm) ? mm! : 0,
    0,
    0,
  )
  return dt.toISOString()
}

/**
 * Returns the initial HH:MM for AddFoodModal:
 * - If an explicit slot time (e.g. "10:15") was clicked, uses it directly (or current live minute if clicking the active 15-min slot on Today!).
 * - If null/undefined (global "+ Add" button), uses current live HH:MM.
 */
export function resolveInitialModalTime(
  clickedHHMM: string | null | undefined,
  logDate: string,
  now: Date = new Date(),
): string {
  const liveHHMM = `${pad2(now.getHours())}:${pad2(now.getMinutes())}`
  if (!clickedHHMM || !/^\d{2}:\d{2}$/.test(clickedHHMM)) return liveHHMM
  if (logDate === toLocalIsoDate(now)) {
    const [h, m] = clickedHHMM.split(':').map(Number)
    const liveBucket = Math.floor(now.getMinutes() / 15) * 15
    if (h === now.getHours() && m === liveBucket) {
      return liveHHMM
    }
  }
  return clickedHHMM
}

export interface TimelineLogLike {
  id: string
  logDate: string
  loggedAt?: string | null
  mealSlot?: MealSlot | string | null
  captureGroupIndex?: number | null
  enrichmentStatus?: string | null
  calories: number
  proteinG: number
  carbsG: number
  fatG: number
  fiberG?: number
}

/**
 * Resolves the total minutes from midnight (0..1439) for a log on `log.logDate`.
 */
export function resolveMinutesForLog(log: TimelineLogLike): number {
  if (log.loggedAt) {
    const dt = new Date(log.loggedAt)
    if (!Number.isNaN(dt.getTime())) {
      if (toLocalIsoDate(dt) === log.logDate) {
        return dt.getHours() * 60 + dt.getMinutes()
      }
      if (log.mealSlot) {
        return legacyMealSlotDefaultMinutes(log.mealSlot)
      }
      return dt.getHours() * 60 + dt.getMinutes()
    }
  }
  return legacyMealSlotDefaultMinutes(log.mealSlot)
}

/**
 * Maps any minute-of-day (0..1439) to its 15-minute slot index (0..95).
 */
export function quarterSlotIndexForMinutes(totalMinutes: number): number {
  const clamped = Math.max(0, Math.min(1439, Math.floor(totalMinutes)))
  return Math.floor(clamped / 15)
}

export function displayClockForLog(log: TimelineLogLike): string {
  if (!log.loggedAt) return ''
  const dt = new Date(log.loggedAt)
  if (Number.isNaN(dt.getTime())) return ''
  if (toLocalIsoDate(dt) === log.logDate) return formatClockShort(dt)
  return ''
}

export interface QuarterSlotRow<T extends TimelineLogLike> {
  /** 0..95 index across the 24-hour day (each slot = 15 minutes). */
  slotIndex: number
  hour: number
  minute: 0 | 15 | 30 | 45
  /** Canonical HH:MM for this 15-min slot, e.g. "09:15". */
  timeHHMM: string
  /** Short readable clock, e.g. "9:15a". */
  shortTime: string
  /** Hour gutter label on `:00` slots ("9 AM"), null on `:15 / :30 / :45`. */
  hourLabel: string | null
  /** Subtle quarter marker (":15", ":30", ":45") on non-hour slots. */
  minuteTick: string | null
  items: T[]
  isCurrentSlot: boolean
  /** Exact 0..100% offset inside THIS 15-minute slot where the live clock line sits. */
  nowOffsetPct: number | null
  nowClockLabel: string | null
}

function sortTimestampKey(log: TimelineLogLike): number {
  if (!log.loggedAt) return 0
  const t = new Date(log.loggedAt).getTime()
  return Number.isFinite(t) ? t : 0
}

/**
 * Builds all 96 exact 15-minute vertical slots (12:00 AM → 11:45 PM) for a day,
 * with every logged item placed in its exact 15-minute interval and the live
 * current-time horizontal indicator placed to the exact minute.
 */
export function groupLogsByQuarterHour<T extends TimelineLogLike>(
  logs: readonly T[],
  selectedDate: string,
  now: Date = new Date(),
): {
  slots: QuarterSlotRow<T>[]
  isToday: boolean
  currentSlotIndex: number | null
  firstLoggedSlotIndex: number | null
} {
  const isToday = selectedDate === toLocalIsoDate(now)
  const liveTotalMinutes = now.getHours() * 60 + now.getMinutes()
  const currentSlotIndex = isToday ? quarterSlotIndexForMinutes(liveTotalMinutes) : null
  const liveMinInsideQuarter = (now.getMinutes() % 15) + now.getSeconds() / 60
  const liveOffsetPct = Math.round((liveMinInsideQuarter / 15) * 1000) / 10
  const liveClockLabel = formatClockShort(now)

  const bySlot = new Map<number, T[]>()
  let firstLoggedSlotIndex: number | null = null

  for (const log of logs) {
    const idx = quarterSlotIndexForMinutes(resolveMinutesForLog(log))
    const list = bySlot.get(idx) ?? []
    list.push(log)
    bySlot.set(idx, list)
    if (firstLoggedSlotIndex === null || idx < firstLoggedSlotIndex) {
      firstLoggedSlotIndex = idx
    }
  }

  const slots: QuarterSlotRow<T>[] = []
  for (let slotIndex = 0; slotIndex < 96; slotIndex++) {
    const hour = Math.floor(slotIndex / 4)
    const minute = ((slotIndex % 4) * 15) as 0 | 15 | 30 | 45
    const items = (bySlot.get(slotIndex) ?? []).slice().sort((a, b) => {
      const dt = sortTimestampKey(a) - sortTimestampKey(b)
      if (dt !== 0) return dt
      return (a.captureGroupIndex ?? 0) - (b.captureGroupIndex ?? 0)
    })

    const isCurrentSlot = currentSlotIndex === slotIndex
    slots.push({
      slotIndex,
      hour,
      minute,
      timeHHMM: `${pad2(hour)}:${pad2(minute)}`,
      shortTime: formatSlotShort(hour, minute),
      hourLabel: minute === 0 ? formatHourLabel(hour) : null,
      minuteTick: minute === 0 ? null : `:${pad2(minute)}`,
      items,
      isCurrentSlot,
      nowOffsetPct: isCurrentSlot ? liveOffsetPct : null,
      nowClockLabel: isCurrentSlot ? liveClockLabel : null,
    })
  }

  return {
    slots,
    isToday,
    currentSlotIndex,
    firstLoggedSlotIndex,
  }
}
