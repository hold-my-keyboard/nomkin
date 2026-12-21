import type {
  DiabetesProfile,
  GlucoseClassification,
  GlucoseReadingContext,
  GlucoseSource,
  GlucoseUnit,
  GlycemicStats,
  InsulinKind,
  MealGlucoseImpact,
} from '@meal-plan/domain'
import { ApiError, extractErrorMessage } from './api'

/* ============================================================================
 * Diabetes / Blood Glucose, Insulin & Lab A1C Client DTOs & API Wrappers
 * ============================================================================ */

export interface GlucoseReadingDTO {
  id: string
  householdId: string
  memberId: string
  recordedAt: string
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
  createdAt: string
  updatedAt: string
}

export interface InsulinLogDTO {
  id: string
  householdId: string
  memberId: string
  administeredAt: string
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
  createdAt: string
  updatedAt: string
}

export interface A1cLogDTO {
  id: string
  householdId: string
  memberId: string
  labDate: string
  a1cPct: number
  labName: string | null
  notes: string | null
  createdAt: string
}

export interface GlucoseDashboardResponse {
  ok: boolean
  memberId: string
  memberName: string
  days: number
  profile: DiabetesProfile
  readings: GlucoseReadingDTO[]
  insulinLogs: InsulinLogDTO[]
  a1cLogs: A1cLogDTO[]
  stats: GlycemicStats
  mealImpacts: MealGlucoseImpact[]
}

export interface CreateGlucoseReadingInput {
  memberId?: string
  value: number
  unit?: GlucoseUnit
  context?: GlucoseReadingContext
  source?: GlucoseSource
  recordedAt?: string
  readingDate?: string
  readingTime?: string
  foodLogId?: string | null
  mealPlanEntryId?: string | null
  carbsConsumedG?: number | null
  rescueCarbsG?: number | null
  ketonesMmol?: number | null
  symptoms?: string[]
  notes?: string | null
  insulinUnits?: number | null
  insulinKind?: InsulinKind
  insulinName?: string | null
  injectionSite?: string | null
}

export interface CreateGlucoseReadingResponse {
  ok: boolean
  reading: GlucoseReadingDTO
  insulinLog: InsulinLogDTO | null
  classification: GlucoseClassification
}

export interface UpdateGlucoseReadingInput {
  value?: number
  unit?: GlucoseUnit
  context?: GlucoseReadingContext
  source?: GlucoseSource
  recordedAt?: string
  readingDate?: string
  readingTime?: string
  carbsConsumedG?: number | null
  rescueCarbsG?: number | null
  ketonesMmol?: number | null
  symptoms?: string[]
  notes?: string | null
  foodLogId?: string | null
  mealPlanEntryId?: string | null
}

export interface CreateInsulinLogInput {
  memberId?: string
  units: number
  insulinKind?: InsulinKind
  insulinName?: string | null
  carbsCoveredG?: number | null
  glucoseReadingId?: string | null
  foodLogId?: string | null
  injectionSite?: string | null
  notes?: string | null
  administeredAt?: string
  logDate?: string
  logTime?: string
}

export interface UpdateInsulinLogInput {
  units?: number
  insulinKind?: InsulinKind
  insulinName?: string | null
  carbsCoveredG?: number | null
  glucoseReadingId?: string | null
  foodLogId?: string | null
  injectionSite?: string | null
  notes?: string | null
  administeredAt?: string
  logDate?: string
  logTime?: string
}

export interface CreateA1cLogInput {
  memberId?: string
  a1cPct: number
  labDate: string
  labName?: string | null
  notes?: string | null
}

async function glucoseRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }

  const res = await fetch(path, {
    credentials: 'include',
    ...init,
    headers,
  })

  const contentType = res.headers.get('content-type') ?? ''
  const isJson = contentType.includes('application/json')
  let payload: unknown = isJson ? await res.json().catch(() => ({})) : await res.text().catch(() => '')
  if (!isJson && typeof payload === 'string' && /^\s*[{[]/.test(payload)) {
    try {
      payload = JSON.parse(payload)
    } catch {
      // keep plain text
    }
  }

  if (!res.ok) {
    throw new ApiError(extractErrorMessage(payload, res), res.status, payload)
  }

  return payload as T
}

export function fetchGlucoseDashboard(params: {
  memberId?: string | null
  days?: number
  from?: string
  to?: string
} = {}): Promise<GlucoseDashboardResponse> {
  const qs = new URLSearchParams()
  if (params.memberId) qs.set('memberId', params.memberId)
  if (typeof params.days === 'number' && Number.isFinite(params.days)) {
    qs.set('days', String(params.days))
  }
  if (params.from) qs.set('from', params.from)
  if (params.to) qs.set('to', params.to)
  const query = qs.toString()
  return glucoseRequest<GlucoseDashboardResponse>(`/api/glucose${query ? `?${query}` : ''}`)
}

export function createGlucoseReading(
  input: CreateGlucoseReadingInput,
): Promise<CreateGlucoseReadingResponse> {
  return glucoseRequest<CreateGlucoseReadingResponse>('/api/glucose', {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export function updateGlucoseReading(
  id: string,
  patch: UpdateGlucoseReadingInput,
): Promise<{ ok: boolean; reading: GlucoseReadingDTO; classification: GlucoseClassification }> {
  return glucoseRequest<{
    ok: boolean
    reading: GlucoseReadingDTO
    classification: GlucoseClassification
  }>(`/api/glucose/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  })
}

export function deleteGlucoseReading(id: string): Promise<{ ok: boolean; deletedId: string }> {
  return glucoseRequest<{ ok: boolean; deletedId: string }>(
    `/api/glucose/${encodeURIComponent(id)}`,
    { method: 'DELETE' },
  )
}

export function fetchInsulinLogs(params: {
  memberId?: string | null
  days?: number
  from?: string
  to?: string
} = {}): Promise<{ ok: boolean; memberId: string; days: number; insulinLogs: InsulinLogDTO[] }> {
  const qs = new URLSearchParams()
  if (params.memberId) qs.set('memberId', params.memberId)
  if (typeof params.days === 'number' && Number.isFinite(params.days)) {
    qs.set('days', String(params.days))
  }
  if (params.from) qs.set('from', params.from)
  if (params.to) qs.set('to', params.to)
  const query = qs.toString()
  return glucoseRequest<{
    ok: boolean
    memberId: string
    days: number
    insulinLogs: InsulinLogDTO[]
  }>(`/api/insulin${query ? `?${query}` : ''}`)
}

export function createInsulinLog(
  input: CreateInsulinLogInput,
): Promise<{ ok: boolean; insulinLog: InsulinLogDTO }> {
  return glucoseRequest<{ ok: boolean; insulinLog: InsulinLogDTO }>('/api/insulin', {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export function updateInsulinLog(
  id: string,
  patch: UpdateInsulinLogInput,
): Promise<{ ok: boolean; insulinLog: InsulinLogDTO }> {
  return glucoseRequest<{ ok: boolean; insulinLog: InsulinLogDTO }>(
    `/api/insulin/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(patch),
    },
  )
}

export function deleteInsulinLog(id: string): Promise<{ ok: boolean; deletedId: string }> {
  return glucoseRequest<{ ok: boolean; deletedId: string }>(
    `/api/insulin/${encodeURIComponent(id)}`,
    { method: 'DELETE' },
  )
}

export function fetchA1cLogs(
  memberId?: string | null,
): Promise<{ ok: boolean; memberId: string; a1cLogs: A1cLogDTO[] }> {
  const qs = memberId ? `?memberId=${encodeURIComponent(memberId)}` : ''
  return glucoseRequest<{ ok: boolean; memberId: string; a1cLogs: A1cLogDTO[] }>(`/api/a1c${qs}`)
}

export function createA1cLog(
  input: CreateA1cLogInput,
): Promise<{ ok: boolean; a1cLog: A1cLogDTO }> {
  return glucoseRequest<{ ok: boolean; a1cLog: A1cLogDTO }>('/api/a1c', {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export function deleteA1cLog(id: string): Promise<{ ok: boolean; deletedId: string }> {
  return glucoseRequest<{ ok: boolean; deletedId: string }>(
    `/api/a1c/${encodeURIComponent(id)}`,
    { method: 'DELETE' },
  )
}

export function getGlucoseExportUrl(params: {
  memberId?: string | null
  days?: number
} = {}): string {
  const qs = new URLSearchParams()
  if (params.memberId) qs.set('memberId', params.memberId)
  if (typeof params.days === 'number' && Number.isFinite(params.days)) {
    qs.set('days', String(params.days))
  }
  const query = qs.toString()
  return `/api/glucose/export${query ? `?${query}` : ''}`
}
