import {
  dishFamilies,
  recipeCategoryLinks,
  recipes,
  type DishFamilyNodeKind,
  type MealPlanDb,
} from '@meal-plan/db'
import { and, asc, eq, isNull, like, or, sql } from 'drizzle-orm'
import { slugifyText } from './cookbooks'
import { deleteDishFamilyFromMeili, syncDishFamilyToMeili, syncRecipeToMeili } from './db'
import { ApiError, isUuid } from './http'

export type DishFamilyRow = typeof dishFamilies.$inferSelect

export interface DishFamilyTreeNode extends DishFamilyRow {
  directRecipeCount: number
  recipeCount: number
  children: DishFamilyTreeNode[]
}

function escapeRegexLiteral(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Computes live accessible recipe counts per dishFamilyId for `householdId`
 * (combining `recipes.dish_family_id` and `recipe_category_links` without double-counting).
 */
export async function getAccessibleRecipeCountsByFamily(
  db: MealPlanDb,
  householdId: string,
): Promise<Map<string, number>> {
  const rows = await db.execute<{ dish_family_id: string; cnt: number }>(sql`
    SELECT pair.dish_family_id, count(*)::int AS cnt
    FROM (
      SELECT r.id AS recipe_id, r.dish_family_id
      FROM recipes r
      WHERE r.archived_at IS NULL
        AND r.dish_family_id IS NOT NULL
        AND (r.scope = 'global' OR r.household_id = ${householdId})
      UNION
      SELECT r.id AS recipe_id, rcl.dish_family_id
      FROM recipe_category_links rcl
      INNER JOIN recipes r ON r.id = rcl.recipe_id
      WHERE r.archived_at IS NULL
        AND (r.scope = 'global' OR r.household_id = ${householdId})
    ) pair
    GROUP BY pair.dish_family_id
  `)

  const counts = new Map<string, number>()
  for (const row of rows) {
    if (row.dish_family_id) {
      counts.set(row.dish_family_id, Number(row.cnt ?? 0))
    }
  }
  return counts
}

/**
 * Builds the full hierarchical dish-families tree with live direct + subtree accessible recipe counts.
 */
export async function listDishFamilyTree(
  db: MealPlanDb,
  householdId: string,
  options?: { q?: string },
): Promise<{ tree: DishFamilyTreeNode[]; families: Array<DishFamilyRow & { directRecipeCount: number; recipeCount: number }> }> {
  const [allRows, countMap] = await Promise.all([
    db
      .select()
      .from(dishFamilies)
      .orderBy(asc(dishFamilies.depth), asc(dishFamilies.sortOrder), asc(dishFamilies.name)),
    getAccessibleRecipeCountsByFamily(db, householdId),
  ])

  const nodeMap = new Map<string, DishFamilyTreeNode>()
  for (const row of allRows) {
    const direct = countMap.get(row.id) ?? 0
    nodeMap.set(row.id, {
      ...row,
      directRecipeCount: direct,
      recipeCount: direct,
      children: [],
    })
  }

  const roots: DishFamilyTreeNode[] = []
  for (const node of nodeMap.values()) {
    if (node.parentId && nodeMap.has(node.parentId)) {
      nodeMap.get(node.parentId)!.children.push(node)
    } else {
      roots.push(node)
    }
  }

  // Roll up subtree totals cleanly bottom-up
  const computeSubtreeCount = (node: DishFamilyTreeNode): number => {
    let total = node.directRecipeCount
    for (const child of node.children) {
      total += computeSubtreeCount(child)
    }
    node.recipeCount = total
    return total
  }
  for (const root of roots) computeSubtreeCount(root)

  const q = options?.q?.trim().toLowerCase()
  const filterTree = (nodes: DishFamilyTreeNode[]): DishFamilyTreeNode[] => {
    if (!q) return nodes
    const out: DishFamilyTreeNode[] = []
    for (const n of nodes) {
      const filteredChildren = filterTree(n.children)
      const selfMatches =
        n.name.toLowerCase().includes(q) ||
        n.slug.toLowerCase().includes(q) ||
        n.path.toLowerCase().includes(q) ||
        (Array.isArray(n.aliases) && n.aliases.some((a) => a.toLowerCase().includes(q)))
      if (selfMatches || filteredChildren.length > 0) {
        out.push({ ...n, children: filteredChildren })
      }
    }
    return out
  }

  const tree = filterTree(roots)
  const flat = [...nodeMap.values()]
    .map(({ children: _children, ...rest }) => rest)
    .filter((f) => {
      if (!q) return true
      return (
        f.name.toLowerCase().includes(q) ||
        f.slug.toLowerCase().includes(q) ||
        f.path.toLowerCase().includes(q) ||
        (Array.isArray(f.aliases) && f.aliases.some((a) => a.toLowerCase().includes(q)))
      )
    })

  return { tree, families: flat }
}

export interface CreateDishFamilyInput {
  parentId?: string | null
  nodeKind?: DishFamilyNodeKind
  name: string
  slug?: string
  aliases?: string[]
  description?: string | null
  icon?: string | null
  coverImageUrl?: string | null
  wikiMarkdown?: string
  sortOrder?: number
  isSystem?: boolean
}

export async function createDishFamily(
  db: MealPlanDb,
  input: CreateDishFamilyInput,
  options: { isSiteAdmin: boolean },
): Promise<DishFamilyRow> {
  if (input.isSystem && !options.isSiteAdmin) {
    throw new ApiError(403, 'Only site administrators can create system dish families.', {
      code: 'FORBIDDEN',
    })
  }

  let parent: DishFamilyRow | null = null
  if (input.parentId) {
    if (!isUuid(input.parentId)) throw new ApiError(400, 'Invalid parentId')
    const [found] = await db
      .select()
      .from(dishFamilies)
      .where(eq(dishFamilies.id, input.parentId))
      .limit(1)
    if (!found) throw new ApiError(404, 'Parent dish family not found')
    parent = found
  }

  const slug = slugifyText(input.slug?.trim() || input.name, 'dish-family')
  const [dupSlug] = await db
    .select({ id: dishFamilies.id })
    .from(dishFamilies)
    .where(eq(dishFamilies.slug, slug))
    .limit(1)

  if (dupSlug) {
    throw new ApiError(409, `A dish family with slug "${slug}" already exists.`, {
      code: 'SLUG_EXISTS',
    })
  }

  const depth = parent ? parent.depth + 1 : 0
  const path = parent ? `${parent.path}/${slug}` : slug

  const [created] = await db
    .insert(dishFamilies)
    .values({
      parentId: parent?.id ?? null,
      nodeKind: input.nodeKind ?? (parent ? 'dish_family' : 'category'),
      slug,
      path,
      depth,
      name: input.name.trim(),
      aliases: input.aliases ?? [],
      description: input.description ?? null,
      icon: input.icon ?? null,
      coverImageUrl: input.coverImageUrl ?? null,
      wikiMarkdown: input.wikiMarkdown ?? '',
      sortOrder: input.sortOrder ?? 0,
      isSystem: Boolean(input.isSystem && options.isSiteAdmin),
    })
    .returning()

  if (!created) throw new ApiError(500, 'Failed to create dish family')
  void syncDishFamilyToMeili(created, 0)
  return created
}

export interface UpdateDishFamilyInput {
  parentId?: string | null
  nodeKind?: DishFamilyNodeKind
  name?: string
  slug?: string
  aliases?: string[]
  description?: string | null
  icon?: string | null
  coverImageUrl?: string | null
  wikiMarkdown?: string
  sortOrder?: number
}

/**
 * Updates a dish family with strict cycle detection (rejects `parentId === id` or moving
 * under any descendant) and atomic `regexp_replace` subtree `path`/`depth` rewrite inside
 * a single transaction, followed by Meilisearch sync for the subtree and affected recipes.
 */
export async function updateDishFamily(
  db: MealPlanDb,
  id: string,
  input: UpdateDishFamilyInput,
  options: { isSiteAdmin: boolean },
): Promise<{ family: DishFamilyRow; updatedDescendantCount: number }> {
  if (!isUuid(id)) throw new ApiError(400, 'Invalid dish family ID')

  const result = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(dishFamilies)
      .where(eq(dishFamilies.id, id))
      .for('update')

    if (!existing) throw new ApiError(404, 'Dish family not found', { code: 'NOT_FOUND' })
    if (existing.isSystem && !options.isSiteAdmin) {
      throw new ApiError(403, 'Only site administrators can modify system dish families.', {
        code: 'FORBIDDEN',
      })
    }

    const nextParentId = input.parentId !== undefined ? input.parentId : existing.parentId
    let newParent: DishFamilyRow | null = null

    if (nextParentId !== null) {
      if (!isUuid(nextParentId)) {
        throw new ApiError(400, 'Invalid parentId', { code: 'INVALID_ID' })
      }
      if (nextParentId === existing.id) {
        throw new ApiError(400, 'A dish family cannot be its own parent (cycle detected).', {
          code: 'CYCLE_DETECTED',
        })
      }
      const [parentRow] = await tx
        .select()
        .from(dishFamilies)
        .where(eq(dishFamilies.id, nextParentId))
        .for('update')
      if (!parentRow) {
        throw new ApiError(404, 'Target parent dish family not found', { code: 'NOT_FOUND' })
      }
      // Reject moving under own descendant via materialized path prefix check
      if (
        parentRow.path === existing.path ||
        parentRow.path.startsWith(`${existing.path}/`)
      ) {
        throw new ApiError(
          400,
          'Cannot move a dish family under one of its own descendants (cycle detected).',
          { code: 'CYCLE_DETECTED' },
        )
      }
      newParent = parentRow
    }

    const nextSlug =
      input.slug !== undefined ? slugifyText(input.slug, existing.slug) : existing.slug
    if (nextSlug !== existing.slug) {
      const [dup] = await tx
        .select({ id: dishFamilies.id })
        .from(dishFamilies)
        .where(eq(dishFamilies.slug, nextSlug))
        .limit(1)
      if (dup && dup.id !== existing.id) {
        throw new ApiError(409, `Slug "${nextSlug}" is already in use.`, { code: 'SLUG_EXISTS' })
      }
    }

    const newDepth = newParent ? newParent.depth + 1 : 0
    const newPath = newParent ? `${newParent.path}/${nextSlug}` : nextSlug
    const depthDelta = newDepth - existing.depth
    const pathChanged = newPath !== existing.path || depthDelta !== 0

    const [updated] = await tx
      .update(dishFamilies)
      .set({
        parentId: newParent?.id ?? null,
        nodeKind: input.nodeKind ?? existing.nodeKind,
        slug: nextSlug,
        path: newPath,
        depth: newDepth,
        name: input.name !== undefined ? input.name.trim() : existing.name,
        aliases: input.aliases !== undefined ? input.aliases : existing.aliases,
        description: input.description !== undefined ? input.description : existing.description,
        icon: input.icon !== undefined ? input.icon : existing.icon,
        coverImageUrl:
          input.coverImageUrl !== undefined ? input.coverImageUrl : existing.coverImageUrl,
        wikiMarkdown: input.wikiMarkdown !== undefined ? input.wikiMarkdown : existing.wikiMarkdown,
        sortOrder: input.sortOrder !== undefined ? input.sortOrder : existing.sortOrder,
        updatedAt: new Date(),
      })
      .where(eq(dishFamilies.id, existing.id))
      .returning()

    if (!updated) throw new ApiError(500, 'Failed to update dish family')

    let descendants: DishFamilyRow[] = []
    if (pathChanged) {
      const oldPrefixPattern = `^${escapeRegexLiteral(existing.path)}/`
      const newPrefix = `${newPath}/`
      const likePrefix = `${existing.path}/%`

      descendants = await tx
        .update(dishFamilies)
        .set({
          path: sql`regexp_replace(${dishFamilies.path}, ${oldPrefixPattern}, ${newPrefix})`,
          depth: sql`${dishFamilies.depth} + ${depthDelta}`,
          updatedAt: new Date(),
        })
        .where(like(dishFamilies.path, likePrefix))
        .returning()
    }

    return {
      family: updated,
      descendants,
      nameOrPathChanged: pathChanged || updated.name !== existing.name,
    }
  })

  // Sync updated node + all rewritten descendants to Meilisearch
  const allToSync = [result.family, ...result.descendants]
  for (const node of allToSync) {
    const [cntRow] = await db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(recipes)
      .where(and(eq(recipes.dishFamilyId, node.id), isNull(recipes.archivedAt)))
    void syncDishFamilyToMeili(node, cntRow?.cnt ?? 0)
  }

  // Re-sync affected active recipes in Meilisearch when dish family name/path changed
  if (result.nameOrPathChanged) {
    const famMap = new Map(allToSync.map((f) => [f.id, f]))
    const affectedRecipes = await db
      .select()
      .from(recipes)
      .where(
        and(
          isNull(recipes.archivedAt),
          or(...allToSync.map((f) => eq(recipes.dishFamilyId, f.id)))!,
        ),
      )
      .limit(500)

    for (const r of affectedRecipes) {
      const fam = r.dishFamilyId ? famMap.get(r.dishFamilyId) : undefined
      if (fam) {
        void syncRecipeToMeili(r, {
          dishFamilyName: fam.name,
          dishFamilyPath: fam.path,
        })
      }
    }
  }

  return {
    family: result.family,
    updatedDescendantCount: result.descendants.length,
  }
}

/**
 * Deletes a dish family. Enforces `requireSiteAdmin` (`isSiteAdmin === true`) when `isSystem === true`.
 * Cleanly reparents direct children up one level and rewrites descendant paths/depths atomically.
 */
export async function deleteDishFamily(
  db: MealPlanDb,
  id: string,
  options: { isSiteAdmin: boolean },
): Promise<{ deletedId: string; reparentedCount: number }> {
  if (!isUuid(id)) throw new ApiError(400, 'Invalid dish family ID')

  const outcome = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(dishFamilies)
      .where(eq(dishFamilies.id, id))
      .for('update')

    if (!existing) throw new ApiError(404, 'Dish family not found', { code: 'NOT_FOUND' })
    if (existing.isSystem && !options.isSiteAdmin) {
      throw new ApiError(403, 'Only site administrators can delete system dish families.', {
        code: 'FORBIDDEN',
      })
    }

    let parentPathPrefix = ''
    if (existing.parentId) {
      const [parentRow] = await tx
        .select({ path: dishFamilies.path })
        .from(dishFamilies)
        .where(eq(dishFamilies.id, existing.parentId))
        .limit(1)
      if (parentRow) parentPathPrefix = `${parentRow.path}/`
    }

    // Reparent direct children to existing.parentId
    await tx
      .update(dishFamilies)
      .set({ parentId: existing.parentId ?? null, updatedAt: new Date() })
      .where(eq(dishFamilies.parentId, existing.id))

    // Rewrite subtree paths & decrement depth by 1
    const oldPrefixPattern = `^${escapeRegexLiteral(existing.path)}/`
    const reparented = await tx
      .update(dishFamilies)
      .set({
        path: sql`regexp_replace(${dishFamilies.path}, ${oldPrefixPattern}, ${parentPathPrefix})`,
        depth: sql`GREATEST(0, ${dishFamilies.depth} - 1)`,
        updatedAt: new Date(),
      })
      .where(like(dishFamilies.path, `${existing.path}/%`))
      .returning()

    await tx.delete(recipeCategoryLinks).where(eq(recipeCategoryLinks.dishFamilyId, existing.id))
    await tx.delete(dishFamilies).where(eq(dishFamilies.id, existing.id))

    return { deletedId: existing.id, reparented }
  })

  void deleteDishFamilyFromMeili(outcome.deletedId)
  for (const child of outcome.reparented) {
    void syncDishFamilyToMeili(child, 0)
  }

  return { deletedId: outcome.deletedId, reparentedCount: outcome.reparented.length }
}
