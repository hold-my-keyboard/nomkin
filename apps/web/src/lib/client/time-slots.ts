import type { MealSlot } from './api'

export type DayTimeSlotId =
  | 'early_morning'
  | 'late_morning'
  | 'midday'
  | 'afternoon'
  | 'evening'
  | 'late_night'

export interface DayTimeSlotDef {
  id: DayTimeSlotId
  label: string
  shortLabel: string
  rangeLabel: string
  /** Inclusive start hour (0..23) in local time. */
  startHour: number
  /** Exclusive end hour (0..24) in local time; late_night wraps past midnight (21..24 + 0..5). */
  endHour: number
  /** Default HH:MM when user clicks "+" on this slot outside its current live window. */
  defaultTime: string
  /** Quick preset label shown in the Add Food modal's "When" bar. */
  quickLabel: string
}

export const DAY_TIME_SLOTS: readonly DayTimeSlotDef[] = [
  {
    id: 'early_morning',
    label: 'Early Morning',
    shortLabel: 'Early AM',
    rangeLabel: '5a – 9a',
    startHour: 5,
    endHour: 9,
    defaultTime: '07:30',
    quickLabel: '7:30a',
  },
  {
    id: 'late_morning',
    label: 'Late Morning',
    shortLabel: 'Late AM',
    rangeLabel: '9a – 12p',
    startHour: 9,
    endHour: 12,
    defaultTime: '10:00',
    quickLabel: '10a',
  },
  {
    id: 'midday',
    label: 'Midday',
    shortLabel: 'Midday',
    rangeLabel: '12p – 3p',
    startHour: 12,
    endHour: 15,
    defaultTime: '12:30',
    quickLabel: '12:30p',
  },
  {
    id: 'afternoon',
    label: 'Afternoon',
    shortLabel: 'Afternoon',
    rangeLabel: '3p – 6p',
    startHour: 15,
    endHour: 18,
    defaultTime: '15:30',
    quickLabel: '3:30p',
  },
  {
    id: 'evening',
    label: 'Evening',
    shortLabel: 'Evening',
    rangeLabel: '6p – 9p',
    startHour: 18,
    endHour: 21,
    defaultTime: '18:30',
    quickLabel: '6:30p',
  },
  {
    id: 'late_night',
    label: 'Late Night',
    shortLabel: 'Late',
    rangeLabel: '9p – 5a',
    startHour: 21,
    endHour: 29,
    defaultTime: '21:30',
    quickLabel: '9:30p',
  },
]

function pad2(n: number): string {
  return String(Math.max(0, Math.floor(n))).padStart(2, '0')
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
  const h24 = dt.getHours()
  const mins = dt.getMinutes()
  const suffix = h24 >= 12 ? 'p' : 'a'
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12
  return `${h12}:${pad2(mins)}${suffix}`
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

export function timeSlotForHour(hour24: number): DayTimeSlotId {
  const h = ((Math.floor(hour24) % 24) + 24) % 24
  if (h >= 5 && h < 9) return 'early_morning'
  if (h >= 9 && h < 12) return 'late_morning'
  if (h >= 12 && h < 15) return 'midday'
  if (h >= 15 && h < 18) return 'afternoon'
  if (h >= 18 && h < 21) return 'evening'
  return 'late_night'
}

export function getTimeSlotDef(id: DayTimeSlotId): DayTimeSlotDef {
  return DAY_TIME_SLOTS.find((s) => s.id === id) ?? DAY_TIME_SLOTS[2]!
}

/**
 * Quietly maps an HH:MM local time to a legacy MealSlot enum for DB backwards-compatibility
 * without exposing "Breakfast / Lunch / Dinner" terminology in the UI.
 */
export function legacyMealSlotForTime(timeHHMM: string): MealSlot {
  const [hRaw] = timeHHMM.split(':').map(Number)
  const h = Number.isFinite(hRaw) ? ((Math.floor(hRaw!) % 24) + 24) % 24 : 12
  if (h >= 5 && h < 11) return 'breakfast'
  if (h >= 11 && h < 15) return 'lunch'
  if (h >= 17 && h < 21) return 'dinner'
  return 'snack'
}

function legacyMealSlotToTimeSlot(mealSlot: MealSlot | string | null | undefined): DayTimeSlotId {
  switch (mealSlot) {
    case 'breakfast':
      return 'early_morning'
    case 'lunch':
      return 'midday'
    case 'dinner':
      return 'evening'
    case 'drink':
      return 'late_morning'
    default:
      return 'afternoon'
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
 * Smart default HH:MM when clicking "+" on a specific time slot (or clicking the global "+ Log" button).
 * - If viewing Today and the live clock is already inside `slotId` (or no slotId was passed), returns current HH:MM.
 * - Otherwise returns the crisp midpoint default for that time slot (e.g. "12:30").
 */
export function defaultTimeForSlot(
  slotId: DayTimeSlotId | null | undefined,
  logDate: string,
  now: Date = new Date(),
): string {
  const today = toLocalIsoDate(now)
  const liveHHMM = `${pad2(now.getHours())}:${pad2(now.getMinutes())}`
  if (!slotId) return liveHHMM
  if (logDate === today && timeSlotForHour(now.getHours()) === slotId) {
    return liveHHMM
  }
  return getTimeSlotDef(slotId).defaultTime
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
 * Places any food log into its chronological time slot:
 * - Same-day entries (or any entry with a timestamp on `logDate` or within the 00:00–04:59 post-midnight tail): uses `loggedAt` local hour.
 * - Historical entries created retroactively on a completely different date BEFORE exact timestamps existed: gracefully falls back to legacy `mealSlot` so old history stays intuitive.
 */
export function resolveTimeSlotForLog(log: TimelineLogLike): DayTimeSlotId {
  if (log.loggedAt) {
    const dt = new Date(log.loggedAt)
    if (!Number.isNaN(dt.getTime())) {
      const localDateOfTimestamp = toLocalIsoDate(dt)
      if (localDateOfTimestamp === log.logDate) {
        return timeSlotForHour(dt.getHours())
      }
      // Also allow immediate next-day early hours (00:00–04:59) as late_night of logDate
      const [y, m, d] = log.logDate.split('-').map(Number)
      if (Number.isFinite(y) && Number.isFinite(m) && Number.isFinite(d)) {
        const nextDay = new Date(y!, m! - 1, d! + 1)
        if (localDateOfTimestamp === toLocalIsoDate(nextDay) && dt.getHours() < 5) {
          return 'late_night'
        }
      }
      // Legacy retroactively logged entry on a different date without explicit timestamp
      if (log.mealSlot) {
        return legacyMealSlotToTimeSlot(log.mealSlot)
      }
      return timeSlotForHour(dt.getHours())
    }
  }
  return legacyMealSlotToTimeSlot(log.mealSlot)
}

/**
 * Returns the display clock string for a pill (e.g. "12:20p"), or empty string if the row is a legacy
 * retroactively logged entry whose timestamp belonged to a different calendar day.
 */
export function displayClockForLog(log: TimelineLogLike): string {
  if (!log.loggedAt) return ''
  const dt = new Date(log.loggedAt)
  if (Number.isNaN(dt.getTime())) return ''
  const tsDate = toLocalIsoDate(dt)
  if (tsDate === log.logDate) return formatClockShort(dt)
  const [y, m, d] = log.logDate.split('-').map(Number)
  if (Number.isFinite(y) && Number.isFinite(m) && Number.isFinite(d)) {
    const nextDay = new Date(y!, m! - 1, d! + 1)
    if (tsDate === toLocalIsoDate(nextDay) && dt.getHours() < 5) {
      return formatClockShort(dt)
    }
  }
  return ''
}

export interface TimelineSlotBucket<T extends TimelineLogLike> {
  def: DayTimeSlotDef
  items: T[]
  totalCalories: number
  totalProteinG: number
  totalCarbsG: number
  totalFatG: number
  isCurrentWindow: boolean
  hasPending: boolean
  needsConfirmCount: number
}

function sortTimestampKey(log: TimelineLogLike): number {
  if (!log.loggedAt) return 0
  const t = new Date(log.loggedAt).getTime()
  return Number.isFinite(t) ? t : 0
}

export function groupLogsByTimeSlots<T extends TimelineLogLike>(
  logs: readonly T[],
  selectedDate: string,
  now: Date = new Date(),
): TimelineSlotBucket<T>[] {
  const isToday = selectedDate === toLocalIsoDate(now)
  const currentSlotId = isToday ? timeSlotForHour(now.getHours()) : null

  const map = new Map<DayTimeSlotId, T[]>()
  for (const def of DAY_TIME_SLOTS) map.set(def.id, [])

  for (const log of logs) {
    const slotId = resolveTimeSlotForLog(log)
    map.get(slotId)!.push(log)
  }

  return DAY_TIME_SLOTS.map((def) => {
    const items = (map.get(def.id) ?? []).slice().sort((a, b) => {
      const dt = sortTimestampKey(a) - sortTimestampKey(b)
      if (dt !== 0) return dt
      return (a.captureGroupIndex ?? 0) - (b.captureGroupIndex ?? 0)
    })

    let totalCalories = 0
    let totalProteinG = 0
    let totalCarbsG = 0
    let totalFatG = 0
    let hasPending = false
    let needsConfirmCount = 0

    for (const it of items) {
      totalCalories += Number(it.calories) || 0
      totalProteinG += Number(it.proteinG) || 0
      totalCarbsG += Number(it.carbsG) || 0
      totalFatG += Number(it.fatG) || 0
      if (it.enrichmentStatus === 'queued' || it.enrichmentStatus === 'researching') {
        hasPending = true
      } else if (it.enrichmentStatus === 'needs_confirm') {
        needsConfirmCount += 1
      }
    }

    return {
      def,
      items,
      totalCalories: Math.round(totalCalories),
      totalProteinG: Math.round(totalProteinG * 10) / 10,
      totalCarbsG: Math.round(totalCarbsG * 10) / 10,
      totalFatG: Math.round(totalFatG * 10) / 10,
      isCurrentWindow: currentSlotId === def.id,
      hasPending,
      needsConfirmCount,
    }
  })
}
