import { eq } from 'drizzle-orm'
import {
  runDecisionQuery,
  type AgentSessionOverrides,
  type AgentTraceEntry,
} from '@meal-plan/ai'
import type { SecretScope } from '@meal-plan/ai/secrets'
import { BrowserServiceClient } from '@meal-plan/crawler'
import { households, type FoodLogItemMatchConfidence } from '@meal-plan/db'
import {
  KNOWN_REFERENCE_CM,
  estimateGramsFromBox,
  inchesToCm,
  normalizeCanonicalIngredientKey,
  scaleMacros,
  sumMacros,
  type DinnerwareProfile,
  type NormalizedBox,
  type ScaleReferenceKind,
} from '@meal-plan/domain'
import { isUuid, type AgentDbRuntime } from './db'
import { parseProviderScope, type ProviderManager } from './providers'
import type { AgentRunner } from './runner'
import { dispatchTool, type ToolExecutionContext } from './tools'

export interface AnalyzeMealRequest {
  imageBase64: string
  mimeType: string
  householdId?: string
  scope?: SecretScope
  dinnerwareId?: string
  dinnerwareProfile?: DinnerwareProfile
  scaleReference?: ScaleReferenceKind
  notes?: string
  imageAspectRatio?: number
  sessionOverrides?: AgentSessionOverrides
}

export interface CalibratedMealItem {
  name: string
  productId: string | null
  estimatedGrams: number
  servingDescription: string
  quantity?: number
  unit?: string
  calories: number
  proteinG: number
  carbsG: number
  fatG: number
  fiberG: number
  sugarG?: number
  addedSugarG: number
  saturatedFatG?: number
  sodiumMg: number
  cholesterolMg?: number
  confidence: 'high' | 'medium' | 'low'
  isStandaloneSideOrDrink?: boolean
  geometry?: {
    footprintAreaCm2: number
    estimatedVolumeCm3: number
    foodBox?: NormalizedBox
  }
  groundedSource: string
  notes?: string
}

/** Component DTO matching `food_log_items` shape for 1-click grouped meal logging from Plate Photo. */
export interface VisionMealComponent {
  name: string
  canonicalKey: string
  rawText: string
  quantity: number
  unit: string
  servings: number
  grams: number
  calories: number
  proteinG: number
  carbsG: number
  fatG: number
  fiberG: number
  sugarG: number
  addedSugarG: number
  saturatedFatG: number
  sodiumMg: number
  cholesterolMg: number
  productId: string | null
  enrichmentStatus: 'verified' | 'needs_confirm' | 'estimated'
  matchConfidence: FoodLogItemMatchConfidence
  isAmbiguous: boolean
  ambiguityReason: string | null
  clarifyingQuestion: string | null
  isStandaloneSideOrDrink: boolean
  notes: string | null
}

export interface AnalyzeMealResponse {
  ok: boolean
  /** Suggested composed meal title when logging plate items as a single meal. */
  mealTitle: string
  /** Recommended grouping toggle default for PlatePhotoModal / PlatePhotoSheet. */
  recommendedGrouping: 'meal' | 'separate'
  /** Structured `food_log_items`-compatible components ready for `POST /api/logs` `items[]`. */
  components: VisionMealComponent[]
  calibration: {
    scaleReference: ScaleReferenceKind
    dinnerwareProfile: DinnerwareProfile | null
    referenceWidthCm: number | null
    referenceBox: NormalizedBox | null
    usedSystemOneBox: boolean
  }
  items: CalibratedMealItem[]
  totals: {
    calories: number
    proteinG: number
    carbsG: number
    fatG: number
    fiberG: number
    sugarG: number
    addedSugarG: number
    saturatedFatG: number
    sodiumMg: number
    cholesterolMg: number
  }
  response: string
  reasoning: string
  provider: string
  model: string
  trace: AgentTraceEntry[]
  error?: string
}

interface RawVisionItem {
  name?: string
  estimatedGrams?: number
  estimatedHeightCm?: number
  densityGPerCm3?: number
  shapeFillFactor?: number
  servingDescription?: string
  quantity?: number
  unit?: string
  isStandaloneSideOrDrink?: boolean
  foodBox?: NormalizedBox
  calories?: number
  proteinG?: number
  carbsG?: number
  fatG?: number
  fiberG?: number
  sugarG?: number
  addedSugarG?: number
  saturatedFatG?: number
  sodiumMg?: number
  cholesterolMg?: number
  confidence?: 'high' | 'medium' | 'low'
  notes?: string
}

interface RawVisionPayload {
  mealTitle?: string
  recommendedGrouping?: 'meal' | 'separate'
  referenceBox?: NormalizedBox
  items?: RawVisionItem[]
}

const DEFAULT_DINNERWARE: DinnerwareProfile[] = [
  { id: 'default-dinner', name: 'Standard Dinner Plate (10.5 in)', kind: 'dinner_plate', diameterCm: 26.7 },
  { id: 'default-bowl', name: 'Everyday Bowl (6 in)', kind: 'bowl', diameterCm: 15.2, depthCm: 6.5, capacityMl: 550 },
]

const STANDALONE_DRINK_RE =
  /\b(?:pepsi|coke|cola|soda|pop|water|coffee|latte|tea|juice|milk|shake|smoothie|beer|wine|seltzer|gatorade|energy\s+drink|can\s+of|bottle\s+of|glass\s+of)\b/i

function isValidBox(val: unknown): val is NormalizedBox {
  if (!val || typeof val !== 'object') return false
  const b = val as Record<string, unknown>
  return (
    typeof b.xMin === 'number' &&
    typeof b.yMin === 'number' &&
    typeof b.xMax === 'number' &&
    typeof b.yMax === 'number' &&
    b.xMax > b.xMin &&
    b.yMax > b.yMin
  )
}

function parseSystemOneBox(raw: unknown): NormalizedBox | null {
  if (isValidBox(raw)) return raw
  if (Array.isArray(raw) && raw.length === 4 && raw.every((n) => typeof n === 'number')) {
    const [a, b, c, d] = raw as [number, number, number, number]
    const norm = (v: number) => (v > 1 ? Math.min(1, v / 1000) : Math.max(0, v))
    const xMin = norm(a)
    const yMin = norm(b)
    const xMax = norm(c)
    const yMax = norm(d)
    if (xMax > xMin && yMax > yMin) return { xMin, yMin, xMax, yMax }
  }
  return null
}

function extractJsonBlock(text: string): RawVisionPayload | null {
  const fenced = text.match(/```json\s*([\s\S]*?)```/i)
  const candidates = [fenced?.[1], text].filter((s): s is string => Boolean(s))
  for (const raw of candidates) {
    try {
      const parsed = JSON.parse(raw.trim()) as RawVisionPayload | RawVisionItem[]
      if (Array.isArray(parsed)) return { items: parsed }
      if (parsed && typeof parsed === 'object') return parsed
    } catch {
      const braceStart = raw.indexOf('{')
      const braceEnd = raw.lastIndexOf('}')
      if (braceStart !== -1 && braceEnd > braceStart) {
        try {
          return JSON.parse(raw.slice(braceStart, braceEnd + 1)) as RawVisionPayload
        } catch {
          // ignore
        }
      }
    }
  }
  return null
}

function inferMealTitle(parsedTitle: string | undefined, items: readonly CalibratedMealItem[], notes?: string): string {
  if (parsedTitle?.trim()) return parsedTitle.trim().slice(0, 120)
  const plateFood = items.filter((i) => !i.isStandaloneSideOrDrink)
  if (plateFood.length === 0) {
    return items[0]?.name ?? (notes?.trim().slice(0, 80) || 'Meal Photo')
  }
  if (plateFood.length === 1) return plateFood[0]!.name
  const topNames = plateFood.slice(0, 2).map((i) => i.name)
  return plateFood.length === 2 ? `${topNames[0]} & ${topNames[1]}` : `${topNames[0]} & ${topNames[1]} Plate`
}

function inferRecommendedGrouping(
  parsedGrouping: 'meal' | 'separate' | undefined,
  items: readonly CalibratedMealItem[],
): 'meal' | 'separate' {
  if (parsedGrouping === 'meal' || parsedGrouping === 'separate') return parsedGrouping
  if (items.length <= 1) return 'separate'
  const nonDrinkCount = items.filter((i) => !i.isStandaloneSideOrDrink).length
  return nonDrinkCount >= 2 ? 'meal' : 'separate'
}

export function createVisionAnalyzer(params: {
  dbRuntime: AgentDbRuntime
  providers: ProviderManager
  runner: AgentRunner
  browserClient?: BrowserServiceClient
}) {
  const { dbRuntime, providers, runner } = params
  const browserClient = params.browserClient ?? new BrowserServiceClient()

  async function loadDinnerwareProfiles(householdId?: string): Promise<DinnerwareProfile[]> {
    if (!isUuid(householdId)) return DEFAULT_DINNERWARE
    return await dbRuntime.runSafe(
      async (db) => {
        const [hh] = await db.select().from(households).where(eq(households.id, householdId)).limit(1)
        if (!hh?.dinnerwareProfiles?.length) return DEFAULT_DINNERWARE
        return hh.dinnerwareProfiles
      },
      () => DEFAULT_DINNERWARE,
    )
  }

  async function analyzeMeal(req: AnalyzeMealRequest): Promise<AnalyzeMealResponse> {
    if (
      (req.scope === undefined || req.scope === null) &&
      req.householdId !== undefined &&
      req.householdId !== null &&
      req.householdId !== '' &&
      !isUuid(req.householdId)
    ) {
      return {
        ok: false,
        mealTitle: 'Meal Photo',
        recommendedGrouping: 'separate',
        components: [],
        calibration: {
          scaleReference: req.scaleReference ?? 'none',
          dinnerwareProfile: req.dinnerwareProfile ?? null,
          referenceWidthCm: null,
          referenceBox: null,
          usedSystemOneBox: false,
        },
        items: [],
        totals: {
          calories: 0,
          proteinG: 0,
          carbsG: 0,
          fatG: 0,
          fiberG: 0,
          sugarG: 0,
          addedSugarG: 0,
          saturatedFatG: 0,
          sodiumMg: 0,
          cholesterolMg: 0,
        },
        response: '',
        reasoning: '',
        provider: '',
        model: '',
        trace: [],
        error: 'Invalid householdId: expected a UUID when scope is omitted.',
      }
    }

    const scope: SecretScope =
      req.scope !== undefined && req.scope !== null
        ? parseProviderScope(req.scope)
        : isUuid(req.householdId)
          ? parseProviderScope(`household:${req.householdId}`)
          : 'site'

    const profiles = await loadDinnerwareProfiles(req.householdId)
    const chosenDinnerware =
      req.dinnerwareProfile ??
      (req.dinnerwareId
        ? profiles.find((p) => p.id === req.dinnerwareId) ?? null
        : req.scaleReference === 'dinnerware' || !req.scaleReference
          ? profiles[0] ?? null
          : null)

    const scaleReference: ScaleReferenceKind =
      req.scaleReference ?? (chosenDinnerware ? 'dinnerware' : 'none')

    let referenceWidthCm: number | null = null
    if (scaleReference === 'dinnerware' && chosenDinnerware) {
      referenceWidthCm = chosenDinnerware.diameterCm
    } else if (scaleReference === 'credit_card' || scaleReference === 'us_quarter' || scaleReference === 'standard_fork') {
      referenceWidthCm = KNOWN_REFERENCE_CM[scaleReference]
    } else if (scaleReference === 'ruler_cm') {
      referenceWidthCm = 15.0
    } else if (scaleReference === 'ruler_in') {
      referenceWidthCm = inchesToCm(6)
    }

    const cleanBase64 = req.imageBase64.replace(/^data:[^;]+;base64,/, '')
    const extraTrace: AgentTraceEntry[] = []

    // Optional System-1 `box` detection when a Decision Lane provider is configured
    let referenceBox: NormalizedBox | null = null
    let usedSystemOneBox = false
    let systemOneSummary = ''

    const agentCfg = await providers.getAgentConfig('vision-calibrator')
    const decisionCfg = await providers.resolveDecisionProvider(
      agentCfg?.decisionProviderId,
      agentCfg?.decisionModelId,
      scope,
    )

    if (decisionCfg.ok) {
      const startedAt = Date.now()
      const refPrompt =
        scaleReference === 'dinnerware' && chosenDinnerware
          ? `Bounding box of the ${chosenDinnerware.name} (${chosenDinnerware.kind})`
          : `Bounding box of the ${scaleReference} scale reference object`
      const boxRes = await runDecisionQuery({
        api: decisionCfg.api,
        baseUrl: decisionCfg.baseUrl,
        apiKey: decisionCfg.apiKey,
        customHeaders: decisionCfg.customHeaders,
        model: decisionCfg.model,
        state: {
          text: `Locate the scale reference (${scaleReference}) and primary food regions in this meal photo.`,
          imageBase64: cleanBase64,
        },
        questions: [
          { id: 'reference_box', kind: 'box', prompt: refPrompt },
          { id: 'primary_food_box', kind: 'box', prompt: 'Bounding box of the main food portion on the plate' },
        ],
      })
      extraTrace.push({
        kind: 'decision',
        id: crypto.randomUUID(),
        at: startedAt,
        agent: 'vision-calibrator',
        provider: decisionCfg.providerId,
        model: boxRes.model,
        questions: 2,
        summary: boxRes.ok ? 'Localized calibration reference and primary food boxes' : `System-1 box skipped: ${boxRes.error ?? 'error'}`,
        finishedAt: Date.now(),
      })
      if (boxRes.ok) {
        referenceBox = parseSystemOneBox(boxRes.answers.reference_box)
        usedSystemOneBox = Boolean(referenceBox)
        systemOneSummary = `System-1 bounding box detections: ${JSON.stringify(boxRes.answers)}`
      }
    }

    const promptLines = [
      'Analyze this meal/label photo and break down every visible atomic food item with calibrated portion weight in grams and verified macros.',
      `Calibration reference: ${scaleReference}${chosenDinnerware ? ` (${chosenDinnerware.name}, diameter ${chosenDinnerware.diameterCm} cm${chosenDinnerware.depthCm ? `, depth ${chosenDinnerware.depthCm} cm` : ''})` : ''}${referenceWidthCm ? ` -> referenceWidthCm = ${referenceWidthCm} cm` : ''}.`,
      systemOneSummary,
      req.notes ? `User notes: ${req.notes}` : '',
      'Suggest a concise `mealTitle` (e.g. "Grilled Chicken & Rice Plate") and `recommendedGrouping` ("meal" if multiple plated foods form one composed dish, or "separate" if single item or standalone grab-and-go items). Mark any drink/beverage or packaged side outside the main dish with `"isStandaloneSideOrDrink": true`.',
      'Include a fenced ```json block with { "mealTitle": string, "recommendedGrouping": "meal"|"separate", "referenceBox": { "xMin", "yMin", "xMax", "yMax" }, "items": [ { "name", "quantity", "unit", "estimatedGrams", "estimatedHeightCm", "densityGPerCm3", "shapeFillFactor", "foodBox": { "xMin", "yMin", "xMax", "yMax" }, "servingDescription", "isStandaloneSideOrDrink", "calories", "proteinG", "carbsG", "fatG", "fiberG", "sugarG", "addedSugarG", "saturatedFatG", "sodiumMg", "cholesterolMg", "confidence", "notes" } ] }.',
    ].filter(Boolean)

    const turn = await runner.runTurn({
      agentId: 'vision-calibrator',
      householdId: req.householdId,
      scope,
      message: promptLines.join('\n'),
      attachments: [{ type: 'image', mimeType: req.mimeType, data: cleanBase64 }],
      sessionOverrides: req.sessionOverrides,
      maxSteps: 6,
    })

    const combinedTrace = [...extraTrace, ...turn.trace]

    const toolCtx: ToolExecutionContext = {
      dbRuntime,
      providers,
      browserClient,
      householdId: req.householdId,
      scope,
      sessionId: `vision-${turn.conversationId}`,
      collectedProductCards: [],
      collectedLoggedItems: [],
      trace: combinedTrace,
    }

    const parsed = turn.ok ? extractJsonBlock(turn.response) : null
    if (!referenceBox && parsed?.referenceBox && isValidBox(parsed.referenceBox)) {
      referenceBox = parsed.referenceBox
    }

    const items: CalibratedMealItem[] = []
    const components: VisionMealComponent[] = []

    for (const rawItem of parsed?.items ?? []) {
      const name = rawItem.name?.trim()
      if (!name) continue

      let estimatedGrams =
        typeof rawItem.estimatedGrams === 'number' && rawItem.estimatedGrams > 0
          ? Math.round(rawItem.estimatedGrams)
          : 100
      let confidence: 'high' | 'medium' | 'low' = rawItem.confidence ?? 'medium'
      let geometry: CalibratedMealItem['geometry']

      // Apply exact physical calibration geometry when foodBox + referenceBox + referenceWidthCm are present
      if (isValidBox(rawItem.foodBox) && referenceBox && referenceWidthCm) {
        const est = estimateGramsFromBox({
          foodBox: rawItem.foodBox,
          referenceBox,
          referenceWidthCm,
          imageAspectRatio: req.imageAspectRatio ?? 4 / 3,
          estimatedHeightCm: rawItem.estimatedHeightCm && rawItem.estimatedHeightCm > 0 ? rawItem.estimatedHeightCm : 2.2,
          shapeFillFactor: rawItem.shapeFillFactor ?? 0.72,
          densityGPerCm3: rawItem.densityGPerCm3 && rawItem.densityGPerCm3 > 0 ? rawItem.densityGPerCm3 : 0.9,
        })
        estimatedGrams = est.estimatedGrams
        confidence = rawItem.confidence ?? est.confidence
        geometry = {
          footprintAreaCm2: est.footprintAreaCm2,
          estimatedVolumeCm3: est.estimatedVolumeCm3,
          foodBox: rawItem.foodBox,
        }
      }

      // Ground macros against local active catalog when available
      let productId: string | null = null
      let groundedSource = 'vision-estimate'
      let calories = rawItem.calories ?? 0
      let proteinG = rawItem.proteinG ?? 0
      let carbsG = rawItem.carbsG ?? 0
      let fatG = rawItem.fatG ?? 0
      let fiberG = rawItem.fiberG ?? 0
      let sugarG = rawItem.sugarG ?? 0
      let addedSugarG = rawItem.addedSugarG ?? 0
      let saturatedFatG = rawItem.saturatedFatG ?? 0
      let sodiumMg = rawItem.sodiumMg ?? 0
      let cholesterolMg = rawItem.cholesterolMg ?? 0
      let servings = 1

      const catRes = await dispatchTool(
        'search_catalog',
        { query: name, includeExternal: false, limit: 3 },
        toolCtx,
      )
      const catData = catRes.raw as {
        source?: string
        products?: Array<{
          id?: string
          status?: string
          servingWeightGrams?: number
          calories: number
          proteinG: number
          carbsG: number
          fatG: number
          fiberG?: number
          sugarG?: number
          addedSugarG?: number
          saturatedFatG?: number
          sodiumMg?: number
          cholesterolMg?: number
        }>
      }
      const match = (catData.products ?? []).find((p) => (p.status ?? 'active') === 'active')
      if (match) {
        productId = match.id ?? null
        groundedSource = catData.source ?? 'catalog'
        const baseGrams = match.servingWeightGrams && match.servingWeightGrams > 0 ? match.servingWeightGrams : 100
        servings = Math.round((estimatedGrams / baseGrams) * 100) / 100
        const scaled = scaleMacros(
          {
            calories: match.calories,
            proteinG: match.proteinG,
            carbsG: match.carbsG,
            fatG: match.fatG,
            fiberG: match.fiberG ?? 0,
            sugarG: match.sugarG ?? 0,
            addedSugarG: match.addedSugarG ?? 0,
            saturatedFatG: match.saturatedFatG ?? 0,
            sodiumMg: match.sodiumMg ?? 0,
            cholesterolMg: match.cholesterolMg ?? 0,
          },
          estimatedGrams / baseGrams,
        )
        calories = scaled.calories
        proteinG = scaled.proteinG
        carbsG = scaled.carbsG
        fatG = scaled.fatG
        fiberG = scaled.fiberG
        sugarG = scaled.sugarG
        addedSugarG = scaled.addedSugarG
        saturatedFatG = scaled.saturatedFatG
        sodiumMg = scaled.sodiumMg
        cholesterolMg = scaled.cholesterolMg
      }

      const isStandalone = Boolean(rawItem.isStandaloneSideOrDrink) || STANDALONE_DRINK_RE.test(name)
      const quantity =
        typeof rawItem.quantity === 'number' && Number.isFinite(rawItem.quantity) && rawItem.quantity > 0
          ? Math.round(rawItem.quantity * 100) / 100
          : estimatedGrams
      const unit = rawItem.unit?.trim() || (typeof rawItem.quantity === 'number' ? 'serving' : 'g')

      const roundedItem: CalibratedMealItem = {
        name,
        productId,
        estimatedGrams,
        servingDescription: rawItem.servingDescription ?? `${estimatedGrams}g`,
        quantity,
        unit,
        calories: Math.round(calories),
        proteinG: Math.round(proteinG * 10) / 10,
        carbsG: Math.round(carbsG * 10) / 10,
        fatG: Math.round(fatG * 10) / 10,
        fiberG: Math.round(fiberG * 10) / 10,
        sugarG: Math.round(sugarG * 10) / 10,
        addedSugarG: Math.round(addedSugarG * 10) / 10,
        saturatedFatG: Math.round(saturatedFatG * 10) / 10,
        sodiumMg: Math.round(sodiumMg),
        cholesterolMg: Math.round(cholesterolMg),
        confidence,
        isStandaloneSideOrDrink: isStandalone,
        geometry,
        groundedSource,
        notes: rawItem.notes,
      }
      items.push(roundedItem)

      const isLowConfidence = confidence === 'low' || !productId
      components.push({
        name,
        canonicalKey: normalizeCanonicalIngredientKey(name),
        rawText: rawItem.servingDescription ? `${rawItem.servingDescription} ${name}` : `${estimatedGrams}g ${name}`,
        quantity,
        unit,
        servings: servings > 0 ? servings : 1,
        grams: estimatedGrams,
        calories: roundedItem.calories,
        proteinG: roundedItem.proteinG,
        carbsG: roundedItem.carbsG,
        fatG: roundedItem.fatG,
        fiberG: roundedItem.fiberG,
        sugarG: roundedItem.sugarG ?? 0,
        addedSugarG: roundedItem.addedSugarG,
        saturatedFatG: roundedItem.saturatedFatG ?? 0,
        sodiumMg: roundedItem.sodiumMg,
        cholesterolMg: roundedItem.cholesterolMg ?? 0,
        productId,
        enrichmentStatus: productId && confidence === 'high' ? 'verified' : 'estimated',
        matchConfidence: productId ? (confidence === 'high' ? 'high' : 'medium') : 'low',
        isAmbiguous: isLowConfidence,
        ambiguityReason: isLowConfidence
          ? productId
            ? 'Portion weight estimated from photo — verify grams if needed'
            : 'Estimated from photo — pick a catalog product or verify macros'
          : null,
        clarifyingQuestion: isLowConfidence ? `Confirm brand or exact portion for ${name}` : null,
        isStandaloneSideOrDrink: isStandalone,
        notes: rawItem.notes ?? (groundedSource !== 'vision-estimate' ? `Grounded via ${groundedSource}` : null),
      })
    }

    const macroTotals = sumMacros(
      items.map((i) => ({
        calories: i.calories,
        proteinG: i.proteinG,
        carbsG: i.carbsG,
        fatG: i.fatG,
        fiberG: i.fiberG,
        sugarG: i.sugarG ?? 0,
        addedSugarG: i.addedSugarG,
        saturatedFatG: i.saturatedFatG ?? 0,
        sodiumMg: i.sodiumMg,
        cholesterolMg: i.cholesterolMg ?? 0,
      })),
    )

    const mealTitle = inferMealTitle(parsed?.mealTitle, items, req.notes)
    const recommendedGrouping = inferRecommendedGrouping(parsed?.recommendedGrouping, items)

    return {
      ok: turn.ok,
      mealTitle,
      recommendedGrouping,
      components,
      calibration: {
        scaleReference,
        dinnerwareProfile: chosenDinnerware,
        referenceWidthCm,
        referenceBox,
        usedSystemOneBox,
      },
      items,
      totals: {
        calories: macroTotals.calories,
        proteinG: macroTotals.proteinG,
        carbsG: macroTotals.carbsG,
        fatG: macroTotals.fatG,
        fiberG: macroTotals.fiberG,
        sugarG: macroTotals.sugarG,
        addedSugarG: macroTotals.addedSugarG,
        saturatedFatG: macroTotals.saturatedFatG,
        sodiumMg: macroTotals.sodiumMg,
        cholesterolMg: macroTotals.cholesterolMg,
      },
      response: turn.response,
      reasoning: turn.reasoning,
      provider: turn.provider,
      model: turn.model,
      trace: combinedTrace,
      ...(turn.error ? { error: turn.error } : {}),
    }
  }

  return { analyzeMeal }
}
