import {
  cookbookRecipes,
  cookbookRevisions,
  cookbooks,
  cookbookShares,
  dishFamilies,
  households,
  recipeCategoryLinks,
  recipeIngredients,
  recipeRevisions,
  recipes,
  type CookbookScope,
  type CookbookVisibility,
  type MealPlanDb,
  type RevisionAuthorType,
  type RevisionChangeType,
} from '@meal-plan/db'
import { computeRecipeFingerprint } from '@meal-plan/domain'
import { and, asc, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm'
import { assertAdultOrAdmin } from './auth-guards'
import { syncRecipeToMeili } from './db'
import { ApiError, isUuid } from './http'

export type CookbookRow = typeof cookbooks.$inferSelect
export type CookbookRevisionRow = typeof cookbookRevisions.$inferSelect
export type CookbookShareRow = typeof cookbookShares.$inferSelect
export type RecipeRow = typeof recipes.$inferSelect
export type RecipeIngredientRow = typeof recipeIngredients.$inferSelect
export type DishFamilyRow = typeof dishFamilies.$inferSelect

export function slugifyText(input: string, fallback: string): string {
  const s = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 72)
  return s || fallback
}

export interface LineDiffEntry {
  type: 'context' | 'added' | 'removed'
  line: string
  oldLineNumber: number | null
  newLineNumber: number | null
}

export interface LineDiffResult {
  lines: LineDiffEntry[]
  addedLines: number
  removedLines: number
  unchangedLines: number
}

/**
 * Deterministic LCS line diff used by Wiki Revision History compare endpoints.
 */
export function computeLineDiff(beforeText: string, afterText: string): LineDiffResult {
  const a = beforeText === '' ? [] : beforeText.replace(/\r\n/g, '\n').split('\n')
  const b = afterText === '' ? [] : afterText.replace(/\r\n/g, '\n').split('\n')

  if (a.length === 0 && b.length === 0) {
    return { lines: [], addedLines: 0, removedLines: 0, unchangedLines: 0 }
  }

  // Guard quadratic DP for very large documents
  if (a.length * b.length > 400_000) {
    const lines: LineDiffEntry[] = [
      ...a.map((line, i) => ({
        type: 'removed' as const,
        line,
        oldLineNumber: i + 1,
        newLineNumber: null,
      })),
      ...b.map((line, i) => ({
        type: 'added' as const,
        line,
        oldLineNumber: null,
        newLineNumber: i + 1,
      })),
    ]
    return {
      lines,
      addedLines: b.length,
      removedLines: a.length,
      unchangedLines: 0,
    }
  }

  const m = a.length
  const n = b.length
  const dp: Uint32Array[] = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1))

  for (let i = m - 1; i >= 0; i--) {
    const row = dp[i]!
    const nextRow = dp[i + 1]!
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        row[j] = nextRow[j + 1]! + 1
      } else {
        row[j] = nextRow[j]! >= row[j + 1]! ? nextRow[j]! : row[j + 1]!
      }
    }
  }

  const lines: LineDiffEntry[] = []
  let i = 0
  let j = 0
  let addedLines = 0
  let removedLines = 0
  let unchangedLines = 0

  while (i < m && j < n) {
    if (a[i] === b[j]) {
      lines.push({
        type: 'context',
        line: a[i]!,
        oldLineNumber: i + 1,
        newLineNumber: j + 1,
      })
      unchangedLines++
      i++
      j++
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      lines.push({
        type: 'removed',
        line: a[i]!,
        oldLineNumber: i + 1,
        newLineNumber: null,
      })
      removedLines++
      i++
    } else {
      lines.push({
        type: 'added',
        line: b[j]!,
        oldLineNumber: null,
        newLineNumber: j + 1,
      })
      addedLines++
      j++
    }
  }

  while (i < m) {
    lines.push({ type: 'removed', line: a[i]!, oldLineNumber: i + 1, newLineNumber: null })
    removedLines++
    i++
  }
  while (j < n) {
    lines.push({ type: 'added', line: b[j]!, oldLineNumber: null, newLineNumber: j + 1 })
    addedLines++
    j++
  }

  return { lines, addedLines, removedLines, unchangedLines }
}

function buildCookbookSnapshot(cb: {
  scope: CookbookScope
  title: string
  description: string | null
  coverImageUrl: string | null
  coverTheme: string | null
  chaptersJson: string[]
  visibility: CookbookVisibility
  wikiMarkdown: string
}): Record<string, unknown> {
  return {
    scope: cb.scope,
    title: cb.title,
    description: cb.description,
    coverImageUrl: cb.coverImageUrl,
    coverTheme: cb.coverTheme,
    chaptersJson: cb.chaptersJson,
    visibility: cb.visibility,
    wikiMarkdown: cb.wikiMarkdown,
  }
}

async function resolveUniqueCookbookSlug(
  db: MealPlanDb | Parameters<Parameters<MealPlanDb['transaction']>[0]>[0],
  scope: CookbookScope,
  householdId: string | null,
  desiredTitleOrSlug: string,
  excludeId?: string,
): Promise<string> {
  const base = slugifyText(desiredTitleOrSlug, 'cookbook')
  for (let attempt = 0; attempt < 20; attempt++) {
    const candidate = attempt === 0 ? base : `${base}-${attempt + 1}`
    const conds = [eq(cookbooks.slug, candidate), isNull(cookbooks.archivedAt)]
    if (scope === 'global') {
      conds.push(eq(cookbooks.scope, 'global'))
    } else if (householdId) {
      conds.push(eq(cookbooks.householdId, householdId))
    }
    const existing = await db
      .select({ id: cookbooks.id })
      .from(cookbooks)
      .where(and(...conds))
      .limit(1)
    if (!existing[0] || (excludeId && existing[0].id === excludeId)) {
      return candidate
    }
  }
  return `${base}-${crypto.randomUUID().slice(0, 6)}`
}

/**
 * Idempotent upsert for a household's default Family Cookbook, respecting the partial unique
 * index `cookbooks_household_default_uniq` under concurrent signups / page loads.
 */
export async function ensureDefaultHouseholdCookbook(
  db: MealPlanDb,
  householdId: string,
  userId?: string | null,
): Promise<CookbookRow> {
  const [existing] = await db
    .select()
    .from(cookbooks)
    .where(
      and(
        eq(cookbooks.householdId, householdId),
        eq(cookbooks.scope, 'household'),
        eq(cookbooks.isDefault, true),
        isNull(cookbooks.archivedAt),
      ),
    )
    .limit(1)

  if (existing) return existing

  const [hh] = await db
    .select({ name: households.name })
    .from(households)
    .where(eq(households.id, householdId))
    .limit(1)

  const hhName = hh?.name?.trim() || 'Family'
  const title = `${hhName} Family Cookbook`
  const wikiMarkdown = `# ${title}\n\nYour household's favorite meals, tweaks, and store-bound recipes.`
  const slug = await resolveUniqueCookbookSlug(db, 'household', householdId, 'family-cookbook')

  const [inserted] = await db
    .insert(cookbooks)
    .values({
      scope: 'household',
      householdId,
      ownerUserId: userId ?? null,
      slug,
      title,
      description: `Default recipe collection for ${hhName}.`,
      chaptersJson: ['Weeknight Favorites', 'High-Protein Staples', 'Quick Lunches', 'Kids Approved'],
      wikiMarkdown,
      visibility: 'household',
      isDefault: true,
      currentRevision: 1,
    })
    .onConflictDoNothing()
    .returning()

  if (inserted) {
    await db
      .insert(cookbookRevisions)
      .values({
        cookbookId: inserted.id,
        revisionNumber: 1,
        authorUserId: userId ?? null,
        authorType: userId ? 'user' : 'system',
        changeType: 'create',
        summary: 'Initial Family Cookbook',
        snapshotJson: buildCookbookSnapshot(inserted),
        wikiMarkdown: inserted.wikiMarkdown,
      })
      .onConflictDoNothing()
    return inserted
  }

  // Concurrent insert won the partial unique index race — re-read cleanly
  const [raced] = await db
    .select()
    .from(cookbooks)
    .where(
      and(
        eq(cookbooks.householdId, householdId),
        eq(cookbooks.scope, 'household'),
        eq(cookbooks.isDefault, true),
        isNull(cookbooks.archivedAt),
      ),
    )
    .limit(1)

  if (!raced) {
    throw new ApiError(500, 'Failed to ensure default household cookbook')
  }
  return raced
}

/**
 * Ensures the Global Official Cookbook exists (used when creating or placing global recipes).
 */
export async function ensureDefaultGlobalCookbook(db: MealPlanDb): Promise<CookbookRow> {
  const [existing] = await db
    .select()
    .from(cookbooks)
    .where(
      and(
        eq(cookbooks.scope, 'global'),
        eq(cookbooks.isDefault, true),
        isNull(cookbooks.archivedAt),
      ),
    )
    .limit(1)
  if (existing) return existing

  const wikiMarkdown =
    '# Global Official Cookbook\n\nCanonical recipes stay brand-free so every household can bind them to their own local stores and pantry.'
  const [inserted] = await db
    .insert(cookbooks)
    .values({
      scope: 'global',
      householdId: null,
      slug: 'global-official-cookbook',
      title: 'Global Official Cookbook',
      description: 'Store-agnostic community and canonical recipes curated for every family.',
      chaptersJson: ['Everyday Staples', 'High-Protein Mains', 'Sandwiches & Wraps', 'Batch Prep'],
      wikiMarkdown,
      visibility: 'public_homelab',
      isDefault: true,
      currentRevision: 1,
    })
    .onConflictDoNothing()
    .returning()

  if (inserted) {
    await db
      .insert(cookbookRevisions)
      .values({
        cookbookId: inserted.id,
        revisionNumber: 1,
        authorType: 'system',
        changeType: 'create',
        summary: 'Initial Global Official Cookbook',
        snapshotJson: buildCookbookSnapshot(inserted),
        wikiMarkdown: inserted.wikiMarkdown,
      })
      .onConflictDoNothing()
    return inserted
  }

  const [raced] = await db
    .select()
    .from(cookbooks)
    .where(
      and(
        eq(cookbooks.scope, 'global'),
        eq(cookbooks.isDefault, true),
        isNull(cookbooks.archivedAt),
      ),
    )
    .limit(1)
  if (!raced) throw new ApiError(500, 'Failed to ensure Global Official Cookbook')
  return raced
}

/**
 * Verifies the caller's household can read a cookbook (Global, own household, or active
 * household-to-household share). Throws 404 on cross-tenant IDOR attempts.
 */
export async function assertCookbookReadable(
  db: MealPlanDb,
  cookbookId: string,
  householdId: string,
  options?: { allowArchived?: boolean },
): Promise<{ cookbook: CookbookRow; viaShare: CookbookShareRow | null }> {
  if (!isUuid(cookbookId)) {
    throw new ApiError(400, 'Invalid cookbook ID', { code: 'INVALID_ID' })
  }

  const [cb] = await db.select().from(cookbooks).where(eq(cookbooks.id, cookbookId)).limit(1)
  if (!cb || (!options?.allowArchived && cb.archivedAt !== null)) {
    throw new ApiError(404, 'Cookbook not found', { code: 'NOT_FOUND' })
  }

  if (cb.scope === 'global' || cb.householdId === null) {
    return { cookbook: cb, viaShare: null }
  }
  if (cb.householdId === householdId) {
    return { cookbook: cb, viaShare: null }
  }

  const now = new Date()
  const [share] = await db
    .select()
    .from(cookbookShares)
    .where(
      and(
        eq(cookbookShares.shareKind, 'household'),
        eq(cookbookShares.targetHouseholdId, householdId),
        eq(cookbookShares.cookbookId, cb.id),
        isNull(cookbookShares.revokedAt),
        or(isNull(cookbookShares.expiresAt), gt(cookbookShares.expiresAt, now))!,
      ),
    )
    .limit(1)

  if (share) {
    return { cookbook: cb, viaShare: share }
  }

  throw new ApiError(404, 'Cookbook not found', { code: 'NOT_FOUND' })
}

/**
 * Enforces Section 5.1 RBAC for cookbook mutations:
 * - Unauthenticated -> 401
 * - Managed child / child role -> 403
 * - Global cookbook archive/structural edit -> Site Admin ONLY (403 otherwise)
 * - Global cookbook wiki-only edit -> Site Admin OR non-managed Adult/Owner
 * - Household/personal cookbook -> non-managed Adult/Owner of that household
 */
export async function assertCookbookMutable(
  db: MealPlanDb,
  cookbookId: string,
  locals: App.Locals,
  options?: { wikiOnly?: boolean; allowArchived?: boolean },
): Promise<{
  cookbook: CookbookRow
  user: NonNullable<App.Locals['user']>
  householdId: string
  isSiteAdmin: boolean
}> {
  if (!isUuid(cookbookId)) {
    throw new ApiError(400, 'Invalid cookbook ID', { code: 'INVALID_ID' })
  }
  const auth = await assertAdultOrAdmin(locals)
  const [cb] = await db.select().from(cookbooks).where(eq(cookbooks.id, cookbookId)).limit(1)
  if (!cb || (!options?.allowArchived && cb.archivedAt !== null)) {
    throw new ApiError(404, 'Cookbook not found', { code: 'NOT_FOUND' })
  }

  if (cb.scope === 'global' || cb.householdId === null) {
    if (!options?.wikiOnly && !auth.isSiteAdmin) {
      throw new ApiError(
        403,
        'Only site administrators can structurally modify or archive Global Official cookbooks.',
        { code: 'FORBIDDEN' },
      )
    }
    return { cookbook: cb, user: auth.user, householdId: auth.householdId, isSiteAdmin: auth.isSiteAdmin }
  }

  if (cb.householdId !== auth.householdId) {
    throw new ApiError(404, 'Cookbook not found', { code: 'NOT_FOUND' })
  }

  return { cookbook: cb, user: auth.user, householdId: auth.householdId, isSiteAdmin: auth.isSiteAdmin }
}

export interface CreateCookbookInput {
  scope: CookbookScope
  householdId: string | null
  ownerUserId?: string | null
  ownerMemberId?: string | null
  title: string
  slug?: string
  description?: string | null
  coverImageUrl?: string | null
  coverTheme?: string | null
  chaptersJson?: string[]
  wikiMarkdown?: string
  visibility?: CookbookVisibility
  authorUserId?: string | null
  authorMemberId?: string | null
  authorType?: RevisionAuthorType
  summary?: string
}

export async function createCookbookWithRevision(
  db: MealPlanDb,
  input: CreateCookbookInput,
): Promise<{ cookbook: CookbookRow; revision: CookbookRevisionRow }> {
  const effectiveHouseholdId = input.scope === 'global' ? null : input.householdId
  if (input.scope !== 'global' && !effectiveHouseholdId) {
    throw new ApiError(400, 'Non-global cookbooks require a householdId')
  }

  const defaultVisibility: CookbookVisibility =
    input.scope === 'global'
      ? 'public_homelab'
      : input.scope === 'personal'
        ? 'private'
        : 'household'

  return db.transaction(async (tx) => {
    const slug = await resolveUniqueCookbookSlug(
      tx,
      input.scope,
      effectiveHouseholdId,
      input.slug?.trim() || input.title,
    )

    const [created] = await tx
      .insert(cookbooks)
      .values({
        scope: input.scope,
        householdId: effectiveHouseholdId,
        ownerUserId: input.ownerUserId ?? input.authorUserId ?? null,
        ownerMemberId: input.ownerMemberId ?? input.authorMemberId ?? null,
        slug,
        title: input.title.trim(),
        description: input.description ?? null,
        coverImageUrl: input.coverImageUrl ?? null,
        coverTheme: input.coverTheme ?? null,
        chaptersJson: input.chaptersJson ?? [],
        wikiMarkdown: input.wikiMarkdown ?? '',
        visibility: input.visibility ?? defaultVisibility,
        isDefault: false,
        currentRevision: 1,
      })
      .returning()

    if (!created) {
      throw new ApiError(500, 'Failed to create cookbook')
    }

    const [revision] = await tx
      .insert(cookbookRevisions)
      .values({
        cookbookId: created.id,
        revisionNumber: 1,
        authorUserId: input.authorUserId ?? null,
        authorMemberId: input.authorMemberId ?? null,
        authorType: input.authorType ?? 'user',
        changeType: 'create',
        summary: input.summary?.trim() || 'Created cookbook',
        snapshotJson: buildCookbookSnapshot(created),
        wikiMarkdown: created.wikiMarkdown,
      })
      .returning()

    return { cookbook: created, revision: revision! }
  })
}

export interface UpdateCookbookInput {
  cookbookId: string
  expectedRevision: number
  title?: string
  description?: string | null
  coverImageUrl?: string | null
  coverTheme?: string | null
  chaptersJson?: string[]
  wikiMarkdown?: string
  visibility?: CookbookVisibility
  authorUserId?: string | null
  authorMemberId?: string | null
  authorType?: RevisionAuthorType
  changeType?: RevisionChangeType
  summary?: string
  wikiOnly?: boolean
}

export async function updateCookbookWithRevision(
  db: MealPlanDb,
  input: UpdateCookbookInput,
): Promise<{ cookbook: CookbookRow; revision: CookbookRevisionRow }> {
  return db.transaction(async (tx) => {
    const [locked] = await tx
      .select()
      .from(cookbooks)
      .where(eq(cookbooks.id, input.cookbookId))
      .for('update')

    if (!locked || locked.archivedAt !== null) {
      throw new ApiError(404, 'Cookbook not found', { code: 'NOT_FOUND' })
    }

    if (locked.currentRevision !== input.expectedRevision) {
      throw new ApiError(
        409,
        `Cookbook was modified by someone else (expected revision ${input.expectedRevision}, current is ${locked.currentRevision}).`,
        {
          code: 'REVISION_CONFLICT',
          extra: {
            expectedRevision: input.expectedRevision,
            currentRevision: locked.currentRevision,
            currentCookbook: locked,
          },
        },
      )
    }

    const nextRevision = locked.currentRevision + 1
    const changedFields: string[] = []
    const updates: Partial<typeof cookbooks.$inferInsert> = {
      currentRevision: nextRevision,
      updatedAt: new Date(),
    }

    if (input.wikiMarkdown !== undefined && input.wikiMarkdown !== locked.wikiMarkdown) {
      updates.wikiMarkdown = input.wikiMarkdown
      changedFields.push('wikiMarkdown')
    }

    if (!input.wikiOnly) {
      if (input.title !== undefined && input.title.trim() !== locked.title) {
        updates.title = input.title.trim()
        changedFields.push('title')
      }
      if (input.description !== undefined && input.description !== locked.description) {
        updates.description = input.description
        changedFields.push('description')
      }
      if (input.coverImageUrl !== undefined && input.coverImageUrl !== locked.coverImageUrl) {
        updates.coverImageUrl = input.coverImageUrl
        changedFields.push('coverImageUrl')
      }
      if (input.coverTheme !== undefined && input.coverTheme !== locked.coverTheme) {
        updates.coverTheme = input.coverTheme
        changedFields.push('coverTheme')
      }
      if (input.chaptersJson !== undefined) {
        updates.chaptersJson = input.chaptersJson
        changedFields.push('chaptersJson')
      }
      if (input.visibility !== undefined && input.visibility !== locked.visibility) {
        updates.visibility = input.visibility
        changedFields.push('visibility')
      }
    }

    const [updated] = await tx
      .update(cookbooks)
      .set(updates)
      .where(eq(cookbooks.id, locked.id))
      .returning()

    if (!updated) throw new ApiError(500, 'Failed to update cookbook')

    const wikiDiff =
      input.wikiMarkdown !== undefined
        ? computeLineDiff(locked.wikiMarkdown, updated.wikiMarkdown)
        : null

    const [revision] = await tx
      .insert(cookbookRevisions)
      .values({
        cookbookId: updated.id,
        revisionNumber: nextRevision,
        authorUserId: input.authorUserId ?? null,
        authorMemberId: input.authorMemberId ?? null,
        authorType: input.authorType ?? 'user',
        changeType: input.changeType ?? 'edit',
        summary:
          input.summary?.trim() ||
          (changedFields.length > 0 ? `Updated ${changedFields.join(', ')}` : 'Saved revision'),
        snapshotJson: buildCookbookSnapshot(updated),
        wikiMarkdown: updated.wikiMarkdown,
        diffMetaJson: {
          changedFields,
          ...(wikiDiff
            ? {
                wikiAddedLines: wikiDiff.addedLines,
                wikiRemovedLines: wikiDiff.removedLines,
              }
            : {}),
        },
      })
      .returning()

    return { cookbook: updated, revision: revision! }
  })
}

export async function rollbackCookbookToRevision(
  db: MealPlanDb,
  params: {
    cookbookId: string
    targetRevisionNumber: number
    expectedRevision?: number
    authorUserId?: string | null
    authorMemberId?: string | null
    wikiOnly?: boolean
    summary?: string
  },
): Promise<{ cookbook: CookbookRow; revision: CookbookRevisionRow }> {
  return db.transaction(async (tx) => {
    const [locked] = await tx
      .select()
      .from(cookbooks)
      .where(eq(cookbooks.id, params.cookbookId))
      .for('update')

    if (!locked || locked.archivedAt !== null) {
      throw new ApiError(404, 'Cookbook not found', { code: 'NOT_FOUND' })
    }

    if (
      params.expectedRevision !== undefined &&
      locked.currentRevision !== params.expectedRevision
    ) {
      throw new ApiError(
        409,
        `Cookbook was modified concurrently (expected revision ${params.expectedRevision}, current is ${locked.currentRevision}).`,
        {
          code: 'REVISION_CONFLICT',
          extra: {
            expectedRevision: params.expectedRevision,
            currentRevision: locked.currentRevision,
            currentCookbook: locked,
          },
        },
      )
    }

    const [targetRev] = await tx
      .select()
      .from(cookbookRevisions)
      .where(
        and(
          eq(cookbookRevisions.cookbookId, locked.id),
          eq(cookbookRevisions.revisionNumber, params.targetRevisionNumber),
        ),
      )
      .limit(1)

    if (!targetRev) {
      throw new ApiError(404, `Revision #${params.targetRevisionNumber} not found`, {
        code: 'REVISION_NOT_FOUND',
      })
    }

    const snap = (targetRev.snapshotJson ?? {}) as Record<string, unknown>
    const nextRevision = locked.currentRevision + 1

    const updates: Partial<typeof cookbooks.$inferInsert> = {
      wikiMarkdown: targetRev.wikiMarkdown ?? String(snap.wikiMarkdown ?? ''),
      currentRevision: nextRevision,
      updatedAt: new Date(),
    }

    if (!params.wikiOnly) {
      if (typeof snap.title === 'string' && snap.title.trim()) updates.title = snap.title.trim()
      if (snap.description === null || typeof snap.description === 'string') {
        updates.description = snap.description
      }
      if (snap.coverImageUrl === null || typeof snap.coverImageUrl === 'string') {
        updates.coverImageUrl = snap.coverImageUrl
      }
      if (snap.coverTheme === null || typeof snap.coverTheme === 'string') {
        updates.coverTheme = snap.coverTheme
      }
      if (Array.isArray(snap.chaptersJson)) {
        updates.chaptersJson = snap.chaptersJson.filter((c): c is string => typeof c === 'string')
      }
      if (
        snap.visibility === 'private' ||
        snap.visibility === 'household' ||
        snap.visibility === 'shared_link' ||
        snap.visibility === 'public_homelab'
      ) {
        updates.visibility = snap.visibility
      }
    }

    const [updated] = await tx
      .update(cookbooks)
      .set(updates)
      .where(eq(cookbooks.id, locked.id))
      .returning()

    if (!updated) throw new ApiError(500, 'Failed to roll back cookbook')

    const [revision] = await tx
      .insert(cookbookRevisions)
      .values({
        cookbookId: updated.id,
        revisionNumber: nextRevision,
        authorUserId: params.authorUserId ?? null,
        authorMemberId: params.authorMemberId ?? null,
        authorType: 'user',
        changeType: 'rollback',
        summary:
          params.summary?.trim() ||
          `Rolled back ${params.wikiOnly ? 'wiki ' : ''}to revision #${params.targetRevisionNumber}`,
        snapshotJson: buildCookbookSnapshot(updated),
        wikiMarkdown: updated.wikiMarkdown,
        diffMetaJson: {
          rolledBackFrom: locked.currentRevision,
          restoredRevision: params.targetRevisionNumber,
          wikiOnly: Boolean(params.wikiOnly),
        },
      })
      .returning()

    return { cookbook: updated, revision: revision! }
  })
}

/* ============================================================================
 * Strict Explicit Allowlist DTO for Public Share Links (Zero Private Leaks!)
 * ============================================================================ */

export interface PublicSharedIngredientDTO {
  id: string
  sortOrder: number
  groupName: string | null
  canonicalName: string
  canonicalKey: string
  quantity: number | null
  quantityMax: number | null
  unit: string | null
  amountText: string
  packageSizeText: string | null
  grams: number | null
  prepNote: string | null
  isOptional: boolean
  isStaple: boolean
  fallbackCalories: number
  fallbackProteinG: number
  fallbackCarbsG: number
  fallbackFatG: number
  fallbackFiberG: number
  fallbackSugarG: number
  fallbackAddedSugarG: number
  fallbackSaturatedFatG: number
  fallbackSodiumMg: number
}

export interface PublicSharedRecipeDTO {
  id: string
  slug: string | null
  title: string
  summary: string | null
  dishFamilyId: string | null
  dishFamilyName: string | null
  dishFamilyPath: string | null
  variantDiffSummary: string | null
  originType: RecipeRow['originType']
  sourceName: string | null
  sourceAuthor: string | null
  sourceUrl: string | null
  hasImage: boolean
  imageProxyUrl: string | null
  servings: number
  prepMinutes: number | null
  cookMinutes: number | null
  effortLevel: RecipeRow['effortLevel']
  equipmentTags: string[]
  kidFriendlyScore: number | null
  ingredients: PublicSharedIngredientDTO[]
  ingredientsJson: Array<{ name: string; amount: string; grams?: number }>
  stepsJson: string[]
  tags: string[]
  allergens: string[]
  caloriesPerServing: number
  proteinPerServingG: number
  carbsPerServingG: number
  fatPerServingG: number
  fiberPerServingG: number
  sugarPerServingG: number
  addedSugarPerServingG: number
  saturatedFatPerServingG: number
  sodiumPerServingMg: number
  totalWeightGrams: number | null
  macroSource: RecipeRow['macroSource']
  wikiMarkdown: string
  currentRevision: number
  sectionName: string | null
  sortOrder: number
  pinned: boolean
}

export interface PublicSharedCookbookDTO {
  id: string
  slug: string
  title: string
  description: string | null
  hasCoverImage: boolean
  coverImageProxyUrl: string | null
  coverTheme: string | null
  chaptersJson: string[]
  wikiMarkdown: string
  currentRevision: number
  recipeCount: number
}

export interface SanitizedSharedPayload {
  share: {
    targetType: 'cookbook' | 'recipe'
    allowFork: boolean
    label: string | null
    viewCount: number
    forkCount: number
    expiresAt: string | null
  }
  cookbook: PublicSharedCookbookDTO | null
  recipe: PublicSharedRecipeDTO | null
  recipes: PublicSharedRecipeDTO[]
}

/**
 * STRICT EXPLICIT ALLOWLIST DTO for public share links (`/api/share/cookbooks/[token]`).
 *
 * NEVER includes:
 * - `householdId`, `sourceHouseholdId`, `targetHouseholdId`
 * - `createdByUserId`, `updatedByUserId`, `ownerUserId`, `ownerMemberId`
 * - `sourceFoodLogId`, `forkedViaShareId`, `memberTweaksJson`
 * - `defaultProductId`, `ingredientsJson[].productId`, `bindings`, `pantryItems`, or emails.
 */
export function sanitizeSharedCookbookPayload(input: {
  token: string
  share: Pick<
    CookbookShareRow,
    'cookbookId' | 'recipeId' | 'allowFork' | 'label' | 'viewCount' | 'forkCount' | 'expiresAt'
  >
  cookbook: CookbookRow | null
  recipes: readonly RecipeRow[]
  ingredientsByRecipeId: ReadonlyMap<string, readonly RecipeIngredientRow[]>
  dishFamiliesById?: ReadonlyMap<string, Pick<DishFamilyRow, 'id' | 'name' | 'path'>>
  placementByRecipeId?: ReadonlyMap<
    string,
    { sectionName: string | null; sortOrder: number; pinned: boolean }
  >
}): SanitizedSharedPayload {
  const encodedToken = encodeURIComponent(input.token)

  const sanitizeRecipe = (r: RecipeRow): PublicSharedRecipeDTO => {
    const rawIngs = input.ingredientsByRecipeId.get(r.id) ?? []
    const ingredients: PublicSharedIngredientDTO[] = rawIngs.map((ing) => ({
      id: ing.id,
      sortOrder: ing.sortOrder,
      groupName: ing.groupName ?? null,
      canonicalName: ing.canonicalName,
      canonicalKey: ing.canonicalKey,
      quantity: ing.quantity ?? null,
      quantityMax: ing.quantityMax ?? null,
      unit: ing.unit ?? null,
      amountText: ing.amountText,
      packageSizeText: ing.packageSizeText ?? null,
      grams: ing.grams ?? null,
      prepNote: ing.prepNote ?? null,
      isOptional: Boolean(ing.isOptional),
      isStaple: Boolean(ing.isStaple),
      fallbackCalories: Number(ing.fallbackCalories ?? 0),
      fallbackProteinG: Number(ing.fallbackProteinG ?? 0),
      fallbackCarbsG: Number(ing.fallbackCarbsG ?? 0),
      fallbackFatG: Number(ing.fallbackFatG ?? 0),
      fallbackFiberG: Number(ing.fallbackFiberG ?? 0),
      fallbackSugarG: Number(ing.fallbackSugarG ?? 0),
      fallbackAddedSugarG: Number(ing.fallbackAddedSugarG ?? 0),
      fallbackSaturatedFatG: Number(ing.fallbackSaturatedFatG ?? 0),
      fallbackSodiumMg: Number(ing.fallbackSodiumMg ?? 0),
    }))

    // Rebuild legacy ingredientsJson STRICTLY WITHOUT productId
    const sanitizedLegacyIngredients: Array<{ name: string; amount: string; grams?: number }> =
      ingredients.length > 0
        ? ingredients.map((i) => ({
            name: i.canonicalName,
            amount: i.amountText,
            ...(typeof i.grams === 'number' ? { grams: i.grams } : {}),
          }))
        : (Array.isArray(r.ingredientsJson) ? r.ingredientsJson : []).map((i) => ({
            name: String(i.name ?? ''),
            amount: String(i.amount ?? '1'),
            ...(typeof i.grams === 'number' ? { grams: i.grams } : {}),
          }))

    const family = r.dishFamilyId ? (input.dishFamiliesById?.get(r.dishFamilyId) ?? null) : null
    const placement = input.placementByRecipeId?.get(r.id) ?? null

    return {
      id: r.id,
      slug: r.slug ?? null,
      title: r.title,
      summary: r.summary ?? null,
      dishFamilyId: r.dishFamilyId ?? null,
      dishFamilyName: family?.name ?? null,
      dishFamilyPath: family?.path ?? null,
      variantDiffSummary: r.variantDiffSummary ?? null,
      originType: r.originType,
      sourceName: r.sourceName ?? null,
      sourceAuthor: r.sourceAuthor ?? null,
      sourceUrl: r.sourceUrl ?? null,
      hasImage: Boolean(r.imageUrl),
      imageProxyUrl: r.imageUrl
        ? `/api/share/cookbooks/${encodedToken}/image?recipeId=${encodeURIComponent(r.id)}`
        : null,
      servings: Number(r.servings ?? 1),
      prepMinutes: r.prepMinutes ?? null,
      cookMinutes: r.cookMinutes ?? null,
      effortLevel: r.effortLevel,
      equipmentTags: Array.isArray(r.equipmentTags) ? [...r.equipmentTags] : [],
      kidFriendlyScore: r.kidFriendlyScore ?? null,
      ingredients,
      ingredientsJson: sanitizedLegacyIngredients,
      stepsJson: Array.isArray(r.stepsJson) ? [...r.stepsJson] : [],
      tags: Array.isArray(r.tags) ? [...r.tags] : [],
      allergens: Array.isArray(r.allergens) ? [...r.allergens] : [],
      caloriesPerServing: Number(r.caloriesPerServing ?? 0),
      proteinPerServingG: Number(r.proteinPerServingG ?? 0),
      carbsPerServingG: Number(r.carbsPerServingG ?? 0),
      fatPerServingG: Number(r.fatPerServingG ?? 0),
      fiberPerServingG: Number(r.fiberPerServingG ?? 0),
      sugarPerServingG: Number(r.sugarPerServingG ?? 0),
      addedSugarPerServingG: Number(r.addedSugarPerServingG ?? 0),
      saturatedFatPerServingG: Number(r.saturatedFatPerServingG ?? 0),
      sodiumPerServingMg: Number(r.sodiumPerServingMg ?? 0),
      totalWeightGrams: r.totalWeightGrams ?? null,
      macroSource: r.macroSource,
      wikiMarkdown: r.wikiMarkdown ?? '',
      currentRevision: Number(r.currentRevision ?? 1),
      sectionName: placement?.sectionName ?? null,
      sortOrder: placement?.sortOrder ?? 0,
      pinned: Boolean(placement?.pinned),
    }
  }

  const sanitizedRecipes = input.recipes.map(sanitizeRecipe)
  const targetType: 'cookbook' | 'recipe' = input.share.cookbookId ? 'cookbook' : 'recipe'

  const sanitizedCookbook: PublicSharedCookbookDTO | null = input.cookbook
    ? {
        id: input.cookbook.id,
        slug: input.cookbook.slug,
        title: input.cookbook.title,
        description: input.cookbook.description ?? null,
        hasCoverImage: Boolean(input.cookbook.coverImageUrl),
        coverImageProxyUrl: input.cookbook.coverImageUrl
          ? `/api/share/cookbooks/${encodedToken}/image?target=cover`
          : null,
        coverTheme: input.cookbook.coverTheme ?? null,
        chaptersJson: Array.isArray(input.cookbook.chaptersJson)
          ? [...input.cookbook.chaptersJson]
          : [],
        wikiMarkdown: input.cookbook.wikiMarkdown ?? '',
        currentRevision: Number(input.cookbook.currentRevision ?? 1),
        recipeCount: sanitizedRecipes.length,
      }
    : null

  return {
    share: {
      targetType,
      allowFork: Boolean(input.share.allowFork),
      label: input.share.label ?? null,
      viewCount: Number(input.share.viewCount ?? 0),
      forkCount: Number(input.share.forkCount ?? 0),
      expiresAt: input.share.expiresAt ? new Date(input.share.expiresAt).toISOString() : null,
    },
    cookbook: sanitizedCookbook,
    recipe: targetType === 'recipe' ? (sanitizedRecipes[0] ?? null) : null,
    recipes: sanitizedRecipes,
  }
}

/**
 * Forks an entire shared cookbook or a single shared recipe into `targetHouseholdId`.
 * Strips source household private tweaks, product IDs, and food-log provenance.
 */
export async function forkSharedCookbookOrRecipe(
  db: MealPlanDb,
  share: CookbookShareRow,
  targetHouseholdId: string,
  userId: string,
  targetCookbookId?: string | null,
  singleRecipeId?: string | null,
): Promise<
  | { kind: 'recipe'; cookbookId: string; recipe: RecipeRow }
  | { kind: 'cookbook'; cookbook: CookbookRow; recipes: RecipeRow[] }
> {
  if (share.revokedAt !== null || (share.expiresAt && share.expiresAt <= new Date())) {
    throw new ApiError(404, 'Share link not found', { code: 'NOT_FOUND' })
  }
  if (!share.allowFork) {
    throw new ApiError(403, 'Forking is disabled for this share link', { code: 'FORK_DISABLED' })
  }

  const cloneRecipeInTx = async (
    tx: Parameters<Parameters<MealPlanDb['transaction']>[0]>[0],
    src: RecipeRow,
    srcIngs: RecipeIngredientRow[],
    destCookbookId: string,
    placement?: { sectionName?: string | null; sortOrder?: number; pinned?: boolean },
  ): Promise<RecipeRow> => {
    const fp = computeRecipeFingerprint(
      srcIngs.map((i) => ({
        canonicalName: i.canonicalName,
        canonicalKey: i.canonicalKey,
        isStaple: i.isStaple,
        isOptional: i.isOptional,
      })),
    )

    const sanitizedLegacy = srcIngs.map((i) => ({
      name: i.canonicalName,
      amount: i.amountText,
      ...(typeof i.grams === 'number' ? { grams: i.grams } : {}),
    }))

    const slug = `${slugifyText(src.title, 'recipe')}-${crypto.randomUUID().slice(0, 6)}`
    const canonicalRecipeId = src.scope === 'global' ? src.id : (src.canonicalRecipeId ?? null)

    const [created] = await tx
      .insert(recipes)
      .values({
        householdId: targetHouseholdId,
        scope: 'household',
        slug,
        title: src.title,
        summary: src.summary ?? null,
        dishFamilyId: src.dishFamilyId ?? null,
        canonicalRecipeId,
        variantDiffSummary: src.variantDiffSummary ?? null,
        forkedFromRecipeId: src.id,
        forkedViaShareId: share.id,
        sourceFoodLogId: null,
        originType: 'forked',
        sourceName: src.sourceName ?? null,
        sourceAuthor: src.sourceAuthor ?? null,
        sourceUrl: src.sourceUrl ?? null,
        imageUrl: src.imageUrl ?? null,
        servings: src.servings,
        prepMinutes: src.prepMinutes ?? null,
        cookMinutes: src.cookMinutes ?? null,
        effortLevel: src.effortLevel,
        equipmentTags: Array.isArray(src.equipmentTags) ? [...src.equipmentTags] : [],
        kidFriendlyScore: src.kidFriendlyScore ?? null,
        ingredientsJson: sanitizedLegacy,
        stepsJson: Array.isArray(src.stepsJson) ? [...src.stepsJson] : [],
        memberTweaksJson: {}, // NEVER copy source household's private tweaks
        ingredientFingerprint: fp.ingredientFingerprint,
        anchorFingerprint: fp.anchorFingerprint,
        ingredientCoreKeys: fp.coreKeys,
        tags: Array.isArray(src.tags) ? [...src.tags] : [],
        allergens: Array.isArray(src.allergens) ? [...src.allergens] : [],
        caloriesPerServing: src.caloriesPerServing,
        proteinPerServingG: src.proteinPerServingG,
        carbsPerServingG: src.carbsPerServingG,
        fatPerServingG: src.fatPerServingG,
        fiberPerServingG: src.fiberPerServingG,
        sugarPerServingG: src.sugarPerServingG,
        addedSugarPerServingG: src.addedSugarPerServingG,
        saturatedFatPerServingG: src.saturatedFatPerServingG,
        sodiumPerServingMg: src.sodiumPerServingMg,
        totalWeightGrams: src.totalWeightGrams ?? null,
        macroSource: src.macroSource,
        estimatedCostPerServingCents: null,
        wikiMarkdown: src.wikiMarkdown ?? '',
        currentRevision: 1,
        createdByUserId: userId,
        updatedByUserId: userId,
      })
      .returning()

    if (!created) throw new ApiError(500, 'Failed to fork recipe')

    const insertedIngs: RecipeIngredientRow[] = []
    if (srcIngs.length > 0) {
      const rows = await tx
        .insert(recipeIngredients)
        .values(
          srcIngs.map((ing, idx) => ({
            recipeId: created.id,
            sortOrder: ing.sortOrder ?? idx,
            groupName: ing.groupName ?? null,
            canonicalName: ing.canonicalName,
            canonicalKey: ing.canonicalKey,
            quantity: ing.quantity ?? null,
            quantityMax: ing.quantityMax ?? null,
            unit: ing.unit ?? null,
            amountText: ing.amountText,
            packageSizeText: ing.packageSizeText ?? null,
            grams: ing.grams ?? null,
            prepNote: ing.prepNote ?? null,
            isOptional: Boolean(ing.isOptional),
            isStaple: Boolean(ing.isStaple),
            defaultProductId: null, // NEVER leak source household product bindings
            fallbackCalories: ing.fallbackCalories,
            fallbackProteinG: ing.fallbackProteinG,
            fallbackCarbsG: ing.fallbackCarbsG,
            fallbackFatG: ing.fallbackFatG,
            fallbackFiberG: ing.fallbackFiberG,
            fallbackSugarG: ing.fallbackSugarG,
            fallbackAddedSugarG: ing.fallbackAddedSugarG,
            fallbackSaturatedFatG: ing.fallbackSaturatedFatG,
            fallbackSodiumMg: ing.fallbackSodiumMg,
            fallbackSource: ing.fallbackSource ?? null,
          })),
        )
        .returning()
      insertedIngs.push(...rows)
    }

    if (created.dishFamilyId) {
      await tx
        .insert(recipeCategoryLinks)
        .values({ recipeId: created.id, dishFamilyId: created.dishFamilyId })
        .onConflictDoNothing()
    }

    await tx
      .insert(cookbookRecipes)
      .values({
        cookbookId: destCookbookId,
        recipeId: created.id,
        sectionName: placement?.sectionName ?? null,
        sortOrder: placement?.sortOrder ?? 0,
        pinned: Boolean(placement?.pinned),
        addedByUserId: userId,
      })
      .onConflictDoNothing()

    await tx.insert(recipeRevisions).values({
      recipeId: created.id,
      revisionNumber: 1,
      authorUserId: userId,
      authorType: 'user',
      changeType: 'import',
      summary: 'Forked from shared link',
      snapshotJson: {
        title: created.title,
        summary: created.summary,
        servings: created.servings,
        stepsJson: created.stepsJson,
        ingredientsJson: created.ingredientsJson,
        ingredients: insertedIngs,
        caloriesPerServing: created.caloriesPerServing,
        proteinPerServingG: created.proteinPerServingG,
        carbsPerServingG: created.carbsPerServingG,
        fatPerServingG: created.fatPerServingG,
        fiberPerServingG: created.fiberPerServingG,
      },
      wikiMarkdown: created.wikiMarkdown,
    })

    return created
  }

  // Case A: Single-recipe fork (either a single-recipe share or a chosen recipe from a shared cookbook)
  const effectiveSingleRecipeId = share.recipeId ?? singleRecipeId ?? null
  if (effectiveSingleRecipeId) {
    if (!isUuid(effectiveSingleRecipeId)) {
      throw new ApiError(400, 'Invalid recipeId', { code: 'INVALID_ID' })
    }
    if (share.cookbookId && singleRecipeId) {
      const [link] = await db
        .select({ recipeId: cookbookRecipes.recipeId })
        .from(cookbookRecipes)
        .where(
          and(
            eq(cookbookRecipes.cookbookId, share.cookbookId),
            eq(cookbookRecipes.recipeId, singleRecipeId),
          ),
        )
        .limit(1)
      if (!link) throw new ApiError(404, 'Recipe not found in shared cookbook', { code: 'NOT_FOUND' })
    }

    const [srcRecipe] = await db
      .select()
      .from(recipes)
      .where(and(eq(recipes.id, effectiveSingleRecipeId), isNull(recipes.archivedAt)))
      .limit(1)
    if (!srcRecipe) throw new ApiError(404, 'Shared recipe not found', { code: 'NOT_FOUND' })

    let destCookbookId = targetCookbookId ?? null
    if (destCookbookId) {
      if (!isUuid(destCookbookId)) throw new ApiError(400, 'Invalid targetCookbookId')
      const [cb] = await db
        .select({ id: cookbooks.id })
        .from(cookbooks)
        .where(
          and(
            eq(cookbooks.id, destCookbookId),
            eq(cookbooks.householdId, targetHouseholdId),
            isNull(cookbooks.archivedAt),
          ),
        )
        .limit(1)
      if (!cb) throw new ApiError(404, 'Target cookbook not found')
    } else {
      const def = await ensureDefaultHouseholdCookbook(db, targetHouseholdId, userId)
      destCookbookId = def.id
    }

    const srcIngs = await db
      .select()
      .from(recipeIngredients)
      .where(eq(recipeIngredients.recipeId, srcRecipe.id))
      .orderBy(asc(recipeIngredients.sortOrder))

    const forkedRecipe = await db.transaction(async (tx) => {
      const created = await cloneRecipeInTx(tx, srcRecipe, srcIngs, destCookbookId!)
      await tx
        .update(cookbookShares)
        .set({ forkCount: sql`${cookbookShares.forkCount} + 1` })
        .where(eq(cookbookShares.id, share.id))
      return created
    })

    void syncRecipeToMeili(forkedRecipe, {
      cookbookIds: [destCookbookId],
      ingredientNames: srcIngs.map((i) => i.canonicalName),
    })

    return { kind: 'recipe', cookbookId: destCookbookId, recipe: forkedRecipe }
  }

  // Case B: Full Cookbook fork
  if (!share.cookbookId) {
    throw new ApiError(404, 'Shared cookbook not found', { code: 'NOT_FOUND' })
  }

  const [srcCookbook] = await db
    .select()
    .from(cookbooks)
    .where(and(eq(cookbooks.id, share.cookbookId), isNull(cookbooks.archivedAt)))
    .limit(1)
  if (!srcCookbook) throw new ApiError(404, 'Shared cookbook not found', { code: 'NOT_FOUND' })

  const placements = await db
    .select()
    .from(cookbookRecipes)
    .where(eq(cookbookRecipes.cookbookId, srcCookbook.id))
    .orderBy(asc(cookbookRecipes.sortOrder))

  const recipeIds = placements.map((p) => p.recipeId)
  const srcRecipes =
    recipeIds.length > 0
      ? await db
          .select()
          .from(recipes)
          .where(and(inArray(recipes.id, recipeIds), isNull(recipes.archivedAt)))
      : []

  const srcRecipeMap = new Map(srcRecipes.map((r) => [r.id, r]))
  const allSrcIngs =
    srcRecipes.length > 0
      ? await db
          .select()
          .from(recipeIngredients)
          .where(inArray(recipeIngredients.recipeId, srcRecipes.map((r) => r.id)))
          .orderBy(asc(recipeIngredients.sortOrder))
      : []

  const ingsByRecipe = new Map<string, RecipeIngredientRow[]>()
  for (const ing of allSrcIngs) {
    const arr = ingsByRecipe.get(ing.recipeId) ?? []
    arr.push(ing)
    ingsByRecipe.set(ing.recipeId, arr)
  }

  const result = await db.transaction(async (tx) => {
    const slug = await resolveUniqueCookbookSlug(
      tx,
      'household',
      targetHouseholdId,
      srcCookbook.title,
    )

    const [newCookbook] = await tx
      .insert(cookbooks)
      .values({
        scope: 'household',
        householdId: targetHouseholdId,
        ownerUserId: userId,
        slug,
        title: srcCookbook.title,
        description: srcCookbook.description ?? null,
        coverImageUrl: srcCookbook.coverImageUrl ?? null,
        coverTheme: srcCookbook.coverTheme ?? null,
        chaptersJson: Array.isArray(srcCookbook.chaptersJson) ? [...srcCookbook.chaptersJson] : [],
        wikiMarkdown: srcCookbook.wikiMarkdown ?? '',
        visibility: 'household',
        isDefault: false,
        forkedFromCookbookId: srcCookbook.id,
        currentRevision: 1,
      })
      .returning()

    if (!newCookbook) throw new ApiError(500, 'Failed to create forked cookbook')

    await tx.insert(cookbookRevisions).values({
      cookbookId: newCookbook.id,
      revisionNumber: 1,
      authorUserId: userId,
      authorType: 'user',
      changeType: 'import',
      summary: `Forked from shared cookbook "${srcCookbook.title}"`,
      snapshotJson: buildCookbookSnapshot(newCookbook),
      wikiMarkdown: newCookbook.wikiMarkdown,
    })

    const clonedRecipes: RecipeRow[] = []
    for (const p of placements) {
      const src = srcRecipeMap.get(p.recipeId)
      if (!src) continue
      const cloned = await cloneRecipeInTx(tx, src, ingsByRecipe.get(src.id) ?? [], newCookbook.id, {
        sectionName: p.sectionName,
        sortOrder: p.sortOrder,
        pinned: p.pinned,
      })
      clonedRecipes.push(cloned)
    }

    await tx
      .update(cookbookShares)
      .set({ forkCount: sql`${cookbookShares.forkCount} + 1` })
      .where(eq(cookbookShares.id, share.id))

    return { cookbook: newCookbook, recipes: clonedRecipes }
  })

  for (const r of result.recipes) {
    void syncRecipeToMeili(r, {
      cookbookIds: [result.cookbook.id],
      ingredientNames: (r.ingredientsJson ?? []).map((i) => i.name),
    })
  }

  return { kind: 'cookbook', cookbook: result.cookbook, recipes: result.recipes }
}
