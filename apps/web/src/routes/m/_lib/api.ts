import { createDefaultAiCapabilities } from '@meal-plan/ai'
import type {
  AiCapabilitiesDTO,
  AuthMeResponse,
  CaptureMethod,
  ConversationVisibility,
  DailyMacroTotals,
  DayLogsResponse,
  FoodLogItem,
  MealSlot,
  MobileChatMessage,
  MobileConversationSummary,
  MobileHousehold,
  MobileMember,
  MobileShoppingItem,
  MobileShoppingList,
  MobileStore,
  ProductCardData,
  ProviderRecordDTO,
  ScaleReferenceKind,
  VisionAnalysisResponse,
  VisionDetectedItem,
  VoiceLoggedItemCard,
  VoiceModeKind,
  VoiceSessionConfig,
} from './types'

export const MEAL_SLOTS: ReadonlyArray<{ id: MealSlot; label: string }> = [
  { id: 'breakfast', label: 'Breakfast' },
  { id: 'lunch', label: 'Lunch' },
  { id: 'dinner', label: 'Dinner' },
  { id: 'snack', label: 'Snacks' },
  { id: 'drink', label: 'Drinks' },
]

export function toLocalDateString(date: Date = new Date()): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function shiftDateString(isoDate: string, deltaDays: number): string {
  const parts = isoDate.split('-').map(Number)
  const d = new Date(parts[0] ?? 2026, (parts[1] ?? 1) - 1, parts[2] ?? 1)
  d.setDate(d.getDate() + deltaDays)
  return toLocalDateString(d)
}

export function formatFriendlyDate(isoDate: string): string {
  const today = toLocalDateString()
  const yesterday = shiftDateString(today, -1)
  const tomorrow = shiftDateString(today, 1)
  if (isoDate === today) return 'Today'
  if (isoDate === yesterday) return 'Yesterday'
  if (isoDate === tomorrow) return 'Tomorrow'
  const parts = isoDate.split('-').map(Number)
  const d = new Date(parts[0] ?? 2026, (parts[1] ?? 1) - 1, parts[2] ?? 1)
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
}

export function defaultMealSlotForNow(): MealSlot {
  const hour = new Date().getHours()
  if (hour < 11) return 'breakfast'
  if (hour < 15) return 'lunch'
  if (hour < 21) return 'dinner'
  return 'snack'
}

export function isPediatricMember(member: MobileMember | null | undefined): boolean {
  if (!member) return false
  if (member.role === 'child' || member.goalKind === 'child_growth') return true
  if (typeof member.birthYear === 'number') {
    const approxAge = new Date().getFullYear() - member.birthYear
    if (approxAge < 18) return true
  }
  return false
}

function num(val: unknown, fallback = 0): number {
  const parsed = typeof val === 'number' ? val : Number(val)
  return Number.isFinite(parsed) ? parsed : fallback
}

export function computeTotals(logs: readonly FoodLogItem[]): DailyMacroTotals {
  return logs.reduce<DailyMacroTotals>(
    (acc, item) => ({
      calories: Math.round(acc.calories + num(item.calories)),
      proteinG: Math.round((acc.proteinG + num(item.proteinG)) * 10) / 10,
      carbsG: Math.round((acc.carbsG + num(item.carbsG)) * 10) / 10,
      fatG: Math.round((acc.fatG + num(item.fatG)) * 10) / 10,
      fiberG: Math.round((acc.fiberG + num(item.fiberG)) * 10) / 10,
      addedSugarG: Math.round((acc.addedSugarG + num(item.addedSugarG)) * 10) / 10,
      sodiumMg: Math.round(acc.sodiumMg + num(item.sodiumMg)),
    }),
    { calories: 0, proteinG: 0, carbsG: 0, fatG: 0, fiberG: 0, addedSugarG: 0, sodiumMg: 0 },
  )
}

function normalizeProduct(raw: Record<string, unknown>): ProductCardData {
  const rawStores = Array.isArray(raw.stores)
    ? raw.stores
    : Array.isArray(raw.listings)
      ? raw.listings
      : Array.isArray(raw.storeListings)
        ? raw.storeListings
        : []

  return {
    id: String(raw.id ?? crypto.randomUUID()),
    name: String(raw.name ?? 'Unnamed Product'),
    brand: typeof raw.brand === 'string' ? raw.brand : null,
    servingSizeText: String(raw.servingSizeText ?? raw.serving_size_text ?? '1 serving'),
    calories: num(raw.calories),
    proteinG: num(raw.proteinG ?? raw.protein_g),
    carbsG: num(raw.carbsG ?? raw.carbs_g),
    fatG: num(raw.fatG ?? raw.fat_g),
    fiberG: num(raw.fiberG ?? raw.fiber_g),
    addedSugarG: num(raw.addedSugarG ?? raw.added_sugar_g),
    sodiumMg: num(raw.sodiumMg ?? raw.sodium_mg),
    upc: typeof raw.upc === 'string' ? raw.upc : null,
    novaGroup: typeof raw.novaGroup === 'number' ? raw.novaGroup : typeof raw.nova_group === 'number' ? raw.nova_group : null,
    ingredientFlags: Array.isArray(raw.ingredientFlags)
      ? raw.ingredientFlags.map(String)
      : Array.isArray(raw.ingredient_flags)
        ? raw.ingredient_flags.map(String)
        : [],
    verified: Boolean(raw.verified),
    source: typeof raw.source === 'string' ? raw.source : undefined,
    stores: rawStores
      .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
      .map((s) => ({
        chain: String(s.chain ?? s.chainSlug ?? s.chain_slug ?? 'store'),
        priceCents:
          typeof s.salePriceCents === 'number'
            ? s.salePriceCents
            : typeof s.priceCents === 'number'
              ? s.priceCents
              : typeof s.price_cents === 'number'
                ? s.price_cents
                : null,
        url: typeof s.url === 'string' ? s.url : typeof s.productUrl === 'string' ? s.productUrl : null,
      })),
  }
}

function normalizeLog(raw: Record<string, unknown>): FoodLogItem {
  const slot = String(raw.mealSlot ?? raw.meal_slot ?? 'snack') as MealSlot
  const status = String(raw.enrichmentStatus ?? raw.enrichment_status ?? 'verified') as FoodLogItem['enrichmentStatus']
  const method = String(raw.captureMethod ?? raw.capture_method ?? 'manual') as CaptureMethod
  return {
    id: String(raw.id ?? ''),
    householdId: typeof raw.householdId === 'string' ? raw.householdId : undefined,
    memberId: String(raw.memberId ?? raw.member_id ?? ''),
    logDate: String(raw.logDate ?? raw.log_date ?? toLocalDateString()),
    mealSlot: MEAL_SLOTS.some((s) => s.id === slot) ? slot : 'snack',
    productId: typeof raw.productId === 'string' ? raw.productId : null,
    recipeId: typeof raw.recipeId === 'string' ? raw.recipeId : null,
    title: String(raw.title ?? raw.rawInputText ?? 'Food entry'),
    rawInputText: typeof raw.rawInputText === 'string' ? raw.rawInputText : null,
    photoUrl: typeof raw.photoUrl === 'string' ? raw.photoUrl : null,
    captureMethod: method,
    enrichmentStatus: status,
    enrichmentNotes: typeof raw.enrichmentNotes === 'string' ? raw.enrichmentNotes : null,
    servings: Math.max(0.1, num(raw.servings, 1)),
    grams: raw.grams != null ? num(raw.grams) : null,
    calories: num(raw.calories),
    proteinG: num(raw.proteinG ?? raw.protein_g),
    carbsG: num(raw.carbsG ?? raw.carbs_g),
    fatG: num(raw.fatG ?? raw.fat_g),
    fiberG: num(raw.fiberG ?? raw.fiber_g),
    addedSugarG: num(raw.addedSugarG ?? raw.added_sugar_g),
    sodiumMg: num(raw.sodiumMg ?? raw.sodium_mg),
    loggedAt: typeof raw.loggedAt === 'string' ? raw.loggedAt : undefined,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : undefined,
  }
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<{ ok: boolean; status: number; data: T | null; error?: string }> {
  try {
    const res = await fetch(url, {
      ...init,
      headers: {
        ...(init?.body && !(init.body instanceof FormData) ? { 'content-type': 'application/json' } : {}),
        ...(init?.headers ?? {}),
      },
    })
    const text = await res.text()
    let parsed: Record<string, unknown> | null = null
    try {
      parsed = text ? (JSON.parse(text) as Record<string, unknown>) : null
    } catch {
      parsed = null
    }
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        data: parsed as T | null,
        error: (typeof parsed?.error === 'string' ? parsed.error : null) ?? `HTTP ${res.status}`,
      }
    }
    return { ok: true, status: res.status, data: parsed as T }
  } catch (err) {
    return {
      ok: false,
      status: 0,
      data: null,
      error: err instanceof Error ? err.message : 'Network error',
    }
  }
}

export async function fetchAuthMe(): Promise<{ auth: AuthMeResponse | null; unauthorized: boolean; error?: string }> {
  const res = await fetchJson<Record<string, unknown>>('/api/auth/me')
  if (res.status === 401) {
    return {
      auth: {
        user: null,
        household: null,
        members: [],
        householdRole: null,
        isHouseholdAdmin: false,
      },
      unauthorized: true,
    }
  }
  if (!res.ok || !res.data) {
    return { auth: null, unauthorized: false, error: res.error }
  }
  const d = res.data
  const householdRaw = (d.household ?? null) as Record<string, unknown> | null
  const household: MobileHousehold | null = householdRaw
    ? {
        id: String(householdRaw.id ?? ''),
        name: String(householdRaw.name ?? 'My Household'),
        zipCode: typeof householdRaw.zipCode === 'string' ? householdRaw.zipCode : null,
        maxTravelMiles: typeof householdRaw.maxTravelMiles === 'number' ? householdRaw.maxTravelMiles : 15,
        weeklyGroceryBudgetCents:
          typeof householdRaw.weeklyGroceryBudgetCents === 'number' ? householdRaw.weeklyGroceryBudgetCents : null,
        pantryEnabled: Boolean(householdRaw.pantryEnabled),
        dinnerwareProfiles: Array.isArray(householdRaw.dinnerwareProfiles)
          ? (householdRaw.dinnerwareProfiles as MobileHousehold['dinnerwareProfiles'])
          : [
              { id: 'default-dinner', name: 'Dinner Plate (10.5 in)', kind: 'dinner_plate', diameterCm: 26.7 },
              { id: 'default-bowl', name: 'Everyday Bowl (6 in)', kind: 'bowl', diameterCm: 15.2, depthCm: 6.5 },
            ],
      }
    : null

  const membersRaw = Array.isArray(d.members) ? d.members : []
  const members: MobileMember[] = membersRaw
    .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object'))
    .map((m) => ({
      id: String(m.id ?? ''),
      householdId: String(m.householdId ?? household?.id ?? ''),
      userId: typeof m.userId === 'string' ? m.userId : null,
      pendingEmail: typeof m.pendingEmail === 'string' ? m.pendingEmail : null,
      displayName: String(m.displayName ?? m.name ?? 'Member'),
      role: (m.role === 'owner' || m.role === 'child' ? m.role : 'adult') as MobileMember['role'],
      isManagedProfile: Boolean(m.isManagedProfile),
      birthYear: typeof m.birthYear === 'number' ? m.birthYear : null,
      sex: (m.sex === 'male' || m.sex === 'female' ? m.sex : 'unspecified') as MobileMember['sex'],
      goalKind: (typeof m.goalKind === 'string' ? m.goalKind : 'maintain') as MobileMember['goalKind'],
      dailyCalorieTarget: typeof m.dailyCalorieTarget === 'number' ? m.dailyCalorieTarget : null,
      dailyProteinTargetG: typeof m.dailyProteinTargetG === 'number' ? m.dailyProteinTargetG : null,
      dailyCarbsTargetG: typeof m.dailyCarbsTargetG === 'number' ? m.dailyCarbsTargetG : null,
      dailyFatTargetG: typeof m.dailyFatTargetG === 'number' ? m.dailyFatTargetG : null,
      dailyFiberTargetG: typeof m.dailyFiberTargetG === 'number' ? m.dailyFiberTargetG : null,
      allergies: Array.isArray(m.allergies) ? m.allergies.map(String) : [],
      dislikes: Array.isArray(m.dislikes) ? m.dislikes.map(String) : [],
    }))

  return {
    auth: {
      ok: true,
      user: (d.user as AuthMeResponse['user']) ?? null,
      household,
      members,
      activeMemberId: typeof d.activeMemberId === 'string' ? d.activeMemberId : members[0]?.id ?? null,
      householdRole:
        d.householdRole === 'owner' || d.householdRole === 'adult' || d.householdRole === 'child'
          ? d.householdRole
          : null,
      isHouseholdAdmin: Boolean(d.isHouseholdAdmin),
    },
    unauthorized: !d.user,
  }
}

export async function fetchAiCapabilities(): Promise<AiCapabilitiesDTO> {
  const res = await fetchJson<{ ok?: boolean; capabilities?: AiCapabilitiesDTO }>('/api/ai/capabilities')
  if (res.ok && res.data?.capabilities) {
    return res.data.capabilities
  }
  return createDefaultAiCapabilities()
}

export async function fetchHouseholdProviders(): Promise<{
  providers: ProviderRecordDTO[]
  capabilities?: AiCapabilitiesDTO
  error?: string
}> {
  const res = await fetchJson<{ providers?: ProviderRecordDTO[]; capabilities?: AiCapabilitiesDTO }>(
    '/api/household/providers',
  )
  if (!res.ok || !res.data) {
    return { providers: [], error: res.error }
  }
  return {
    providers: Array.isArray(res.data.providers) ? res.data.providers : [],
    capabilities: res.data.capabilities,
  }
}

export async function fetchDayLogs(date: string, memberId?: string | null, member?: MobileMember | null): Promise<{ data: DayLogsResponse | null; error?: string }> {
  const qs = new URLSearchParams({ date })
  if (memberId) qs.set('memberId', memberId)
  const res = await fetchJson<Record<string, unknown>>(`/api/logs?${qs.toString()}`)
  if (!res.ok || !res.data) {
    return { data: null, error: res.error }
  }
  const d = res.data
  const rawLogs = Array.isArray(d.logs) ? d.logs : Array.isArray(d.items) ? d.items : []
  const logs = rawLogs
    .filter((l): l is Record<string, unknown> => Boolean(l && typeof l === 'object'))
    .map(normalizeLog)

  const totalsRaw = (d.totals ?? null) as Record<string, unknown> | null
  const totals: DailyMacroTotals = totalsRaw
    ? {
        calories: num(totalsRaw.calories),
        proteinG: num(totalsRaw.proteinG),
        carbsG: num(totalsRaw.carbsG),
        fatG: num(totalsRaw.fatG),
        fiberG: num(totalsRaw.fiberG),
        addedSugarG: num(totalsRaw.addedSugarG),
        sodiumMg: num(totalsRaw.sodiumMg),
      }
    : computeTotals(logs)

  const targetsRaw = (d.targets ?? d.target ?? null) as Record<string, unknown> | null
  const targets = {
    calories: num(targetsRaw?.calories ?? targetsRaw?.dailyCalories ?? member?.dailyCalorieTarget, 2000),
    proteinG: num(targetsRaw?.proteinG ?? targetsRaw?.dailyProteinTargetG ?? member?.dailyProteinTargetG, 140),
    carbsG: num(targetsRaw?.carbsG ?? targetsRaw?.dailyCarbsTargetG ?? member?.dailyCarbsTargetG, 200),
    fatG: num(targetsRaw?.fatG ?? targetsRaw?.dailyFatTargetG ?? member?.dailyFatTargetG, 65),
    fiberG: num(targetsRaw?.fiberG ?? targetsRaw?.dailyFiberTargetG ?? member?.dailyFiberTargetG, 30),
  }

  const pendingQueueCount =
    typeof d.pendingSolidifyCount === 'number'
      ? d.pendingSolidifyCount
      : typeof d.pendingQueueCount === 'number'
        ? d.pendingQueueCount
        : logs.filter((l) => l.enrichmentStatus === 'queued' || l.enrichmentStatus === 'researching').length

  return {
    data: {
      ok: true,
      date,
      memberId: memberId ?? null,
      logs,
      totals,
      targets,
      pendingQueueCount,
    },
  }
}

export interface CreateFoodLogPayload {
  memberId?: string
  logDate: string
  loggedAt?: string
  mealSlot?: MealSlot
  productId?: string | null
  title: string
  rawInputText?: string
  captureMethod: CaptureMethod
  enqueueSolidify?: boolean
  servings?: number
  grams?: number | null
  calories?: number
  proteinG?: number
  carbsG?: number
  fatG?: number
  fiberG?: number
  addedSugarG?: number
  sodiumMg?: number
}

export async function createFoodLog(payload: CreateFoodLogPayload): Promise<{ log: FoodLogItem | null; networkError?: boolean; error?: string }> {
  const res = await fetchJson<Record<string, unknown>>('/api/logs', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
  if (!res.ok || !res.data) {
    return { log: null, networkError: res.status === 0, error: res.error }
  }
  const raw = (res.data.log ?? res.data.item ?? res.data) as Record<string, unknown>
  return { log: normalizeLog(raw) }
}

export async function updateFoodLog(
  id: string,
  patch: Partial<Omit<FoodLogItem, 'id' | '_offlineLocalId'>>,
): Promise<{ log: FoodLogItem | null; error?: string }> {
  const res = await fetchJson<Record<string, unknown>>(`/api/logs/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  })
  if (!res.ok || !res.data) return { log: null, error: res.error }
  const raw = (res.data.log ?? res.data.item ?? res.data) as Record<string, unknown>
  return { log: normalizeLog(raw) }
}

export async function deleteFoodLog(id: string): Promise<{ ok: boolean; error?: string }> {
  const res = await fetchJson<Record<string, unknown>>(`/api/logs/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  })
  return { ok: res.ok, error: res.error }
}

export async function triggerSolidifyLog(
  id: string,
  action: 'solidify' | 'confirm' = 'solidify',
): Promise<{ log: FoodLogItem | null; ok: boolean; error?: string }> {
  const res = await fetchJson<Record<string, unknown>>(`/api/logs/${encodeURIComponent(id)}/solidify`, {
    method: 'POST',
    body: JSON.stringify({ action }),
  })
  if (!res.ok) return { log: null, ok: false, error: res.error }
  const raw = (res.data?.log ?? res.data?.item ?? null) as Record<string, unknown> | null
  return { log: raw ? normalizeLog(raw) : null, ok: true }
}

export async function analyzePlatePhoto(payload: {
  imageBase64: string
  mimeType: string
  dinnerwareId?: string | null
  scaleReference?: ScaleReferenceKind
  notes?: string
  memberId?: string
}): Promise<VisionAnalysisResponse> {
  const res = await fetchJson<Record<string, unknown>>('/api/logs/photo', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
  if (!res.ok || !res.data) {
    return { ok: false, items: [], error: res.error ?? 'Photo analysis failed' }
  }
  const d = res.data
  const rawItems = Array.isArray(d.items)
    ? d.items
    : Array.isArray((d.analysis as Record<string, unknown> | undefined)?.items)
      ? ((d.analysis as Record<string, unknown>).items as unknown[])
      : []

  const items: VisionDetectedItem[] = rawItems
    .filter((i): i is Record<string, unknown> => Boolean(i && typeof i === 'object'))
    .map((item, idx) => {
      const grams = Math.max(1, num(item.estimatedGrams ?? item.grams, 100))
      const calories = num(item.calories)
      const proteinG = num(item.proteinG ?? item.protein_g)
      const carbsG = num(item.carbsG ?? item.carbs_g)
      const fatG = num(item.fatG ?? item.fat_g)
      const fiberG = num(item.fiberG ?? item.fiber_g)
      return {
        id: String(item.id ?? `vision-${idx}`),
        name: String(item.name ?? item.title ?? `Item ${idx + 1}`),
        estimatedGrams: Math.round(grams),
        calories: Math.round(calories),
        proteinG: Math.round(proteinG * 10) / 10,
        carbsG: Math.round(carbsG * 10) / 10,
        fatG: Math.round(fatG * 10) / 10,
        fiberG: Math.round(fiberG * 10) / 10,
        addedSugarG: num(item.addedSugarG),
        sodiumMg: num(item.sodiumMg),
        confidence: (item.confidence === 'high' || item.confidence === 'medium' || item.confidence === 'low'
          ? item.confidence
          : 'medium') as VisionDetectedItem['confidence'],
        productId: typeof item.productId === 'string' ? item.productId : null,
        servingSizeText: typeof item.servingSizeText === 'string' ? item.servingSizeText : undefined,
        notes: typeof item.notes === 'string' ? item.notes : undefined,
        selected: true,
        calPerG: calories / grams,
        proteinPerG: proteinG / grams,
        carbsPerG: carbsG / grams,
        fatPerG: fatG / grams,
        fiberPerG: fiberG / grams,
      }
    })

  return {
    ok: Boolean(d.ok ?? true),
    summary: typeof d.summary === 'string' ? d.summary : undefined,
    calibrationUsed: typeof d.calibrationUsed === 'string' ? d.calibrationUsed : undefined,
    items,
    provider: typeof d.provider === 'string' ? d.provider : undefined,
    model: typeof d.model === 'string' ? d.model : undefined,
    error: typeof d.error === 'string' ? d.error : undefined,
  }
}

export async function searchCatalogProducts(
  query: string,
  filters?: { minProtein?: number; maxCal?: number; flag?: string },
): Promise<{ products: ProductCardData[]; source?: string; error?: string }> {
  const qs = new URLSearchParams()
  if (query.trim()) qs.set('q', query.trim())
  if (filters?.minProtein) qs.set('minProtein', String(filters.minProtein))
  if (filters?.maxCal) qs.set('maxCal', String(filters.maxCal))
  if (filters?.flag) qs.set('flag', filters.flag)

  const res = await fetchJson<Record<string, unknown>>(`/api/products/search?${qs.toString()}`)
  if (!res.ok || !res.data) return { products: [], error: res.error }
  const rawList = Array.isArray(res.data.products)
    ? res.data.products
    : Array.isArray(res.data.hits)
      ? res.data.hits
      : Array.isArray(res.data.items)
        ? res.data.items
        : []
  return {
    products: rawList.filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object')).map(normalizeProduct),
    source: typeof res.data.engine === 'string' ? res.data.engine : typeof res.data.source === 'string' ? res.data.source : undefined,
  }
}

export async function lookupBarcodeUpc(upc: string): Promise<{ product: ProductCardData | null; source?: string; error?: string }> {
  const clean = upc.replace(/[^0-9A-Za-z]/g, '')
  if (!clean) return { product: null, error: 'Enter a valid UPC or EAN barcode' }
  const res = await fetchJson<Record<string, unknown>>(`/api/products/barcode/${encodeURIComponent(clean)}`)
  if (!res.ok || !res.data) {
    return { product: null, error: res.error ?? 'Barcode not found' }
  }
  const raw = (res.data.product ?? res.data.item ?? null) as Record<string, unknown> | null
  if (!raw || !raw.name) {
    return { product: null, error: typeof res.data.error === 'string' ? res.data.error : 'No matching product found for this UPC.' }
  }
  return {
    product: normalizeProduct(raw),
    source: typeof res.data.source === 'string' ? res.data.source : undefined,
  }
}

export async function researchNewProduct(query: string, householdId?: string): Promise<{ products: ProductCardData[]; response?: string; error?: string }> {
  const res = await fetchJson<Record<string, unknown>>('/api/products/research', {
    method: 'POST',
    body: JSON.stringify({ query, householdId }),
  })
  if (!res.ok || !res.data) return { products: [], error: res.error }
  const cards = Array.isArray(res.data.productCards)
    ? res.data.productCards
    : res.data.product
      ? [res.data.product]
      : []
  return {
    products: cards.filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object')).map(normalizeProduct),
    response: typeof res.data.response === 'string' ? res.data.response : undefined,
  }
}

export async function fetchStores(): Promise<{ stores: MobileStore[]; error?: string }> {
  const res = await fetchJson<Record<string, unknown>>('/api/stores')
  if (!res.ok || !res.data) return { stores: [], error: res.error }
  const raw = Array.isArray(res.data.stores) ? res.data.stores : Array.isArray(res.data.items) ? res.data.items : []
  return {
    stores: raw
      .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
      .map((s) => ({
        id: String(s.id ?? ''),
        name: String(s.name ?? 'Store'),
        chainSlug: String(s.chainSlug ?? s.chain_slug ?? 'other'),
        storeRole: (typeof s.storeRole === 'string' ? s.storeRole : 'primary') as MobileStore['storeRole'],
        approved: Boolean(s.approved),
        distanceMiles: typeof s.distanceMiles === 'number' ? s.distanceMiles : null,
        address: typeof s.address === 'string' ? s.address : null,
        websiteUrl: typeof s.websiteUrl === 'string' ? s.websiteUrl : null,
        supportsPickup: Boolean(s.supportsPickup),
        supportsDelivery: Boolean(s.supportsDelivery),
      })),
  }
}

function normalizeShoppingItem(raw: Record<string, unknown>, fallbackListId: string): MobileShoppingItem {
  const assignedStoreObj =
    raw.assignedStore && typeof raw.assignedStore === 'object'
      ? (raw.assignedStore as Record<string, unknown>)
      : null
  return {
    id: String(raw.id ?? ''),
    listId: String(raw.listId ?? raw.list_id ?? fallbackListId),
    productId: typeof raw.productId === 'string' ? raw.productId : null,
    assignedStoreId: typeof raw.assignedStoreId === 'string' ? raw.assignedStoreId : typeof raw.assigned_store_id === 'string' ? raw.assigned_store_id : null,
    assignedStoreName:
      typeof raw.assignedStoreName === 'string'
        ? raw.assignedStoreName
        : typeof raw.storeName === 'string'
          ? raw.storeName
          : typeof assignedStoreObj?.name === 'string'
            ? assignedStoreObj.name
            : null,
    assignedChainSlug:
      typeof raw.assignedChainSlug === 'string'
        ? raw.assignedChainSlug
        : typeof raw.chainSlug === 'string'
          ? raw.chainSlug
          : typeof assignedStoreObj?.chainSlug === 'string'
            ? assignedStoreObj.chainSlug
            : null,
    name: String(raw.name ?? 'Item'),
    quantity: Math.max(0.25, num(raw.quantity, 1)),
    unit: typeof raw.unit === 'string' ? raw.unit : 'each',
    aisle: typeof raw.aisle === 'string' && raw.aisle.trim() ? raw.aisle.trim() : null,
    estimatedPriceCents: typeof raw.estimatedPriceCents === 'number' ? raw.estimatedPriceCents : typeof raw.estimated_price_cents === 'number' ? raw.estimated_price_cents : null,
    storeItemUrl: typeof raw.storeItemUrl === 'string' ? raw.storeItemUrl : typeof raw.store_item_url === 'string' ? raw.store_item_url : null,
    storeSku: typeof raw.storeSku === 'string' ? raw.storeSku : typeof raw.store_sku === 'string' ? raw.store_sku : null,
    checked: Boolean(raw.checked),
    notes: typeof raw.notes === 'string' ? raw.notes : null,
  }
}

export async function fetchShoppingLists(): Promise<{ lists: MobileShoppingList[]; error?: string }> {
  const res = await fetchJson<Record<string, unknown>>('/api/shopping-lists')
  if (!res.ok || !res.data) return { lists: [], error: res.error }
  const raw = Array.isArray(res.data.lists)
    ? res.data.lists
    : Array.isArray(res.data.shoppingLists)
      ? res.data.shoppingLists
      : []
  return {
    lists: raw
      .filter((l): l is Record<string, unknown> => Boolean(l && typeof l === 'object'))
      .map((l) => {
        const id = String(l.id ?? '')
        const rawItems = Array.isArray(l.items) ? l.items : []
        return {
          id,
          title: String(l.title ?? 'Weekly Groceries'),
          status: (l.status === 'draft' || l.status === 'completed' ? l.status : 'active') as MobileShoppingList['status'],
          weekStartDate: typeof l.weekStartDate === 'string' ? l.weekStartDate : null,
          createdAt: typeof l.createdAt === 'string' ? l.createdAt : undefined,
          items: rawItems
            .filter((i): i is Record<string, unknown> => Boolean(i && typeof i === 'object'))
            .map((i) => normalizeShoppingItem(i, id)),
        }
      }),
  }
}

export async function createShoppingList(title: string): Promise<{ list: MobileShoppingList | null; error?: string }> {
  const res = await fetchJson<Record<string, unknown>>('/api/shopping-lists', {
    method: 'POST',
    body: JSON.stringify({ title }),
  })
  if (!res.ok || !res.data) return { list: null, error: res.error }
  const raw = (res.data.list ?? res.data) as Record<string, unknown>
  const id = String(raw.id ?? '')
  return {
    list: {
      id,
      title: String(raw.title ?? title),
      status: 'active',
      items: [],
    },
  }
}

export async function addShoppingListItem(
  listId: string,
  payload: {
    name: string
    quantity?: number
    unit?: string
    aisle?: string
    assignedStoreId?: string | null
    estimatedPriceCents?: number | null
    productId?: string | null
  },
): Promise<{ item: MobileShoppingItem | null; error?: string }> {
  const res = await fetchJson<Record<string, unknown>>(`/api/shopping-lists/${encodeURIComponent(listId)}/items`, {
    method: 'POST',
    body: JSON.stringify(payload),
  })
  if (!res.ok || !res.data) return { item: null, error: res.error }
  const raw = (res.data.item ?? res.data) as Record<string, unknown>
  return { item: normalizeShoppingItem(raw, listId) }
}

export async function updateShoppingListItem(
  listId: string,
  itemId: string,
  patch: Partial<Pick<MobileShoppingItem, 'checked' | 'quantity' | 'aisle' | 'assignedStoreId' | 'notes'>>,
): Promise<{ item: MobileShoppingItem | null; error?: string }> {
  const res = await fetchJson<Record<string, unknown>>(
    `/api/shopping-lists/${encodeURIComponent(listId)}/items/${encodeURIComponent(itemId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(patch),
    },
  )
  if (!res.ok || !res.data) return { item: null, error: res.error }
  const raw = (res.data.item ?? res.data) as Record<string, unknown>
  return { item: normalizeShoppingItem(raw, listId) }
}

export async function deleteShoppingListItem(listId: string, itemId: string): Promise<{ ok: boolean; error?: string }> {
  const res = await fetchJson<Record<string, unknown>>(
    `/api/shopping-lists/${encodeURIComponent(listId)}/items/${encodeURIComponent(itemId)}`,
    { method: 'DELETE' },
  )
  return { ok: res.ok, error: res.error }
}

export async function optimizeShoppingList(listId: string): Promise<{ ok: boolean; error?: string }> {
  const res = await fetchJson<Record<string, unknown>>(`/api/shopping-lists/${encodeURIComponent(listId)}/optimize`, {
    method: 'POST',
  })
  return { ok: res.ok, error: res.error }
}

export async function createVoiceSession(params: {
  agentId?: string
  mode: VoiceModeKind
  providerId?: string
  voice?: string
  timeZone?: string
}): Promise<VoiceSessionConfig> {
  let browserTimeZone = params.timeZone
  if (!browserTimeZone) {
    try {
      browserTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || undefined
    } catch {
      browserTimeZone = undefined
    }
  }
  const res = await fetchJson<Record<string, unknown>>('/api/ai/voice/session', {
    method: 'POST',
    body: JSON.stringify({
      ...params,
      ...(browserTimeZone ? { timeZone: browserTimeZone } : {}),
    }),
  })
  if (!res.ok || !res.data) {
    return {
      ok: false,
      configured: false,
      mode: params.mode,
      fallbackModular: false,
      error: res.error ?? 'Voice mode is unavailable for your household.',
    }
  }
  const d = res.data
  const websocketUrl =
    typeof d.websocketUrl === 'string'
      ? d.websocketUrl
      : typeof d.realtimeUrl === 'string'
        ? d.realtimeUrl
        : typeof d.wsUrl === 'string'
          ? d.wsUrl
          : undefined
  const clientSecret =
    typeof d.clientSecret === 'string' && d.clientSecret.trim()
      ? d.clientSecret.trim()
      : typeof d.ephemeralToken === 'string' && d.ephemeralToken.trim()
        ? d.ephemeralToken.trim()
        : null
  const fallbackReason = typeof d.fallbackReason === 'string' ? d.fallbackReason : undefined
  return {
    ok: Boolean(d.ok ?? true),
    configured: Boolean(d.configured ?? d.ok),
    agentId: typeof d.agentId === 'string' ? d.agentId : undefined,
    mode: (d.mode === 'realtime' || d.mode === 'modular' ? d.mode : params.mode) as VoiceModeKind,
    providerId: typeof d.providerId === 'string' ? d.providerId : typeof d.provider === 'string' ? d.provider : undefined,
    providerLabel: typeof d.providerLabel === 'string' ? d.providerLabel : undefined,
    model: typeof d.model === 'string' ? d.model : undefined,
    voice: typeof d.voice === 'string' ? d.voice : undefined,
    websocketUrl,
    realtimeUrl: websocketUrl,
    wsUrl: websocketUrl,
    clientSecret,
    ephemeralToken: clientSecret,
    fallbackModular: Boolean(d.fallbackModular ?? d.fallbackBrowser),
    fallbackReason,
    sttAvailable: typeof d.sttAvailable === 'boolean' ? d.sttAvailable : undefined,
    ttsAvailable: typeof d.ttsAvailable === 'boolean' ? d.ttsAvailable : undefined,
    message:
      typeof d.message === 'string'
        ? d.message
        : fallbackReason ?? (typeof d.warning === 'string' ? d.warning : undefined),
    error: typeof d.error === 'string' ? d.error : undefined,
  }
}

export async function sendVoiceChatTurn(params: {
  message: string
  conversationId?: string | null
  agentId?: string
  memberId?: string | null
  householdId?: string | null
  visibility?: ConversationVisibility
  providerId?: string
  modelId?: string
}): Promise<{
  ok: boolean
  conversationId?: string | null
  response: string
  provider?: string
  model?: string
  productCards: ProductCardData[]
  loggedItems: VoiceLoggedItemCard[]
  error?: string
}> {
  let browserTimeZone: string | undefined
  try {
    browserTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || undefined
  } catch {
    browserTimeZone = undefined
  }
  const res = await fetchJson<Record<string, unknown>>('/api/ai/chat', {
    method: 'POST',
    body: JSON.stringify({
      agentId: params.agentId ?? 'kitchen-chat',
      conversationId: params.conversationId ?? undefined,
      memberId: params.memberId ?? undefined,
      householdId: params.householdId ?? undefined,
      ...(params.visibility ? { visibility: params.visibility } : {}),
      ...(browserTimeZone ? { timeZone: browserTimeZone } : {}),
      message: params.message,
      sessionOverrides:
        params.providerId || params.modelId
          ? { model: { provider: params.providerId ?? '', model: params.modelId ?? '' } }
          : undefined,
    }),
  })
  if (!res.ok || !res.data) {
    return {
      ok: false,
      response: '',
      productCards: [],
      loggedItems: [],
      error: res.error ?? 'Could not reach family assistant',
    }
  }
  const d = res.data
  const rawCards = Array.isArray(d.productCards) ? d.productCards : []
  const rawLogged = Array.isArray(d.loggedItems) ? d.loggedItems : []
  return {
    ok: Boolean(d.ok ?? true),
    conversationId: typeof d.conversationId === 'string' ? d.conversationId : params.conversationId ?? null,
    response: String(d.response ?? d.message ?? d.text ?? ''),
    provider: typeof d.provider === 'string' ? d.provider : undefined,
    model: typeof d.model === 'string' ? d.model : undefined,
    productCards: rawCards
      .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
      .map(normalizeProduct),
    loggedItems: rawLogged
      .filter((l): l is Record<string, unknown> => Boolean(l && typeof l === 'object'))
      .map((l) => ({
        id: typeof l.id === 'string' ? l.id : undefined,
        title: String(l.title ?? l.name ?? 'Logged meal'),
        mealSlot: typeof l.mealSlot === 'string' ? l.mealSlot : undefined,
        calories: num(l.calories),
        proteinG: num(l.proteinG),
        carbsG: num(l.carbsG),
        fatG: num(l.fatG),
        enrichmentStatus: typeof l.enrichmentStatus === 'string' ? l.enrichmentStatus : 'verified',
      })),
    error: typeof d.error === 'string' ? d.error : undefined,
  }
}

export async function transcribeAudioBlob(blob: Blob): Promise<{ ok: boolean; text?: string; fallbackBrowser?: boolean; error?: string }> {
  try {
    const { api } = await import('$lib/client/api')
    const data = await api.transcribeAudio(blob, 'voice-turn.webm')
    return {
      ok: Boolean(data.ok ?? Boolean(data.text)),
      text: typeof data.text === 'string' ? data.text.trim() : '',
      fallbackBrowser: data.fallbackBrowser === true,
      error: typeof data.error === 'string' ? data.error : undefined,
    }
  } catch (err) {
    return {
      ok: false,
      fallbackBrowser: false,
      error: err instanceof Error ? err.message : 'Transcription request failed',
    }
  }
}

export async function synthesizeSpeechAudio(params: {
  text: string
  providerId?: string
  voice?: string
  model?: string
}): Promise<Blob | null> {
  try {
    const res = await fetch('/api/ai/speak', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(params),
    })
    if (!res.ok) return null
    const contentType = res.headers.get('content-type') ?? ''
    if (!contentType.includes('audio')) return null
    return await res.blob()
  } catch {
    return null
  }
}

function normalizeMobileConversation(raw: Record<string, unknown>): MobileConversationSummary {
  return {
    id: String(raw.id ?? ''),
    agentId: String(raw.agentId ?? 'kitchen-chat'),
    title: String(raw.title ?? 'Conversation'),
    userId: typeof raw.userId === 'string' ? raw.userId : null,
    visibility: raw.visibility === 'household' ? 'household' : 'private',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
  }
}

export async function fetchMobileConversations(): Promise<MobileConversationSummary[]> {
  const res = await fetchJson<{ conversations?: Record<string, unknown>[] }>('/api/ai/conversations')
  if (!res.ok || !res.data || !Array.isArray(res.data.conversations)) return []
  return res.data.conversations
    .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
    .map(normalizeMobileConversation)
}

export async function fetchMobileConversation(id: string): Promise<{
  conversation: MobileConversationSummary | null
  messages: MobileChatMessage[]
  status: number
  error?: string
}> {
  const res = await fetchJson<{
    conversation?: Record<string, unknown>
    messages?: Record<string, unknown>[]
  }>(`/api/ai/conversations/${encodeURIComponent(id)}`)
  if (!res.ok || !res.data) {
    return { conversation: null, messages: [], status: res.status, error: res.error }
  }
  const conv =
    res.data.conversation && typeof res.data.conversation === 'object'
      ? normalizeMobileConversation(res.data.conversation)
      : null
  const rawMsgs = Array.isArray(res.data.messages) ? res.data.messages : []
  const messages: MobileChatMessage[] = rawMsgs
    .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object'))
    .map((m) => ({
      id: typeof m.id === 'string' ? m.id : undefined,
      role: m.role === 'user' ? 'user' : 'assistant',
      text: String(m.content ?? m.text ?? ''),
      senderUserId: typeof m.senderUserId === 'string' ? m.senderUserId : null,
      senderMemberId: typeof m.senderMemberId === 'string' ? m.senderMemberId : null,
      senderDisplayName: typeof m.senderDisplayName === 'string' ? m.senderDisplayName : null,
      createdAt: typeof m.createdAt === 'string' ? m.createdAt : undefined,
    }))
  return { conversation: conv, messages, status: res.status }
}

export async function updateMobileConversationVisibility(
  id: string,
  visibility: ConversationVisibility,
): Promise<{ conversation: MobileConversationSummary | null; error?: string }> {
  const res = await fetchJson<{ conversation?: Record<string, unknown> }>(
    `/api/ai/conversations/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: JSON.stringify({ visibility }),
    },
  )
  if (!res.ok || !res.data) return { conversation: null, error: res.error }
  const conv =
    res.data.conversation && typeof res.data.conversation === 'object'
      ? normalizeMobileConversation(res.data.conversation)
      : null
  return { conversation: conv }
}
