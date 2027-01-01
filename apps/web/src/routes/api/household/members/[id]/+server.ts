import type { RequestHandler } from './$types'
import { householdMembers, users } from '@meal-plan/db'
import {
  DiabetesProfileSchema,
  DietaryInstructionsSchema,
  normalizeDiabetesProfile,
  sanitizeDietaryInstructions,
} from '@meal-plan/domain'
import { and, eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold, requireHouseholdAdmin } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import {
  generateMemberDietaryInstructions,
  haveDietaryInputsChanged,
  syncDailyTargetLimitsInDietaryInstructions,
} from '$lib/server/dietary-instructions'
import { OptionalMemberEmailSchema, computeMemberTargets } from '$lib/server/family'
import { ApiError, apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'
import { householdScope } from '$lib/server/providers'

const CustomTargetOverridesSchema = z.object({
  dailyCalorieTarget: z.number().int().min(1200).max(10000).nullable().optional(),
  dailyProteinTargetG: z.number().int().positive().max(600).nullable().optional(),
  dailyCarbsTargetG: z.number().int().positive().max(1200).nullable().optional(),
  dailyFatTargetG: z.number().int().positive().max(400).nullable().optional(),
  dailyFiberTargetG: z.number().int().positive().max(150).nullable().optional(),
})

const UpdateMemberSchema = z.object({
  displayName: z.string().trim().min(1).max(100).optional(),
  pendingEmail: OptionalMemberEmailSchema,
  role: z.enum(['owner', 'adult', 'child']).optional(),
  isManagedProfile: z.boolean().optional(),
  birthYear: z.number().int().min(1900).max(new Date().getFullYear()).nullable().optional(),
  birthDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'birthDate must be YYYY-MM-DD').nullable().optional(),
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
  diabetesProfileJson: DiabetesProfileSchema.nullable().optional(),
  dietaryInstructionsJson: DietaryInstructionsSchema.nullable().optional(),
  regenerateDietaryInstructions: z.boolean().optional(),
  recalculateTargets: z.boolean().optional(),
})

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
    const computed = computeMemberTargets({
      ...member,
      bodyFatPct: member.bodyFatPct,
      birthDate: member.birthDate,
    })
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
      body.birthDate !== undefined ||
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

    const computed = computeMemberTargets(
      {
        role: body.role ?? existing.role,
        birthYear: body.birthYear !== undefined ? body.birthYear : existing.birthYear,
        birthDate: body.birthDate !== undefined ? body.birthDate : existing.birthDate,
        sex: body.sex ?? existing.sex,
        heightCm: body.heightCm !== undefined ? body.heightCm : existing.heightCm,
        weightKg: body.weightKg !== undefined ? body.weightKg : existing.weightKg,
        bodyFatPct: body.bodyFatPct !== undefined ? body.bodyFatPct : existing.bodyFatPct,
        activityLevel: body.activityLevel ?? existing.activityLevel,
        goalKind: body.goalKind ?? existing.goalKind,
        dailyCalorieTarget:
          explicitCal !== undefined
            ? explicitCal
            : biometricsChanged
              ? undefined
              : existing.dailyCalorieTarget,
        dailyProteinTargetG:
          explicitProtein !== undefined
            ? explicitProtein
            : biometricsChanged
              ? undefined
              : existing.dailyProteinTargetG,
        dailyCarbsTargetG:
          explicitCarbs !== undefined
            ? explicitCarbs
            : biometricsChanged
              ? undefined
              : existing.dailyCarbsTargetG,
        dailyFatTargetG:
          explicitFat !== undefined
            ? explicitFat
            : biometricsChanged
              ? undefined
              : existing.dailyFatTargetG,
        dailyFiberTargetG:
          explicitFiber !== undefined
            ? explicitFiber
            : biometricsChanged
              ? undefined
              : existing.dailyFiberTargetG,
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
    if (body.birthDate !== undefined) updates.birthDate = body.birthDate
    if (body.sex !== undefined) updates.sex = body.sex
    if (body.heightCm !== undefined) updates.heightCm = body.heightCm
    if (body.weightKg !== undefined) updates.weightKg = body.weightKg
    if (computed.isPediatric) {
      updates.bodyFatPct = null
    } else if (body.bodyFatPct !== undefined) {
      updates.bodyFatPct = body.bodyFatPct
    }
    if (body.activityLevel !== undefined) updates.activityLevel = body.activityLevel
    if (body.allergies !== undefined) updates.allergies = body.allergies
    if (body.dislikes !== undefined) updates.dislikes = body.dislikes
    if (body.medicalNotes !== undefined) updates.medicalNotes = body.medicalNotes
    if (body.dietaryPreferences !== undefined) updates.dietaryPreferences = body.dietaryPreferences
    if (body.diabetesProfileJson !== undefined) {
      updates.diabetesProfileJson =
        body.diabetesProfileJson === null
          ? null
          : normalizeDiabetesProfile(body.diabetesProfileJson)
    }

    if (biometricsChanged || explicitTargetsProvided || computed.isPediatric) {
      updates.dailyCalorieTarget = computed.dailyCalorieTarget
      updates.dailyProteinTargetG = computed.dailyProteinTargetG
      updates.dailyCarbsTargetG = computed.dailyCarbsTargetG
      updates.dailyFatTargetG = computed.dailyFatTargetG
      updates.dailyFiberTargetG = computed.dailyFiberTargetG
    }

    const dietaryInputsChanged = haveDietaryInputsChanged(existing, {
      role: updates.role ?? existing.role,
      goalKind: updates.goalKind ?? existing.goalKind,
      birthYear: body.birthYear !== undefined ? body.birthYear : existing.birthYear,
      birthDate: body.birthDate !== undefined ? body.birthDate : existing.birthDate,
      allergies: body.allergies,
      dislikes: body.dislikes,
      medicalNotes: body.medicalNotes,
      dietaryPreferences: body.dietaryPreferences,
      diabetesProfileJson: body.diabetesProfileJson,
      recalculateTargets: body.recalculateTargets,
      customTargetOverrides: body.customTargetOverrides,
      dailyCalorieTarget: body.dailyCalorieTarget,
      dailyProteinTargetG: body.dailyProteinTargetG,
      dailyCarbsTargetG: body.dailyCarbsTargetG,
      dailyFiberTargetG: body.dailyFiberTargetG,
    })

    const mergedMemberForDietary = {
      role: updates.role ?? existing.role,
      isManagedProfile: updates.isManagedProfile ?? existing.isManagedProfile,
      goalKind: updates.goalKind ?? existing.goalKind,
      birthYear: updates.birthYear !== undefined ? updates.birthYear : existing.birthYear,
      dailyCalorieTarget:
        updates.dailyCalorieTarget !== undefined
          ? updates.dailyCalorieTarget
          : existing.dailyCalorieTarget,
      dailyProteinTargetG:
        updates.dailyProteinTargetG !== undefined
          ? updates.dailyProteinTargetG
          : existing.dailyProteinTargetG,
      dailyCarbsTargetG:
        updates.dailyCarbsTargetG !== undefined
          ? updates.dailyCarbsTargetG
          : existing.dailyCarbsTargetG,
      dailyFatTargetG:
        updates.dailyFatTargetG !== undefined
          ? updates.dailyFatTargetG
          : existing.dailyFatTargetG,
      dailyFiberTargetG:
        updates.dailyFiberTargetG !== undefined
          ? updates.dailyFiberTargetG
          : existing.dailyFiberTargetG,
      allergies: updates.allergies ?? existing.allergies,
      dislikes: updates.dislikes ?? existing.dislikes,
      medicalNotes: updates.medicalNotes ?? existing.medicalNotes,
      dietaryPreferences: updates.dietaryPreferences ?? existing.dietaryPreferences,
      diabetesProfileJson:
        updates.diabetesProfileJson !== undefined
          ? updates.diabetesProfileJson
          : existing.diabetesProfileJson,
    }

    const computedDailyTargetsChanged =
      mergedMemberForDietary.dailyCalorieTarget !== existing.dailyCalorieTarget ||
      mergedMemberForDietary.dailyProteinTargetG !== existing.dailyProteinTargetG ||
      mergedMemberForDietary.dailyCarbsTargetG !== existing.dailyCarbsTargetG ||
      mergedMemberForDietary.dailyFiberTargetG !== existing.dailyFiberTargetG

    if (body.dietaryInstructionsJson != null && !body.regenerateDietaryInstructions) {
      updates.dietaryInstructionsJson = sanitizeDietaryInstructions(body.dietaryInstructionsJson)
    } else if (
      body.regenerateDietaryInstructions === true ||
      body.dietaryInstructionsJson === null ||
      dietaryInputsChanged
    ) {
      updates.dietaryInstructionsJson = await generateMemberDietaryInstructions({
        householdId,
        scope: householdScope(householdId),
        member: mergedMemberForDietary,
        existingInstructions:
          body.dietaryInstructionsJson === null
            ? null
            : (existing.dietaryInstructionsJson ?? null),
      })
    } else if (existing.dietaryInstructionsJson != null && computedDailyTargetsChanged) {
      updates.dietaryInstructionsJson = syncDailyTargetLimitsInDietaryInstructions(
        existing.dietaryInstructionsJson,
        mergedMemberForDietary,
      )
    }

    if (body.pendingEmail !== undefined && !existing.userId) {
      const normalized = body.pendingEmail ? body.pendingEmail.toLowerCase() : null
      if (normalized) {
        const [matchingUser] = await db
          .select({ id: users.id, emailVerified: users.emailVerified })
          .from(users)
          .where(sql`lower(${users.email}) = ${normalized}`)
          .limit(1)
        if (matchingUser && matchingUser.emailVerified) {
          const alreadyInHousehold = await db
            .select({ id: householdMembers.id })
            .from(householdMembers)
            .where(
              and(
                eq(householdMembers.householdId, householdId),
                eq(householdMembers.userId, matchingUser.id),
              ),
            )
            .limit(1)
          if (alreadyInHousehold.length === 0) {
            updates.userId = matchingUser.id
            updates.pendingEmail = null
          } else {
            updates.pendingEmail = normalized
          }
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
