import { describe, expect, spyOn, test } from 'bun:test'
import {
  computeLineDiff,
  sanitizeSharedCookbookPayload,
  updateCookbookWithRevision,
} from '../src/lib/server/cookbooks'
import { updateRecipeWithIngredientsAndRevision } from '../src/lib/server/cookbook-recipes'
import { updateDishFamily } from '../src/lib/server/dish-families'
import * as dbModule from '../src/lib/server/db'
import { PATCH as patchAuthMe } from '../src/routes/api/auth/me/+server'
import { PATCH as patchMember } from '../src/routes/api/household/members/[id]/+server'
import { POST as postCookbook } from '../src/routes/api/cookbooks/+server'
import { DELETE as deleteCookbook, PATCH as patchCookbook } from '../src/routes/api/cookbooks/[id]/+server'
import { POST as postCookbookShare } from '../src/routes/api/cookbooks/[id]/shares/+server'
import { GET as getPublicShare } from '../src/routes/api/share/cookbooks/[token]/+server'
import { GET as getPublicShareImage } from '../src/routes/api/share/cookbooks/[token]/image/+server'
import { POST as forkPublicShare } from '../src/routes/api/share/cookbooks/[token]/fork/+server'
import { POST as postDishFamily } from '../src/routes/api/dish-families/+server'
import { DELETE as deleteDishFamily } from '../src/routes/api/dish-families/[id]/+server'
import { POST as postRecipe } from '../src/routes/api/recipes/+server'
import { DELETE as deleteRecipe, PATCH as patchRecipe } from '../src/routes/api/recipes/[id]/+server'
import { PUT as putBindings } from '../src/routes/api/recipes/[id]/bindings/+server'
import { PATCH as patchBinding } from '../src/routes/api/recipes/[id]/bindings/[ingredientId]/+server'
import { POST as saveLogToCookbook } from '../src/routes/api/logs/[id]/save-to-cookbook/+server'
import { POST as postMealPlan } from '../src/routes/api/meal-plan/+server'
import { POST as addRecipeToList } from '../src/routes/api/shopping-lists/[id]/add-recipe/+server'

const HH_A = '11111111-1111-4111-8111-111111111111'
const HH_B = '22222222-2222-4222-8222-222222222222'
const USER_ADULT = '33333333-3333-4333-8333-333333333333'
const USER_ADMIN = '44444444-4444-4444-8444-444444444444'
const RECIPE_ID = '55555555-5555-4555-8555-555555555555'
const COOKBOOK_ID = '66666666-6666-4666-8666-666666666666'
const ING_ID = '77777777-7777-4777-8777-777777777777'
const PROD_ID = '88888888-8888-4888-8888-888888888888'
const FAM_ID = '99999999-9999-4999-8999-999999999999'
const LOG_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const LIST_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

const unauthLocals: App.Locals = {
  user: null,
  householdId: null,
  sessionToken: null,
}

const childLocals: App.Locals = {
  user: {
    id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    email: 'kid@family.test',
    name: 'Kid',
    isAdmin: false,
    themePreference: null,
  },
  householdId: HH_A,
  householdRole: 'child',
  isManagedProfile: true,
  sessionToken: 'kid-tok',
}

const adultLocals: App.Locals = {
  user: {
    id: USER_ADULT,
    email: 'ryan@family.test',
    name: 'Ryan',
    isAdmin: false,
    themePreference: { mode: 'system', lightTheme: 'olive-light', darkTheme: 'olive' },
  },
  householdId: HH_A,
  householdRole: 'owner',
  isManagedProfile: false,
  sessionToken: 'adult-tok',
}

const adminLocals: App.Locals = {
  user: {
    id: USER_ADMIN,
    email: 'admin@family.test',
    name: 'Site Admin',
    isAdmin: true,
    themePreference: null,
  },
  householdId: HH_A,
  householdRole: 'owner',
  isManagedProfile: false,
  sessionToken: 'admin-tok',
}

describe('Strict Public Share Allowlist DTO & Wiki Diff', () => {
  test('sanitizeSharedCookbookPayload strictly strips all private IDs, tweaks, productIds & emails', () => {
    const payload = sanitizeSharedCookbookPayload({
      token: 'secret-share-token-123456',
      share: {
        cookbookId: COOKBOOK_ID,
        recipeId: null,
        allowFork: true,
        label: 'Holiday Favorites',
        viewCount: 5,
        forkCount: 2,
        expiresAt: null,
      },
      cookbook: {
        id: COOKBOOK_ID,
        scope: 'household',
        householdId: HH_A,
        ownerUserId: USER_ADULT,
        ownerMemberId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        slug: 'family-cookbook',
        title: 'Ryan Family Cookbook',
        description: 'Our best high-protein meals',
        coverImageUrl: 'https://cdn.example.com/cover.jpg',
        coverTheme: 'olive',
        chaptersJson: ['Lunches'],
        wikiMarkdown: '# Family Intro',
        visibility: 'shared_link',
        isDefault: true,
        forkedFromCookbookId: null,
        currentRevision: 3,
        archivedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      recipes: [
        {
          id: RECIPE_ID,
          householdId: HH_A,
          scope: 'household',
          slug: 'tuna-sandwich',
          title: 'Tuna Fish Sandwich',
          summary: 'High protein lunch',
          dishFamilyId: FAM_ID,
          canonicalRecipeId: null,
          variantDiffSummary: null,
          forkedFromRecipeId: null,
          forkedViaShareId: null,
          sourceFoodLogId: LOG_ID,
          originType: 'from_log',
          sourceName: null,
          sourceAuthor: null,
          sourceUrl: null,
          imageUrl: 'https://cdn.example.com/tuna.jpg',
          servings: 1,
          prepMinutes: 5,
          cookMinutes: 0,
          effortLevel: 'quick_15',
          equipmentTags: [],
          kidFriendlyScore: 4,
          ingredientsJson: [
            { name: 'canned tuna', amount: '1 can', grams: 142, productId: PROD_ID },
          ],
          stepsJson: ['Mix tuna and mayo, assemble on bread.'],
          memberTweaksJson: { 'ryan@family.test': 'Secret family note: double mayo for wife' },
          ingredientFingerprint: 'abc',
          anchorFingerprint: 'def',
          ingredientCoreKeys: ['tuna', 'mayonnaise'],
          tags: ['high-protein'],
          allergens: ['fish', 'eggs'],
          caloriesPerServing: 520,
          proteinPerServingG: 48,
          carbsPerServingG: 32,
          fatPerServingG: 18,
          fiberPerServingG: 6,
          sugarPerServingG: 4,
          addedSugarPerServingG: 1,
          saturatedFatPerServingG: 3,
          sodiumPerServingMg: 680,
          totalWeightGrams: 310,
          macroSource: 'computed_local_bindings',
          estimatedCostPerServingCents: 325,
          wikiMarkdown: 'Toast the bread lightly.',
          currentRevision: 2,
          createdByUserId: USER_ADULT,
          updatedByUserId: USER_ADULT,
          archivedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
      ingredientsByRecipeId: new Map([
        [
          RECIPE_ID,
          [
            {
              id: ING_ID,
              recipeId: RECIPE_ID,
              sortOrder: 0,
              groupName: null,
              canonicalName: 'canned tuna',
              canonicalKey: 'tuna',
              quantity: 1,
              quantityMax: null,
              unit: 'can',
              amountText: '1 can',
              packageSizeText: '5 oz',
              grams: 142,
              prepNote: 'drained',
              isOptional: false,
              isStaple: false,
              defaultProductId: PROD_ID,
              fallbackCalories: 120,
              fallbackProteinG: 26,
              fallbackCarbsG: 0,
              fallbackFatG: 1,
              fallbackFiberG: 0,
              fallbackSugarG: 0,
              fallbackAddedSugarG: 0,
              fallbackSaturatedFatG: 0,
              fallbackSodiumMg: 320,
              fallbackSource: 'food_log_product',
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          ],
        ],
      ]),
    })

    const serialized = JSON.stringify(payload)
    // ZERO forbidden private keys or values anywhere in serialized DTO
    expect(serialized).not.toContain('householdId')
    expect(serialized).not.toContain('sourceHouseholdId')
    expect(serialized).not.toContain('createdByUserId')
    expect(serialized).not.toContain('updatedByUserId')
    expect(serialized).not.toContain('ownerUserId')
    expect(serialized).not.toContain('ownerMemberId')
    expect(serialized).not.toContain('sourceFoodLogId')
    expect(serialized).not.toContain('memberTweaksJson')
    expect(serialized).not.toContain('defaultProductId')
    expect(serialized).not.toContain('productId')
    expect(serialized).not.toContain(HH_A)
    expect(serialized).not.toContain(USER_ADULT)
    expect(serialized).not.toContain(PROD_ID)
    expect(serialized).not.toContain(LOG_ID)
    expect(serialized).not.toContain('Secret family note')
    expect(serialized).not.toContain('ryan@family.test')
    expect(serialized).not.toContain('https://cdn.example.com/tuna.jpg')

    // Scoped public image proxy URLs are used instead of raw external URLs
    expect(payload.recipes[0]?.imageProxyUrl).toBe(
      `/api/share/cookbooks/secret-share-token-123456/image?recipeId=${RECIPE_ID}`,
    )
    expect(payload.cookbook?.coverImageProxyUrl).toBe(
      '/api/share/cookbooks/secret-share-token-123456/image?target=cover',
    )
  })

  test('computeLineDiff produces accurate line-level additions and removals', () => {
    const diff = computeLineDiff('line 1\nline 2\nline 3', 'line 1\nline 2 updated\nline 3\nline 4')
    expect(diff.unchangedLines).toBe(2)
    expect(diff.removedLines).toBe(1)
    expect(diff.addedLines).toBe(2)
    expect(diff.lines.some((l) => l.type === 'removed' && l.line === 'line 2')).toBe(true)
    expect(diff.lines.some((l) => l.type === 'added' && l.line === 'line 4')).toBe(true)
  })
})

describe('Section 5.1 RBAC Enforcement Across Cookbook, Recipe, Taxonomy, Bindings & Share Routes', () => {
  test('unauthenticated requests receive 401 and managed children receive 403 on write endpoints', async () => {
    const cases: Array<{ name: string; fn: (locals: App.Locals) => Promise<Response> | Response }> = [
      {
        name: 'POST /api/cookbooks',
        fn: (locals) =>
          postCookbook({
            locals,
            request: new Request('http://localhost/api/cookbooks', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ title: 'My Book' }),
            }),
          } as never),
      },
      {
        name: 'DELETE /api/cookbooks/[id]',
        fn: (locals) => deleteCookbook({ locals, params: { id: COOKBOOK_ID } } as never),
      },
      {
        name: 'POST /api/cookbooks/[id]/shares',
        fn: (locals) =>
          postCookbookShare({
            locals,
            params: { id: COOKBOOK_ID },
            url: new URL(`http://localhost/api/cookbooks/${COOKBOOK_ID}/shares`),
            request: new Request(`http://localhost/api/cookbooks/${COOKBOOK_ID}/shares`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ shareKind: 'link' }),
            }),
          } as never),
      },
      {
        name: 'POST /api/recipes',
        fn: (locals) =>
          postRecipe({
            locals,
            request: new Request('http://localhost/api/recipes', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ title: 'Test Recipe' }),
            }),
          } as never),
      },
      {
        name: 'DELETE /api/recipes/[id]',
        fn: (locals) => deleteRecipe({ locals, params: { id: RECIPE_ID } } as never),
      },
      {
        name: 'POST /api/dish-families',
        fn: (locals) =>
          postDishFamily({
            locals,
            request: new Request('http://localhost/api/dish-families', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ name: 'Custom Bowls' }),
            }),
          } as never),
      },
      {
        name: 'DELETE /api/dish-families/[id]',
        fn: (locals) => deleteDishFamily({ locals, params: { id: FAM_ID } } as never),
      },
      {
        name: 'POST /api/logs/[id]/save-to-cookbook',
        fn: (locals) =>
          saveLogToCookbook({
            locals,
            params: { id: LOG_ID },
            request: new Request(`http://localhost/api/logs/${LOG_ID}/save-to-cookbook`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ title: 'Saved Meal' }),
            }),
          } as never),
      },
      {
        name: 'POST /api/share/cookbooks/[token]/fork',
        fn: (locals) =>
          forkPublicShare({
            locals,
            params: { token: 'valid-token-12345678' },
            request: new Request('http://localhost/api/share/cookbooks/valid-token-12345678/fork', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({}),
            }),
          } as never),
      },
      {
        name: 'PUT /api/recipes/[id]/bindings',
        fn: (locals) =>
          putBindings({
            locals,
            params: { id: RECIPE_ID },
            request: new Request(`http://localhost/api/recipes/${RECIPE_ID}/bindings`, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                bindings: [{ recipeIngredientId: ING_ID, productId: PROD_ID }],
              }),
            }),
          } as never),
      },
      {
        name: 'PATCH /api/recipes/[id]/bindings/[ingredientId]',
        fn: (locals) =>
          patchBinding({
            locals,
            params: { id: RECIPE_ID, ingredientId: ING_ID },
            request: new Request(`http://localhost/api/recipes/${RECIPE_ID}/bindings/${ING_ID}`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ productId: PROD_ID }),
            }),
          } as never),
      },
      {
        name: 'POST /api/shopping-lists/[id]/add-recipe',
        fn: (locals) =>
          addRecipeToList({
            locals,
            params: { id: LIST_ID },
            request: new Request(`http://localhost/api/shopping-lists/${LIST_ID}/add-recipe`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ recipeId: RECIPE_ID }),
            }),
          } as never),
      },
    ]

    for (const c of cases) {
      const unauthRes = await c.fn(unauthLocals)
      expect(unauthRes.status, `${c.name} unauth`).toBe(401)
      const childRes = await c.fn(childLocals)
      expect(childRes.status, `${c.name} child`).toBe(403)
    }
  })

  test('non-admin adults receive 403 when creating global cookbooks/recipes, system dish families, or structurally editing global recipes', async () => {
    const globalCbRes = await postCookbook({
      locals: adultLocals,
      request: new Request('http://localhost/api/cookbooks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope: 'global', title: 'Unauthorized Global Book' }),
      }),
    } as never)
    expect(globalCbRes.status).toBe(403)

    const globalRecRes = await postRecipe({
      locals: adultLocals,
      request: new Request('http://localhost/api/recipes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope: 'global', title: 'Unauthorized Global Recipe' }),
      }),
    } as never)
    expect(globalRecRes.status).toBe(403)

    const sysFamRes = await postDishFamily({
      locals: adultLocals,
      request: new Request('http://localhost/api/dish-families', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'System Node', isSystem: true }),
      }),
    } as never)
    expect(sysFamRes.status).toBe(403)

    // Structural edit on a global recipe is 403 for non-admin adult
    const fakeGlobalDb = {
      select() {
        return {
          from() {
            return {
              where() {
                return {
                  limit: async () => [
                    {
                      id: RECIPE_ID,
                      scope: 'global',
                      householdId: null,
                      title: 'Global Tuna Sandwich',
                      currentRevision: 1,
                      archivedAt: null,
                    },
                  ],
                }
              },
            }
          },
        }
      },
    }
    const spy = spyOn(dbModule, 'getDb').mockReturnValue(fakeGlobalDb as never)
    try {
      const structEdit = await patchRecipe({
        locals: adultLocals,
        params: { id: RECIPE_ID },
        request: new Request(`http://localhost/api/recipes/${RECIPE_ID}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ expectedRevision: 1, title: 'Hijacked Global Title' }),
        }),
      } as never)
      expect(structEdit.status).toBe(403)

      const delGlobal = await deleteRecipe({
        locals: adultLocals,
        params: { id: RECIPE_ID },
      } as never)
      expect(delGlobal.status).toBe(403)
    } finally {
      spy.mockRestore()
    }
  })

  test('POST /api/meal-plan rejects cross-household recipe IDOR with 404', async () => {
    let queryCount = 0
    const fakeIdorDb = {
      select() {
        return {
          from() {
            return {
              innerJoin() {
                return {
                  where() {
                    return { limit: async () => [] }
                  },
                }
              },
              where() {
                return {
                  limit: async () => {
                    queryCount++
                    // First select returns a private recipe owned by HH_B; subsequent share checks return []
                    if (queryCount === 1) {
                      return [
                        {
                          id: RECIPE_ID,
                          scope: 'household',
                          householdId: HH_B,
                          archivedAt: null,
                        },
                      ]
                    }
                    return []
                  },
                }
              },
            }
          },
        }
      },
    }
    const spy = spyOn(dbModule, 'getDb').mockReturnValue(fakeIdorDb as never)
    try {
      const res = await postMealPlan({
        locals: adultLocals,
        request: new Request('http://localhost/api/meal-plan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            planDate: '2026-12-15',
            mealSlot: 'dinner',
            recipeId: RECIPE_ID,
            title: 'Stolen Recipe',
          }),
        }),
      } as never)
      expect(res.status).toBe(404)
    } finally {
      spy.mockRestore()
    }
  })
})

describe('Optimistic Concurrency (409 REVISION_CONFLICT), Taxonomy Cycle Guard & Public Share Headers', () => {
  test('updateCookbookWithRevision and updateRecipeWithIngredientsAndRevision throw 409 REVISION_CONFLICT on stale expectedRevision', async () => {
    const fakeTxDb = {
      async transaction(fn: (tx: unknown) => Promise<unknown>) {
        const tx = {
          select() {
            return {
              from() {
                return {
                  where() {
                    return {
                      for: async () => [
                        {
                          id: COOKBOOK_ID,
                          scope: 'household',
                          householdId: HH_A,
                          title: 'Current Title',
                          currentRevision: 4,
                          archivedAt: null,
                          wikiMarkdown: '# v4',
                        },
                      ],
                    }
                  },
                }
              },
            }
          },
        }
        return fn(tx)
      },
    }

    await expect(
      updateCookbookWithRevision(fakeTxDb as never, {
        cookbookId: COOKBOOK_ID,
        expectedRevision: 2,
        title: 'Stale Edit',
      }),
    ).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' })

    await expect(
      updateRecipeWithIngredientsAndRevision(fakeTxDb as never, {
        recipeId: RECIPE_ID,
        expectedRevision: 1,
        wikiOnly: true,
        wikiMarkdown: '# stale wiki edit',
      }),
    ).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' })
  })

  test('updateDishFamily rejects self-parenting and descendant cycles with 400 CYCLE_DETECTED', async () => {
    const fakeSelfCycleDb = {
      async transaction(fn: (tx: unknown) => Promise<unknown>) {
        const tx = {
          select() {
            return {
              from() {
                return {
                  where() {
                    return {
                      for: async () => [
                        {
                          id: FAM_ID,
                          parentId: null,
                          slug: 'sandwiches',
                          path: 'sandwiches',
                          depth: 0,
                          isSystem: false,
                        },
                      ],
                    }
                  },
                }
              },
            }
          },
        }
        return fn(tx)
      },
    }

    await expect(
      updateDishFamily(
        fakeSelfCycleDb as never,
        FAM_ID,
        { parentId: FAM_ID },
        { isSiteAdmin: true },
      ),
    ).rejects.toMatchObject({ status: 400, code: 'CYCLE_DETECTED' })

    // Descendant cycle check (moving parent "sandwiches" under child "sandwiches/tuna-meals")
    const childFamId = '12345678-1234-4234-8234-123456789abc'
    let callIdx = 0
    const fakeDescendantCycleDb = {
      async transaction(fn: (tx: unknown) => Promise<unknown>) {
        const tx = {
          select() {
            return {
              from() {
                return {
                  where() {
                    return {
                      for: async () => {
                        callIdx++
                        if (callIdx === 1) {
                          return [
                            {
                              id: FAM_ID,
                              parentId: null,
                              slug: 'sandwiches',
                              path: 'sandwiches',
                              depth: 0,
                              isSystem: false,
                            },
                          ]
                        }
                        return [
                          {
                            id: childFamId,
                            parentId: FAM_ID,
                            slug: 'tuna-meals',
                            path: 'sandwiches/tuna-meals',
                            depth: 1,
                            isSystem: false,
                          },
                        ]
                      },
                    }
                  },
                }
              },
            }
          },
        }
        return fn(tx)
      },
    }

    await expect(
      updateDishFamily(
        fakeDescendantCycleDb as never,
        FAM_ID,
        { parentId: childFamId },
        { isSiteAdmin: true },
      ),
    ).rejects.toMatchObject({ status: 400, code: 'CYCLE_DETECTED' })
  })

  test('public share GET and image proxy emit strict security headers and uniform 404 on short/invalid/revoked tokens', async () => {
    const shortRes = await getPublicShare({ params: { token: 'bad' } } as never)
    expect(shortRes.status).toBe(404)
    expect(shortRes.headers.get('Referrer-Policy')).toBe('no-referrer')
    expect(shortRes.headers.get('Cache-Control')).toBe('no-store')
    expect(shortRes.headers.get('X-Robots-Tag')).toBe('noindex, nofollow')

    const revokedDb = {
      select() {
        return {
          from() {
            return {
              where() {
                return {
                  limit: async () => [
                    {
                      id: 'share-1',
                      shareKind: 'link',
                      shareToken: 'revoked-token-1234567890',
                      revokedAt: new Date('2026-01-01T00:00:00Z'),
                      expiresAt: null,
                    },
                  ],
                }
              },
            }
          },
        }
      },
    }
    const spy = spyOn(dbModule, 'getDb').mockReturnValue(revokedDb as never)
    try {
      const revRes = await getPublicShare({
        params: { token: 'revoked-token-1234567890' },
      } as never)
      expect(revRes.status).toBe(404)
      expect(revRes.headers.get('Referrer-Policy')).toBe('no-referrer')

      const imgRes = await getPublicShareImage({
        params: { token: 'revoked-token-1234567890' },
        url: new URL(
          `http://localhost/api/share/cookbooks/revoked-token-1234567890/image?recipeId=${RECIPE_ID}`,
        ),
      } as never)
      expect(imgRes.status).toBe(404)
      expect(imgRes.headers.get('Referrer-Policy')).toBe('no-referrer')
      expect(imgRes.headers.get('X-Robots-Tag')).toBe('noindex, nofollow')
    } finally {
      spy.mockRestore()
    }
  })

  test('PATCH /api/auth/me persists unitSystem on themePreference cleanly and PATCH member accepts bodyFatPct & customTargetOverrides', async () => {
    let savedUserUpdates: Record<string, unknown> | null = null
    let savedMemberUpdates: Record<string, unknown> | null = null

    const fakeProfileDb = {
      select() {
        return {
          from() {
            return {
              where() {
                return {
                  limit: async () => [
                    {
                      id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
                      householdId: HH_A,
                      userId: USER_ADULT,
                      pendingEmail: null,
                      displayName: 'Ryan',
                      role: 'owner',
                      isManagedProfile: false,
                      birthYear: 1990,
                      sex: 'male',
                      heightCm: 180,
                      weightKg: 90,
                      activityLevel: 'moderate',
                      goalKind: 'lose_moderate',
                      dailyCalorieTarget: 2300,
                      dailyProteinTargetG: 160,
                      dailyCarbsTargetG: 200,
                      dailyFatTargetG: 70,
                      dailyFiberTargetG: 34,
                      allergies: [],
                      dislikes: [],
                      medicalNotes: [],
                      dietaryPreferences: [],
                    },
                  ],
                }
              },
            }
          },
        }
      },
      update() {
        return {
          set(vals: Record<string, unknown>) {
            if ('themePreference' in vals) savedUserUpdates = vals
            if ('dailyCalorieTarget' in vals) savedMemberUpdates = vals
            return {
              where() {
                return {
                  returning: async () => [
                    {
                      id: USER_ADULT,
                      email: 'ryan@family.test',
                      name: 'Ryan',
                      isAdmin: false,
                      avatarUrl: null,
                      themePreference: vals.themePreference ?? null,
                      createdAt: new Date(),
                      ...vals,
                    },
                  ],
                }
              },
            }
          },
        }
      },
    }

    const spy = spyOn(dbModule, 'getDb').mockReturnValue(fakeProfileDb as never)
    try {
      const meRes = await patchAuthMe({
        locals: adultLocals,
        request: new Request('http://localhost/api/auth/me', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ unitSystem: 'metric' }),
        }),
      } as never)
      expect(meRes.status).toBe(200)
      const meBody = (await meRes.json()) as { ok: boolean; unitSystem: string }
      expect(meBody.ok).toBe(true)
      expect(meBody.unitSystem).toBe('metric')
      expect((savedUserUpdates as { themePreference?: { unitSystem?: string } } | null)?.themePreference?.unitSystem).toBe('metric')

      // Member PATCH with bodyFatPct switches to Katch-McArdle
      const memberRes = await patchMember({
        locals: adultLocals,
        params: { id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' },
        request: new Request('http://localhost/api/household/members/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ bodyFatPct: 20, recalculateTargets: true }),
        }),
      } as never)
      expect(memberRes.status).toBe(200)
      const memberBody = (await memberRes.json()) as {
        ok: boolean
        targetCalculation: { methodology: { formulaUsed: string; leanMassKg: number } }
      }
      expect(memberBody.ok).toBe(true)
      expect(memberBody.targetCalculation.methodology.formulaUsed).toContain('Katch-McArdle')
      expect(memberBody.targetCalculation.methodology.leanMassKg).toBe(72)

      // Member PATCH with customTargetOverrides persists custom values for adult
      const overrideRes = await patchMember({
        locals: adultLocals,
        params: { id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' },
        request: new Request('http://localhost/api/household/members/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            customTargetOverrides: {
              dailyCalorieTarget: 2150,
              dailyProteinTargetG: 185,
            },
          }),
        }),
      } as never)
      expect(overrideRes.status).toBe(200)
      expect((savedMemberUpdates as { dailyCalorieTarget?: number } | null)?.dailyCalorieTarget).toBe(2150)
      expect((savedMemberUpdates as { dailyProteinTargetG?: number } | null)?.dailyProteinTargetG).toBe(185)
    } finally {
      spy.mockRestore()
    }
  })

  test('PATCH /api/cookbooks/[id] requires expectedRevision (400 if omitted)', async () => {
    const res = await patchCookbook({
      locals: adminLocals,
      params: { id: COOKBOOK_ID },
      request: new Request(`http://localhost/api/cookbooks/${COOKBOOK_ID}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Missing Revision' }),
      }),
    } as never)
    expect(res.status).toBe(400)
  })
})
