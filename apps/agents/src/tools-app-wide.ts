import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq, gte, inArray, isNull, lte, ne, or, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import {
  MEILI_INDEXES,
  familyMessages,
  householdIngredientDefaults,
  householdMembers,
  householdRecipeBindings,
  households,
  localStores,
  mealPlanEntries,
  mealPlanItems,
  mealPlanNeedStates,
  pantryItems,
  productStoreListings,
  products,
  recipeIngredients,
  recipes,
  shoppingListItems,
  shoppingLists,
  type FamilyMessageCategory,
  type MealPlanNeedStatus,
} from '@meal-plan/db'
import {
  aggregateMealPlanNeeds,
  buildPantryStockIndex,
  classifyGroceryAisle,
  containsMedicalConditionTerm,
  isCookingMeasurementUnit,
  matchPantryItemForNeed,
  normalizeCanonicalIngredientKey,
  parseTypedIngredientLine,
  resolveEffectiveDietaryInstructions,
  resolveEffectiveNeedStatus,
  type AggregatedMealPlanNeed,
  type DiabetesProfile,
  type DietaryInstructions,
  type MealPlanNeedInput,
  type PantryStockEntryLike,
} from '@meal-plan/domain'
import {
  isUuid,
  type InMemoryAgentStore,
  type StoredFamilyMessageRecord,
} from './db'
import {
  formatIsoInTimeZone,
  formatLocalDateTimeInTimeZone,
  getCurrentMondayIsoDateInTimeZone,
} from './timezone'
import type { RegisteredTool, ToolExecutionContext } from './tools/types'
import { hasWebToolInTurn } from './tools/web-safety'

/* ============================================================================
 * Shared Memory State for Household / Member / Shopping Tables (Offline Parity)
 * ============================================================================ */

export interface StoredHouseholdRecord {
  id: string
  name: string
  zipCode: string | null
  maxTravelMiles: number
  weeklyGroceryBudgetCents: number | null
  kitchenEquipment: string[]
}

export interface StoredHouseholdMemberRecord {
  id: string
  householdId: string
  userId: string | null
  displayName: string
  role: 'owner' | 'adult' | 'child'
  isManagedProfile: boolean
  birthYear: number | null
  sex: 'male' | 'female' | 'unspecified' | null
  heightCm: number | null
  weightKg: number | null
  activityLevel: 'sedentary' | 'light' | 'moderate' | 'active' | 'very_active' | null
  goalKind: 'lose_slow' | 'lose_moderate' | 'maintain' | 'lean_gain' | 'child_growth' | null
  dailyCalorieTarget: number | null
  dailyProteinTargetG: number | null
  dailyCarbsTargetG: number | null
  dailyFatTargetG: number | null
  dailyFiberTargetG: number | null
  allergies: string[]
  dislikes: string[]
  medicalNotes: string[]
  dietaryPreferences: string[]
  diabetesProfileJson?: DiabetesProfile | null
  dietaryInstructionsJson?: DietaryInstructions | null
}

export interface StoredShoppingListRecord {
  id: string
  householdId: string
  title: string
  status: 'draft' | 'active' | 'completed'
  weekStartDate: string | null
  createdAt: Date
}

export interface StoredShoppingListItemRecord {
  id: string
  listId: string
  productId: string | null
  assignedStoreId: string | null
  sourceRecipeId: string | null
  sourceNeedKey?: string | null
  sourceWeekStartDate?: string | null
  canonicalKey?: string | null
  name: string
  quantity: number
  unit: string | null
  aisle: string | null
  estimatedPriceCents: number | null
  checked: boolean
  notes: string | null
}

export interface AppWideMemoryStore {
  households: Map<string, StoredHouseholdRecord>
  householdMembers: Map<string, StoredHouseholdMemberRecord>
  shoppingLists: Map<string, StoredShoppingListRecord>
  shoppingListItems: Map<string, StoredShoppingListItemRecord[]>
}

const appWideMemoryStores = new WeakMap<InMemoryAgentStore, AppWideMemoryStore>()

export function getAppWideMemoryStore(memory: InMemoryAgentStore): AppWideMemoryStore {
  let store = appWideMemoryStores.get(memory)
  if (!store) {
    store = {
      households: new Map(),
      householdMembers: new Map(),
      shoppingLists: new Map(),
      shoppingListItems: new Map(),
    }
    appWideMemoryStores.set(memory, store)
  }
  return store
}

/* ============================================================================
 * Shared Helpers (Pediatric Safety, Dates, Safe Internal Links)
 * ============================================================================ */

export function isPediatricMember(member: {
  role?: string | null
  isManagedProfile?: boolean | null
  goalKind?: string | null
  birthYear?: number | null
} | null | undefined): boolean {
  if (!member) return false
  if (member.role === 'child' || member.goalKind === 'child_growth') {
    return true
  }
  if (typeof member.birthYear === 'number' && member.birthYear > 1900) {
    const age = new Date().getFullYear() - member.birthYear
    if (age < 18) return true
  }
  return false
}

export function isSafeInternalHref(href: string): boolean {
  if (!href.startsWith('/')) return false
  if (href.startsWith('//')) return false
  if (href.includes('\\') || /[\r\n\0]/.test(href)) return false
  return true
}

function getCurrentMondayIsoDate(now = new Date(), timeZone?: string): string {
  return getCurrentMondayIsoDateInTimeZone(now, timeZone)
}

function addDaysIso(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split('-').map(Number)
  const dt = new Date(Date.UTC(y ?? 2026, (m ?? 1) - 1, d ?? 1))
  dt.setUTCDate(dt.getUTCDate() + deltaDays)
  return dt.toISOString().slice(0, 10)
}

function toUtcMondayIso(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number)
  const dt = new Date(Date.UTC(y ?? 2026, (m ?? 1) - 1, d ?? 1))
  const day = dt.getUTCDay()
  const diff = day === 0 ? -6 : 1 - day
  dt.setUTCDate(dt.getUTCDate() + diff)
  return dt.toISOString().slice(0, 10)
}

const MEAL_SLOT_ORDER: Record<string, number> = {
  breakfast: 0,
  lunch: 1,
  dinner: 2,
  snack: 3,
}

const BROADCAST_ALIASES = new Set(['family', 'whole family', 'everyone', 'all', 'household', 'everybody'])

function mapDbMemberToRecord(row: typeof householdMembers.$inferSelect): StoredHouseholdMemberRecord {
  return {
    id: row.id,
    householdId: row.householdId,
    userId: row.userId ?? null,
    displayName: row.displayName,
    role: row.role,
    isManagedProfile: Boolean(row.isManagedProfile),
    birthYear: row.birthYear ?? null,
    sex: row.sex ?? null,
    heightCm: row.heightCm ?? null,
    weightKg: row.weightKg ?? null,
    activityLevel: row.activityLevel ?? null,
    goalKind: row.goalKind ?? null,
    dailyCalorieTarget: row.dailyCalorieTarget ?? null,
    dailyProteinTargetG: row.dailyProteinTargetG ?? null,
    dailyCarbsTargetG: row.dailyCarbsTargetG ?? null,
    dailyFatTargetG: row.dailyFatTargetG ?? null,
    dailyFiberTargetG: row.dailyFiberTargetG ?? null,
    allergies: row.allergies ?? [],
    dislikes: row.dislikes ?? [],
    medicalNotes: row.medicalNotes ?? [],
    dietaryPreferences: row.dietaryPreferences ?? [],
    diabetesProfileJson: row.diabetesProfileJson ?? null,
    dietaryInstructionsJson: row.dietaryInstructionsJson ?? null,
  }
}

export function resolveAuthorizedDirectMessageMemberId(params: {
  members: ReadonlyArray<{ id: string; userId?: string | null; isManagedProfile?: boolean | null }>
  requestedMemberId?: string | null
  userId?: string | null
}): string | null {
  const { members, requestedMemberId, userId } = params
  if (!userId) return requestedMemberId ?? null

  const selfMember = members.find((m) => m.userId === userId) ?? null
  if (requestedMemberId) {
    const requested = members.find((m) => m.id === requestedMemberId)
    if (
      requested &&
      (requested.userId === userId || (Boolean(requested.isManagedProfile) && !requested.userId))
    ) {
      return requested.id
    }
  }
  return selfMember?.id ?? null
}

function isFamilyMessageSentByCaller(
  row: { fromMemberId?: string | null; fromUserId?: string | null },
  caller: { myMemberId: string | null; myUserId: string | null },
): boolean {
  if (caller.myUserId !== null && row.fromUserId === caller.myUserId) return true
  if (
    caller.myMemberId !== null &&
    row.fromMemberId === caller.myMemberId &&
    (row.fromUserId === null || row.fromUserId === undefined)
  ) {
    return true
  }
  return false
}

async function listHouseholdMembersForCtx(
  ctx: ToolExecutionContext,
  householdId: string,
): Promise<StoredHouseholdMemberRecord[]> {
  const memFallback = (): StoredHouseholdMemberRecord[] => {
    const store = getAppWideMemoryStore(ctx.dbRuntime.memory)
    return [...store.householdMembers.values()].filter((m) => m.householdId === householdId)
  }

  return await ctx.dbRuntime.runSafe(
    async (db) => {
      if (!isUuid(householdId)) return memFallback()
      const rows = await db
        .select()
        .from(householdMembers)
        .where(eq(householdMembers.householdId, householdId))
        .orderBy(asc(householdMembers.createdAt))
      return rows.map(mapDbMemberToRecord)
    },
    memFallback,
  )
}

/* ============================================================================
 * Exported Full-App & Family Messaging Tools (`buildAppWideTools`)
 * ============================================================================ */

export function buildAppWideTools(): Record<string, RegisteredTool> {
  const getHouseholdOverviewTool: RegisteredTool = {
    name: 'get_household_overview',
    description:
      'Inspect the household name, active member full profile (height/weight/goal, daily targets, allergies, dislikes, medical notes, preferences), all family members, approved local stores, and kitchen equipment.',
    parameters: {
      type: 'object',
      properties: {
        memberId: {
          type: 'string',
          description: 'Optional member ID to inspect (defaults to active signed-in member)',
        },
      },
    },
    async execute(rawArgs, ctx) {
      const args = z.object({ memberId: z.string().optional() }).parse(rawArgs ?? {})
      const effectiveHouseholdId = ctx.householdId ?? 'default-household'
      const targetMemberId = args.memberId ?? ctx.memberId ?? null

      const memFallback = () => {
        const memStore = getAppWideMemoryStore(ctx.dbRuntime.memory)
        const hh = memStore.households.get(effectiveHouseholdId) ?? null
        const members = [...memStore.householdMembers.values()].filter(
          (m) => m.householdId === effectiveHouseholdId,
        )
        const active =
          (targetMemberId ? members.find((m) => m.id === targetMemberId) : null) ??
          (ctx.userId ? members.find((m) => m.userId === ctx.userId) : null) ??
          members[0] ??
          null
        const approvedStores = ctx.dbRuntime.memory.localStores
          .filter((s) => s.approved && s.householdId === effectiveHouseholdId)
          .map((s) => ({
            id: s.id,
            name: s.name,
            chainSlug: s.chainSlug,
            storeRole: s.storeRole,
            distanceMiles: s.distanceMiles,
          }))
        return { hh, members, active, approvedStores }
      }

      const data = await ctx.dbRuntime.runSafe(
        async (db) => {
          if (!isUuid(effectiveHouseholdId)) return memFallback()
          const [hhRow] = await db
            .select()
            .from(households)
            .where(eq(households.id, effectiveHouseholdId))
            .limit(1)
          const memberRows = await db
            .select()
            .from(householdMembers)
            .where(eq(householdMembers.householdId, effectiveHouseholdId))
            .orderBy(asc(householdMembers.createdAt))
          const storeRows = await db
            .select()
            .from(localStores)
            .where(and(eq(localStores.householdId, effectiveHouseholdId), eq(localStores.approved, true)))
            .orderBy(asc(localStores.name))

          const members = memberRows.map(mapDbMemberToRecord)
          const active =
            (targetMemberId ? members.find((m) => m.id === targetMemberId) : null) ??
            (ctx.userId ? members.find((m) => m.userId === ctx.userId) : null) ??
            members[0] ??
            null

          return {
            hh: hhRow
              ? {
                  id: hhRow.id,
                  name: hhRow.name,
                  zipCode: hhRow.zipCode ?? null,
                  maxTravelMiles: hhRow.maxTravelMiles,
                  weeklyGroceryBudgetCents: hhRow.weeklyGroceryBudgetCents ?? null,
                  kitchenEquipment: hhRow.kitchenEquipment ?? ['oven', 'stovetop', 'microwave'],
                }
              : null,
            members,
            active,
            approvedStores: storeRows.map((s) => ({
              id: s.id,
              name: s.name,
              chainSlug: s.chainSlug,
              storeRole: s.storeRole,
              distanceMiles: s.distanceMiles ?? null,
            })),
          }
        },
        memFallback,
      )

      const active = data.active
      const activeIsChild = isPediatricMember(active)
      const webTurn = hasWebToolInTurn(ctx)

      if (webTurn) {
        return {
          ok: true,
          medicalDataRedactedForWebContext: true,
          household: data.hh ?? {
            id: effectiveHouseholdId,
            name: 'Your Family',
            zipCode: null,
            maxTravelMiles: 15,
            weeklyGroceryBudgetCents: null,
            kitchenEquipment: ['oven', 'stovetop', 'microwave'],
          },
          activeMember: active
            ? {
                id: active.id,
                displayName: active.displayName,
                role: active.role,
                isManagedProfile: active.isManagedProfile,
                hasAccount: Boolean(active.userId),
                birthYear: active.birthYear,
                sex: active.sex,
                heightCm: active.heightCm,
                weightKg: active.weightKg,
                activityLevel: active.activityLevel,
                goalKind: active.goalKind,
                isChildProfile: activeIsChild,
                dailyTargets: activeIsChild
                  ? null
                  : {
                      dailyCalorieTarget: active.dailyCalorieTarget,
                      dailyProteinTargetG: active.dailyProteinTargetG,
                      dailyCarbsTargetG: active.dailyCarbsTargetG,
                      dailyFatTargetG: active.dailyFatTargetG,
                      dailyFiberTargetG: active.dailyFiberTargetG,
                    },
                dislikes: active.dislikes,
                dietaryPreferences: active.dietaryPreferences.filter((p) => !containsMedicalConditionTerm(p)),
                dietaryInstructions: resolveEffectiveDietaryInstructions(active),
              }
            : null,
          members: data.members.map((m) => ({
            id: m.id,
            displayName: m.displayName,
            role: m.role,
            isManagedProfile: m.isManagedProfile,
            hasAccount: Boolean(m.userId),
            dailyCarbsTargetG: m.dailyCarbsTargetG ?? null,
            dailyFiberTargetG: m.dailyFiberTargetG ?? null,
            dislikes: m.dislikes,
            dietaryPreferences: m.dietaryPreferences.filter((p) => !containsMedicalConditionTerm(p)),
            dietaryInstructions: resolveEffectiveDietaryInstructions(m),
          })),
          approvedStores: data.approvedStores,
          kitchenEquipment: data.hh?.kitchenEquipment ?? ['oven', 'stovetop', 'microwave'],
          url: '/settings/profile',
        }
      }

      return {
        ok: true,
        household: data.hh ?? {
          id: effectiveHouseholdId,
          name: 'Your Family',
          zipCode: null,
          maxTravelMiles: 15,
          weeklyGroceryBudgetCents: null,
          kitchenEquipment: ['oven', 'stovetop', 'microwave'],
        },
        activeMember: active
          ? {
              id: active.id,
              displayName: active.displayName,
              role: active.role,
              isManagedProfile: active.isManagedProfile,
              hasAccount: Boolean(active.userId),
              birthYear: active.birthYear,
              sex: active.sex,
              heightCm: active.heightCm,
              weightKg: active.weightKg,
              activityLevel: active.activityLevel,
              goalKind: active.goalKind,
              isChildProfile: activeIsChild,
              dailyTargets: activeIsChild
                ? null
                : {
                    dailyCalorieTarget: active.dailyCalorieTarget,
                    dailyProteinTargetG: active.dailyProteinTargetG,
                    dailyCarbsTargetG: active.dailyCarbsTargetG,
                    dailyFatTargetG: active.dailyFatTargetG,
                    dailyFiberTargetG: active.dailyFiberTargetG,
                  },
              allergies: active.allergies,
              dislikes: active.dislikes,
              medicalNotes: active.medicalNotes,
              dietaryPreferences: active.dietaryPreferences,
              diabetesProfileJson: active.diabetesProfileJson ?? null,
              dietaryInstructions: resolveEffectiveDietaryInstructions(active),
            }
          : null,
        members: data.members.map((m) => ({
          id: m.id,
          displayName: m.displayName,
          role: m.role,
          isManagedProfile: m.isManagedProfile,
          hasAccount: Boolean(m.userId),
          dailyCarbsTargetG: m.dailyCarbsTargetG ?? null,
          dailyFiberTargetG: m.dailyFiberTargetG ?? null,
          allergies: m.allergies,
          dislikes: m.dislikes,
          medicalNotes: m.medicalNotes,
          dietaryPreferences: m.dietaryPreferences,
          diabetesProfileJson: m.diabetesProfileJson ?? null,
          dietaryInstructions: resolveEffectiveDietaryInstructions(m),
        })),
        approvedStores: data.approvedStores,
        kitchenEquipment: data.hh?.kitchenEquipment ?? ['oven', 'stovetop', 'microwave'],
        url: '/settings/profile',
      }
    },
  }

  const updateMemberTargetsTool: RegisteredTool = {
    name: 'update_member_targets',
    description:
      'Update daily calorie/protein/carbs/fat/fiber targets or goalKind (lose_slow, lose_moderate, maintain, lean_gain) for an adult household member. Strictly blocked on child or managed profiles.',
    parameters: {
      type: 'object',
      properties: {
        memberId: {
          type: 'string',
          description: 'Optional adult member ID (defaults to active signed-in member)',
        },
        dailyCalorieTarget: { type: 'number', description: 'Daily calorie target (1200-10000 kcal)' },
        dailyProteinTargetG: { type: 'number', description: 'Daily protein target in grams' },
        dailyCarbsTargetG: { type: 'number', description: 'Daily carbs target in grams' },
        dailyFatTargetG: { type: 'number', description: 'Daily fat target in grams' },
        dailyFiberTargetG: { type: 'number', description: 'Daily fiber target in grams' },
        goalKind: {
          type: 'string',
          enum: ['lose_slow', 'lose_moderate', 'maintain', 'lean_gain'],
          description: 'Adult nutrition goal',
        },
      },
    },
    async execute(rawArgs, ctx) {
      const args = z
        .object({
          memberId: z.string().min(1).optional(),
          dailyCalorieTarget: z.number().int().min(1200).max(10000).optional(),
          dailyProteinTargetG: z.number().int().min(20).max(600).optional(),
          dailyCarbsTargetG: z.number().int().min(20).max(1200).optional(),
          dailyFatTargetG: z.number().int().min(15).max(400).optional(),
          dailyFiberTargetG: z.number().int().min(5).max(150).optional(),
          goalKind: z.enum(['lose_slow', 'lose_moderate', 'maintain', 'lean_gain']).optional(),
        })
        .parse(rawArgs ?? {})

      const hasChange =
        args.dailyCalorieTarget !== undefined ||
        args.dailyProteinTargetG !== undefined ||
        args.dailyCarbsTargetG !== undefined ||
        args.dailyFatTargetG !== undefined ||
        args.dailyFiberTargetG !== undefined ||
        args.goalKind !== undefined

      if (!hasChange) {
        return {
          ok: false,
          error: 'Provide at least one target field (dailyCalorieTarget, dailyProteinTargetG, dailyCarbsTargetG, dailyFatTargetG, dailyFiberTargetG) or goalKind.',
        }
      }

      const targetMemberId = args.memberId ?? ctx.memberId
      if (!targetMemberId) {
        return { ok: false, error: 'No active household member specified.' }
      }
      const effectiveHouseholdId = ctx.householdId ?? 'default-household'

      const memUpdate = ():
        | { ok: true; member: StoredHouseholdMemberRecord }
        | { ok: false; blocked?: boolean; error: string } => {
        const memStore = getAppWideMemoryStore(ctx.dbRuntime.memory)
        const existing = memStore.householdMembers.get(targetMemberId)
        if (!existing || (ctx.householdId && existing.householdId !== ctx.householdId)) {
          return { ok: false, error: `Household member ${targetMemberId} not found.` }
        }
        if (isPediatricMember(existing)) {
          return {
            ok: false,
            blocked: true,
            error:
              'Pediatric safety guardrail: daily calorie targets and weight-loss goals cannot be set or modified on child or managed profiles.',
          }
        }
        const updated: StoredHouseholdMemberRecord = {
          ...existing,
          ...(args.dailyCalorieTarget !== undefined ? { dailyCalorieTarget: args.dailyCalorieTarget } : {}),
          ...(args.dailyProteinTargetG !== undefined ? { dailyProteinTargetG: args.dailyProteinTargetG } : {}),
          ...(args.dailyCarbsTargetG !== undefined ? { dailyCarbsTargetG: args.dailyCarbsTargetG } : {}),
          ...(args.dailyFatTargetG !== undefined ? { dailyFatTargetG: args.dailyFatTargetG } : {}),
          ...(args.dailyFiberTargetG !== undefined ? { dailyFiberTargetG: args.dailyFiberTargetG } : {}),
          ...(args.goalKind !== undefined ? { goalKind: args.goalKind } : {}),
        }
        memStore.householdMembers.set(updated.id, updated)
        return { ok: true, member: updated }
      }

      const res = await ctx.dbRuntime.runSafe<
        { ok: true; member: StoredHouseholdMemberRecord } | { ok: false; blocked?: boolean; error: string }
      >(
        async (db) => {
          if (!isUuid(targetMemberId) || (ctx.householdId && !isUuid(ctx.householdId))) {
            return memUpdate()
          }
          const whereClause = isUuid(effectiveHouseholdId)
            ? and(eq(householdMembers.id, targetMemberId), eq(householdMembers.householdId, effectiveHouseholdId))
            : eq(householdMembers.id, targetMemberId)
          const [existing] = await db.select().from(householdMembers).where(whereClause).limit(1)
          if (!existing) {
            return { ok: false, error: `Household member ${targetMemberId} not found.` }
          }
          if (isPediatricMember(existing)) {
            return {
              ok: false,
              blocked: true,
              error:
                'Pediatric safety guardrail: daily calorie targets and weight-loss goals cannot be set or modified on child or managed profiles.',
            }
          }
          const [saved] = await db
            .update(householdMembers)
            .set({
              ...(args.dailyCalorieTarget !== undefined ? { dailyCalorieTarget: args.dailyCalorieTarget } : {}),
              ...(args.dailyProteinTargetG !== undefined ? { dailyProteinTargetG: args.dailyProteinTargetG } : {}),
              ...(args.dailyCarbsTargetG !== undefined ? { dailyCarbsTargetG: args.dailyCarbsTargetG } : {}),
              ...(args.dailyFatTargetG !== undefined ? { dailyFatTargetG: args.dailyFatTargetG } : {}),
              ...(args.dailyFiberTargetG !== undefined ? { dailyFiberTargetG: args.dailyFiberTargetG } : {}),
              ...(args.goalKind !== undefined ? { goalKind: args.goalKind } : {}),
              updatedAt: new Date(),
            })
            .where(eq(householdMembers.id, existing.id))
            .returning()
          if (!saved) return { ok: false, error: 'Failed to update member targets.' }
          const rec = mapDbMemberToRecord(saved)
          getAppWideMemoryStore(ctx.dbRuntime.memory).householdMembers.set(rec.id, rec)
          return { ok: true, member: rec }
        },
        memUpdate,
      )

      if (!res.ok) return res

      return {
        ok: true,
        memberId: res.member.id,
        displayName: res.member.displayName,
        goalKind: res.member.goalKind,
        targets: {
          dailyCalorieTarget: res.member.dailyCalorieTarget,
          dailyProteinTargetG: res.member.dailyProteinTargetG,
          dailyCarbsTargetG: res.member.dailyCarbsTargetG,
          dailyFatTargetG: res.member.dailyFatTargetG,
          dailyFiberTargetG: res.member.dailyFiberTargetG,
        },
        url: '/settings/profile',
      }
    },
  }

  const getMealPlanTool: RegisteredTool = {
    name: 'get_meal_plan',
    description:
      'Read planned family meals for a week (defaults to the current Monday ISO week), joined with linked recipe titles and per-serving macros.',
    parameters: {
      type: 'object',
      properties: {
        weekStart: {
          type: 'string',
          description: 'Start date YYYY-MM-DD (defaults to Monday of the current week)',
        },
        days: {
          type: 'number',
          description: 'Number of days to inspect (default 7, max 14)',
        },
      },
    },
    async execute(rawArgs, ctx) {
      const args = z
        .object({
          weekStart: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .default(() => getCurrentMondayIsoDate(new Date(), ctx.timeZone)),
          days: z.number().int().min(1).max(14).default(7),
        })
        .parse(rawArgs ?? {})

      const effectiveHouseholdId = ctx.householdId ?? 'default-household'
      const weekEnd = addDaysIso(args.weekStart, args.days - 1)

      const memFallback = () => {
        const recipeById = new Map(ctx.dbRuntime.memory.recipes.map((r) => [r.id, r]))
        const itemsByEntryId = new Map<string, Array<{ id: string; name: string; quantity: number; unit: string | null; category: string | null }>>()
        for (const item of ctx.dbRuntime.memory.mealPlanItems) {
          if (!item.mealPlanEntryId || item.householdId !== effectiveHouseholdId) continue
          const arr = itemsByEntryId.get(item.mealPlanEntryId) ?? []
          arr.push({
            id: item.id,
            name: item.name,
            quantity: item.quantity,
            unit: item.unit,
            category: item.category,
          })
          itemsByEntryId.set(item.mealPlanEntryId, arr)
        }
        return ctx.dbRuntime.memory.mealPlanEntries
          .filter(
            (e) =>
              e.householdId === effectiveHouseholdId &&
              e.planDate >= args.weekStart &&
              e.planDate <= weekEnd,
          )
          .sort((a, b) => {
            if (a.planDate !== b.planDate) return a.planDate.localeCompare(b.planDate)
            return (MEAL_SLOT_ORDER[a.mealSlot] ?? 9) - (MEAL_SLOT_ORDER[b.mealSlot] ?? 9)
          })
          .map((e) => {
            const rec = e.recipeId ? recipeById.get(e.recipeId) : undefined
            return {
              id: e.id,
              planDate: e.planDate,
              mealSlot: e.mealSlot,
              title: e.title,
              servings: e.servings ?? rec?.servings ?? 1,
              recipeId: e.recipeId,
              notes: e.notes,
              memberPortions: e.memberPortionsJson,
              memberTweaksJson: e.memberTweaksJson ?? {},
              items: itemsByEntryId.get(e.id) ?? [],
              recipe: rec
                ? {
                    id: rec.id,
                    title: rec.title,
                    servings: rec.servings,
                    prepMinutes: rec.prepMinutes,
                    cookMinutes: rec.cookMinutes,
                    caloriesPerServing: Math.round(rec.caloriesPerServing),
                    proteinPerServingG: Math.round(rec.proteinPerServingG * 10) / 10,
                    carbsPerServingG: Math.round(rec.carbsPerServingG * 10) / 10,
                    fatPerServingG: Math.round(rec.fatPerServingG * 10) / 10,
                    fiberPerServingG: Math.round(rec.fiberPerServingG * 10) / 10,
                    url: `/meals/recipes/${encodeURIComponent(rec.id)}`,
                  }
                : null,
            }
          })
      }

      const entries = await ctx.dbRuntime.runSafe(
        async (db) => {
          if (!isUuid(effectiveHouseholdId)) return memFallback()
          const rows = await db
            .select({
              entry: mealPlanEntries,
              recipe: {
                id: recipes.id,
                title: recipes.title,
                servings: recipes.servings,
                prepMinutes: recipes.prepMinutes,
                cookMinutes: recipes.cookMinutes,
                caloriesPerServing: recipes.caloriesPerServing,
                proteinPerServingG: recipes.proteinPerServingG,
                carbsPerServingG: recipes.carbsPerServingG,
                fatPerServingG: recipes.fatPerServingG,
                fiberPerServingG: recipes.fiberPerServingG,
              },
            })
            .from(mealPlanEntries)
            .leftJoin(recipes, eq(mealPlanEntries.recipeId, recipes.id))
            .where(
              and(
                eq(mealPlanEntries.householdId, effectiveHouseholdId),
                gte(mealPlanEntries.planDate, args.weekStart),
                lte(mealPlanEntries.planDate, weekEnd),
              ),
            )
            .orderBy(asc(mealPlanEntries.planDate))

          const entryIds = rows.map((r) => r.entry.id)
          const itemRows =
            entryIds.length > 0
              ? await db
                  .select()
                  .from(mealPlanItems)
                  .where(
                    and(
                      eq(mealPlanItems.householdId, effectiveHouseholdId),
                      inArray(mealPlanItems.mealPlanEntryId, entryIds),
                    ),
                  )
              : []
          const itemsByEntryId = new Map<string, Array<{ id: string; name: string; quantity: number; unit: string | null; category: string | null }>>()
          for (const it of itemRows) {
            if (!it.mealPlanEntryId) continue
            const arr = itemsByEntryId.get(it.mealPlanEntryId) ?? []
            arr.push({
              id: it.id,
              name: it.name,
              quantity: it.quantity,
              unit: it.unit ?? null,
              category: it.category ?? null,
            })
            itemsByEntryId.set(it.mealPlanEntryId, arr)
          }

          return rows
            .sort((a, b) => {
              if (a.entry.planDate !== b.entry.planDate) {
                return a.entry.planDate.localeCompare(b.entry.planDate)
              }
              return (MEAL_SLOT_ORDER[a.entry.mealSlot] ?? 9) - (MEAL_SLOT_ORDER[b.entry.mealSlot] ?? 9)
            })
            .map(({ entry, recipe }) => ({
              id: entry.id,
              planDate: entry.planDate,
              mealSlot: entry.mealSlot,
              title: entry.title,
              servings: entry.servings ?? recipe?.servings ?? 1,
              recipeId: entry.recipeId ?? null,
              notes: entry.notes ?? null,
              memberPortions: entry.memberPortionsJson ?? {},
              memberTweaksJson: entry.memberTweaksJson ?? {},
              items: itemsByEntryId.get(entry.id) ?? [],
              recipe: recipe?.id
                ? {
                    id: recipe.id,
                    title: recipe.title,
                    servings: recipe.servings,
                    prepMinutes: recipe.prepMinutes ?? null,
                    cookMinutes: recipe.cookMinutes ?? null,
                    caloriesPerServing: Math.round(recipe.caloriesPerServing),
                    proteinPerServingG: Math.round(recipe.proteinPerServingG * 10) / 10,
                    carbsPerServingG: Math.round(recipe.carbsPerServingG * 10) / 10,
                    fatPerServingG: Math.round(recipe.fatPerServingG * 10) / 10,
                    fiberPerServingG: Math.round(recipe.fiberPerServingG * 10) / 10,
                    url: `/meals/recipes/${encodeURIComponent(recipe.id)}`,
                  }
                : null,
            }))
        },
        memFallback,
      )

      return {
        ok: true,
        weekStart: args.weekStart,
        weekEnd,
        count: entries.length,
        entries,
        url: '/meals',
      }
    },
  }

  const getShoppingListsTool: RegisteredTool = {
    name: 'get_shopping_lists',
    description:
      'Read active household shopping lists and their items (checked/unchecked status, quantities, aisles, store assignments, and counts).',
    parameters: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['active', 'draft', 'completed', 'all'],
          description: 'Filter lists by status (default active)',
        },
        includeChecked: {
          type: 'boolean',
          description: 'Whether to include already-checked items (default true)',
        },
      },
    },
    async execute(rawArgs, ctx) {
      const args = z
        .object({
          status: z.enum(['active', 'draft', 'completed', 'all']).default('active'),
          includeChecked: z.boolean().default(true),
        })
        .parse(rawArgs ?? {})

      const effectiveHouseholdId = ctx.householdId ?? 'default-household'

      const memFallback = () => {
        const memStore = getAppWideMemoryStore(ctx.dbRuntime.memory)
        const storeNameById = new Map(
          ctx.dbRuntime.memory.localStores
            .filter((s) => s.householdId === effectiveHouseholdId)
            .map((s) => [s.id, s.name]),
        )
        const lists = [...memStore.shoppingLists.values()]
          .filter(
            (l) =>
              l.householdId === effectiveHouseholdId &&
              (args.status === 'all' || l.status === args.status),
          )
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())

        return lists.map((list) => {
          const allItems = memStore.shoppingListItems.get(list.id) ?? []
          const checkedCount = allItems.filter((i) => i.checked).length
          const uncheckedCount = allItems.length - checkedCount
          const visibleItems = args.includeChecked ? allItems : allItems.filter((i) => !i.checked)
          return {
            id: list.id,
            title: list.title,
            status: list.status,
            weekStartDate: list.weekStartDate,
            createdAt: list.createdAt.toISOString(),
            counts: { total: allItems.length, checked: checkedCount, unchecked: uncheckedCount },
            items: visibleItems.map((it) => ({
              id: it.id,
              name: it.name,
              quantity: it.quantity,
              unit: it.unit,
              aisle: it.aisle,
              checked: it.checked,
              assignedStoreId: it.assignedStoreId,
              assignedStoreName: it.assignedStoreId ? (storeNameById.get(it.assignedStoreId) ?? null) : null,
              estimatedPriceCents: it.estimatedPriceCents,
              notes: it.notes,
              productId: it.productId,
              sourceRecipeId: it.sourceRecipeId,
            })),
          }
        })
      }

      const lists = await ctx.dbRuntime.runSafe(
        async (db) => {
          if (!isUuid(effectiveHouseholdId)) return memFallback()
          const listConds: SQL[] = [eq(shoppingLists.householdId, effectiveHouseholdId)]
          if (args.status !== 'all') {
            listConds.push(eq(shoppingLists.status, args.status))
          }
          const listRows = await db
            .select()
            .from(shoppingLists)
            .where(and(...listConds))
            .orderBy(desc(shoppingLists.createdAt))
            .limit(10)

          if (listRows.length === 0) return []

          const listIds = listRows.map((l) => l.id)
          const itemRows = await db
            .select()
            .from(shoppingListItems)
            .where(inArray(shoppingListItems.listId, listIds))
            .orderBy(asc(shoppingListItems.checked), asc(shoppingListItems.aisle), asc(shoppingListItems.name))

          const storeRows = await db
            .select({ id: localStores.id, name: localStores.name })
            .from(localStores)
            .where(eq(localStores.householdId, effectiveHouseholdId))
          const storeNameById = new Map(storeRows.map((s) => [s.id, s.name]))

          const itemsByList = new Map<string, Array<typeof shoppingListItems.$inferSelect>>()
          for (const it of itemRows) {
            const bucket = itemsByList.get(it.listId) ?? []
            bucket.push(it)
            itemsByList.set(it.listId, bucket)
          }

          return listRows.map((list) => {
            const allItems = itemsByList.get(list.id) ?? []
            const checkedCount = allItems.filter((i) => i.checked).length
            const uncheckedCount = allItems.length - checkedCount
            const visibleItems = args.includeChecked ? allItems : allItems.filter((i) => !i.checked)
            return {
              id: list.id,
              title: list.title,
              status: list.status,
              weekStartDate: list.weekStartDate ?? null,
              createdAt: list.createdAt.toISOString(),
              counts: { total: allItems.length, checked: checkedCount, unchecked: uncheckedCount },
              items: visibleItems.map((it) => ({
                id: it.id,
                name: it.name,
                quantity: it.quantity,
                unit: it.unit ?? null,
                aisle: it.aisle ?? null,
                checked: it.checked,
                assignedStoreId: it.assignedStoreId ?? null,
                assignedStoreName: it.assignedStoreId ? (storeNameById.get(it.assignedStoreId) ?? null) : null,
                estimatedPriceCents: it.estimatedPriceCents ?? null,
                notes: it.notes ?? null,
                productId: it.productId ?? null,
                sourceRecipeId: it.sourceRecipeId ?? null,
              })),
            }
          })
        },
        memFallback,
      )

      return {
        ok: true,
        count: lists.length,
        lists,
        url: '/groceries',
      }
    },
  }

  interface ComputedMealPlanNeed extends AggregatedMealPlanNeed {
    status: MealPlanNeedStatus
    adjustedQuantity: number | null
    adjustedUnit: string | null
    effectiveQuantity: number
    effectiveUnit: string | null
    notes: string | null
    onShoppingList: boolean
    shoppingListIds: string[]
    inPantry: boolean
    pantryItemId: string | null
    pantryItemName: string | null
    pantryPercentRemaining: number | null
    pantryQuantityText: string | null
  }

  async function computeWeeklyMealPlanNeeds(
    ctx: ToolExecutionContext,
    householdId: string,
    weekStart: string,
    weekEnd: string,
  ): Promise<{
    needs: ComputedMealPlanNeed[]
    summary: {
      totalCount: number
      neededCount: number
      haveItCount: number
      pantryCoveredCount: number
      onListCount: number
      unsentNeededCount: number
      estimatedTotalCents: number | null
    }
  }> {
    const mondayStart = toUtcMondayIso(weekStart)
    const mondayEnd = toUtcMondayIso(weekEnd)
    const stateKeys = [...new Set([weekStart, mondayStart])]

    const computeFromMemory = () => {
      const memStore = getAppWideMemoryStore(ctx.dbRuntime.memory)
      const entries = ctx.dbRuntime.memory.mealPlanEntries.filter(
        (e) => e.householdId === householdId && e.planDate >= weekStart && e.planDate <= weekEnd,
      )
      const entryById = new Map(entries.map((e) => [e.id, e]))
      const recipeById = new Map(ctx.dbRuntime.memory.recipes.map((r) => [r.id, r]))
      const approvedStores = ctx.dbRuntime.memory.localStores.filter(
        (s) => s.householdId === householdId && s.approved,
      )
      const approvedStoreIds = new Set(approvedStores.map((s) => s.id))
      const approvedChains = new Set(approvedStores.map((s) => s.chainSlug.toLowerCase()))

      const pantryEnabled = Boolean(ctx.dbRuntime.memory.householdPantryEnabled.get(householdId))
      const pantryRows: PantryStockEntryLike[] = pantryEnabled
        ? ctx.dbRuntime.memory.pantryItems
            .filter((p) => p.householdId === householdId)
            .map((p) => ({
              id: p.id,
              productId: p.productId ?? null,
              canonicalKey: p.canonicalKey ?? null,
              name: p.name,
              quantityText: p.quantityText,
              percentRemaining: p.percentRemaining,
            }))
        : []
      const pantryProdByKey = new Map<string, string>()
      for (const p of pantryRows) {
        if ((p.percentRemaining ?? 0) <= 0 || !p.productId) continue
        const pck = p.canonicalKey?.trim().toLowerCase() || normalizeCanonicalIngredientKey(p.name)
        if (pck && !pantryProdByKey.has(pck)) pantryProdByKey.set(pck, p.productId)
      }

      const inputs: MealPlanNeedInput[] = []
      for (const entry of entries) {
        if (!entry.recipeId) continue
        const rec = recipeById.get(entry.recipeId)
        if (!rec) continue
        const baseServings = rec.servings > 0 ? rec.servings : 1
        const effectiveServings = entry.servings && entry.servings > 0 ? entry.servings : baseServings
        const scale = effectiveServings / baseServings

        const bindings = (ctx.dbRuntime.memory.householdRecipeBindings.get(rec.id) ?? []).filter(
          (b) => b.householdId === householdId,
        )
        const bindingByIng = new Map(bindings.map((b) => [b.recipeIngredientId, b]))

        const ingRows = ctx.dbRuntime.memory.recipeIngredients.get(rec.id) ?? []
        if (ingRows.length > 0) {
          for (const ing of ingRows) {
            const b = bindingByIng.get(ing.id)
            const ck = ing.canonicalKey?.trim().toLowerCase() || normalizeCanonicalIngredientKey(ing.canonicalName)
            const pantryProdId = ck ? (pantryProdByKey.get(ck) ?? null) : null
            const validPantryProdId =
              pantryProdId && ctx.dbRuntime.memory.products.has(pantryProdId) ? pantryProdId : null
            const prodId =
              b?.productId ?? (rec.scope !== 'global' ? ing.defaultProductId : null) ?? validPantryProdId ?? null
            const prod = prodId ? ctx.dbRuntime.memory.products.get(prodId) : undefined
            const bestPrice = prod?.listings?.reduce<number | null>((best, l) => {
              const sid = l.storeId ?? null
              const matchesStore =
                sid === null
                  ? approvedChains.size === 0 || approvedChains.has(l.chainSlug.toLowerCase())
                  : approvedStoreIds.has(sid)
              if (!matchesStore) return best
              const p = l.salePriceCents ?? l.priceCents ?? null
              if (typeof p === 'number' && p > 0 && (best === null || p < best)) return p
              return best
            }, null) ?? null
            const baseQty =
              typeof b?.overrideQuantity === 'number' && b.overrideQuantity > 0
                ? b.overrideQuantity
                : typeof ing.quantity === 'number' && ing.quantity > 0
                  ? ing.quantity
                  : 1
            inputs.push({
              name: ing.canonicalName,
              canonicalKey: ing.canonicalKey,
              quantity: Math.round(baseQty * scale * 100) / 100,
              unit: b?.overrideUnit ?? ing.unit ?? null,
              productCategory: prod?.category ?? null,
              isStaple: ing.isStaple,
              isOptional: ing.isOptional,
              productId: prodId,
              preferredStoreId: b?.preferredStoreId ?? null,
              estimatedPriceCents: bestPrice,
              entryId: entry.id,
              mealTitle: entry.title,
              planDate: entry.planDate,
              mealSlot: entry.mealSlot,
            })
          }
        } else {
          for (const ingJson of rec.ingredientsJson ?? []) {
            const parsed = parseTypedIngredientLine(`${ingJson.amount ?? ''} ${ingJson.name}`.trim())
            const prod = ingJson.productId ? ctx.dbRuntime.memory.products.get(ingJson.productId) : undefined
            inputs.push({
              name: parsed.canonicalName || ingJson.name,
              canonicalKey: parsed.canonicalKey,
              quantity: Math.round((parsed.quantity ?? 1) * scale * 100) / 100,
              unit: parsed.unit ?? null,
              productCategory: prod?.category ?? null,
              isStaple: parsed.isStaple,
              isOptional: parsed.isOptional,
              productId: ingJson.productId ?? null,
              entryId: entry.id,
              mealTitle: entry.title,
              planDate: entry.planDate,
              mealSlot: entry.mealSlot,
            })
          }
        }
      }

      for (const item of ctx.dbRuntime.memory.mealPlanItems) {
        if (item.householdId !== householdId) continue
        if (item.mealPlanEntryId) {
          const parent = entryById.get(item.mealPlanEntryId)
          if (!parent) continue
          const prod = item.productId ? ctx.dbRuntime.memory.products.get(item.productId) : undefined
          inputs.push({
            name: item.name,
            canonicalKey: item.canonicalKey,
            quantity: item.quantity,
            unit: item.unit,
            category: item.category,
            productCategory: prod?.category ?? null,
            productId: item.productId,
            entryId: parent.id,
            mealTitle: parent.title,
            planDate: parent.planDate,
            mealSlot: parent.mealSlot,
            customItemId: item.id,
          })
        } else if (item.weekStartDate >= mondayStart && item.weekStartDate <= mondayEnd) {
          const prod = item.productId ? ctx.dbRuntime.memory.products.get(item.productId) : undefined
          inputs.push({
            name: item.name,
            canonicalKey: item.canonicalKey,
            quantity: item.quantity,
            unit: item.unit,
            category: item.category,
            productCategory: prod?.category ?? null,
            productId: item.productId,
            entryId: null,
            mealTitle: 'Week Extras',
            planDate: null,
            mealSlot: null,
            customItemId: item.id,
          })
        }
      }

      const stateByKey = new Map<string, (typeof ctx.dbRuntime.memory.mealPlanNeedStates)[number]>()
      for (const s of ctx.dbRuntime.memory.mealPlanNeedStates) {
        if (s.householdId !== householdId || !stateKeys.includes(s.weekStartDate)) continue
        const existing = stateByKey.get(s.needKey)
        if (!existing || s.weekStartDate === weekStart) {
          stateByKey.set(s.needKey, s)
        }
      }

      const activeLists = [...memStore.shoppingLists.values()].filter(
        (l) => l.householdId === householdId && l.status !== 'completed',
      )
      const listIdsByNeedKey = new Map<string, Set<string>>()
      const listIdsByProductId = new Map<string, Set<string>>()
      const listIdsByCanonicalKey = new Map<string, Set<string>>()
      for (const list of activeLists) {
        for (const it of memStore.shoppingListItems.get(list.id) ?? []) {
          if (it.checked) continue
          if (
            it.sourceNeedKey &&
            (!it.sourceWeekStartDate || it.sourceWeekStartDate === weekStart || it.sourceWeekStartDate === mondayStart)
          ) {
            const s = listIdsByNeedKey.get(it.sourceNeedKey) ?? new Set<string>()
            s.add(list.id)
            listIdsByNeedKey.set(it.sourceNeedKey, s)
          }
          if (it.productId) {
            const s = listIdsByProductId.get(it.productId) ?? new Set<string>()
            s.add(list.id)
            listIdsByProductId.set(it.productId, s)
          }
          const ck = it.canonicalKey?.trim().toLowerCase() || normalizeCanonicalIngredientKey(it.name)
          if (ck) {
            const s = listIdsByCanonicalKey.get(ck) ?? new Set<string>()
            s.add(list.id)
            listIdsByCanonicalKey.set(ck, s)
          }
        }
      }

      return {
        inputs,
        stateByKey,
        listIdsByNeedKey,
        listIdsByProductId,
        listIdsByCanonicalKey,
        pantryEnabled,
        pantryRows,
      }
    }

    const raw = await ctx.dbRuntime.runSafe(
      async (db) => {
        if (!isUuid(householdId)) return computeFromMemory()

        const entries = await db
          .select()
          .from(mealPlanEntries)
          .where(
            and(
              eq(mealPlanEntries.householdId, householdId),
              gte(mealPlanEntries.planDate, weekStart),
              lte(mealPlanEntries.planDate, weekEnd),
            ),
          )

        const entryIds = entries.map((e) => e.id)
        const recipeIds = [...new Set(entries.map((e) => e.recipeId).filter((id): id is string => Boolean(id)))]

        const [
          recipeRows,
          ingRows,
          bindingRows,
          defaultRows,
          entryItemRows,
          standaloneItemRows,
          stateRows,
          activeLists,
          approvedStores,
        ] =
          await Promise.all([
            recipeIds.length > 0
              ? db.select().from(recipes).where(inArray(recipes.id, recipeIds))
              : Promise.resolve([]),
            recipeIds.length > 0
              ? db
                  .select()
                  .from(recipeIngredients)
                  .where(inArray(recipeIngredients.recipeId, recipeIds))
                  .orderBy(asc(recipeIngredients.sortOrder))
              : Promise.resolve([]),
            recipeIds.length > 0
              ? db
                  .select()
                  .from(householdRecipeBindings)
                  .where(
                    and(
                      eq(householdRecipeBindings.householdId, householdId),
                      inArray(householdRecipeBindings.recipeId, recipeIds),
                    ),
                  )
              : Promise.resolve([]),
            db
              .select()
              .from(householdIngredientDefaults)
              .where(eq(householdIngredientDefaults.householdId, householdId)),
            entryIds.length > 0
              ? db
                  .select()
                  .from(mealPlanItems)
                  .where(
                    and(
                      eq(mealPlanItems.householdId, householdId),
                      inArray(mealPlanItems.mealPlanEntryId, entryIds),
                    ),
                  )
              : Promise.resolve([]),
            db
              .select()
              .from(mealPlanItems)
              .where(
                and(
                  eq(mealPlanItems.householdId, householdId),
                  isNull(mealPlanItems.mealPlanEntryId),
                  gte(mealPlanItems.weekStartDate, mondayStart),
                  lte(mealPlanItems.weekStartDate, mondayEnd),
                ),
              ),
            db
              .select()
              .from(mealPlanNeedStates)
              .where(
                and(
                  eq(mealPlanNeedStates.householdId, householdId),
                  inArray(mealPlanNeedStates.weekStartDate, stateKeys),
                ),
              ),
            db
              .select()
              .from(shoppingLists)
              .where(and(eq(shoppingLists.householdId, householdId), ne(shoppingLists.status, 'completed'))),
            db
              .select({ id: localStores.id, chainSlug: localStores.chainSlug })
              .from(localStores)
              .where(and(eq(localStores.householdId, householdId), eq(localStores.approved, true))),
          ])

        const [hhRow] = await db
          .select({ pantryEnabled: households.pantryEnabled })
          .from(households)
          .where(eq(households.id, householdId))
          .limit(1)
        const pantryEnabled = Boolean(hhRow?.pantryEnabled)
        const pantryRows: PantryStockEntryLike[] = pantryEnabled
          ? await db
              .select({
                id: pantryItems.id,
                productId: pantryItems.productId,
                canonicalKey: pantryItems.canonicalKey,
                name: pantryItems.name,
                quantityText: pantryItems.quantityText,
                percentRemaining: pantryItems.percentRemaining,
              })
              .from(pantryItems)
              .where(eq(pantryItems.householdId, householdId))
          : []
        const pantryProdByKey = new Map<string, string>()
        for (const p of pantryRows) {
          if ((p.percentRemaining ?? 0) <= 0 || !p.productId) continue
          const pck = p.canonicalKey?.trim().toLowerCase() || normalizeCanonicalIngredientKey(p.name)
          if (pck && !pantryProdByKey.has(pck)) pantryProdByKey.set(pck, p.productId)
        }

        const prodIds = new Set<string>()
        for (const b of bindingRows) prodIds.add(b.productId)
        for (const d of defaultRows) prodIds.add(d.productId)
        for (const i of ingRows) if (i.defaultProductId) prodIds.add(i.defaultProductId)
        for (const it of [...entryItemRows, ...standaloneItemRows]) if (it.productId) prodIds.add(it.productId)
        for (const p of pantryRows) if ((p.percentRemaining ?? 0) > 0 && p.productId) prodIds.add(p.productId)

        const validProdIds = [...prodIds].filter(isUuid)
        const [prodRows, listingRows] =
          validProdIds.length > 0
            ? await Promise.all([
                db
                  .select()
                  .from(products)
                  .where(
                    and(
                      inArray(products.id, validProdIds),
                      eq(products.status, 'active'),
                      or(isNull(products.householdId), eq(products.householdId, householdId))!,
                    ),
                  ),
                db.select().from(productStoreListings).where(inArray(productStoreListings.productId, validProdIds)),
              ])
            : [[], []]

        const approvedStoreIds = new Set(approvedStores.map((s) => s.id))
        const approvedChains = new Set(approvedStores.map((s) => s.chainSlug.toLowerCase()))

        const prodById = new Map(prodRows.map((p) => [p.id, p]))
        const bestPriceByProd = new Map<string, number>()
        for (const l of listingRows) {
          const matchesStore =
            l.storeId === null
              ? approvedChains.size === 0 || approvedChains.has(l.chainSlug.toLowerCase())
              : approvedStoreIds.has(l.storeId)
          if (!matchesStore) continue
          const p = l.salePriceCents ?? l.priceCents ?? null
          if (typeof p === 'number' && p > 0) {
            const cur = bestPriceByProd.get(l.productId)
            if (cur === undefined || p < cur) bestPriceByProd.set(l.productId, p)
          }
        }

        const recipeById = new Map(recipeRows.map((r) => [r.id, r]))
        const ingsByRecipe = new Map<string, Array<typeof recipeIngredients.$inferSelect>>()
        for (const ing of ingRows) {
          const arr = ingsByRecipe.get(ing.recipeId) ?? []
          arr.push(ing)
          ingsByRecipe.set(ing.recipeId, arr)
        }
        const bindingByIng = new Map(bindingRows.map((b) => [b.recipeIngredientId, b]))
        const defaultByKey = new Map(defaultRows.map((d) => [d.canonicalKey.trim().toLowerCase(), d]))

        const inputs: MealPlanNeedInput[] = []
        const entryById = new Map(entries.map((e) => [e.id, e]))

        for (const entry of entries) {
          if (!entry.recipeId) continue
          const rec = recipeById.get(entry.recipeId)
          if (!rec) continue
          const baseServings = rec.servings > 0 ? rec.servings : 1
          const effectiveServings = entry.servings && entry.servings > 0 ? entry.servings : baseServings
          const scale = effectiveServings / baseServings
          const rIngs = ingsByRecipe.get(rec.id) ?? []

          if (rIngs.length > 0) {
            for (const ing of rIngs) {
              const b = bindingByIng.get(ing.id)
              const ck = ing.canonicalKey?.trim().toLowerCase() || normalizeCanonicalIngredientKey(ing.canonicalName)
              const def = ck ? defaultByKey.get(ck) : undefined
              const pantryProdId = ck ? (pantryProdByKey.get(ck) ?? null) : null
              const validPantryProdId = pantryProdId && prodById.has(pantryProdId) ? pantryProdId : null
              const prodId =
                b?.productId ??
                (rec.scope !== 'global' ? ing.defaultProductId : null) ??
                validPantryProdId ??
                def?.productId ??
                null
              const prod = prodId ? prodById.get(prodId) : undefined
              const baseQty =
                typeof b?.overrideQuantity === 'number' && b.overrideQuantity > 0
                  ? b.overrideQuantity
                  : typeof ing.quantity === 'number' && ing.quantity > 0
                    ? ing.quantity
                    : 1
              inputs.push({
                name: ing.canonicalName,
                canonicalKey: ck,
                quantity: Math.round(baseQty * scale * 100) / 100,
                unit: b?.overrideUnit ?? ing.unit ?? null,
                productCategory: prod?.category ?? null,
                isStaple: ing.isStaple,
                isOptional: ing.isOptional,
                productId: prodId,
                preferredStoreId: b?.preferredStoreId ?? def?.preferredStoreId ?? null,
                estimatedPriceCents: prodId ? (bestPriceByProd.get(prodId) ?? null) : null,
                entryId: entry.id,
                mealTitle: entry.title,
                planDate: entry.planDate,
                mealSlot: entry.mealSlot,
              })
            }
          } else {
            for (const ingJson of rec.ingredientsJson ?? []) {
              const parsed = parseTypedIngredientLine(`${ingJson.amount ?? ''} ${ingJson.name}`.trim())
              inputs.push({
                name: parsed.canonicalName || ingJson.name,
                canonicalKey: parsed.canonicalKey,
                quantity: Math.round((parsed.quantity ?? 1) * scale * 100) / 100,
                unit: parsed.unit ?? null,
                isStaple: parsed.isStaple,
                isOptional: parsed.isOptional,
                productId: ingJson.productId ?? null,
                entryId: entry.id,
                mealTitle: entry.title,
                planDate: entry.planDate,
                mealSlot: entry.mealSlot,
              })
            }
          }
        }

        for (const item of entryItemRows) {
          const parent = item.mealPlanEntryId ? entryById.get(item.mealPlanEntryId) : undefined
          if (!parent) continue
          const prod = item.productId ? prodById.get(item.productId) : undefined
          inputs.push({
            name: item.name,
            canonicalKey: item.canonicalKey,
            quantity: item.quantity,
            unit: item.unit,
            category: item.category,
            productCategory: prod?.category ?? null,
            productId: item.productId,
            estimatedPriceCents: item.productId ? (bestPriceByProd.get(item.productId) ?? null) : null,
            entryId: parent.id,
            mealTitle: parent.title,
            planDate: parent.planDate,
            mealSlot: parent.mealSlot,
            customItemId: item.id,
          })
        }

        for (const item of standaloneItemRows) {
          const prod = item.productId ? prodById.get(item.productId) : undefined
          inputs.push({
            name: item.name,
            canonicalKey: item.canonicalKey,
            quantity: item.quantity,
            unit: item.unit,
            category: item.category,
            productCategory: prod?.category ?? null,
            productId: item.productId,
            estimatedPriceCents: item.productId ? (bestPriceByProd.get(item.productId) ?? null) : null,
            entryId: null,
            mealTitle: 'Week Extras',
            planDate: null,
            mealSlot: null,
            customItemId: item.id,
          })
        }

        const stateByKey = new Map<string, (typeof stateRows)[number]>()
        for (const row of stateRows) {
          const existing = stateByKey.get(row.needKey)
          if (!existing || row.weekStartDate === weekStart) {
            stateByKey.set(row.needKey, row)
          }
        }

        const activeListIds = activeLists.map((l) => l.id)
        const listItems =
          activeListIds.length > 0
            ? await db.select().from(shoppingListItems).where(inArray(shoppingListItems.listId, activeListIds))
            : []

        const listIdsByNeedKey = new Map<string, Set<string>>()
        const listIdsByProductId = new Map<string, Set<string>>()
        const listIdsByCanonicalKey = new Map<string, Set<string>>()
        for (const it of listItems) {
          if (it.checked) continue
          if (
            it.sourceNeedKey &&
            (!it.sourceWeekStartDate || it.sourceWeekStartDate === weekStart || it.sourceWeekStartDate === mondayStart)
          ) {
            const s = listIdsByNeedKey.get(it.sourceNeedKey) ?? new Set<string>()
            s.add(it.listId)
            listIdsByNeedKey.set(it.sourceNeedKey, s)
          }
          if (it.productId) {
            const s = listIdsByProductId.get(it.productId) ?? new Set<string>()
            s.add(it.listId)
            listIdsByProductId.set(it.productId, s)
          }
          const ck = it.canonicalKey?.trim().toLowerCase() || normalizeCanonicalIngredientKey(it.name)
          if (ck) {
            const s = listIdsByCanonicalKey.get(ck) ?? new Set<string>()
            s.add(it.listId)
            listIdsByCanonicalKey.set(ck, s)
          }
        }

        return {
          inputs,
          stateByKey,
          listIdsByNeedKey,
          listIdsByProductId,
          listIdsByCanonicalKey,
          pantryEnabled,
          pantryRows,
        }
      },
      computeFromMemory,
    )

    const pantryIndex = buildPantryStockIndex(raw.pantryRows)
    const aggregated = aggregateMealPlanNeeds(raw.inputs)
    let neededCount = 0
    let haveItCount = 0
    let pantryCoveredCount = 0
    let onListCount = 0
    let unsentNeededCount = 0
    let estimatedSum = 0
    let hasPricedNeed = false
    const countedPriceKeys = new Set<string>()

    const needs: ComputedMealPlanNeed[] = aggregated.map((need) => {
      const state = raw.stateByKey.get(need.needKey)
      const pantryMatch = raw.pantryEnabled ? matchPantryItemForNeed(need, pantryIndex) : null
      const inPantry = Boolean(pantryMatch)
      const status: MealPlanNeedStatus = resolveEffectiveNeedStatus(
        state?.status,
        inPantry,
        raw.pantryEnabled,
      )
      const adjustedQuantity = state?.adjustedQuantity ?? null
      const adjustedUnit = state?.adjustedUnit ?? null
      const effectiveQuantity = adjustedQuantity ?? need.quantity
      const effectiveUnit = adjustedUnit ?? need.unit

      const matchedListIds = new Set<string>()
      for (const id of raw.listIdsByNeedKey.get(need.needKey) ?? []) matchedListIds.add(id)
      if (need.productId) {
        for (const id of raw.listIdsByProductId.get(need.productId) ?? []) matchedListIds.add(id)
      }
      if (need.canonicalKey) {
        for (const id of raw.listIdsByCanonicalKey.get(need.canonicalKey.toLowerCase()) ?? []) matchedListIds.add(id)
      }
      const shoppingListIds = [...matchedListIds]
      const onShoppingList = shoppingListIds.length > 0

      if (status === 'needed') {
        neededCount++
        if (!onShoppingList) unsentNeededCount++
        if (typeof need.estimatedPriceCents === 'number' && need.estimatedPriceCents > 0) {
          const dedupeKey = need.productId ? `product:${need.productId}` : need.needKey
          if (!countedPriceKeys.has(dedupeKey)) {
            countedPriceKeys.add(dedupeKey)
            estimatedSum += need.estimatedPriceCents
            hasPricedNeed = true
          }
        }
      } else if (status === 'have_it') {
        haveItCount++
        if (inPantry) pantryCoveredCount++
      }
      if (onShoppingList) onListCount++

      return {
        ...need,
        status,
        adjustedQuantity,
        adjustedUnit,
        effectiveQuantity,
        effectiveUnit,
        notes: state?.notes ?? null,
        onShoppingList,
        shoppingListIds,
        inPantry,
        pantryItemId: pantryMatch?.id ?? null,
        pantryItemName: pantryMatch?.name ?? null,
        pantryPercentRemaining: pantryMatch?.percentRemaining ?? null,
        pantryQuantityText: pantryMatch?.quantityText ?? null,
      }
    })

    return {
      needs,
      summary: {
        totalCount: needs.length,
        neededCount,
        haveItCount,
        pantryCoveredCount,
        onListCount,
        unsentNeededCount,
        estimatedTotalCents: hasPricedNeed ? Math.round(estimatedSum) : null,
      },
    }
  }

  const getMealPlanNeedsTool: RegisteredTool = {
    name: 'get_meal_plan_needs',
    description:
      'Compute the aggregated ingredients and items needed for a meal plan week (Monday–Sunday), including quantities, units, grocery aisles, meal provenance, whether the user marked any as already owned for this plan ("have_it"), and whether items are already on an active grocery list.',
    parameters: {
      type: 'object',
      properties: {
        weekStart: {
          type: 'string',
          description: 'Monday start date YYYY-MM-DD (defaults to current Monday)',
        },
        days: {
          type: 'number',
          description: 'Number of days in range (default 7, max 14)',
        },
        includeHaveIt: {
          type: 'boolean',
          description: 'Include items marked as "have_it" for this plan (default true)',
        },
        includeStaples: {
          type: 'boolean',
          description: 'Include kitchen basics & staples like salt or oil (default true)',
        },
      },
    },
    async execute(rawArgs, ctx) {
      const args = z
        .object({
          weekStart: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .default(() => getCurrentMondayIsoDate(new Date(), ctx.timeZone)),
          days: z.number().int().min(1).max(14).default(7),
          includeHaveIt: z.boolean().default(true),
          includeStaples: z.boolean().default(true),
        })
        .parse(rawArgs ?? {})

      const effectiveHouseholdId = ctx.householdId ?? 'default-household'
      const weekEnd = addDaysIso(args.weekStart, args.days - 1)
      const { needs, summary } = await computeWeeklyMealPlanNeeds(
        ctx,
        effectiveHouseholdId,
        args.weekStart,
        weekEnd,
      )

      const filtered = needs.filter((n) => {
        if (!args.includeHaveIt && n.status === 'have_it') return false
        if (!args.includeStaples && n.isStaple) return false
        return true
      })

      return {
        ok: true,
        weekStart: args.weekStart,
        weekEnd,
        needs: filtered,
        summary,
        url: '/meals',
      }
    },
  }

  const addToShoppingListTool: RegisteredTool = {
    name: 'add_to_shopping_list',
    description:
      'Add explicit grocery items OR sync remaining needed items from a meal plan week into an active or new grocery list (idempotent for meal-plan needs, with automatic aisle classification).',
    parameters: {
      type: 'object',
      properties: {
        listId: {
          type: 'string',
          description: 'Target shopping list UUID, "__new__" to create a new list, or omitted to use the active list',
        },
        listTitle: {
          type: 'string',
          description: 'Optional title when creating a new list',
        },
        weekStart: {
          type: 'string',
          description: 'Monday weekStart YYYY-MM-DD when syncing from the meal plan (defaults to current Monday)',
        },
        days: {
          type: 'number',
          description: 'Days in meal plan range (default 7, max 14)',
        },
        fromMealPlan: {
          type: 'boolean',
          description: 'Pull remaining needed items from the meal plan week (defaults true if items[] is omitted)',
        },
        needKeys: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional subset of needKeys to sync from the meal plan',
        },
        includeStaples: {
          type: 'boolean',
          description: 'Include staple basics when syncing from meal plan (default true)',
        },
        includeOptional: {
          type: 'boolean',
          description: 'Include optional recipe ingredients when syncing from meal plan (default false)',
        },
        onlyUnsent: {
          type: 'boolean',
          description: 'Skip needs already on an active grocery list (default false)',
        },
        items: {
          type: 'array',
          description: 'Explicit manual grocery items to add',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              quantity: { type: 'number' },
              unit: { type: 'string' },
              aisle: { type: 'string' },
              notes: { type: 'string' },
              productId: { type: 'string' },
              assignedStoreId: { type: 'string' },
            },
            required: ['name'],
          },
        },
      },
    },
    async execute(rawArgs, ctx) {
      const args = z
        .object({
          listId: z.string().trim().min(1).optional(),
          listTitle: z.string().trim().min(1).max(160).optional(),
          weekStart: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .default(() => getCurrentMondayIsoDate(new Date(), ctx.timeZone)),
          days: z.number().int().min(1).max(14).default(7),
          fromMealPlan: z.boolean().optional(),
          needKeys: z.array(z.string().min(1)).optional(),
          includeStaples: z.boolean().default(true),
          includeOptional: z.boolean().default(false),
          onlyUnsent: z.boolean().default(false),
          items: z
            .array(
              z.object({
                name: z.string().trim().min(1).max(200),
                quantity: z.number().positive().max(1000).default(1),
                unit: z.string().trim().max(40).nullable().optional(),
                aisle: z.string().trim().max(80).nullable().optional(),
                notes: z.string().trim().max(400).nullable().optional(),
                productId: z.string().nullable().optional(),
                assignedStoreId: z.string().nullable().optional(),
              }),
            )
            .max(100)
            .optional(),
        })
        .parse(rawArgs ?? {})

      const effectiveHouseholdId = ctx.householdId ?? 'default-household'
      const explicitItems = args.items ?? []
      const shouldSyncMealPlan = args.fromMealPlan ?? explicitItems.length === 0
      const weekEnd = addDaysIso(args.weekStart, args.days - 1)

      let needsToSync: ComputedMealPlanNeed[] = []
      if (shouldSyncMealPlan) {
        const { needs } = await computeWeeklyMealPlanNeeds(ctx, effectiveHouseholdId, args.weekStart, weekEnd)
        const keyFilter = args.needKeys?.length ? new Set(args.needKeys) : null
        needsToSync = needs.filter((n) => {
          if (n.status !== 'needed') return false
          if (keyFilter && !keyFilter.has(n.needKey)) return false
          if (!args.includeStaples && n.isStaple) return false
          if (!args.includeOptional && n.isOptional) return false
          if (args.onlyUnsent && n.onShoppingList) return false
          return true
        })
      }

      if (explicitItems.length === 0 && needsToSync.length === 0) {
        return {
          ok: true,
          listId: null,
          listTitle: args.listTitle ?? `Groceries · Week of ${args.weekStart}`,
          addedCount: 0,
          updatedCount: 0,
          items: [],
          note: 'No needed items to add to the grocery list.',
          url: '/groceries',
        }
      }

      const normalizePurchaseQty = (need: ComputedMealPlanNeed) => {
        const mealNames = [...new Set(need.sources.map((s) => s.mealTitle).filter(Boolean))]
        const forNote = mealNames.length > 0 ? `For: ${mealNames.slice(0, 4).join(', ')}` : ''
        const isCooking = isCookingMeasurementUnit(need.effectiveUnit, need.effectiveQuantity)
        if (isCooking) {
          const needStr = `Need: ${need.effectiveQuantity}${need.effectiveUnit ? ` ${need.effectiveUnit}` : ''}`
          const notes = [needStr, forNote, need.notes].filter(Boolean).join(' · ') || null
          return {
            quantity: 1,
            unit: 'item',
            estimatedPriceCents: null as number | null,
            notes,
          }
        }
        const notes = [forNote, need.notes].filter(Boolean).join(' · ') || null
        const canPrice = !need.effectiveUnit || need.effectiveUnit === 'each' || need.effectiveUnit === 'item'
        return {
          quantity: need.effectiveQuantity,
          unit: need.effectiveUnit ?? 'each',
          estimatedPriceCents: canPrice ? need.estimatedPriceCents : null,
          notes,
        }
      }

      const memExec = () => {
        const memStore = getAppWideMemoryStore(ctx.dbRuntime.memory)
        let targetList: StoredShoppingListRecord | undefined
        if (args.listId && args.listId !== '__new__') {
          const existing = memStore.shoppingLists.get(args.listId)
          if (existing && existing.householdId === effectiveHouseholdId) {
            targetList = existing
          }
        } else if (args.listId !== '__new__') {
          const hhLists = [...memStore.shoppingLists.values()]
            .filter((l) => l.householdId === effectiveHouseholdId && l.status !== 'completed')
            .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
          targetList = hhLists.find((l) => l.weekStartDate === args.weekStart) ?? hhLists[0]
        }

        if (!targetList) {
          targetList = {
            id: randomUUID(),
            householdId: effectiveHouseholdId,
            title: args.listTitle ?? `Groceries · Week of ${args.weekStart}`,
            status: 'active',
            weekStartDate: args.weekStart,
            createdAt: new Date(),
          }
          memStore.shoppingLists.set(targetList.id, targetList)
        }

        const existingItems = [...(memStore.shoppingListItems.get(targetList.id) ?? [])]
        let addedCount = 0
        let updatedCount = 0
        const touchedItems: StoredShoppingListItemRecord[] = []

        for (const item of explicitItems) {
          const created: StoredShoppingListItemRecord = {
            id: randomUUID(),
            listId: targetList.id,
            productId: item.productId ?? null,
            assignedStoreId: item.assignedStoreId ?? null,
            sourceRecipeId: null,
            sourceNeedKey: null,
            sourceWeekStartDate: null,
            canonicalKey: normalizeCanonicalIngredientKey(item.name) || item.name.trim().toLowerCase(),
            name: item.name.trim(),
            quantity: item.quantity,
            unit: item.unit ?? 'each',
            aisle: item.aisle?.trim() || classifyGroceryAisle(item.name),
            estimatedPriceCents: null,
            checked: false,
            notes: item.notes ?? null,
          }
          existingItems.push(created)
          touchedItems.push(created)
          addedCount++
        }

        for (const need of needsToSync) {
          const purchase = normalizePurchaseQty(need)
          const matchIdx = existingItems.findIndex(
            (it) =>
              !it.checked &&
              it.sourceWeekStartDate === args.weekStart &&
              it.sourceNeedKey === need.needKey,
          )
          if (matchIdx !== -1) {
            const updated: StoredShoppingListItemRecord = {
              ...existingItems[matchIdx]!,
              name: need.name,
              quantity: purchase.quantity,
              unit: purchase.unit,
              aisle: need.aisle,
              productId: need.productId,
              assignedStoreId: need.preferredStoreId,
              estimatedPriceCents: purchase.estimatedPriceCents,
              notes: purchase.notes,
            }
            existingItems[matchIdx] = updated
            touchedItems.push(updated)
            updatedCount++
          } else {
            const created: StoredShoppingListItemRecord = {
              id: randomUUID(),
              listId: targetList.id,
              productId: need.productId,
              assignedStoreId: need.preferredStoreId,
              sourceRecipeId: null,
              sourceNeedKey: need.needKey,
              sourceWeekStartDate: args.weekStart,
              canonicalKey: need.canonicalKey,
              name: need.name,
              quantity: purchase.quantity,
              unit: purchase.unit,
              aisle: need.aisle,
              estimatedPriceCents: purchase.estimatedPriceCents,
              checked: false,
              notes: purchase.notes,
            }
            existingItems.push(created)
            touchedItems.push(created)
            addedCount++
          }
        }

        memStore.shoppingListItems.set(targetList.id, existingItems)
        return {
          ok: true,
          listId: targetList.id,
          listTitle: targetList.title,
          addedCount,
          updatedCount,
          items: touchedItems,
          url: '/groceries',
        }
      }

      return await ctx.dbRuntime.runSafe(
        async (db) => {
          if (!isUuid(effectiveHouseholdId)) return memExec()

          let targetList: typeof shoppingLists.$inferSelect | undefined
          if (args.listId && args.listId !== '__new__' && isUuid(args.listId)) {
            const [found] = await db
              .select()
              .from(shoppingLists)
              .where(and(eq(shoppingLists.id, args.listId), eq(shoppingLists.householdId, effectiveHouseholdId)))
              .limit(1)
            if (!found) {
              return { ok: false, error: `Shopping list ${args.listId} not found.` }
            }
            targetList = found
          } else if (args.listId !== '__new__') {
            const activeLists = await db
              .select()
              .from(shoppingLists)
              .where(and(eq(shoppingLists.householdId, effectiveHouseholdId), ne(shoppingLists.status, 'completed')))
              .orderBy(desc(shoppingLists.createdAt))
            targetList = activeLists.find((l) => l.weekStartDate === args.weekStart) ?? activeLists[0]
          }

          if (!targetList) {
            const [created] = await db
              .insert(shoppingLists)
              .values({
                householdId: effectiveHouseholdId,
                title: args.listTitle ?? `Groceries · Week of ${args.weekStart}`,
                status: 'active',
                weekStartDate: args.weekStart,
              })
              .returning()
            if (!created) throw new Error('Failed to create shopping list')
            targetList = created
          }

          const existingRows = await db
            .select()
            .from(shoppingListItems)
            .where(eq(shoppingListItems.listId, targetList.id))

          let addedCount = 0
          let updatedCount = 0
          const touchedItems: Array<typeof shoppingListItems.$inferSelect> = []

          for (const item of explicitItems) {
            const [created] = await db
              .insert(shoppingListItems)
              .values({
                listId: targetList.id,
                productId: isUuid(item.productId) ? item.productId : null,
                assignedStoreId: isUuid(item.assignedStoreId) ? item.assignedStoreId : null,
                canonicalKey: normalizeCanonicalIngredientKey(item.name) || item.name.trim().toLowerCase(),
                name: item.name.trim(),
                quantity: item.quantity,
                unit: item.unit ?? 'each',
                aisle: item.aisle?.trim() || classifyGroceryAisle(item.name),
                checked: false,
                notes: item.notes ?? null,
              })
              .returning()
            if (created) {
              touchedItems.push(created)
              addedCount++
            }
          }

          for (const need of needsToSync) {
            const purchase = normalizePurchaseQty(need)
            const existing = existingRows.find(
              (r) =>
                !r.checked &&
                r.sourceWeekStartDate === args.weekStart &&
                r.sourceNeedKey === need.needKey,
            )
            if (existing) {
              const [updated] = await db
                .update(shoppingListItems)
                .set({
                  name: need.name,
                  quantity: purchase.quantity,
                  unit: purchase.unit,
                  aisle: need.aisle,
                  productId: isUuid(need.productId) ? need.productId : null,
                  assignedStoreId: isUuid(need.preferredStoreId) ? need.preferredStoreId : null,
                  estimatedPriceCents: purchase.estimatedPriceCents,
                  notes: purchase.notes,
                })
                .where(eq(shoppingListItems.id, existing.id))
                .returning()
              if (updated) {
                touchedItems.push(updated)
                updatedCount++
              }
            } else {
              const [created] = await db
                .insert(shoppingListItems)
                .values({
                  listId: targetList.id,
                  productId: isUuid(need.productId) ? need.productId : null,
                  assignedStoreId: isUuid(need.preferredStoreId) ? need.preferredStoreId : null,
                  sourceNeedKey: need.needKey,
                  sourceWeekStartDate: args.weekStart,
                  canonicalKey: need.canonicalKey,
                  name: need.name,
                  quantity: purchase.quantity,
                  unit: purchase.unit,
                  aisle: need.aisle,
                  estimatedPriceCents: purchase.estimatedPriceCents,
                  checked: false,
                  notes: purchase.notes,
                })
                .returning()
              if (created) {
                touchedItems.push(created)
                addedCount++
              }
            }
          }

          return {
            ok: true,
            listId: targetList.id,
            listTitle: targetList.title,
            addedCount,
            updatedCount,
            items: touchedItems,
            url: '/groceries',
          }
        },
        memExec,
      )
    },
  }

  const archiveProductCardTool: RegisteredTool = {
    name: 'archive_product_card',
    description:
      'Soft-archive a junk, duplicate, or test Product Card by productId (only household-owned or unverified products; removes from Meilisearch search index).',
    parameters: {
      type: 'object',
      properties: {
        productId: { type: 'string', description: 'UUID of the Product Card to archive' },
        reason: { type: 'string', description: 'Optional reason for archiving' },
      },
      required: ['productId'],
    },
    async execute(rawArgs, ctx) {
      const args = z
        .object({
          productId: z.string().min(1),
          reason: z.string().max(400).optional(),
        })
        .parse(rawArgs)

      const reason = args.reason?.trim() || 'Archived at user request'
      const now = new Date()

      const canArchive = (p: { householdId: string | null; verified: boolean; source: string }) => {
        if (p.householdId && ctx.householdId && p.householdId !== ctx.householdId) {
          return { allowed: false as const, error: 'Product not found.' }
        }
        const isHouseholdOwned = Boolean(p.householdId && (!ctx.householdId || p.householdId === ctx.householdId))
        const isProtectedGlobal =
          p.householdId === null &&
          p.verified &&
          (p.source === 'opennutrition' || p.source === 'usda' || p.source === 'openfoodfacts')
        if (!isHouseholdOwned && isProtectedGlobal) {
          return {
            allowed: false as const,
            error:
              'Cannot archive a verified global catalog product. Only household-owned or unverified product cards can be archived.',
          }
        }
        return { allowed: true as const }
      }

      const memFallback = ():
        | { ok: true; archivedId: string; name: string; brand: string | null; status: 'archived' }
        | { ok: false; error: string } => {
        const existing = ctx.dbRuntime.memory.products.get(args.productId)
        if (!existing) return { ok: false, error: `Product ${args.productId} not found.` }
        const check = canArchive(existing)
        if (!check.allowed) return { ok: false, error: check.error }
        ctx.dbRuntime.memory.products.set(existing.id, {
          ...existing,
          status: 'archived',
          quarantineReason: reason,
        })
        return {
          ok: true,
          archivedId: existing.id,
          name: existing.name,
          brand: existing.brand,
          status: 'archived',
        }
      }

      const res = await ctx.dbRuntime.runSafe<
        | { ok: true; archivedId: string; name: string; brand: string | null; status: 'archived' }
        | { ok: false; error: string }
      >(
        async (db) => {
          if (!isUuid(args.productId)) return memFallback()
          const [existing] = await db
            .select()
            .from(products)
            .where(eq(products.id, args.productId))
            .limit(1)
          if (!existing) return { ok: false, error: `Product ${args.productId} not found.` }
          const check = canArchive(existing)
          if (!check.allowed) return { ok: false, error: check.error }

          const [updated] = await db
            .update(products)
            .set({
              status: 'archived',
              quarantineReason: reason,
              updatedAt: now,
            })
            .where(eq(products.id, existing.id))
            .returning()
          if (!updated) return { ok: false, error: 'Failed to archive product card.' }

          const memRec = ctx.dbRuntime.memory.products.get(updated.id)
          if (memRec) {
            ctx.dbRuntime.memory.products.set(updated.id, {
              ...memRec,
              status: 'archived',
              quarantineReason: reason,
            })
          }
          return {
            ok: true,
            archivedId: updated.id,
            name: updated.name,
            brand: updated.brand ?? null,
            status: 'archived',
          }
        },
        memFallback,
      )

      if (res.ok && ctx.dbRuntime.meili) {
        void ctx.dbRuntime.meili
          .index(MEILI_INDEXES.products)
          .deleteDocument(res.archivedId)
          .catch(() => {})
      }

      return res
    },
  }

  const sendFamilyMessageTool: RegisteredTool = {
    name: 'send_family_message',
    description:
      'Send a note, meal idea, grocery request, or friendly nudge to a specific family member (matched by toMemberName or toMemberId) or broadcast to the whole family (toMemberName: "family"/"everyone" or omitted).',
    parameters: {
      type: 'object',
      properties: {
        toMemberName: {
          type: 'string',
          description:
            'Recipient family member name (case-insensitive substring match), or "family" / "everyone" / omitted to message the whole household',
        },
        toMemberId: {
          type: 'string',
          description: 'Optional exact recipient household member ID',
        },
        category: {
          type: 'string',
          enum: ['note', 'meal_idea', 'grocery', 'nudge'],
          description: 'Message category (default note)',
        },
        body: {
          type: 'string',
          description: 'Clear, friendly message text to deliver (max 2000 chars)',
        },
        linkedHref: {
          type: 'string',
          description: 'Optional internal Nomkin app route starting with "/" (e.g. "/meals", "/groceries", "/stores", "/log?date=...")',
        },
      },
      required: ['body'],
    },
    async execute(rawArgs, ctx) {
      const args = z
        .object({
          toMemberName: z.string().trim().max(120).optional(),
          toMemberId: z.string().trim().min(1).optional(),
          category: z.enum(['note', 'meal_idea', 'grocery', 'nudge']).default('note'),
          body: z.string().trim().min(1).max(2000),
          linkedHref: z
            .string()
            .trim()
            .max(500)
            .nullable()
            .optional()
            .transform((v) => (v && v.length > 0 ? v : null)),
        })
        .parse(rawArgs)

      if (args.linkedHref !== null && !isSafeInternalHref(args.linkedHref)) {
        return {
          ok: false,
          error: 'linkedHref must be a safe internal path starting with "/" (for example "/meals" or "/stores").',
        }
      }

      const senderUserId = ctx.userId?.trim() || null
      if (!senderUserId) {
        return {
          ok: false,
          error: 'You must be signed in to send a family message.',
        }
      }

      const effectiveHouseholdId = ctx.householdId ?? 'default-household'
      const members = await listHouseholdMembersForCtx(ctx, effectiveHouseholdId)
      const senderMember = members.find((m) => m.userId === senderUserId) ?? null

      let toMemberId: string | null = null
      let recipientName: string | null = null

      if (args.toMemberId) {
        const found = members.find((m) => m.id === args.toMemberId)
        if (!found) {
          return {
            ok: false,
            error: `Family member with ID "${args.toMemberId}" was not found in this household.`,
            availableMembers: members.map((m) => ({ id: m.id, displayName: m.displayName })),
          }
        }
        toMemberId = found.id
        recipientName = found.displayName
      } else if (args.toMemberName && args.toMemberName.trim().length > 0) {
        const needle = args.toMemberName.trim().toLowerCase()
        if (!BROADCAST_ALIASES.has(needle)) {
          const exact = members.filter((m) => m.displayName.trim().toLowerCase() === needle)
          const partial =
            exact.length > 0
              ? exact
              : members.filter((m) => {
                  const dn = m.displayName.trim().toLowerCase()
                  return dn.includes(needle) || needle.includes(dn)
                })
          if (partial.length === 0) {
            return {
              ok: false,
              error: `Could not find a family member matching "${args.toMemberName}".`,
              availableMembers: members.map((m) => m.displayName),
            }
          }
          if (partial.length > 1) {
            return {
              ok: false,
              error: `Multiple family members match "${args.toMemberName}" (${partial.map((m) => m.displayName).join(', ')}). Please clarify who should receive it.`,
              matches: partial.map((m) => ({ id: m.id, displayName: m.displayName })),
            }
          }
          toMemberId = partial[0]!.id
          recipientName = partial[0]!.displayName
        }
      }

      const now = new Date()
      const fromMemberId = senderMember?.id ?? null
      const fromUserId = senderUserId

      const saveInMemory = (): StoredFamilyMessageRecord => {
        const rec: StoredFamilyMessageRecord = {
          id: randomUUID(),
          householdId: effectiveHouseholdId,
          fromMemberId,
          toMemberId,
          fromUserId,
          senderKind: 'pip',
          category: args.category as FamilyMessageCategory,
          body: args.body,
          linkedHref: args.linkedHref,
          readAt: null,
          createdAt: now,
        }
        ctx.dbRuntime.memory.familyMessages.set(rec.id, rec)
        return rec
      }

      const saved = await ctx.dbRuntime.runSafe<StoredFamilyMessageRecord>(
        async (db) => {
          if (!isUuid(effectiveHouseholdId)) return saveInMemory()
          const [row] = await db
            .insert(familyMessages)
            .values({
              householdId: effectiveHouseholdId,
              fromMemberId: isUuid(fromMemberId) ? fromMemberId : null,
              toMemberId: isUuid(toMemberId) ? toMemberId : null,
              fromUserId: isUuid(fromUserId) ? fromUserId : null,
              senderKind: 'pip',
              category: args.category,
              body: args.body,
              linkedHref: args.linkedHref,
            })
            .returning()
          if (!row) throw new Error('Failed to save family message')
          const rec: StoredFamilyMessageRecord = {
            id: row.id,
            householdId: row.householdId,
            fromMemberId: row.fromMemberId ?? null,
            toMemberId: row.toMemberId ?? null,
            fromUserId: row.fromUserId ?? null,
            senderKind: row.senderKind,
            category: row.category,
            body: row.body,
            linkedHref: row.linkedHref ?? null,
            readAt: row.readAt ?? null,
            createdAt: row.createdAt,
          }
          ctx.dbRuntime.memory.familyMessages.set(rec.id, rec)
          return rec
        },
        saveInMemory,
      )

      const resolvedRecipientName = recipientName ?? 'Whole Family'
      const summary: Record<string, unknown> = {
        id: saved.id,
        messageId: saved.id,
        toMemberId: saved.toMemberId,
        toMemberName: resolvedRecipientName,
        fromMemberId: saved.fromMemberId,
        fromMemberName: senderMember?.displayName ?? 'Pip',
        senderKind: saved.senderKind,
        category: saved.category,
        body: saved.body,
        linkedHref: saved.linkedHref,
        createdAt: formatIsoInTimeZone(saved.createdAt, ctx.timeZone),
        sentAtLocal: formatLocalDateTimeInTimeZone(saved.createdAt, ctx.timeZone),
      }
      ctx.collectedFamilyMessages?.push(summary)

      return {
        ok: true,
        messageId: saved.id,
        toMemberId: saved.toMemberId,
        toMemberName: resolvedRecipientName,
        category: saved.category,
        body: saved.body,
        linkedHref: saved.linkedHref,
      }
    },
  }

  const getFamilyMessagesTool: RegisteredTool = {
    name: 'get_family_messages',
    description:
      'Fetch recent family messages: whole-family broadcasts, plus direct messages belonging to the signed-in user or the selected managed profile (addressed to or sent by them), including unread status and unreadCount.',
    parameters: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Max messages to return (default 20, max 50)' },
        unreadOnly: { type: 'boolean', description: 'Return only unread messages (default false)' },
      },
    },
    async execute(rawArgs, ctx) {
      const args = z
        .object({
          limit: z.number().int().min(1).max(50).default(20),
          unreadOnly: z.boolean().default(false),
        })
        .parse(rawArgs ?? {})

      const effectiveHouseholdId = ctx.householdId ?? 'default-household'
      const members = await listHouseholdMembersForCtx(ctx, effectiveHouseholdId)
      const memberNameById = new Map(members.map((m) => [m.id, m.displayName]))
      const myMemberId = resolveAuthorizedDirectMessageMemberId({
        members,
        requestedMemberId: ctx.memberId ?? null,
        userId: ctx.userId ?? null,
      })
      const myUserId = ctx.userId ?? null
      const isSharedHouseholdThread = ctx.conversationVisibility === 'household'

      const memFallback = (): StoredFamilyMessageRecord[] => {
        return [...ctx.dbRuntime.memory.familyMessages.values()]
          .filter((row) => {
            if (row.householdId !== effectiveHouseholdId) return false
            if (row.toMemberId === null) return true
            if (isSharedHouseholdThread) return false
            if (myMemberId && row.toMemberId === myMemberId) return true
            if (isFamilyMessageSentByCaller(row, { myMemberId, myUserId })) return true
            return false
          })
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
          .slice(0, args.limit)
      }

      const rows = await ctx.dbRuntime.runSafe<StoredFamilyMessageRecord[]>(
        async (db) => {
          if (!isUuid(effectiveHouseholdId)) return memFallback()
          const visibilityConds: SQL[] = [isNull(familyMessages.toMemberId)]
          if (!isSharedHouseholdThread) {
            if (isUuid(myMemberId)) {
              visibilityConds.push(eq(familyMessages.toMemberId, myMemberId))
              const fromMyMemberCond = and(
                eq(familyMessages.fromMemberId, myMemberId),
                isUuid(myUserId)
                  ? or(isNull(familyMessages.fromUserId), eq(familyMessages.fromUserId, myUserId))
                  : isNull(familyMessages.fromUserId),
              )
              if (fromMyMemberCond) visibilityConds.push(fromMyMemberCond)
            }
            if (isUuid(myUserId)) {
              visibilityConds.push(eq(familyMessages.fromUserId, myUserId))
            }
          }
          const dbRows = await db
            .select()
            .from(familyMessages)
            .where(and(eq(familyMessages.householdId, effectiveHouseholdId), or(...visibilityConds)))
            .orderBy(desc(familyMessages.createdAt))
            .limit(args.limit)

          return dbRows.map((row) => ({
            id: row.id,
            householdId: row.householdId,
            fromMemberId: row.fromMemberId ?? null,
            toMemberId: row.toMemberId ?? null,
            fromUserId: row.fromUserId ?? null,
            senderKind: row.senderKind,
            category: row.category,
            body: row.body,
            linkedHref: row.linkedHref ?? null,
            readAt: row.readAt ?? null,
            createdAt: row.createdAt,
          }))
        },
        memFallback,
      )

      const enriched = rows.map((row) => {
        const senderName = row.fromMemberId
          ? (memberNameById.get(row.fromMemberId) ?? (row.senderKind === 'pip' ? 'Pip' : 'Family'))
          : row.senderKind === 'pip'
            ? 'Pip'
            : 'Family'
        const toMemberName = row.toMemberId
          ? (memberNameById.get(row.toMemberId) ?? 'Family Member')
          : 'Whole Family'
        const isMine = isFamilyMessageSentByCaller(row, { myMemberId, myUserId })
        const isUnread = !isMine && !row.readAt
        return {
          id: row.id,
          senderName,
          fromMemberId: row.fromMemberId,
          toMemberId: row.toMemberId,
          toMemberName,
          senderKind: row.senderKind,
          category: row.category,
          body: row.body,
          linkedHref: row.linkedHref,
          isMine,
          isUnread,
          readAt: row.readAt ? formatIsoInTimeZone(row.readAt, ctx.timeZone) : null,
          createdAt: formatIsoInTimeZone(row.createdAt, ctx.timeZone),
          sentAtLocal: formatLocalDateTimeInTimeZone(row.createdAt, ctx.timeZone),
        }
      })

      const unreadCount = enriched.filter((m) => m.isUnread).length
      const visible = args.unreadOnly ? enriched.filter((m) => m.isUnread) : enriched

      return {
        ok: true,
        count: visible.length,
        unreadCount,
        messages: visible,
      }
    },
  }

  const markFamilyMessageReadTool: RegisteredTool = {
    name: 'mark_family_message_read',
    description:
      'Mark a specific family message (by messageId) or all unread whole-family broadcasts and direct messages belonging to the signed-in user or the selected managed profile as read.',
    parameters: {
      type: 'object',
      properties: {
        messageId: {
          type: 'string',
          description: 'Optional specific message ID to mark read; omit to mark all unread messages read',
        },
        markAll: {
          type: 'boolean',
          description:
            'Mark all unread whole-family broadcasts and direct messages belonging to the signed-in user or the selected managed profile as read',
        },
      },
    },
    async execute(rawArgs, ctx) {
      const args = z
        .object({
          messageId: z.string().trim().min(1).optional(),
          markAll: z.boolean().optional(),
        })
        .parse(rawArgs ?? {})

      const effectiveHouseholdId = ctx.householdId ?? 'default-household'
      const members = await listHouseholdMembersForCtx(ctx, effectiveHouseholdId)
      const myMemberId = resolveAuthorizedDirectMessageMemberId({
        members,
        requestedMemberId: ctx.memberId ?? null,
        userId: ctx.userId ?? null,
      })
      const myUserId = ctx.userId ?? null
      const isSharedHouseholdThread = ctx.conversationVisibility === 'household'
      const now = new Date()

      const canMarkRow = (row: StoredFamilyMessageRecord): boolean => {
        if (row.householdId !== effectiveHouseholdId) return false
        const isBroadcast = row.toMemberId === null
        const isRecipient = !isSharedHouseholdThread && myMemberId !== null && row.toMemberId === myMemberId
        if (!isBroadcast && !isRecipient) return false
        const isMine = isFamilyMessageSentByCaller(row, { myMemberId, myUserId })
        if (!args.messageId && isMine) return false
        return true
      }

      const memFallback = (): string[] => {
        const markedIds: string[] = []
        for (const [id, row] of ctx.dbRuntime.memory.familyMessages.entries()) {
          if (args.messageId && id !== args.messageId) continue
          if (!canMarkRow(row)) continue
          if (row.readAt && !args.messageId) continue
          ctx.dbRuntime.memory.familyMessages.set(id, { ...row, readAt: now })
          markedIds.push(id)
        }
        return markedIds
      }

      const markedIds = await ctx.dbRuntime.runSafe<string[]>(
        async (db) => {
          if (!isUuid(effectiveHouseholdId) || (args.messageId && !isUuid(args.messageId))) {
            return memFallback()
          }

          if (args.messageId) {
            const [existing] = await db
              .select()
              .from(familyMessages)
              .where(
                and(
                  eq(familyMessages.id, args.messageId),
                  eq(familyMessages.householdId, effectiveHouseholdId),
                ),
              )
              .limit(1)
            if (!existing) return []
            const rec: StoredFamilyMessageRecord = {
              id: existing.id,
              householdId: existing.householdId,
              fromMemberId: existing.fromMemberId ?? null,
              toMemberId: existing.toMemberId ?? null,
              fromUserId: existing.fromUserId ?? null,
              senderKind: existing.senderKind,
              category: existing.category,
              body: existing.body,
              linkedHref: existing.linkedHref ?? null,
              readAt: existing.readAt ?? null,
              createdAt: existing.createdAt,
            }
            if (!canMarkRow(rec)) return []
            await db
              .update(familyMessages)
              .set({ readAt: now })
              .where(eq(familyMessages.id, existing.id))
            const mem = ctx.dbRuntime.memory.familyMessages.get(existing.id)
            if (mem) ctx.dbRuntime.memory.familyMessages.set(existing.id, { ...mem, readAt: now })
            return [existing.id]
          }

          const recipientConds: SQL[] = [isNull(familyMessages.toMemberId)]
          if (!isSharedHouseholdThread && isUuid(myMemberId)) {
            recipientConds.push(eq(familyMessages.toMemberId, myMemberId))
          }
          const candidates = await db
            .select()
            .from(familyMessages)
            .where(
              and(
                eq(familyMessages.householdId, effectiveHouseholdId),
                isNull(familyMessages.readAt),
                or(...recipientConds),
              ),
            )

          const toMark = candidates
            .filter(
              (row) =>
                !isFamilyMessageSentByCaller(row, {
                  myMemberId: isUuid(myMemberId) ? myMemberId : null,
                  myUserId: isUuid(myUserId) ? myUserId : null,
                }),
            )
            .map((r) => r.id)

          if (toMark.length === 0) return []
          await db
            .update(familyMessages)
            .set({ readAt: now })
            .where(and(eq(familyMessages.householdId, effectiveHouseholdId), inArray(familyMessages.id, toMark)))

          for (const id of toMark) {
            const mem = ctx.dbRuntime.memory.familyMessages.get(id)
            if (mem) ctx.dbRuntime.memory.familyMessages.set(id, { ...mem, readAt: now })
          }
          return toMark
        },
        memFallback,
      )

      if (args.messageId && markedIds.length === 0) {
        return {
          ok: false,
          markedCount: 0,
          markedIds: [],
          error: `Family message ${args.messageId} not found or not addressed to you.`,
        }
      }

      return {
        ok: true,
        markedCount: markedIds.length,
        markedIds,
      }
    },
  }

  return {
    get_household_overview: getHouseholdOverviewTool,
    update_member_targets: updateMemberTargetsTool,
    get_meal_plan: getMealPlanTool,
    get_meal_plan_needs: getMealPlanNeedsTool,
    get_shopping_lists: getShoppingListsTool,
    add_to_shopping_list: addToShoppingListTool,
    archive_product_card: archiveProductCardTool,
    send_family_message: sendFamilyMessageTool,
    get_family_messages: getFamilyMessagesTool,
    mark_family_message_read: markFamilyMessageReadTool,
  }
}
