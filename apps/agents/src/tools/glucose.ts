import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq, gte, isNull } from 'drizzle-orm'
import { z } from 'zod'
import {
  a1cLogs,
  foodLogs,
  glucoseReadings,
  householdMembers,
  insulinLogs,
} from '@meal-plan/db'
import {
  DIABETES_TYPE_LABELS,
  GLUCOSE_CONTEXT_LABELS,
  GLUCOSE_READING_CONTEXTS,
  GLUCOSE_SOURCES,
  GLUCOSE_UNITS,
  INSULIN_KINDS,
  classifyGlucoseLevel,
  classifyKetones,
  computeGlycemicStats,
  correlateMealsWithGlucose,
  formatGlucose,
  hasDiabetesManagement,
  mmolToMgdl,
  normalizeDiabetesProfile,
  resolveEffectiveDietaryInstructions,
  type DiabetesProfile,
  type DietaryInstructions,
  type GlucoseRangeLevel,
  type GlucoseReadingContext,
  type GlucoseReadingPoint,
  type GlucoseSource,
  type InsulinKind,
  type MealLogForCorrelation,
} from '@meal-plan/domain'
import { isUuid, type InMemoryAgentStore } from '../db'
import {
  formatDateInTimeZone,
  getZonedParts,
  zonedWallTimeToUtcDate,
} from '../timezone'
import { getAppWideMemoryStore, isPediatricMember } from '../tools-app-wide'
import type { RegisteredTool, ToolExecutionContext } from './types'
import { hasWebToolInTurn } from './web-safety'

export const CLINICAL_SAFETY_NOTE =
  'Tracking & pattern visibility only — never calculate, prescribe, or modify insulin doses.'

/**
 * Builds a clinical safety alert for web-tool turns using the member's
 * classification level and standard clinical cutoffs while omitting profile-
 * specific values (target range, custom thresholds, preferred unit, and
 * diagnosis labels) from the returned text.
 */
function buildWebSafeGlucoseAlert(
  level: GlucoseRangeLevel,
  valueMgDl: number,
  ketonesMmol: number | null,
): string | null {
  let glucoseAlert: string | null = null
  if (level === 'urgent_low' || valueMgDl < 54) {
    glucoseAlert =
      'Urgent low blood glucose alert. Follow your care team’s emergency low protocol immediately (fast-acting carbohydrates if conscious and able to swallow, recheck in 15 minutes; seek emergency medical help immediately if severe or unresponsive).'
  } else if (level === 'low' || valueMgDl < 70) {
    glucoseAlert =
      'Low blood glucose alert. Standard 15-15 guidance: consider 15g fast-acting carbohydrates (glucose tabs, 4 oz juice) and recheck blood glucose in 15 minutes per your care plan.'
  } else if (level === 'very_high' || valueMgDl >= 250) {
    glucoseAlert =
      'Very high blood glucose alert. Check blood or urine ketones, hydrate with water, and follow your care team’s high-glucose / sick-day action plan.'
  }

  let ketoneAlert: string | null = null
  if (typeof ketonesMmol === 'number' && Number.isFinite(ketonesMmol)) {
    if (ketonesMmol >= 3.0) {
      ketoneAlert = `Urgent blood ketones (${ketonesMmol.toFixed(1)} mmol/L ≥3.0). High DKA risk — seek urgent medical evaluation immediately and follow your care team’s emergency sick-day protocol.`
    } else if (ketonesMmol >= 1.5) {
      ketoneAlert = `Elevated blood ketones (${ketonesMmol.toFixed(1)} mmol/L ≥1.5). Hydrate with water, contact your care team promptly, and follow your sick-day / ketone action plan.`
    } else if (ketonesMmol >= 0.6) {
      ketoneAlert = `Trace/moderate blood ketones (${ketonesMmol.toFixed(1)} mmol/L ≥0.6). Hydrate with water, monitor symptoms, and recheck ketones per your care plan.`
    }
  }

  return [glucoseAlert, ketoneAlert].filter(Boolean).join(' ') || null
}

export interface MemGlucoseReading {
  id: string
  householdId: string
  memberId: string
  recordedAt: Date
  readingDate: string
  readingTime: string
  valueMgDl: number
  context: GlucoseReadingContext
  source: GlucoseSource
  foodLogId: string | null
  mealPlanEntryId: string | null
  carbsConsumedG: number | null
  rescueCarbsG: number | null
  ketonesMmol: number | null
  symptoms: string[]
  notes: string | null
}

export interface MemInsulinLog {
  id: string
  householdId: string
  memberId: string
  administeredAt: Date
  logDate: string
  logTime: string
  insulinKind: InsulinKind
  insulinName: string | null
  units: number
  carbsCoveredG: number | null
  glucoseReadingId: string | null
  foodLogId: string | null
  injectionSite: string | null
  notes: string | null
}

export interface MemA1cLog {
  id: string
  householdId: string
  memberId: string
  labDate: string
  a1cPct: number
  labName: string | null
  notes: string | null
  createdAt: Date
}

export interface GlucoseMemoryStore {
  readings: MemGlucoseReading[]
  insulinLogs: MemInsulinLog[]
  a1cLogs: MemA1cLog[]
}

const glucoseMemStores = new WeakMap<InMemoryAgentStore, GlucoseMemoryStore>()

export function getGlucoseMemoryStore(mem: InMemoryAgentStore): GlucoseMemoryStore {
  let store = glucoseMemStores.get(mem)
  if (!store) {
    store = { readings: [], insulinLogs: [], a1cLogs: [] }
    glucoseMemStores.set(mem, store)
  }
  return store
}

interface ResolvedHouseholdMember {
  id: string
  displayName: string
  role: 'owner' | 'adult' | 'child'
  isManagedProfile: boolean
  birthYear: number | null
  goalKind: string | null
  dailyCalorieTarget: number | null
  dailyProteinTargetG: number | null
  dailyCarbsTargetG: number | null
  dailyFatTargetG: number | null
  dailyFiberTargetG: number | null
  allergies: string[]
  dislikes: string[]
  medicalNotes: string[]
  dietaryPreferences: string[]
  diabetesProfileJson: DiabetesProfile | null
  dietaryInstructionsJson: DietaryInstructions | null
}

async function listHouseholdMembers(ctx: ToolExecutionContext): Promise<ResolvedHouseholdMember[]> {
  const householdId = ctx.householdId
  if (!householdId) return []

  const memFallback = (): ResolvedHouseholdMember[] => {
    const store = getAppWideMemoryStore(ctx.dbRuntime.memory)
    return [...store.householdMembers.values()]
      .filter((m) => m.householdId === householdId)
      .map((m) => ({
        id: m.id,
        displayName: m.displayName,
        role: m.role,
        isManagedProfile: m.isManagedProfile,
        birthYear: m.birthYear,
        goalKind: m.goalKind,
        dailyCalorieTarget: m.dailyCalorieTarget,
        dailyProteinTargetG: m.dailyProteinTargetG,
        dailyCarbsTargetG: m.dailyCarbsTargetG,
        dailyFatTargetG: m.dailyFatTargetG,
        dailyFiberTargetG: m.dailyFiberTargetG,
        allergies: m.allergies ?? [],
        dislikes: m.dislikes ?? [],
        medicalNotes: m.medicalNotes ?? [],
        dietaryPreferences: m.dietaryPreferences ?? [],
        diabetesProfileJson: m.diabetesProfileJson ?? null,
        dietaryInstructionsJson: m.dietaryInstructionsJson ?? null,
      }))
  }

  return await ctx.dbRuntime.runSafe(
    async (db) => {
      if (!isUuid(householdId)) return memFallback()
      const rows = await db
        .select()
        .from(householdMembers)
        .where(and(eq(householdMembers.householdId, householdId), isNull(householdMembers.archivedAt)))
        .orderBy(asc(householdMembers.createdAt))
      return rows.map((r) => ({
        id: r.id,
        displayName: r.displayName,
        role: r.role,
        isManagedProfile: Boolean(r.isManagedProfile),
        birthYear: r.birthYear ?? null,
        goalKind: r.goalKind ?? null,
        dailyCalorieTarget: r.dailyCalorieTarget ?? null,
        dailyProteinTargetG: r.dailyProteinTargetG ?? null,
        dailyCarbsTargetG: r.dailyCarbsTargetG ?? null,
        dailyFatTargetG: r.dailyFatTargetG ?? null,
        dailyFiberTargetG: r.dailyFiberTargetG ?? null,
        allergies: r.allergies ?? [],
        dislikes: r.dislikes ?? [],
        medicalNotes: r.medicalNotes ?? [],
        dietaryPreferences: r.dietaryPreferences ?? [],
        diabetesProfileJson: r.diabetesProfileJson ?? null,
        dietaryInstructionsJson: r.dietaryInstructionsJson ?? null,
      }))
    },
    memFallback,
  )
}

function matchMemberByName(
  members: readonly ResolvedHouseholdMember[],
  rawName: string,
): { member?: ResolvedHouseholdMember; ambiguous?: ResolvedHouseholdMember[] } {
  const needle = rawName.trim().toLowerCase()
  if (!needle) return {}
  // 1. Exact displayName match
  const exact = members.filter((m) => m.displayName.trim().toLowerCase() === needle)
  if (exact.length === 1) return { member: exact[0] }
  if (exact.length > 1) return { ambiguous: exact }
  // 2. First-token or startsWith match
  const prefix = members.filter((m) => {
    const lower = m.displayName.trim().toLowerCase()
    const firstWord = lower.split(/\s+/)[0] ?? ''
    return firstWord === needle || lower.startsWith(needle)
  })
  if (prefix.length === 1) return { member: prefix[0] }
  if (prefix.length > 1) return { ambiguous: prefix }
  // 3. Substring match
  const partial = members.filter((m) => m.displayName.trim().toLowerCase().includes(needle))
  if (partial.length === 1) return { member: partial[0] }
  if (partial.length > 1) return { ambiguous: partial }
  return {}
}

function resolveMemberFromList(
  members: readonly ResolvedHouseholdMember[],
  params: {
    memberId?: string
    memberName?: string
    activeMemberId?: string
    preferDiabeticFallback?: boolean
  },
): { member: ResolvedHouseholdMember | null; error?: string } {
  if (params.memberId?.trim()) {
    const byId = members.find((m) => m.id === params.memberId!.trim())
    if (byId) return { member: byId }
    return {
      member: null,
      error: `Household member "${params.memberId}" was not found.`,
    }
  }

  if (params.memberName?.trim()) {
    const match = matchMemberByName(members, params.memberName)
    if (match.member) return { member: match.member }
    if (match.ambiguous && match.ambiguous.length > 1) {
      const candidates = match.ambiguous.map((m) => m.displayName).join(', ')
      return {
        member: null,
        error: `Multiple family members match "${params.memberName}": ${candidates}. Please specify the exact member name.`,
      }
    }
    const names = members.map((m) => m.displayName).join(', ')
    return {
      member: null,
      error: `Could not find a household member matching "${params.memberName}".${names ? ` Available members: ${names}.` : ''}`,
    }
  }

  const active = params.activeMemberId
    ? members.find((m) => m.id === params.activeMemberId)
    : undefined

  if (params.preferDiabeticFallback) {
    if (active && hasDiabetesManagement(active)) return { member: active }
    const firstDiabetic = members.find((m) => hasDiabetesManagement(m))
    if (firstDiabetic) return { member: firstDiabetic }
  }

  if (active) return { member: active }
  const firstDiabetic = members.find((m) => hasDiabetesManagement(m))
  if (firstDiabetic) return { member: firstDiabetic }
  return { member: members[0] ?? null }
}

function formatMemberDiabetesView(m: ResolvedHouseholdMember) {
  const profile = normalizeDiabetesProfile(m.diabetesProfileJson)
  const isChild = isPediatricMember(m)
  return {
    memberId: m.id,
    displayName: m.displayName,
    role: m.role,
    isChildProfile: isChild,
    hasDiabetes: hasDiabetesManagement(m),
    diabetesTypeLabel: DIABETES_TYPE_LABELS[profile.diabetesType],
    diabetesProfile: profile,
    medicalNotes: m.medicalNotes,
    allergies: m.allergies,
    dietaryPreferences: m.dietaryPreferences,
    dailyCarbsTargetG: m.dailyCarbsTargetG,
    dailyFiberTargetG: m.dailyFiberTargetG,
    dailyProteinTargetG: isChild ? null : m.dailyProteinTargetG,
    dailyCalorieTarget: isChild ? null : m.dailyCalorieTarget,
  }
}

const pad2 = (n: number): string => String(Math.max(0, Math.floor(n))).padStart(2, '0')

function parseClockTime(raw?: string): { hhmm: string; hour: number; minute: number } | null {
  if (!raw?.trim()) return null
  const m = raw.trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm)?$/i)
  if (!m) return null
  let hour = Number(m[1])
  const minute = Number(m[2])
  const meridiem = m[3]?.toLowerCase()
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || minute < 0 || minute > 59) return null
  if (meridiem) {
    if (hour < 1 || hour > 12) return null
    if (meridiem === 'am') hour = hour === 12 ? 0 : hour
    else hour = hour === 12 ? 12 : hour + 12
  } else if (hour < 0 || hour > 23) {
    return null
  }
  return { hhmm: `${pad2(hour)}:${pad2(minute)}`, hour, minute }
}

function resolveTimestamp(params: {
  dateStr?: string
  timeStr?: string
  timeZone?: string
}): { recordedAt: Date; dateIso: string; timeHHMM: string } {
  const now = new Date()
  const nowParts = getZonedParts(now, params.timeZone)
  const dateIso = params.dateStr ?? formatDateInTimeZone(now, params.timeZone)
  const parsedTime = parseClockTime(params.timeStr)
  const hour = parsedTime ? parsedTime.hour : nowParts.hour
  const minute = parsedTime ? parsedTime.minute : nowParts.minute
  const timeHHMM = parsedTime ? parsedTime.hhmm : `${pad2(nowParts.hour)}:${pad2(nowParts.minute)}`

  if (!params.dateStr && !parsedTime) {
    return { recordedAt: now, dateIso, timeHHMM }
  }

  const [y, mo, d] = dateIso.split('-').map(Number)
  const recordedAt = zonedWallTimeToUtcDate(
    y ?? nowParts.year,
    mo ?? nowParts.month,
    d ?? nowParts.day,
    hour,
    minute,
    params.timeZone,
  )
  return { recordedAt, dateIso, timeHHMM }
}

export const getDiabetesProfileTool: RegisteredTool = {
  name: 'get_diabetes_profile',
  requiresHouseholdId: true,
  description:
    'Look up the diabetes profile, glycemic targets, per-meal carb budget, medical notes, and carb/fiber targets for a specific household member (by memberId or memberName), the active member, or all diabetic household members.',
  parameters: {
    type: 'object',
    properties: {
      memberId: { type: 'string', description: 'Optional household member ID' },
      memberName: {
        type: 'string',
        description: 'Optional member display name (case-insensitive) or "all" for all diabetic household members',
      },
    },
  },
  async execute(rawArgs, ctx) {
    const args = z
      .object({
        memberId: z.string().optional(),
        memberName: z.string().optional(),
      })
      .parse(rawArgs ?? {})

    const members = await listHouseholdMembers(ctx)
    const wantsAll =
      (!args.memberId && !args.memberName) ||
      args.memberName?.trim().toLowerCase() === 'all'

    if (hasWebToolInTurn(ctx)) {
      const webRedactionNote =
        'Raw medical and diabetes records are withheld in web-capable turns. Use the condition-free dietaryInstructions below, or view raw clinical profiles on /glucose or in a non-web session.'
      if (wantsAll) {
        const activeMember = ctx.memberId ? members.find((m) => m.id === ctx.memberId) : undefined
        return {
          ok: true,
          scope: args.memberName?.trim().toLowerCase() === 'all' ? 'all' : 'household',
          redactedForWebContext: true,
          note: webRedactionNote,
          activeMember: activeMember
            ? {
                memberId: activeMember.id,
                displayName: activeMember.displayName,
                role: activeMember.role,
                dietaryInstructions: resolveEffectiveDietaryInstructions(activeMember),
              }
            : null,
          members: members.map((m) => ({
            memberId: m.id,
            displayName: m.displayName,
            role: m.role,
            dietaryInstructions: resolveEffectiveDietaryInstructions(m),
          })),
          url: '/glucose',
        }
      }

      const resolvedWeb = resolveMemberFromList(members, {
        memberId: args.memberId,
        memberName: args.memberName,
        activeMemberId: ctx.memberId,
        preferDiabeticFallback: false,
      })
      if (!resolvedWeb.member) {
        return {
          ok: false,
          redactedForWebContext: true,
          error: resolvedWeb.error ?? 'Household member not found.',
          availableMembers: members.map((m) => ({ id: m.id, displayName: m.displayName })),
        }
      }
      return {
        ok: true,
        scope: 'member',
        redactedForWebContext: true,
        note: webRedactionNote,
        memberId: resolvedWeb.member.id,
        displayName: resolvedWeb.member.displayName,
        role: resolvedWeb.member.role,
        dietaryInstructions: resolveEffectiveDietaryInstructions(resolvedWeb.member),
        url: '/glucose',
      }
    }

    const diabeticMembers = members.filter((m) => hasDiabetesManagement(m)).map(formatMemberDiabetesView)

    if (wantsAll) {
      const activeMember = ctx.memberId ? members.find((m) => m.id === ctx.memberId) : undefined
      const primary =
        diabeticMembers[0] ??
        (activeMember ? formatMemberDiabetesView(activeMember) : members[0] ? formatMemberDiabetesView(members[0]) : null)

      return {
        ok: true,
        scope: args.memberName?.trim().toLowerCase() === 'all' ? 'all' : 'household',
        diabeticMemberCount: diabeticMembers.length,
        diabeticMembers,
        activeMember: activeMember ? formatMemberDiabetesView(activeMember) : null,
        ...(primary
          ? {
              memberId: primary.memberId,
              displayName: primary.displayName,
              hasDiabetes: primary.hasDiabetes,
              diabetesProfile: primary.diabetesProfile,
              medicalNotes: primary.medicalNotes,
              dailyCarbsTargetG: primary.dailyCarbsTargetG,
              dailyFiberTargetG: primary.dailyFiberTargetG,
            }
          : {}),
        allMembers: members.map((m) => ({
          memberId: m.id,
          displayName: m.displayName,
          role: m.role,
          hasDiabetes: hasDiabetesManagement(m),
        })),
        clinicalSafetyNote: CLINICAL_SAFETY_NOTE,
        url: '/glucose',
      }
    }

    const resolved = resolveMemberFromList(members, {
      memberId: args.memberId,
      memberName: args.memberName,
      activeMemberId: ctx.memberId,
    })

    if (!resolved.member) {
      return {
        ok: false,
        error: resolved.error ?? 'Household member not found.',
        availableMembers: members.map((m) => ({ id: m.id, displayName: m.displayName })),
      }
    }

    const view = formatMemberDiabetesView(resolved.member)
    return {
      ok: true,
      scope: 'member',
      ...view,
      diabeticMemberCount: diabeticMembers.length,
      clinicalSafetyNote: CLINICAL_SAFETY_NOTE,
      url: '/glucose',
    }
  },
}

export const getGlucoseSummaryTool: RegisteredTool = {
  name: 'get_glucose_summary',
  requiresHouseholdId: true,
  description:
    'Fetch recent blood sugar readings, insulin logs, latest A1C, ADA glycemic stats (TIR%, mean, GMI%, CV%, lows/highs, by-context breakdown), and recent meal-to-blood-sugar impacts for a household member. Tracking & pattern visibility only — never calculates or prescribes insulin doses.',
  parameters: {
    type: 'object',
    properties: {
      days: { type: 'number', description: 'Lookback days (default 14, max 90)' },
      memberId: { type: 'string', description: 'Optional household member ID' },
      memberName: {
        type: 'string',
        description: 'Optional member display name (case-insensitive, e.g. "Bill"). Defaults to active diabetic member or first diabetic member in household.',
      },
    },
  },
  async execute(rawArgs, ctx) {
    const args = z
      .object({
        days: z.number().int().min(1).max(90).default(14),
        memberId: z.string().optional(),
        memberName: z.string().optional(),
      })
      .parse(rawArgs ?? {})

    const members = await listHouseholdMembers(ctx)
    if (hasWebToolInTurn(ctx)) {
      const resolvedWeb = resolveMemberFromList(members, {
        memberId: args.memberId,
        memberName: args.memberName,
        activeMemberId: ctx.memberId,
        preferDiabeticFallback: false,
      })
      if (!resolvedWeb.member) {
        return {
          ok: false,
          redactedForWebContext: true,
          error: resolvedWeb.error ?? 'No household member found.',
          availableMembers: members.map((m) => ({ id: m.id, displayName: m.displayName })),
        }
      }
      return {
        ok: true,
        redactedForWebContext: true,
        note: 'Raw glucose readings, insulin logs, A1C labs, and diabetes profiles are withheld in web-capable turns. Use the condition-free dietaryInstructions below, or view raw readings on /glucose or in a non-web session.',
        memberId: resolvedWeb.member.id,
        memberName: resolvedWeb.member.displayName,
        dietaryInstructions: resolveEffectiveDietaryInstructions(resolvedWeb.member),
        url: '/glucose',
      }
    }

    const resolved = resolveMemberFromList(members, {
      memberId: args.memberId,
      memberName: args.memberName,
      activeMemberId: ctx.memberId,
      preferDiabeticFallback: true,
    })

    if (!resolved.member) {
      return {
        ok: false,
        error: resolved.error ?? 'No household member found for glucose summary.',
        availableMembers: members.map((m) => ({ id: m.id, displayName: m.displayName })),
      }
    }

    const target = resolved.member
    const profile = normalizeDiabetesProfile(target.diabetesProfileJson)
    const cutoffDt = new Date(Date.now() - args.days * 86_400_000)
    const cutoffIso = formatDateInTimeZone(cutoffDt, ctx.timeZone)
    const householdId = ctx.householdId!

    const data = await ctx.dbRuntime.runSafe(
      async (db) => {
        if (!isUuid(householdId) || !isUuid(target.id)) {
          throw new Error('UUID_REQUIRED')
        }
        const [readingRows, insulinRows, a1cRows, mealRows] = await Promise.all([
          db
            .select()
            .from(glucoseReadings)
            .where(
              and(
                eq(glucoseReadings.householdId, householdId),
                eq(glucoseReadings.memberId, target.id),
                gte(glucoseReadings.readingDate, cutoffIso),
              ),
            )
            .orderBy(desc(glucoseReadings.recordedAt))
            .limit(500),
          db
            .select()
            .from(insulinLogs)
            .where(
              and(
                eq(insulinLogs.householdId, householdId),
                eq(insulinLogs.memberId, target.id),
                gte(insulinLogs.logDate, cutoffIso),
              ),
            )
            .orderBy(desc(insulinLogs.administeredAt))
            .limit(200),
          db
            .select()
            .from(a1cLogs)
            .where(and(eq(a1cLogs.householdId, householdId), eq(a1cLogs.memberId, target.id)))
            .orderBy(desc(a1cLogs.labDate), desc(a1cLogs.createdAt))
            .limit(5),
          db
            .select()
            .from(foodLogs)
            .where(
              and(
                eq(foodLogs.householdId, householdId),
                eq(foodLogs.memberId, target.id),
                gte(foodLogs.logDate, cutoffIso),
              ),
            )
            .orderBy(desc(foodLogs.loggedAt))
            .limit(100),
        ])

        return {
          readings: readingRows.map((r) => ({
            id: r.id,
            recordedAt: r.recordedAt,
            readingDate: r.readingDate,
            readingTime: r.readingTime,
            valueMgDl: r.valueMgDl,
            context: r.context,
            source: r.source,
            foodLogId: r.foodLogId ?? null,
            carbsConsumedG: r.carbsConsumedG ?? null,
            rescueCarbsG: r.rescueCarbsG ?? null,
            ketonesMmol: r.ketonesMmol ?? null,
            symptoms: r.symptoms ?? [],
            notes: r.notes ?? null,
          })),
          insulinLogs: insulinRows.map((l) => ({
            id: l.id,
            administeredAt: l.administeredAt,
            logDate: l.logDate,
            logTime: l.logTime,
            insulinKind: l.insulinKind,
            insulinName: l.insulinName ?? null,
            units: l.units,
            carbsCoveredG: l.carbsCoveredG ?? null,
            injectionSite: l.injectionSite ?? null,
            notes: l.notes ?? null,
          })),
          a1cLogs: a1cRows.map((a) => ({
            id: a.id,
            labDate: a.labDate,
            a1cPct: a.a1cPct,
            labName: a.labName ?? null,
            notes: a.notes ?? null,
          })),
          meals: mealRows.map<MealLogForCorrelation>((f) => ({
            id: f.id,
            title: f.title,
            mealSlot: f.mealSlot,
            logDate: f.logDate,
            loggedAt: f.loggedAt,
            calories: f.calories,
            carbsG: f.carbsG,
            fiberG: f.fiberG,
            sugarG: f.sugarG,
            addedSugarG: f.addedSugarG,
            proteinG: f.proteinG,
            fatG: f.fatG,
          })),
        }
      },
      () => {
        const store = getGlucoseMemoryStore(ctx.dbRuntime.memory)
        const readings = store.readings
          .filter((r) => r.householdId === householdId && r.memberId === target.id && r.readingDate >= cutoffIso)
          .sort((a, b) => b.recordedAt.getTime() - a.recordedAt.getTime())
          .slice(0, 500)
        const insLogs = store.insulinLogs
          .filter((l) => l.householdId === householdId && l.memberId === target.id && l.logDate >= cutoffIso)
          .sort((a, b) => b.administeredAt.getTime() - a.administeredAt.getTime())
          .slice(0, 200)
        const a1cs = store.a1cLogs
          .filter((a) => a.householdId === householdId && a.memberId === target.id)
          .sort((a, b) => b.labDate.localeCompare(a.labDate) || b.createdAt.getTime() - a.createdAt.getTime())
          .slice(0, 5)
          .map((a) => ({
            id: a.id,
            labDate: a.labDate,
            a1cPct: a.a1cPct,
            labName: a.labName,
            notes: a.notes,
          }))
        const meals: MealLogForCorrelation[] = [...ctx.dbRuntime.memory.foodLogs.values()]
          .filter((f) => f.householdId === householdId && f.memberId === target.id && f.logDate >= cutoffIso)
          .sort((a, b) => b.loggedAt.getTime() - a.loggedAt.getTime())
          .slice(0, 100)
          .map((f) => ({
            id: f.id,
            title: f.title,
            mealSlot: f.mealSlot,
            logDate: f.logDate,
            loggedAt: f.loggedAt,
            calories: f.calories,
            carbsG: f.carbsG,
            fiberG: f.fiberG,
            sugarG: f.sugarG,
            addedSugarG: f.addedSugarG,
            proteinG: f.proteinG,
            fatG: f.fatG,
          }))
        return { readings, insulinLogs: insLogs, a1cLogs: a1cs, meals }
      },
    )

    const readingPoints: GlucoseReadingPoint[] = data.readings.map((r) => ({
      id: r.id,
      recordedAt: r.recordedAt,
      readingDate: r.readingDate,
      readingTime: r.readingTime,
      valueMgDl: r.valueMgDl,
      context: r.context,
      source: r.source,
      foodLogId: r.foodLogId,
      carbsConsumedG: r.carbsConsumedG,
      rescueCarbsG: r.rescueCarbsG,
      ketonesMmol: r.ketonesMmol,
      notes: r.notes,
    }))

    const stats = computeGlycemicStats(readingPoints, profile)
    const mealImpacts = correlateMealsWithGlucose(data.meals, readingPoints, profile).slice(0, 15)

    return {
      ok: true,
      memberId: target.id,
      memberName: target.displayName,
      days: args.days,
      diabetesProfile: profile,
      latestA1c: data.a1cLogs[0] ?? null,
      a1cHistory: data.a1cLogs,
      stats: {
        count: stats.count,
        meanMgDl: stats.meanMgDl,
        meanDisplay: stats.meanMgDl !== null ? formatGlucose(stats.meanMgDl, profile.glucoseUnit) : null,
        medianMgDl: stats.medianMgDl,
        minMgDl: stats.minMgDl,
        maxMgDl: stats.maxMgDl,
        sdMgDl: stats.sdMgDl,
        cvPct: stats.cvPct,
        gmiPct: stats.gmiPct,
        tir: stats.tir,
        lowsCount: stats.tir.urgentLowCount + stats.tir.lowCount,
        highsCount: stats.tir.highCount + stats.tir.veryHighCount,
        byContext: stats.byContext,
        latestReading: stats.latestReading,
      },
      recentReadings: data.readings.slice(0, 20).map((r) => {
        const cls = classifyGlucoseLevel(r.valueMgDl, profile)
        return {
          id: r.id,
          readingDate: r.readingDate,
          readingTime: r.readingTime,
          recordedAt: r.recordedAt instanceof Date ? r.recordedAt.toISOString() : String(r.recordedAt),
          valueMgDl: r.valueMgDl,
          valueDisplay: formatGlucose(r.valueMgDl, profile.glucoseUnit),
          context: r.context,
          contextLabel: GLUCOSE_CONTEXT_LABELS[r.context],
          source: r.source,
          level: cls.level,
          levelLabel: cls.label,
          carbsConsumedG: r.carbsConsumedG,
          rescueCarbsG: r.rescueCarbsG,
          ketonesMmol: r.ketonesMmol,
          symptoms: r.symptoms,
          notes: r.notes,
        }
      }),
      recentInsulinLogs: data.insulinLogs.slice(0, 20).map((l) => ({
        id: l.id,
        logDate: l.logDate,
        logTime: l.logTime,
        administeredAt: l.administeredAt instanceof Date ? l.administeredAt.toISOString() : String(l.administeredAt),
        insulinKind: l.insulinKind,
        insulinName: l.insulinName,
        units: l.units,
        carbsCoveredG: l.carbsCoveredG,
        injectionSite: l.injectionSite,
        notes: l.notes,
      })),
      mealImpacts,
      clinicalSafetyNote: CLINICAL_SAFETY_NOTE,
      url: '/glucose',
    }
  },
}

export const logGlucoseReadingTool: RegisteredTool = {
  name: 'log_glucose_reading',
  requiresHouseholdId: true,
  description:
    'Log a blood glucose reading (meter, CGM, lab, or manual) for the active member or a named household member (e.g. memberName: "Bill"). Returns the saved reading plus ADA range classification and safety alerts (<70 mg/dL 15-15 guidance, >=250 mg/dL ketone reminder).',
  parameters: {
    type: 'object',
    properties: {
      value: { type: 'number', description: 'Blood glucose reading value (mg/dL or mmol/L per unit)' },
      unit: { type: 'string', enum: [...GLUCOSE_UNITS], description: 'Glucose unit: mg/dL (default) or mmol/L' },
      context: {
        type: 'string',
        enum: [...GLUCOSE_READING_CONTEXTS],
        description: 'Reading context (e.g. fasting, pre_meal, post_meal_2h, bedtime, hypo_check)',
      },
      source: { type: 'string', enum: [...GLUCOSE_SOURCES], description: 'Reading source (default meter)' },
      memberId: { type: 'string', description: 'Optional household member ID' },
      memberName: {
        type: 'string',
        description: 'Optional household member name (case-insensitive, e.g. "Bill") so caregivers can log for another family member',
      },
      carbsConsumedG: { type: 'number', description: 'Optional carbs eaten with/before reading in grams' },
      rescueCarbsG: { type: 'number', description: 'Optional fast-acting rescue carbs taken for a low in grams' },
      ketonesMmol: { type: 'number', description: 'Optional blood ketones reading in mmol/L' },
      symptoms: { type: 'array', items: { type: 'string' }, description: 'Optional symptoms experienced' },
      notes: { type: 'string', description: 'Optional notes' },
      readingDate: { type: 'string', description: 'Optional local date YYYY-MM-DD (defaults to today)' },
      readingTime: { type: 'string', description: 'Optional local time (e.g. "18:15" or "6:15 PM", defaults to now)' },
      foodLogId: { type: 'string', description: 'Optional linked food log ID' },
    },
    required: ['value'],
  },
  async execute(rawArgs, ctx) {
    const args = z
      .object({
        value: z.number().positive(),
        unit: z.enum(GLUCOSE_UNITS).optional(),
        context: z.enum(GLUCOSE_READING_CONTEXTS).default('other'),
        source: z.enum(GLUCOSE_SOURCES).default('meter'),
        memberId: z.string().optional(),
        memberName: z.string().optional(),
        carbsConsumedG: z.number().min(0).max(500).optional(),
        rescueCarbsG: z.number().min(0).max(200).optional(),
        ketonesMmol: z.number().min(0).max(20).optional(),
        symptoms: z.array(z.string().trim().min(1).max(60)).max(12).default([]),
        notes: z.string().trim().max(500).optional(),
        readingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        readingTime: z.string().max(24).optional(),
        foodLogId: z.string().optional(),
      })
      .parse(rawArgs)

    const members = await listHouseholdMembers(ctx)
    const resolved = resolveMemberFromList(members, {
      memberId: args.memberId,
      memberName: args.memberName,
      activeMemberId: ctx.memberId,
      preferDiabeticFallback: false,
    })

    if (!resolved.member) {
      return {
        ok: false,
        error: resolved.error ?? 'Could not resolve target household member.',
        availableMembers: members.map((m) => ({ id: m.id, displayName: m.displayName })),
      }
    }

    const webTurn = hasWebToolInTurn(ctx)
    const target = resolved.member
    const profile = normalizeDiabetesProfile(target.diabetesProfileJson)
    const effectiveUnit = args.unit ?? profile.glucoseUnit
    const valueMgDl = effectiveUnit === 'mmol/L' ? mmolToMgdl(args.value) : Math.round(args.value)

    if (valueMgDl < 20 || valueMgDl > 750) {
      return {
        ok: false,
        error:
          webTurn && !args.unit
            ? `Blood glucose reading ${args.value} is outside valid physiological range. Please check the value and specify the unit.`
            : `Blood glucose reading ${args.value} ${effectiveUnit} (${valueMgDl} mg/dL) is outside valid physiological range (20–750 mg/dL). Please check the unit or value.`,
      }
    }

    const { recordedAt, dateIso, timeHHMM } = resolveTimestamp({
      dateStr: args.readingDate,
      timeStr: args.readingTime,
      timeZone: ctx.timeZone,
    })

    const householdId = ctx.householdId!

    const saved = await ctx.dbRuntime.runSafe(
      async (db) => {
        if (!isUuid(householdId) || !isUuid(target.id)) {
          throw new Error('UUID_REQUIRED')
        }
        let validFoodLogId: string | null = null
        if (isUuid(args.foodLogId)) {
          const [ownedLog] = await db
            .select({ id: foodLogs.id })
            .from(foodLogs)
            .where(and(eq(foodLogs.id, args.foodLogId), eq(foodLogs.householdId, householdId)))
            .limit(1)
          validFoodLogId = ownedLog?.id ?? null
        }
        const [row] = await db
          .insert(glucoseReadings)
          .values({
            householdId,
            memberId: target.id,
            recordedAt,
            readingDate: dateIso,
            readingTime: timeHHMM,
            valueMgDl,
            context: args.context,
            source: args.source,
            foodLogId: validFoodLogId,
            carbsConsumedG: args.carbsConsumedG ?? null,
            rescueCarbsG: args.rescueCarbsG ?? null,
            ketonesMmol: args.ketonesMmol ?? null,
            symptoms: args.symptoms,
            notes: args.notes ?? null,
          })
          .returning()
        if (!row) throw new Error('Failed to insert glucose reading')
        return {
          id: row.id,
          recordedAt: row.recordedAt,
          readingDate: row.readingDate,
          readingTime: row.readingTime,
          valueMgDl: row.valueMgDl,
          context: row.context,
          source: row.source,
          carbsConsumedG: row.carbsConsumedG ?? null,
          rescueCarbsG: row.rescueCarbsG ?? null,
          ketonesMmol: row.ketonesMmol ?? null,
          symptoms: row.symptoms ?? [],
          notes: row.notes ?? null,
        }
      },
      () => {
        const store = getGlucoseMemoryStore(ctx.dbRuntime.memory)
        const rec: MemGlucoseReading = {
          id: randomUUID(),
          householdId,
          memberId: target.id,
          recordedAt,
          readingDate: dateIso,
          readingTime: timeHHMM,
          valueMgDl,
          context: args.context,
          source: args.source,
          foodLogId: args.foodLogId ?? null,
          mealPlanEntryId: null,
          carbsConsumedG: args.carbsConsumedG ?? null,
          rescueCarbsG: args.rescueCarbsG ?? null,
          ketonesMmol: args.ketonesMmol ?? null,
          symptoms: args.symptoms,
          notes: args.notes ?? null,
        }
        store.readings.push(rec)
        return rec
      },
    )

    const classification = classifyGlucoseLevel(valueMgDl, profile)
    const ketoneClassification = classifyKetones(saved.ketonesMmol)

    if (webTurn) {
      const webSafetyAlert = buildWebSafeGlucoseAlert(
        classification.level,
        valueMgDl,
        saved.ketonesMmol,
      )
      return {
        ok: true,
        redactedForWebContext: true,
        reading: {
          id: saved.id,
          memberId: target.id,
          memberName: target.displayName,
          readingDate: saved.readingDate,
          readingTime: saved.readingTime,
          valueMgDl: saved.valueMgDl,
          context: saved.context,
          source: saved.source,
          carbsConsumedG: saved.carbsConsumedG,
          rescueCarbsG: saved.rescueCarbsG,
          ketonesMmol: saved.ketonesMmol,
        },
        safetyAlert: webSafetyAlert,
        clinicalSafetyNote: CLINICAL_SAFETY_NOTE,
      }
    }

    // Adds a ketone reminder to any reading >= 250 mg/dL that has no alert from the member's thresholds,
    // and appends DKA guidance whenever elevated blood ketones are logged.
    const glucoseAlert =
      classification.safetyAlert ??
      (valueMgDl >= 250
        ? 'High glucose (≥250 mg/dL). For Type 1 diabetes, check blood or urine ketones, hydrate with water, and follow your care team’s high-glucose / sick-day action plan.'
        : null)
    const ketoneAlert = ketoneClassification?.safetyAlert ?? null
    const safetyAlert = [glucoseAlert, ketoneAlert].filter(Boolean).join(' ') || null

    return {
      ok: true,
      memberId: target.id,
      memberName: target.displayName,
      reading: {
        id: saved.id,
        readingDate: saved.readingDate,
        readingTime: saved.readingTime,
        recordedAt: saved.recordedAt instanceof Date ? saved.recordedAt.toISOString() : String(saved.recordedAt),
        valueMgDl: saved.valueMgDl,
        valueDisplay: formatGlucose(saved.valueMgDl, effectiveUnit),
        unit: effectiveUnit,
        context: saved.context,
        contextLabel: GLUCOSE_CONTEXT_LABELS[saved.context],
        source: saved.source,
        carbsConsumedG: saved.carbsConsumedG,
        rescueCarbsG: saved.rescueCarbsG,
        ketonesMmol: saved.ketonesMmol,
        symptoms: saved.symptoms,
        notes: saved.notes,
      },
      classification: {
        ...classification,
        safetyAlert,
      },
      safetyAlert,
      clinicalSafetyNote: CLINICAL_SAFETY_NOTE,
      url: '/glucose',
    }
  },
}

export const logInsulinDoseTool: RegisteredTool = {
  name: 'log_insulin_dose',
  requiresHouseholdId: true,
  description:
    'Record an ALREADY-ADMINISTERED insulin dose (bolus, basal, correction, or mixed) for personal/caregiver tracking only. NEVER calculate, recommend, or prescribe insulin doses.',
  parameters: {
    type: 'object',
    properties: {
      units: { type: 'number', description: 'Number of insulin units already administered' },
      insulinKind: {
        type: 'string',
        enum: [...INSULIN_KINDS],
        description: 'Kind of insulin dose already taken: bolus, basal, correction, or mixed',
      },
      insulinName: { type: 'string', description: 'Optional insulin brand/name (e.g. Humalog, NovoLog, Lantus)' },
      carbsCoveredG: { type: 'number', description: 'Optional grams of carbs covered by this mealtime dose' },
      injectionSite: { type: 'string', description: 'Optional injection/infusion site (e.g. abdomen, thigh, arm)' },
      notes: { type: 'string', description: 'Optional notes' },
      memberId: { type: 'string', description: 'Optional household member ID' },
      memberName: {
        type: 'string',
        description: 'Optional household member name (case-insensitive, e.g. "Bill")',
      },
      logDate: { type: 'string', description: 'Optional local date YYYY-MM-DD (defaults to today)' },
      logTime: { type: 'string', description: 'Optional local time (e.g. "18:00" or "6:00 PM", defaults to now)' },
      glucoseReadingId: { type: 'string', description: 'Optional linked glucose reading ID' },
      foodLogId: { type: 'string', description: 'Optional linked food log ID' },
    },
    required: ['units', 'insulinKind'],
  },
  async execute(rawArgs, ctx) {
    const args = z
      .object({
        units: z.number().positive().max(250),
        insulinKind: z.enum(INSULIN_KINDS),
        insulinName: z.string().trim().max(80).optional(),
        carbsCoveredG: z.number().min(0).max(500).optional(),
        injectionSite: z.string().trim().max(80).optional(),
        notes: z.string().trim().max(500).optional(),
        memberId: z.string().optional(),
        memberName: z.string().optional(),
        logDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        logTime: z.string().max(24).optional(),
        glucoseReadingId: z.string().optional(),
        foodLogId: z.string().optional(),
      })
      .parse(rawArgs)

    const members = await listHouseholdMembers(ctx)
    const resolved = resolveMemberFromList(members, {
      memberId: args.memberId,
      memberName: args.memberName,
      activeMemberId: ctx.memberId,
      preferDiabeticFallback: false,
    })

    if (!resolved.member) {
      return {
        ok: false,
        error: resolved.error ?? 'Could not resolve target household member.',
        availableMembers: members.map((m) => ({ id: m.id, displayName: m.displayName })),
      }
    }

    const webTurn = hasWebToolInTurn(ctx)
    const target = resolved.member
    const profile = normalizeDiabetesProfile(target.diabetesProfileJson)
    const explicitInsulinName = args.insulinName?.trim() || null
    const defaultInsulinName =
      explicitInsulinName ??
      (args.insulinKind === 'basal'
        ? (profile.basalInsulinName ?? null)
        : (profile.rapidInsulinName ?? null))

    const { recordedAt: administeredAt, dateIso: logDate, timeHHMM: logTime } = resolveTimestamp({
      dateStr: args.logDate,
      timeStr: args.logTime,
      timeZone: ctx.timeZone,
    })

    const householdId = ctx.householdId!

    const saved = await ctx.dbRuntime.runSafe(
      async (db) => {
        if (!isUuid(householdId) || !isUuid(target.id)) {
          throw new Error('UUID_REQUIRED')
        }
        let validGlucoseReadingId: string | null = null
        if (isUuid(args.glucoseReadingId)) {
          const [ownedReading] = await db
            .select({ id: glucoseReadings.id })
            .from(glucoseReadings)
            .where(and(eq(glucoseReadings.id, args.glucoseReadingId), eq(glucoseReadings.householdId, householdId)))
            .limit(1)
          validGlucoseReadingId = ownedReading?.id ?? null
        }
        let validFoodLogId: string | null = null
        if (isUuid(args.foodLogId)) {
          const [ownedLog] = await db
            .select({ id: foodLogs.id })
            .from(foodLogs)
            .where(and(eq(foodLogs.id, args.foodLogId), eq(foodLogs.householdId, householdId)))
            .limit(1)
          validFoodLogId = ownedLog?.id ?? null
        }
        const [row] = await db
          .insert(insulinLogs)
          .values({
            householdId,
            memberId: target.id,
            administeredAt,
            logDate,
            logTime,
            insulinKind: args.insulinKind,
            insulinName: defaultInsulinName ?? null,
            units: args.units,
            carbsCoveredG: args.carbsCoveredG ?? null,
            glucoseReadingId: validGlucoseReadingId,
            foodLogId: validFoodLogId,
            injectionSite: args.injectionSite ?? null,
            notes: args.notes ?? null,
          })
          .returning()
        if (!row) throw new Error('Failed to insert insulin log')
        return {
          id: row.id,
          administeredAt: row.administeredAt,
          logDate: row.logDate,
          logTime: row.logTime,
          insulinKind: row.insulinKind,
          insulinName: row.insulinName ?? null,
          units: row.units,
          carbsCoveredG: row.carbsCoveredG ?? null,
          injectionSite: row.injectionSite ?? null,
          notes: row.notes ?? null,
        }
      },
      () => {
        const store = getGlucoseMemoryStore(ctx.dbRuntime.memory)
        const rec: MemInsulinLog = {
          id: randomUUID(),
          householdId,
          memberId: target.id,
          administeredAt,
          logDate,
          logTime,
          insulinKind: args.insulinKind,
          insulinName: defaultInsulinName ?? null,
          units: args.units,
          carbsCoveredG: args.carbsCoveredG ?? null,
          glucoseReadingId: args.glucoseReadingId ?? null,
          foodLogId: args.foodLogId ?? null,
          injectionSite: args.injectionSite ?? null,
          notes: args.notes ?? null,
        }
        store.insulinLogs.push(rec)
        return rec
      },
    )

    if (webTurn) {
      return {
        ok: true,
        redactedForWebContext: true,
        insulinLog: {
          id: saved.id,
          memberId: target.id,
          memberName: target.displayName,
          logDate: saved.logDate,
          logTime: saved.logTime,
          insulinKind: saved.insulinKind,
          insulinName: explicitInsulinName,
          units: saved.units,
          carbsCoveredG: saved.carbsCoveredG,
        },
        clinicalSafetyNote: CLINICAL_SAFETY_NOTE,
      }
    }

    return {
      ok: true,
      memberId: target.id,
      memberName: target.displayName,
      insulinLog: {
        id: saved.id,
        logDate: saved.logDate,
        logTime: saved.logTime,
        administeredAt:
          saved.administeredAt instanceof Date ? saved.administeredAt.toISOString() : String(saved.administeredAt),
        insulinKind: saved.insulinKind,
        insulinName: saved.insulinName,
        units: saved.units,
        carbsCoveredG: saved.carbsCoveredG,
        injectionSite: saved.injectionSite,
        notes: saved.notes,
      },
      clinicalSafetyNote: CLINICAL_SAFETY_NOTE,
      url: '/glucose',
    }
  },
}

export const GLUCOSE_TOOLS: Record<string, RegisteredTool> = {
  get_diabetes_profile: getDiabetesProfileTool,
  get_glucose_summary: getGlucoseSummaryTool,
  log_glucose_reading: logGlucoseReadingTool,
  log_insulin_dose: logInsulinDoseTool,
}
