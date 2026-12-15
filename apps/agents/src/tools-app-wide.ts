import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq, gte, inArray, isNull, lte, or, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import {
  MEILI_INDEXES,
  familyMessages,
  householdMembers,
  households,
  localStores,
  mealPlanEntries,
  products,
  recipes,
  shoppingListItems,
  shoppingLists,
  type FamilyMessageCategory,
} from '@meal-plan/db'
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
import type { RegisteredTool, ToolExecutionContext } from './tools'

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
  if (member.role === 'child' || member.isManagedProfile || member.goalKind === 'child_growth') {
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
  }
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
            }
          : null,
        members: data.members.map((m) => ({
          id: m.id,
          displayName: m.displayName,
          role: m.role,
          isManagedProfile: m.isManagedProfile,
          hasAccount: Boolean(m.userId),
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
              recipeId: e.recipeId,
              notes: e.notes,
              memberPortions: e.memberPortionsJson,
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
                    url: `/meals?recipe=${encodeURIComponent(rec.id)}`,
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
              recipeId: entry.recipeId ?? null,
              notes: entry.notes ?? null,
              memberPortions: entry.memberPortionsJson ?? {},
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
                    url: `/meals?recipe=${encodeURIComponent(recipe.id)}`,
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
        url: '/stores',
      }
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
          description: 'Optional internal Nomkin app route starting with "/" (e.g. "/meals", "/stores", "/log?date=...")',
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

      const effectiveHouseholdId = ctx.householdId ?? 'default-household'
      const members = await listHouseholdMembersForCtx(ctx, effectiveHouseholdId)
      const senderMember =
        (ctx.memberId ? members.find((m) => m.id === ctx.memberId) : null) ??
        (ctx.userId ? members.find((m) => m.userId === ctx.userId) : null) ??
        null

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
      const fromMemberId = senderMember?.id ?? ctx.memberId ?? null
      const fromUserId = ctx.userId ?? null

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
      'Fetch recent family messages visible to the active member (addressed to them, broadcast to the whole family, or sent by them), including unread status and unreadCount.',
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
      const myMemberId =
        ctx.memberId ?? (ctx.userId ? members.find((m) => m.userId === ctx.userId)?.id ?? null : null)
      const myUserId = ctx.userId ?? null

      const memFallback = (): StoredFamilyMessageRecord[] => {
        return [...ctx.dbRuntime.memory.familyMessages.values()]
          .filter((row) => {
            if (row.householdId !== effectiveHouseholdId) return false
            if (row.toMemberId === null) return true
            if (myMemberId && (row.toMemberId === myMemberId || row.fromMemberId === myMemberId)) return true
            if (myUserId && row.fromUserId === myUserId) return true
            return false
          })
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
          .slice(0, args.limit)
      }

      const rows = await ctx.dbRuntime.runSafe<StoredFamilyMessageRecord[]>(
        async (db) => {
          if (!isUuid(effectiveHouseholdId)) return memFallback()
          const visibilityConds: SQL[] = [isNull(familyMessages.toMemberId)]
          if (isUuid(myMemberId)) {
            visibilityConds.push(eq(familyMessages.toMemberId, myMemberId))
            visibilityConds.push(eq(familyMessages.fromMemberId, myMemberId))
          }
          if (isUuid(myUserId)) {
            visibilityConds.push(eq(familyMessages.fromUserId, myUserId))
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
        const isMine =
          (myUserId !== null && row.fromUserId === myUserId) ||
          (myMemberId !== null && row.fromMemberId === myMemberId)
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
      'Mark a specific family message (by messageId) or all unread family messages addressed to the active member as read.',
    parameters: {
      type: 'object',
      properties: {
        messageId: {
          type: 'string',
          description: 'Optional specific message ID to mark read; omit to mark all unread messages read',
        },
        markAll: {
          type: 'boolean',
          description: 'Mark all unread messages addressed to the active member as read',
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
      const myMemberId = ctx.memberId ?? null
      const myUserId = ctx.userId ?? null
      const now = new Date()

      const canMarkRow = (row: StoredFamilyMessageRecord): boolean => {
        if (row.householdId !== effectiveHouseholdId) return false
        const isBroadcast = row.toMemberId === null
        const isRecipient = myMemberId !== null && row.toMemberId === myMemberId
        if (!isBroadcast && !isRecipient) return false
        const isMine =
          (myUserId !== null && row.fromUserId === myUserId) ||
          (myMemberId !== null && row.fromMemberId === myMemberId)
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
          if (isUuid(myMemberId)) {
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
            .filter((row) => {
              const isMine =
                (isUuid(myUserId) && row.fromUserId === myUserId) ||
                (isUuid(myMemberId) && row.fromMemberId === myMemberId)
              return !isMine
            })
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
    get_shopping_lists: getShoppingListsTool,
    archive_product_card: archiveProductCardTool,
    send_family_message: sendFamilyMessageTool,
    get_family_messages: getFamilyMessagesTool,
    mark_family_message_read: markFamilyMessageReadTool,
  }
}
