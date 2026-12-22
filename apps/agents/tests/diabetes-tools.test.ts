import { describe, expect, test } from 'bun:test'
import { BrowserServiceClient } from '@meal-plan/crawler'
import { createAgentsApp } from '../src/app'
import { PARALLEL_READ_ONLY_TOOLS } from '../src/runner'
import { dispatchTool, TOOL_REGISTRY, type ToolExecutionContext } from '../src/tools'
import { HOUSEHOLD_SCOPED_TOOL_NAMES } from '../src/tools/dispatch'
import { CLINICAL_SAFETY_NOTE, getGlucoseMemoryStore } from '../src/tools/glucose'
import { getAppWideMemoryStore } from '../src/tools-app-wide'

const HH_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const MOM_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1'
const BILL_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2'
const MOM_USER_ID = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1'

function makeTestApp() {
  return createAgentsApp({
    disableDb: true,
    disableMeili: true,
    startSolidifierPoller: false,
  })
}

function makeCtx(
  app: ReturnType<typeof makeTestApp>,
  overrides?: Partial<ToolExecutionContext>,
): ToolExecutionContext {
  return {
    dbRuntime: app.dbRuntime,
    providers: app.providers,
    browserClient: new BrowserServiceClient({ baseUrl: 'http://127.0.0.1:0' }),
    householdId: HH_ID,
    memberId: MOM_ID,
    userId: MOM_USER_ID,
    timeZone: 'America/New_York',
    sessionId: 'sess-t1d-test',
    trace: [],
    collectedProductCards: [],
    collectedLoggedItems: [],
    collectedFamilyMessages: [],
    ...overrides,
  }
}

function seedMixedHousehold(app: ReturnType<typeof makeTestApp>) {
  const mem = getAppWideMemoryStore(app.dbRuntime.memory)
  mem.households.set(HH_ID, {
    id: HH_ID,
    name: 'Mom & Bill Kitchen',
    zipCode: '46530',
    maxTravelMiles: 15,
    weeklyGroceryBudgetCents: 18000,
    kitchenEquipment: ['oven', 'stovetop', 'air_fryer'],
  })
  mem.householdMembers.set(MOM_ID, {
    id: MOM_ID,
    householdId: HH_ID,
    userId: MOM_USER_ID,
    displayName: 'Mom',
    role: 'owner',
    isManagedProfile: false,
    birthYear: 1968,
    sex: 'female',
    heightCm: 165,
    weightKg: 66,
    activityLevel: 'moderate',
    goalKind: 'maintain',
    dailyCalorieTarget: 1850,
    dailyProteinTargetG: 115,
    dailyCarbsTargetG: 190,
    dailyFatTargetG: 62,
    dailyFiberTargetG: 28,
    allergies: [],
    dislikes: ['anchovies'],
    medicalNotes: [],
    dietaryPreferences: ['mediterranean'],
    diabetesProfileJson: null,
  })
  mem.householdMembers.set(BILL_ID, {
    id: BILL_ID,
    householdId: HH_ID,
    userId: null,
    displayName: 'Bill',
    role: 'adult',
    isManagedProfile: false,
    birthYear: 1966,
    sex: 'male',
    heightCm: 178,
    weightKg: 82,
    activityLevel: 'light',
    goalKind: 'maintain',
    dailyCalorieTarget: 2100,
    dailyProteinTargetG: 140,
    dailyCarbsTargetG: 150,
    dailyFatTargetG: 75,
    dailyFiberTargetG: 38,
    allergies: ['tree nuts'],
    dislikes: [],
    medicalNotes: ['Type 1 diabetes (MDI)'],
    dietaryPreferences: ['low-glycemic'],
    diabetesProfileJson: {
      diabetesType: 'type1',
      glucoseUnit: 'mg/dL',
      targetLowMgDl: 70,
      targetHighMgDl: 180,
      urgentLowMgDl: 54,
      veryHighMgDl: 250,
      preMealTargetHighMgDl: 130,
      postMealTargetHighMgDl: 180,
      perMealCarbTargetG: 45,
      snackCarbTargetG: 15,
      maxAddedSugarG: 25,
      carbChoiceGrams: 15,
      showNetCarbs: true,
      rapidInsulinName: 'Humalog',
      basalInsulinName: 'Lantus',
      deliveryMethod: 'mdi',
      careTeamRefNotes: 'Check ketones if >=250 mg/dL',
      emergencyNotes: 'Glucagon in top kitchen drawer',
    },
  })
}

describe('Type 1 Diabetes Tools, Mixed-Household Context & Differentiated Meal Plans', () => {
  test('1. glucose tools are registered, household-scoped, and read-only tools are parallel-safe', () => {
    for (const name of [
      'get_diabetes_profile',
      'get_glucose_summary',
      'log_glucose_reading',
      'log_insulin_dose',
    ]) {
      expect(TOOL_REGISTRY[name]).toBeDefined()
      expect(TOOL_REGISTRY[name]!.requiresHouseholdId).toBe(true)
      expect(HOUSEHOLD_SCOPED_TOOL_NAMES.has(name)).toBe(true)
    }

    expect(PARALLEL_READ_ONLY_TOOLS.has('get_diabetes_profile')).toBe(true)
    expect(PARALLEL_READ_ONLY_TOOLS.has('get_glucose_summary')).toBe(true)
    expect(PARALLEL_READ_ONLY_TOOLS.has('log_glucose_reading')).toBe(false)
    expect(PARALLEL_READ_ONLY_TOOLS.has('log_insulin_dose')).toBe(false)
  })

  test('2. glucose tools reject calls without householdId', async () => {
    const app = makeTestApp()
    const ctx = makeCtx(app, { householdId: undefined })
    const res = await dispatchTool('get_diabetes_profile', {}, ctx)
    expect(res.ok).toBe(false)
    expect(res.output).toContain('householdId')
    await app.close()
  })

  test('3. get_diabetes_profile looks up by memberName, memberId, or all diabetic members', async () => {
    const app = makeTestApp()
    seedMixedHousehold(app)
    const ctx = makeCtx(app) // logged in as Mom

    // Omitted / all returns diabetic household members (Bill)
    const allRes = await dispatchTool('get_diabetes_profile', {}, ctx)
    expect(allRes.ok).toBe(true)
    const allRaw = allRes.raw as {
      diabeticMemberCount: number
      diabeticMembers: Array<{ displayName: string; dailyCarbsTargetG: number; diabetesProfile: { diabetesType: string; perMealCarbTargetG: number } }>
      clinicalSafetyNote: string
    }
    expect(allRaw.diabeticMemberCount).toBe(1)
    expect(allRaw.diabeticMembers[0]!.displayName).toBe('Bill')
    expect(allRaw.diabeticMembers[0]!.dailyCarbsTargetG).toBe(150)
    expect(allRaw.diabeticMembers[0]!.diabetesProfile.diabetesType).toBe('type1')
    expect(allRaw.diabeticMembers[0]!.diabetesProfile.perMealCarbTargetG).toBe(45)
    expect(allRaw.clinicalSafetyNote).toBe(CLINICAL_SAFETY_NOTE)

    // Case-insensitive memberName lookup
    const billRes = await dispatchTool('get_diabetes_profile', { memberName: 'bill' }, ctx)
    expect(billRes.ok).toBe(true)
    const billRaw = billRes.raw as { memberId: string; displayName: string; medicalNotes: string[]; dailyFiberTargetG: number }
    expect(billRaw.memberId).toBe(BILL_ID)
    expect(billRaw.displayName).toBe('Bill')
    expect(billRaw.medicalNotes).toEqual(['Type 1 diabetes (MDI)'])
    expect(billRaw.dailyFiberTargetG).toBe(38)

    await app.close()
  })

  test('4. log_glucose_reading resolves memberName case-insensitively (Mom logging for Bill), converts mmol/L, and surfaces safety alerts', async () => {
    const app = makeTestApp()
    seedMixedHousehold(app)
    const ctx = makeCtx(app) // logged in as Mom

    // Mom logs Bill's pre-dinner reading
    const normalRes = await dispatchTool(
      'log_glucose_reading',
      {
        memberName: 'bill',
        value: 118,
        unit: 'mg/dL',
        context: 'pre_meal',
        source: 'meter',
        readingDate: '2026-12-21',
        readingTime: '6:00 PM',
        notes: 'Before salmon dinner',
      },
      ctx,
    )
    expect(normalRes.ok).toBe(true)
    const normal = normalRes.raw as {
      memberId: string
      memberName: string
      reading: { valueMgDl: number; readingTime: string }
      classification: { level: string; safetyAlert: string | null }
      clinicalSafetyNote: string
    }
    expect(normal.memberId).toBe(BILL_ID)
    expect(normal.memberName).toBe('Bill')
    expect(normal.reading.valueMgDl).toBe(118)
    expect(normal.reading.readingTime).toBe('18:00')
    expect(normal.classification.level).toBe('in_range')
    expect(normal.classification.safetyAlert).toBeNull()
    expect(normal.clinicalSafetyNote).toBe(CLINICAL_SAFETY_NOTE)

    // Low reading (<70) triggers 15-15 hypoglycemia alert
    const lowRes = await dispatchTool(
      'log_glucose_reading',
      { memberName: 'Bill', value: 62, context: 'hypo_check', rescueCarbsG: 15 },
      ctx,
    )
    expect(lowRes.ok).toBe(true)
    const low = lowRes.raw as { classification: { level: string; safetyAlert: string | null } }
    expect(low.classification.level).toBe('low')
    expect(low.classification.safetyAlert).toContain('15-15')

    // Very high reading (>=250) triggers ketone reminder
    const highRes = await dispatchTool(
      'log_glucose_reading',
      { memberName: 'Bill', value: 250, context: 'post_meal_2h' },
      ctx,
    )
    expect(highRes.ok).toBe(true)
    const high = highRes.raw as { safetyAlert: string | null }
    expect(high.safetyAlert).toContain('ketones')

    // mmol/L conversion (10.0 mmol/L -> ~180 mg/dL)
    const mmolRes = await dispatchTool(
      'log_glucose_reading',
      { memberName: 'Bill', value: 10.0, unit: 'mmol/L', context: 'post_meal_1h' },
      ctx,
    )
    expect(mmolRes.ok).toBe(true)
    const mmol = mmolRes.raw as { reading: { valueMgDl: number } }
    expect(mmol.reading.valueMgDl).toBe(180)

    // Unknown member name returns error instead of silently logging to wrong member
    const badRes = await dispatchTool('log_glucose_reading', { memberName: 'UnknownPerson', value: 110 }, ctx)
    expect(badRes.ok).toBe(false)

    await app.close()
  })

  test('5. log_insulin_dose and get_glucose_summary return ADA stats, A1C, meal correlations, and clinicalSafetyNote', async () => {
    const app = makeTestApp()
    seedMixedHousehold(app)
    const ctx = makeCtx(app) // Mom is active, Bill is diabetic

    const today = new Date().toISOString().slice(0, 10)
    const baseTime = Date.now() - 3 * 3600_000
    const mealLoggedAt = new Date(baseTime)
    const preTime = new Date(baseTime - 10 * 60_000)
    const postTime = new Date(baseTime + 120 * 60_000)

    // Seed a meal for Bill
    app.dbRuntime.memory.foodLogs.set('meal-bill-1', {
      id: 'meal-bill-1',
      householdId: HH_ID,
      memberId: BILL_ID,
      logDate: today,
      mealSlot: 'dinner',
      productId: null,
      recipeId: null,
      title: 'Garlic Salmon with Cauliflower Rice',
      rawInputText: 'salmon and cauliflower rice',
      photoUrl: null,
      captureMethod: 'manual',
      enrichmentStatus: 'verified',
      enrichmentNotes: null,
      calibrationJson: null,
      servings: 1,
      grams: 350,
      calories: 520,
      proteinG: 42,
      carbsG: 28,
      fatG: 24,
      fiberG: 7,
      addedSugarG: 1,
      sodiumMg: 480,
      loggedAt: mealLoggedAt,
      updatedAt: mealLoggedAt,
    })

    // Seed readings & A1C in memory store
    const gStore = getGlucoseMemoryStore(app.dbRuntime.memory)
    gStore.readings.push(
      {
        id: 'r-pre',
        householdId: HH_ID,
        memberId: BILL_ID,
        recordedAt: preTime,
        readingDate: today,
        readingTime: '17:50',
        valueMgDl: 112,
        context: 'pre_meal',
        source: 'meter',
        foodLogId: 'meal-bill-1',
        mealPlanEntryId: null,
        carbsConsumedG: null,
        rescueCarbsG: null,
        ketonesMmol: null,
        symptoms: [],
        notes: null,
      },
      {
        id: 'r-post',
        householdId: HH_ID,
        memberId: BILL_ID,
        recordedAt: postTime,
        readingDate: today,
        readingTime: '20:00',
        valueMgDl: 138,
        context: 'post_meal_2h',
        source: 'meter',
        foodLogId: 'meal-bill-1',
        mealPlanEntryId: null,
        carbsConsumedG: 28,
        rescueCarbsG: null,
        ketonesMmol: null,
        symptoms: [],
        notes: null,
      },
      {
        id: 'r-fasting',
        householdId: HH_ID,
        memberId: BILL_ID,
        recordedAt: new Date(baseTime - 10 * 3600_000),
        readingDate: today,
        readingTime: '07:30',
        valueMgDl: 105,
        context: 'fasting',
        source: 'meter',
        foodLogId: null,
        mealPlanEntryId: null,
        carbsConsumedG: null,
        rescueCarbsG: null,
        ketonesMmol: null,
        symptoms: [],
        notes: null,
      },
    )
    gStore.a1cLogs.push({
      id: 'a1c-1',
      householdId: HH_ID,
      memberId: BILL_ID,
      labDate: '2026-11-15',
      a1cPct: 6.7,
      labName: 'Quest Diagnostics',
      notes: 'Steady improvement',
      createdAt: new Date(),
    })

    // Log already-administered insulin dose for Bill
    const insRes = await dispatchTool(
      'log_insulin_dose',
      {
        memberName: 'Bill',
        units: 3,
        insulinKind: 'bolus',
        carbsCoveredG: 28,
        injectionSite: 'abdomen',
      },
      ctx,
    )
    expect(insRes.ok).toBe(true)
    const insRaw = insRes.raw as {
      memberId: string
      insulinLog: { units: number; insulinName: string; insulinKind: string }
      clinicalSafetyNote: string
    }
    expect(insRaw.memberId).toBe(BILL_ID)
    expect(insRaw.insulinLog.units).toBe(3)
    expect(insRaw.insulinLog.insulinName).toBe('Humalog')
    expect(insRaw.clinicalSafetyNote).toBe(CLINICAL_SAFETY_NOTE)

    // Omitting memberName while logged in as Mom falls back to first diabetic household member (Bill)
    const sumRes = await dispatchTool('get_glucose_summary', { days: 14 }, ctx)
    expect(sumRes.ok).toBe(true)
    const sum = sumRes.raw as {
      memberId: string
      memberName: string
      latestA1c: { a1cPct: number } | null
      stats: { count: number; meanMgDl: number; gmiPct: number | null; tir: { inRangePct: number } }
      recentInsulinLogs: Array<{ units: number }>
      mealImpacts: Array<{ title: string; preMgDl: number | null; postMgDl: number | null; deltaMgDl: number | null; outcome: string }>
      clinicalSafetyNote: string
    }
    expect(sum.memberId).toBe(BILL_ID)
    expect(sum.memberName).toBe('Bill')
    expect(sum.latestA1c?.a1cPct).toBe(6.7)
    expect(sum.stats.count).toBe(3)
    expect(sum.stats.tir.inRangePct).toBe(100)
    expect(sum.stats.gmiPct).not.toBeNull()
    expect(sum.recentInsulinLogs.length).toBe(1)
    expect(sum.mealImpacts.length).toBe(1)
    expect(sum.mealImpacts[0]!.deltaMgDl).toBe(26)
    expect(sum.mealImpacts[0]!.outcome).toBe('steady')
    expect(sum.clinicalSafetyNote).toBe(CLINICAL_SAFETY_NOTE)

    await app.close()
  })

  test('6. save_meal_plan normalizes memberTweaksJson displayName keys to memberId and get_meal_plan returns them', async () => {
    const app = makeTestApp()
    seedMixedHousehold(app)
    const ctx = makeCtx(app)

    const saveRes = await dispatchTool(
      'save_meal_plan',
      {
        entries: [
          {
            planDate: '2026-12-21',
            mealSlot: 'dinner',
            title: 'Sheet-Pan Lemon Chicken & Broccoli',
            servings: 2,
            memberPortionsJson: { [MOM_ID]: 1, [BILL_ID]: 1 },
            memberTweaksJson: {
              Bill: {
                portionMultiplier: 1,
                carbSwap: 'cauliflower rice + 1/2 cup farro instead of white rice',
                platingNote: '38g total carbs, 9g fiber (29g net carbs, 2.5 carb choices)',
                targetCarbsG: 38,
              },
              Mom: {
                portionMultiplier: 1,
                platingNote: 'Standard 1 cup jasmine rice side',
              },
            },
          },
        ],
      },
      ctx,
    )
    expect(saveRes.ok).toBe(true)

    const planRes = await dispatchTool('get_meal_plan', { weekStart: '2026-12-21' }, ctx)
    expect(planRes.ok).toBe(true)
    const plan = planRes.raw as {
      entries: Array<{
        title: string
        memberTweaksJson: Record<string, { carbSwap?: string; targetCarbsG?: number; platingNote?: string }>
      }>
    }
    expect(plan.entries.length).toBe(1)
    expect(plan.entries[0]!.memberTweaksJson[BILL_ID]?.targetCarbsG).toBe(38)
    expect(plan.entries[0]!.memberTweaksJson[BILL_ID]?.carbSwap).toContain('cauliflower rice')
    expect(plan.entries[0]!.memberTweaksJson[MOM_ID]?.platingNote).toContain('jasmine rice')

    await app.close()
  })

  test('7. get_household_overview, glucose tools & buildHouseholdTemplateValues enforce Pass 2 & Defense 2 across web vs non-web turns', async () => {
    const app = makeTestApp()
    seedMixedHousehold(app)
    const nonWebCtx = makeCtx(app, {
      enabledToolNames: new Set(['get_household_overview', 'get_diabetes_profile', 'get_glucose_summary']),
    }) // logged in as Mom in a non-web session

    const overviewRes = await dispatchTool('get_household_overview', {}, nonWebCtx)
    expect(overviewRes.ok).toBe(true)
    const ov = overviewRes.raw as {
      members: Array<{
        displayName: string
        dailyCarbsTargetG: number | null
        medicalNotes: string[]
        dietaryPreferences: string[]
        diabetesProfileJson: { diabetesType?: string; perMealCarbTargetG?: number | null } | null
        dietaryInstructions: { exclusions: string[]; limits: Array<{ nutrient: string; amount: number }> }
      }>
    }
    const billOv = ov.members.find((m) => m.displayName === 'Bill')
    expect(billOv).toBeDefined()
    expect(billOv!.dailyCarbsTargetG).toBe(150)
    expect(billOv!.medicalNotes).toEqual(['Type 1 diabetes (MDI)'])
    expect(billOv!.dietaryPreferences).toEqual(['low-glycemic'])
    expect(billOv!.diabetesProfileJson?.diabetesType).toBe('type1')
    expect(billOv!.diabetesProfileJson?.perMealCarbTargetG).toBe(45)
    expect(billOv!.dietaryInstructions.exclusions).toContain('tree nuts')

    // In a web-capable turn, Defense 2 redacts raw medical fields from get_household_overview & glucose tools
    const webCtx = makeCtx(app, {
      enabledToolNames: new Set(['search_web', 'extract_page', 'get_household_overview', 'get_diabetes_profile']),
    })
    const webOverviewRes = await dispatchTool('get_household_overview', {}, webCtx)
    expect(webOverviewRes.ok).toBe(true)
    const webOverviewJson = JSON.stringify(webOverviewRes.raw)
    expect((webOverviewRes.raw as { medicalDataRedactedForWebContext?: boolean }).medicalDataRedactedForWebContext).toBe(true)
    expect(webOverviewJson).not.toContain('Type 1')
    expect(webOverviewJson).not.toContain('diabetesProfileJson')
    expect(webOverviewJson).not.toContain('medicalNotes')
    expect(webOverviewJson).toContain('tree nuts')

    const webDiabetesRes = await dispatchTool('get_diabetes_profile', { memberName: 'Bill' }, webCtx)
    expect(webDiabetesRes.ok).toBe(true)
    expect((webDiabetesRes.raw as { redactedForWebContext?: boolean }).redactedForWebContext).toBe(true)
    expect(JSON.stringify(webDiabetesRes.raw)).not.toContain('Type 1')
    expect(JSON.stringify(webDiabetesRes.raw)).not.toContain('Humalog')

    // Pass 2: meal-planner (with hunt_recipes) receives condition-free dietary instructions for Mom & Bill — NEVER raw diagnoses
    const tplPlannerMom = await app.runner.buildHouseholdTemplateValues({
      householdId: HH_ID,
      memberId: MOM_ID,
      userId: MOM_USER_ID,
      timeZone: 'America/New_York',
      agentId: 'meal-planner',
      enabledToolNames: new Set(['hunt_recipes', 'save_meal_plan']),
    })
    expect(String(tplPlannerMom.dietaryContext)).toContain('target 190 g carbohydrates per day')
    expect(String(tplPlannerMom.dietaryContext)).toContain('Bill')
    expect(String(tplPlannerMom.dietaryContext)).toContain('at most 45 g carbohydrates per meal')
    expect(String(tplPlannerMom.dietaryContext)).toContain('no tree nuts')
    expect(String(tplPlannerMom.dietaryContext)).not.toContain('Type 1')
    expect(String(tplPlannerMom.dietaryContext)).not.toContain('Diabetes')
    expect(String(tplPlannerMom.familyMembers)).toContain('Bill')
    expect(String(tplPlannerMom.familyMembers)).toContain('at most 45 g carbohydrates per meal')
    expect(String(tplPlannerMom.familyMembers)).not.toContain('Type 1')

    // Pass 2: kitchen-chat (web-enabled) also gets condition-free dietary instructions, even when Bill is active
    const tplChatBill = await app.runner.buildHouseholdTemplateValues({
      householdId: HH_ID,
      memberId: BILL_ID,
      timeZone: 'America/New_York',
      agentId: 'kitchen-chat',
      enabledToolNames: new Set(['search_web', 'extract_page']),
    })
    expect(String(tplChatBill.dietaryContext)).toContain('at most 45 g carbohydrates per meal')
    expect(String(tplChatBill.dietaryContext)).toContain('at most 150 g carbohydrates per day')
    expect(String(tplChatBill.dietaryContext)).not.toContain('Type 1')
    expect(String(tplChatBill.dietaryContext)).not.toContain('Diabetes')
    expect(String(tplChatBill.dietaryContext)).not.toContain('mg/dL')

    // Non-web clinical context (no web tools, non-meal-planner/kitchen-chat) preserves active member's full clinical summary
    const tplClinicalBill = await app.runner.buildHouseholdTemplateValues({
      householdId: HH_ID,
      memberId: BILL_ID,
      timeZone: 'America/New_York',
      agentId: 'glucose-coach',
      enabledToolNames: new Set(['get_diabetes_profile', 'get_glucose_summary']),
    })
    expect(String(tplClinicalBill.dietaryContext)).toContain('150g carbs')
    expect(String(tplClinicalBill.dietaryContext)).toContain(
      'Diabetes: Type 1 (target 70-180 mg/dL, per-meal carbs <=45g, snack carbs <=15g, added sugar <=25g)',
    )

    await app.close()
  })
})
