import type { RequestHandler } from './$types'
import { householdMembers, users } from '@meal-plan/db'
import { calculateDailyTargets, type ActivityLevel, type GoalKind } from '@meal-plan/domain'
import { and, eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold, requireHouseholdAdmin } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'

const CustomTargetOverridesSchema = z.object({
  dailyCalorieTarget: z.number().int().min(1200).max(10000).nullable().optional(),
  dailyProteinTargetG: z.number().int().positive().max(600).nullable().optional(),
  dailyCarbsTargetG: z.number().int().positive().max(1200).nullable().optional(),
  dailyFatTargetG: z.number().int().positive().max(400).nullable().optional(),
  dailyFiberTargetG: z.number().int().positive().max(150).nullable().optional(),
})

const UpdateMemberSchema = z.object({
  displayName: z.string().trim().min(1).max(100).optional(),
  pendingEmail: z.string().trim().email().nullable().optional(),
  role: z.enum(['owner', 'adult', 'child']).optional(),
  isManagedProfile: z.boolean().optional(),
  birthYear: z.number().int().min(1900).max(new Date().getFullYear()).nullable().optional(),
  sex: z.enum(['male', 'female', 'unspecified']).optional(),
  heightCm: z.number().positive().max(260).nullable().optional(),
  weightKg: z.number().positive().max(400).nullable().optional(),
  bodyFatPct: z.number().min(3).max(60).nullable().optional(),
  activityLevel: z.enum(['sedentary', 'light', 'moderate', 'active', 'very_active']).optional(),
  goalKind: z
    .enum(['lose_slow', 'lose_moderate', 'maintain', 'lean_gain', 'child_growth'])
    .optional(),
  dailyCalorieTarget: z.number().int().positive().max(10000).nullable().optional(),
  dailyProteinTargetG: z.number().int().positive().max(600).nullable().optional(),
  dailyCarbsTargetG: z.number().int().positive().max(1200).nullable().optional(),
  dailyFatTargetG: z.number().int().positive().max(400).nullable().optional(),
  dailyFiberTargetG: z.number().int().positive().max(150).nullable().optional(),
  customTargetOverrides: CustomTargetOverridesSchema.nullable().optional(),
  allergies: z.array(z.string().trim().min(1)).optional(),
  dislikes: z.array(z.string().trim().min(1)).optional(),
  medicalNotes: z.array(z.string().trim().min(1)).optional(),
  dietaryPreferences: z.array(z.string().trim().min(1)).optional(),
  recalculateTargets: z.boolean().optional(),
})

function computeClinicalMemberTargets(
  draft: {
    role: 'owner' | 'adult' | 'child'
    birthYear?: number | null
    sex?: 'male' | 'female' | 'unspecified' | null
    heightCm?: number | null
    weightKg?: number | null
    bodyFatPct?: number | null
    activityLevel?: ActivityLevel | null
    goalKind?: GoalKind | null
    dailyCalorieTarget?: number | null
    dailyProteinTargetG?: number | null
    dailyCarbsTargetG?: number | null
    dailyFatTargetG?: number | null
    dailyFiberTargetG?: number | null
  },
  opts?: { preserveExplicitAdultTargets?: boolean },
) {
  const currentYear = new Date().getFullYear()
  const rawAge =
    typeof draft.birthYear === 'number' && draft.birthYear > 1900 && draft.birthYear <= currentYear
      ? currentYear - draft.birthYear
      : null

  const isPediatric =
    draft.role === 'child' ||
    draft.goalKind === 'child_growth' ||
    (rawAge !== null && rawAge < 18)

  const effectiveRole: 'owner' | 'adult' | 'child' =
    isPediatric && draft.role !== 'owner' ? 'child' : draft.role

  const effectiveGoalKind: GoalKind = isPediatric
    ? 'child_growth'
    : (draft.goalKind ?? 'maintain')

  const ageYears = rawAge ?? (isPediatric ? 8 : 34)
  const heightCm = draft.heightCm && draft.heightCm > 40 ? draft.heightCm : isPediatric ? 128 : 172
  const weightKg = draft.weightKg && draft.weightKg > 8 ? draft.weightKg : isPediatric ? 27 : 75
  const sex = draft.sex ?? 'unspecified'
  const activityLevel: ActivityLevel = draft.activityLevel ?? 'moderate'

  const targetCalculation = calculateDailyTargets({
    ageYears,
    sex,
    heightCm,
    weightKg,
    bodyFatPct: draft.bodyFatPct ?? null,
    activityLevel,
    goal: effectiveGoalKind,
    isChild: isPediatric,
  })

  const preserveAdult = Boolean(opts?.preserveExplicitAdultTargets) && !isPediatric

  return {
    effectiveRole,
    effectiveGoalKind,
    isPediatric,
    targetCalculation,
    dailyCalorieTarget:
      preserveAdult && typeof draft.dailyCalorieTarget === 'number' && draft.dailyCalorieTarget >= 1200
        ? Math.round(draft.dailyCalorieTarget)
        : targetCalculation.dailyCalories,
    dailyProteinTargetG:
      preserveAdult && typeof draft.dailyProteinTargetG === 'number' && draft.dailyProteinTargetG > 0
        ? Math.round(draft.dailyProteinTargetG)
        : targetCalculation.proteinG,
    dailyCarbsTargetG:
      preserveAdult && typeof draft.dailyCarbsTargetG === 'number' && draft.dailyCarbsTargetG > 0
        ? Math.round(draft.dailyCarbsTargetG)
        : targetCalculation.carbsG,
    dailyFatTargetG:
      preserveAdult && typeof draft.dailyFatTargetG === 'number' && draft.dailyFatTargetG > 0
        ? Math.round(draft.dailyFatTargetG)
        : targetCalculation.fatG,
    dailyFiberTargetG:
      preserveAdult && typeof draft.dailyFiberTargetG === 'number' && draft.dailyFiberTargetG > 0
        ? Math.round(draft.dailyFiberTargetG)
        : targetCalculation.fiberG,
  }
}

export const GET: RequestHandler = async ({ locals, params }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid member ID')

    const [member] = await getDb()
      .select()
      .from(householdMembers)
      .where(and(eq(householdMembers.id, params.id), eq(householdMembers.householdId, householdId)))
      .limit(1)

    if (!member) throw new ApiError(404, 'Member not found')
    const computed = computeClinicalMemberTargets(member)
    return apiOk({ member, targetCalculation: computed.targetCalculation })
  } catch (err) {
    return handleApiError(err, 'GET /api/household/members/[id]')
  }
}

export const PATCH: RequestHandler = async ({ locals, params, request }) => {
  try {
    const { householdId } = await requireHouseholdAdmin(locals)
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid member ID')
    const body = await parseJsonBody(request, UpdateMemberSchema)
    const db = getDb()

    const [existing] = await db
      .select()
      .from(householdMembers)
      .where(and(eq(householdMembers.id, params.id), eq(householdMembers.householdId, householdId)))
      .limit(1)

    if (!existing) throw new ApiError(404, 'Member not found')

    const resetToFormula = Boolean(body.recalculateTargets) || body.customTargetOverrides === null
    const overrides = body.customTargetOverrides ?? null

    const biometricsChanged =
      body.role !== undefined ||
      body.birthYear !== undefined ||
      body.sex !== undefined ||
      body.heightCm !== undefined ||
      body.weightKg !== undefined ||
      body.bodyFatPct !== undefined ||
      body.activityLevel !== undefined ||
      body.goalKind !== undefined ||
      resetToFormula

    const explicitCal =
      overrides?.dailyCalorieTarget !== undefined
        ? overrides.dailyCalorieTarget
        : body.dailyCalorieTarget
    const explicitProtein =
      overrides?.dailyProteinTargetG !== undefined
        ? overrides.dailyProteinTargetG
        : body.dailyProteinTargetG
    const explicitCarbs =
      overrides?.dailyCarbsTargetG !== undefined
        ? overrides.dailyCarbsTargetG
        : body.dailyCarbsTargetG
    const explicitFat =
      overrides?.dailyFatTargetG !== undefined ? overrides.dailyFatTargetG : body.dailyFatTargetG
    const explicitFiber =
      overrides?.dailyFiberTargetG !== undefined
        ? overrides.dailyFiberTargetG
        : body.dailyFiberTargetG

    const explicitTargetsProvided =
      !resetToFormula &&
      (explicitCal !== undefined ||
        explicitProtein !== undefined ||
        explicitCarbs !== undefined ||
        explicitFat !== undefined ||
        explicitFiber !== undefined)

    const computed = computeClinicalMemberTargets(
      {
        role: body.role ?? existing.role,
        birthYear: body.birthYear !== undefined ? body.birthYear : existing.birthYear,
        sex: body.sex ?? existing.sex,
        heightCm: body.heightCm !== undefined ? body.heightCm : existing.heightCm,
        weightKg: body.weightKg !== undefined ? body.weightKg : existing.weightKg,
        bodyFatPct: body.bodyFatPct ?? null,
        activityLevel: body.activityLevel ?? existing.activityLevel,
        goalKind: body.goalKind ?? existing.goalKind,
        dailyCalorieTarget:
          explicitCal !== undefined ? explicitCal : existing.dailyCalorieTarget,
        dailyProteinTargetG:
          explicitProtein !== undefined ? explicitProtein : existing.dailyProteinTargetG,
        dailyCarbsTargetG:
          explicitCarbs !== undefined ? explicitCarbs : existing.dailyCarbsTargetG,
        dailyFatTargetG:
          explicitFat !== undefined ? explicitFat : existing.dailyFatTargetG,
        dailyFiberTargetG:
          explicitFiber !== undefined ? explicitFiber : existing.dailyFiberTargetG,
      },
      {
        preserveExplicitAdultTargets: !resetToFormula && (!biometricsChanged || explicitTargetsProvided),
      },
    )

    const updates: Partial<typeof householdMembers.$inferInsert> = {
      updatedAt: new Date(),
      role: computed.effectiveRole,
      goalKind: computed.effectiveGoalKind,
    }

    if (body.displayName !== undefined) updates.displayName = body.displayName
    if (body.isManagedProfile !== undefined) updates.isManagedProfile = body.isManagedProfile
    if (body.birthYear !== undefined) updates.birthYear = body.birthYear
    if (body.sex !== undefined) updates.sex = body.sex
    if (body.heightCm !== undefined) updates.heightCm = body.heightCm
    if (body.weightKg !== undefined) updates.weightKg = body.weightKg
    if (body.activityLevel !== undefined) updates.activityLevel = body.activityLevel
    if (body.allergies !== undefined) updates.allergies = body.allergies
    if (body.dislikes !== undefined) updates.dislikes = body.dislikes
    if (body.medicalNotes !== undefined) updates.medicalNotes = body.medicalNotes
    if (body.dietaryPreferences !== undefined) updates.dietaryPreferences = body.dietaryPreferences

    if (biometricsChanged || explicitTargetsProvided || computed.isPediatric) {
      updates.dailyCalorieTarget = computed.dailyCalorieTarget
      updates.dailyProteinTargetG = computed.dailyProteinTargetG
      updates.dailyCarbsTargetG = computed.dailyCarbsTargetG
      updates.dailyFatTargetG = computed.dailyFatTargetG
      updates.dailyFiberTargetG = computed.dailyFiberTargetG
    }

    if (body.pendingEmail !== undefined && !existing.userId) {
      const normalized = body.pendingEmail ? body.pendingEmail.toLowerCase() : null
      if (normalized) {
        const [matchingUser] = await db
          .select({ id: users.id })
          .from(users)
          .where(sql`lower(${users.email}) = ${normalized}`)
          .limit(1)
        if (matchingUser) {
          updates.userId = matchingUser.id
          updates.pendingEmail = null
        } else {
          updates.pendingEmail = normalized
        }
      } else {
        updates.pendingEmail = null
      }
    }

    const [updated] = await db
      .update(householdMembers)
      .set(updates)
      .where(and(eq(householdMembers.id, params.id), eq(householdMembers.householdId, householdId)))
      .returning()

    return apiOk({
      member: updated,
      targetCalculation: computed.targetCalculation,
    })
  } catch (err) {
    return handleApiError(err, 'PATCH /api/household/members/[id]')
  }
}

export const DELETE: RequestHandler = async ({ locals, params }) => {
  try {
    const { user, householdId } = await requireHouseholdAdmin(locals)
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid member ID')
    const db = getDb()

    const [target] = await db
      .select()
      .from(householdMembers)
      .where(and(eq(householdMembers.id, params.id), eq(householdMembers.householdId, householdId)))
      .limit(1)

    if (!target) throw new ApiError(404, 'Member not found')

    if (target.role === 'owner' && target.userId === user.id) {
      const owners = await db
        .select({ id: householdMembers.id })
        .from(householdMembers)
        .where(and(eq(householdMembers.householdId, householdId), eq(householdMembers.role, 'owner')))
      if (owners.length <= 1) {
        throw new ApiError(400, 'Cannot remove the sole household owner')
      }
    }

    await db
      .delete(householdMembers)
      .where(and(eq(householdMembers.id, params.id), eq(householdMembers.householdId, householdId)))

    return apiOk({ deletedId: params.id })
  } catch (err) {
    return handleApiError(err, 'DELETE /api/household/members/[id]')
  }
}
