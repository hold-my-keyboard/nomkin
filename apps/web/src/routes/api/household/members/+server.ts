import type { RequestHandler } from './$types'
import { householdMembers, users } from '@meal-plan/db'
import {
  DiabetesProfileSchema,
  DietaryInstructionsSchema,
  normalizeDiabetesProfile,
  sanitizeDietaryInstructions,
} from '@meal-plan/domain'
import { and, asc, eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold, requireHouseholdAdmin } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { generateMemberDietaryInstructions } from '$lib/server/dietary-instructions'
import { OptionalMemberEmailSchema, computeMemberTargets } from '$lib/server/family'
import { apiOk, handleApiError, parseJsonBody } from '$lib/server/http'
import { householdScope } from '$lib/server/providers'

const CustomTargetOverridesSchema = z.object({
  dailyCalorieTarget: z.number().int().min(1200).max(10000).nullable().optional(),
  dailyProteinTargetG: z.number().int().positive().max(600).nullable().optional(),
  dailyCarbsTargetG: z.number().int().positive().max(1200).nullable().optional(),
  dailyFatTargetG: z.number().int().positive().max(400).nullable().optional(),
  dailyFiberTargetG: z.number().int().positive().max(150).nullable().optional(),
})

const CreateMemberSchema = z.object({
  displayName: z.string().trim().min(1, 'Display name is required').max(100),
  pendingEmail: OptionalMemberEmailSchema,
  role: z.enum(['owner', 'adult', 'child']).default('adult'),
  isManagedProfile: z.boolean().optional(),
  birthYear: z.number().int().min(1900).max(new Date().getFullYear()).nullable().optional(),
  birthDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'birthDate must be YYYY-MM-DD').nullable().optional(),
  sex: z.enum(['male', 'female', 'unspecified']).default('unspecified'),
  heightCm: z.number().positive().max(260).nullable().optional(),
  weightKg: z.number().positive().max(400).nullable().optional(),
  bodyFatPct: z.number().min(3).max(60).nullable().optional(),
  activityLevel: z
    .enum(['sedentary', 'light', 'moderate', 'active', 'very_active'])
    .default('moderate'),
  goalKind: z
    .enum(['lose_slow', 'lose_moderate', 'maintain', 'lean_gain', 'child_growth'])
    .optional(),
  dailyCalorieTarget: z.number().int().positive().max(10000).nullable().optional(),
  dailyProteinTargetG: z.number().int().positive().max(600).nullable().optional(),
  dailyCarbsTargetG: z.number().int().positive().max(1200).nullable().optional(),
  dailyFatTargetG: z.number().int().positive().max(400).nullable().optional(),
  dailyFiberTargetG: z.number().int().positive().max(150).nullable().optional(),
  customTargetOverrides: CustomTargetOverridesSchema.nullable().optional(),
  allergies: z.array(z.string().trim().min(1)).default([]),
  dislikes: z.array(z.string().trim().min(1)).default([]),
  medicalNotes: z.array(z.string().trim().min(1)).default([]),
  dietaryPreferences: z.array(z.string().trim().min(1)).default([]),
  diabetesProfileJson: DiabetesProfileSchema.nullable().optional(),
  dietaryInstructionsJson: DietaryInstructionsSchema.nullable().optional(),
  regenerateDietaryInstructions: z.boolean().optional(),
})

export const GET: RequestHandler = async ({ locals }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    const members = await getDb()
      .select()
      .from(householdMembers)
      .where(eq(householdMembers.householdId, householdId))
      .orderBy(asc(householdMembers.createdAt))

    return apiOk({ members })
  } catch (err) {
    return handleApiError(err, 'GET /api/household/members')
  }
}

export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    const { householdId } = await requireHouseholdAdmin(locals)
    const body = await parseJsonBody(request, CreateMemberSchema)
    const db = getDb()

    const overrides = body.customTargetOverrides ?? null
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
      explicitCal !== undefined ||
      explicitProtein !== undefined ||
      explicitCarbs !== undefined ||
      explicitFat !== undefined ||
      explicitFiber !== undefined

    const computed = computeMemberTargets(
      {
        role: body.role,
        isManagedProfile: body.isManagedProfile,
        birthYear: body.birthYear,
        birthDate: body.birthDate,
        sex: body.sex,
        heightCm: body.heightCm,
        weightKg: body.weightKg,
        bodyFatPct: body.bodyFatPct,
        activityLevel: body.activityLevel,
        goalKind: body.goalKind,
        dailyCalorieTarget: explicitCal,
        dailyProteinTargetG: explicitProtein,
        dailyCarbsTargetG: explicitCarbs,
        dailyFatTargetG: explicitFat,
        dailyFiberTargetG: explicitFiber,
      },
      {
        preserveExplicitAdultTargets: explicitTargetsProvided,
      },
    )

    const isManagedProfile =
      body.isManagedProfile !== undefined ? body.isManagedProfile : computed.isPediatric

    // Pre-added spouse/adult email: if a user already exists with this email, bind immediately!
    let boundUserId: string | null = null
    let pendingEmail: string | null =
      !isManagedProfile && body.pendingEmail ? body.pendingEmail.toLowerCase() : null

    if (pendingEmail) {
      const [existingUser] = await db
        .select({ id: users.id, emailVerified: users.emailVerified })
        .from(users)
        .where(sql`lower(${users.email}) = ${pendingEmail}`)
        .limit(1)

      if (existingUser && existingUser.emailVerified) {
        const alreadyInHousehold = await db
          .select({ id: householdMembers.id })
          .from(householdMembers)
          .where(
            and(
              eq(householdMembers.householdId, householdId),
              eq(householdMembers.userId, existingUser.id),
            ),
          )
          .limit(1)
        if (alreadyInHousehold.length === 0) {
          boundUserId = existingUser.id
          pendingEmail = null
        }
      }
    }

    const normalizedDiabetes =
      body.diabetesProfileJson === undefined || body.diabetesProfileJson === null
        ? null
        : normalizeDiabetesProfile(body.diabetesProfileJson)

    const dietaryInstructionsJson =
      body.dietaryInstructionsJson != null && !body.regenerateDietaryInstructions
        ? sanitizeDietaryInstructions(body.dietaryInstructionsJson)
        : await generateMemberDietaryInstructions({
            householdId,
            scope: householdScope(householdId),
            member: {
              role: computed.effectiveRole,
              isManagedProfile,
              goalKind: computed.effectiveGoalKind,
              birthYear: body.birthYear ?? null,
              dailyCalorieTarget: computed.dailyCalorieTarget,
              dailyProteinTargetG: computed.dailyProteinTargetG,
              dailyCarbsTargetG: computed.dailyCarbsTargetG,
              dailyFatTargetG: computed.dailyFatTargetG,
              dailyFiberTargetG: computed.dailyFiberTargetG,
              allergies: body.allergies,
              dislikes: body.dislikes,
              medicalNotes: body.medicalNotes,
              dietaryPreferences: body.dietaryPreferences,
              diabetesProfileJson: normalizedDiabetes,
            },
          })

    const [created] = await db
      .insert(householdMembers)
      .values({
        householdId,
        userId: boundUserId,
        pendingEmail,
        displayName: body.displayName,
        role: computed.effectiveRole,
        isManagedProfile,
        birthYear: body.birthYear ?? null,
        birthDate: body.birthDate ?? null,
        sex: body.sex,
        heightCm: body.heightCm ?? null,
        weightKg: body.weightKg ?? null,
        bodyFatPct: computed.isPediatric ? null : (body.bodyFatPct ?? null),
        activityLevel: body.activityLevel,
        goalKind: computed.effectiveGoalKind,
        dailyCalorieTarget: computed.dailyCalorieTarget,
        dailyProteinTargetG: computed.dailyProteinTargetG,
        dailyCarbsTargetG: computed.dailyCarbsTargetG,
        dailyFatTargetG: computed.dailyFatTargetG,
        dailyFiberTargetG: computed.dailyFiberTargetG,
        allergies: body.allergies,
        dislikes: body.dislikes,
        medicalNotes: body.medicalNotes,
        dietaryPreferences: body.dietaryPreferences,
        diabetesProfileJson: normalizedDiabetes,
        dietaryInstructionsJson,
      })
      .returning()

    return apiOk(
      {
        member: created,
        targetCalculation: computed.targetCalculation,
        autoBoundExistingUser: Boolean(boundUserId),
      },
      201,
    )
  } catch (err) {
    return handleApiError(err, 'POST /api/household/members')
  }
}
