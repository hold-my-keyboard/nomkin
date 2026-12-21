import type { RequestHandler } from './$types'
import { glucoseReadings, insulinLogs } from '@meal-plan/db'
import { GLUCOSE_CONTEXT_LABELS, mgdlToMmol } from '@meal-plan/domain'
import { and, asc, eq, gte } from 'drizzle-orm'
import { requireHousehold } from '$lib/server/auth'
import { resolveHouseholdTimeZone } from '$lib/server/companion'
import { getDb } from '$lib/server/db'
import { clampDays, resolveDateWindow, resolveDiabetesMember } from '$lib/server/diabetes'
import { handleApiError } from '$lib/server/http'

const CSV_HEADER = [
  'Date',
  'Time',
  'Type',
  'Blood Glucose (mg/dL)',
  'Blood Glucose (mmol/L)',
  'Context',
  'Source',
  'Insulin Kind',
  'Insulin Name',
  'Insulin Units',
  'Carbs (g)',
  'Rescue Carbs (g)',
  'Ketones (mmol/L)',
  'Symptoms',
  'Notes',
]

function escapeCsvCell(value: string | number | null | undefined, sanitizeFormula = false): string {
  if (value === null || value === undefined) return ''
  let str = String(value)
  if (sanitizeFormula && /^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`
  }
  return str
}

function slugifyMemberName(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'member'
  )
}

interface ExportRow {
  sortTs: number
  cells: Array<string | number | null | undefined>
}

export const GET: RequestHandler = async ({ locals, url }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    const db = getDb()

    const member = await resolveDiabetesMember(
      db,
      householdId,
      user.id,
      url.searchParams.get('memberId'),
      { preferDiabetic: true },
    )

    const days = clampDays(url.searchParams.get('days'), 30)
    const tz = await resolveHouseholdTimeZone(db, householdId)
    const { fromDate } = resolveDateWindow({ days, timeZone: tz })

    const [readings, insulins] = await Promise.all([
      db
        .select()
        .from(glucoseReadings)
        .where(
          and(
            eq(glucoseReadings.householdId, householdId),
            eq(glucoseReadings.memberId, member.id),
            gte(glucoseReadings.readingDate, fromDate),
          ),
        )
        .orderBy(asc(glucoseReadings.recordedAt)),
      db
        .select()
        .from(insulinLogs)
        .where(
          and(
            eq(insulinLogs.householdId, householdId),
            eq(insulinLogs.memberId, member.id),
            gte(insulinLogs.logDate, fromDate),
          ),
        )
        .orderBy(asc(insulinLogs.administeredAt)),
    ])

    const linkedInsulinByReadingId = new Map<string, Array<typeof insulinLogs.$inferSelect>>()
    const usedInsulinIds = new Set<string>()
    const readingIdSet = new Set(readings.map((r) => r.id))

    for (const ins of insulins) {
      if (ins.glucoseReadingId && readingIdSet.has(ins.glucoseReadingId)) {
        const list = linkedInsulinByReadingId.get(ins.glucoseReadingId) ?? []
        list.push(ins)
        linkedInsulinByReadingId.set(ins.glucoseReadingId, list)
      }
    }

    const rows: ExportRow[] = []

    for (const r of readings) {
      const linked = linkedInsulinByReadingId.get(r.id) ?? []
      const primaryIns = linked[0] ?? null
      if (primaryIns) usedInsulinIds.add(primaryIns.id)

      const mergedNotes = [
        r.notes,
        primaryIns?.injectionSite ? `Site: ${primaryIns.injectionSite}` : null,
        primaryIns?.notes && primaryIns.notes !== r.notes ? primaryIns.notes : null,
      ]
        .filter((s): s is string => Boolean(s && s.trim()))
        .join(' | ')

      rows.push({
        sortTs: new Date(r.recordedAt).getTime(),
        cells: [
          r.readingDate,
          r.readingTime,
          primaryIns ? 'Glucose + Insulin' : 'Glucose',
          r.valueMgDl,
          mgdlToMmol(r.valueMgDl).toFixed(1),
          GLUCOSE_CONTEXT_LABELS[r.context] ?? r.context,
          r.source,
          primaryIns?.insulinKind ?? '',
          primaryIns?.insulinName ?? '',
          primaryIns?.units ?? '',
          r.carbsConsumedG ?? primaryIns?.carbsCoveredG ?? '',
          r.rescueCarbsG ?? '',
          r.ketonesMmol ?? '',
          (r.symptoms ?? []).join('; '),
          mergedNotes,
        ],
      })
    }

    for (const ins of insulins) {
      if (usedInsulinIds.has(ins.id)) continue
      const insNotes = [
        ins.injectionSite ? `Site: ${ins.injectionSite}` : null,
        ins.notes,
      ]
        .filter((s): s is string => Boolean(s && s.trim()))
        .join(' | ')

      rows.push({
        sortTs: new Date(ins.administeredAt).getTime(),
        cells: [
          ins.logDate,
          ins.logTime,
          'Insulin',
          '',
          '',
          '',
          '',
          ins.insulinKind,
          ins.insulinName ?? '',
          ins.units,
          ins.carbsCoveredG ?? '',
          '',
          '',
          '',
          insNotes,
        ],
      })
    }

    rows.sort((a, b) => a.sortTs - b.sortTs)

    const textColIndices = new Set([7, 8, 13, 14])
    const lines = [
      CSV_HEADER.map((h) => escapeCsvCell(h)).join(','),
      ...rows.map((row) =>
        row.cells.map((cell, idx) => escapeCsvCell(cell, textColIndices.has(idx))).join(','),
      ),
    ]

    const csv = `${lines.join('\r\n')}\r\n`
    const slug = slugifyMemberName(member.displayName)

    return new Response(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="nomkin-glucose-${slug}-${days}d.csv"`,
        'Cache-Control': 'no-store',
      },
    })
  } catch (err) {
    return handleApiError(err, 'GET /api/glucose/export')
  }
}
