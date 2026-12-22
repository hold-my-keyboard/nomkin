import { describe, expect, test } from 'bun:test'
import {
  createSignedInviteToken,
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  requireAdmin,
  requireHouseholdAdmin,
  requireSiteAdmin,
  requireUser,
  signSessionToken,
  verifyPassword,
  verifySignedInviteToken,
  verifySignedSessionCookie,
} from '../src/lib/server/auth'
import { OptionalMemberEmailSchema, computeMemberTargets } from '../src/lib/server/family'
import {
  ApiError,
  buildExtensionCorsHeaders,
  handleApiError,
  isDbUnavailableError,
  isUuid,
} from '../src/lib/server/http'
import {
  decryptProviderSecret,
  encryptProviderSecret,
  findBuiltinProvider,
  getAllBuiltinProviders,
  sanitizeProviderRecord,
} from '../src/lib/server/providers'
import {
  extractedRecipeToDraft,
  inferEffortLevel,
  parseIngredientLine,
  parseIso8601DurationMinutes,
} from '../src/lib/server/recipes'
import { analyzeIngredients } from '@meal-plan/domain'
import { attachListingsToProducts } from '../src/lib/server/products'
import { inferChainAndRole, slugifyStoreName } from '../src/lib/server/stores'
import { loadLocalSourceDocs } from '../src/lib/server/agent-docs'
import { GET as getAuthMe } from '../src/routes/api/auth/me/+server'
import { GET as getNutritionKb } from '../src/routes/api/nutrition-kb/+server'
import { GET as searchProductsHandler } from '../src/routes/api/products/search/+server'
import { GET as getAdminProviders } from '../src/routes/api/admin/providers/+server'
import { GET as getAdminProviderModels } from '../src/routes/api/admin/providers/[id]/models/+server'
import { GET as getAdminProviderOAuth } from '../src/routes/api/admin/providers/[id]/oauth/+server'
import { GET as getAdminAgents } from '../src/routes/api/admin/agents/+server'
import { GET as getAdminAgentById } from '../src/routes/api/admin/agents/[agentId]/+server'
import { GET as getAdminDocs } from '../src/routes/api/admin/docs/+server'
import { GET as getAdminDocById } from '../src/routes/api/admin/docs/[...docId]/+server'
import { OPTIONS as extensionOptions } from '../src/routes/api/shopping-lists/[id]/extension-payload/+server'
import { POST as importRecipeUrl } from '../src/routes/api/recipes/import-url/+server'

describe('Auth, Passwords, Signed Cookies & Invite Tokens', () => {
  test('hashes and verifies passwords with Bun.password argon2id', async () => {
    const hash = await hashPassword('SuperSecretFamilyPass!2026')
    expect(hash.startsWith('$argon2id$')).toBe(true)
    expect(await verifyPassword('SuperSecretFamilyPass!2026', hash)).toBe(true)
    expect(await verifyPassword('WrongPassword', hash)).toBe(false)
    expect(await verifyPassword('anything', null)).toBe(false)
  })

  test('signs, verifies, and rejects tampered session cookies + hashes with SHA-256', () => {
    const generated = generateSessionToken()
    expect(generated.rawToken.length).toBeGreaterThan(20)
    expect(generated.tokenHash).toBe(hashSessionToken(generated.rawToken))
    expect(generated.tokenHash).toMatch(/^[0-9a-f]{64}$/)

    const verified = verifySignedSessionCookie(generated.signedCookie)
    expect(verified).toBe(generated.rawToken)

    // Tampered token or signature must fail verification
    expect(verifySignedSessionCookie(`${generated.signedCookie}x`)).toBeNull()
    expect(verifySignedSessionCookie(`forged.${generated.signedCookie.split('.')[1]}`)).toBeNull()
    expect(verifySignedSessionCookie('no-dot-cookie')).toBeNull()
    expect(verifySignedSessionCookie(undefined)).toBeNull()

    // Custom secret isolation
    const customSigned = signSessionToken('raw-abc', 'custom-secret-key')
    expect(verifySignedSessionCookie(customSigned, 'custom-secret-key')).toBe('raw-abc')
    expect(verifySignedSessionCookie(customSigned, 'different-secret')).toBeNull()
  })

  test('creates and verifies signed invite tokens', () => {
    const token = createSignedInviteToken('test-auth-secret')
    expect(verifySignedInviteToken(token, 'test-auth-secret')).toBe(true)
    expect(verifySignedInviteToken(`${token}tampered`, 'test-auth-secret')).toBe(false)
    expect(verifySignedInviteToken(token, 'wrong-secret')).toBe(false)
  })

  test('requireUser and requireAdmin enforce auth and admin privileges', () => {
    const unauthLocals: App.Locals = { user: null, householdId: null, sessionToken: null }
    expect(() => requireUser(unauthLocals)).toThrow(ApiError)
    try {
      requireUser(unauthLocals)
    } catch (e) {
      expect((e as ApiError).status).toBe(401)
    }

    const memberLocals: App.Locals = {
      user: {
        id: '11111111-1111-4111-8111-111111111111',
        email: 'spouse@family.test',
        name: 'Spouse',
        isAdmin: false,
        themePreference: null,
      },
      householdId: '22222222-2222-4222-8222-222222222222',
      sessionToken: 'tok',
    }
    expect(requireUser(memberLocals).email).toBe('spouse@family.test')
    try {
      requireAdmin(memberLocals)
      throw new Error('Expected requireAdmin to throw')
    } catch (e) {
      expect((e as ApiError).status).toBe(403)
    }

    const adminLocals: App.Locals = {
      ...memberLocals,
      user: { ...memberLocals.user!, isAdmin: true },
    }
    expect(requireAdmin(adminLocals).isAdmin).toBe(true)
  })
})

describe('Family Profiles & Pediatric Safety Guardrails', () => {
  test('never assigns calorie-deficit goals to managed child profiles or under-18 birthYear', () => {
    const childAttempt = computeMemberTargets({
      role: 'child',
      isManagedProfile: true,
      birthYear: new Date().getFullYear() - 9,
      sex: 'male',
      weightKg: 30,
      heightCm: 135,
      activityLevel: 'active',
      goalKind: 'lose_moderate',
    })

    expect(childAttempt.isPediatric).toBe(true)
    expect(childAttempt.effectiveGoalKind).toBe('child_growth')
    expect(childAttempt.targetCalculation.mode).toBe('pediatric_growth')
    expect(childAttempt.targetCalculation.bmr).toBeNull()
    expect(childAttempt.dailyCalorieTarget).toBeGreaterThanOrEqual(1500)

    // Even if someone passes role: 'adult' with a 12-year-old's birth year, pediatric guardrail kicks in
    const teenGuard = computeMemberTargets({
      role: 'adult',
      birthYear: new Date().getFullYear() - 12,
      goalKind: 'lose_moderate',
    })
    expect(teenGuard.isPediatric).toBe(true)
    expect(teenGuard.effectiveRole).toBe('child')
    expect(teenGuard.effectiveGoalKind).toBe('child_growth')
  })

  test('computes high-satiety adult fat-loss targets cleanly', () => {
    const adult = computeMemberTargets({
      role: 'owner',
      birthYear: 1988,
      sex: 'male',
      heightCm: 180,
      weightKg: 92,
      activityLevel: 'moderate',
      goalKind: 'lose_moderate',
    })

    expect(adult.isPediatric).toBe(false)
    expect(adult.targetCalculation.mode).toBe('adult')
    expect(adult.dailyCalorieTarget).toBeGreaterThanOrEqual(1500)
    expect(adult.dailyProteinTargetG).toBeGreaterThanOrEqual(150)
  })

  test('OptionalMemberEmailSchema allows blank/null/omitted emails for profile-only family members', () => {
    expect(OptionalMemberEmailSchema.parse(undefined)).toBeUndefined()
    expect(OptionalMemberEmailSchema.parse(null)).toBeNull()
    expect(OptionalMemberEmailSchema.parse('')).toBeNull()
    expect(OptionalMemberEmailSchema.parse('   ')).toBeNull()
    expect(OptionalMemberEmailSchema.parse(' mom@example.com ')).toBe('mom@example.com')
    expect(OptionalMemberEmailSchema.safeParse('not-an-email').success).toBe(false)
  })

  test('non-login adult profile keeps adult targets instead of pediatric defaults', () => {
    const adultNoLogin = computeMemberTargets({
      role: 'adult',
      isManagedProfile: false,
      birthYear: 1962,
      sex: 'female',
      heightCm: 165,
      weightKg: 68,
      activityLevel: 'light',
      goalKind: 'maintain',
    })
    expect(adultNoLogin.isPediatric).toBe(false)
    expect(adultNoLogin.effectiveRole).toBe('adult')
    expect(adultNoLogin.effectiveGoalKind).toBe('maintain')
    expect(adultNoLogin.targetCalculation.mode).toBe('adult')
    expect(adultNoLogin.targetCalculation.bmr).not.toBeNull()
  })
})

describe('4-Lane AI Providers Vault & Secret Sanitization', () => {
  test('encrypts and decrypts provider secrets via tenant-bound AES-256-GCM without ever exposing plaintext in sanitized DTO', () => {
    const rawSecret = 'xai-live-super-secret-token-9876543210'
    const { encryptedSecret, secretMask } = encryptProviderSecret(rawSecret)
    expect(encryptedSecret.startsWith('v2:')).toBe(true)
    expect(encryptedSecret).not.toContain(rawSecret)
    expect(secretMask).toBe('xai-••••3210')
    expect(decryptProviderSecret(encryptedSecret)).toBe(rawSecret)
    expect(decryptProviderSecret(encryptedSecret, 'household:fam-a')).toBeNull()

    const famASecret = encryptProviderSecret('fam-a-secret-key', 'household:fam-a')
    expect(famASecret.encryptedSecret.startsWith('v2:')).toBe(true)
    expect(decryptProviderSecret(famASecret.encryptedSecret, 'household:fam-a')).toBe('fam-a-secret-key')
    expect(decryptProviderSecret(famASecret.encryptedSecret, 'household:fam-b')).toBeNull()
    expect(decryptProviderSecret(famASecret.encryptedSecret, 'site')).toBeNull()

    const builtin = findBuiltinProvider('xai')
    expect(builtin).toBeDefined()

    const sanitized = sanitizeProviderRecord(builtin, {
      id: 'xai',
      lane: 'chat',
      label: 'xAI / Grok',
      runtimeApi: 'openai-completions',
      baseUrl: 'https://api.x.ai/v1',
      authMode: 'api-key',
      encryptedSecret,
      secretMask,
      oauthAccountEmail: null,
      oauthExpiresAt: null,
      isCustom: false,
      enabled: true,
      verified: false,
      lastTestedAt: null,
      lastTestLatencyMs: null,
      lastTestMessage: null,
      lastTestError: null,
      configJson: { defaultModel: 'grok-4' },
      updatedAt: new Date(),
    })

    expect(sanitized.hasSecret).toBe(true)
    expect(sanitized.secretMask).toBe('xai-••••3210')
    expect(sanitized.supportsOAuth).toBe(true)
    const serialized = JSON.stringify(sanitized)
    expect(serialized).not.toContain(rawSecret)
    expect(serialized).not.toContain(encryptedSecret)
  })

  test('covers all 4 built-in provider lanes (chat, decision, stt, voice)', () => {
    const all = getAllBuiltinProviders()
    const lanes = new Set(all.map((p) => p.lane))
    expect(lanes.has('chat')).toBe(true)
    expect(lanes.has('decision')).toBe(true)
    expect(lanes.has('stt')).toBe(true)
    expect(lanes.has('voice')).toBe(true)
  })
})

describe('Ingredient Analysis & Product Catalog Integrity (Zero Hardcoded Demo Data)', () => {
  test('analyzes ingredient flags and NOVA groups dynamically without hardcoded starter products', () => {
    const upf = analyzeIngredients({
      ingredientsText: 'Water, Sugar, Soybean Oil, Sodium Caseinate, Mono- and Diglycerides, Dipotassium Phosphate, Natural and Artificial Flavors',
      calories: 35,
      proteinG: 0,
      fiberG: 0,
      addedSugarG: 5,
      sodiumMg: 15,
    })
    expect(upf.flags).toContain('seed_oils')
    expect(upf.estimatedNovaGroup).toBe(4)

    const leanProtein = analyzeIngredients({
      ingredientsText: 'Chicken breast, water, salt',
      calories: 130,
      proteinG: 26,
      fiberG: 0,
      addedSugarG: 0,
      sodiumMg: 340,
    })
    expect(leanProtein.flags).toContain('high_protein')
    expect(typeof attachListingsToProducts).toBe('function')
  })
})

describe('Recipe Parsing, Store Classification & Local Agent Docs Fallback', () => {
  test('parses ISO-8601 durations, ingredient lines, and JSON-LD recipe drafts', () => {
    expect(parseIso8601DurationMinutes('PT15M')).toBe(15)
    expect(parseIso8601DurationMinutes('PT1H30M')).toBe(90)
    expect(inferEffortLevel(10, 8)).toBe('quick_15')
    expect(inferEffortLevel(15, 20)).toBe('weeknight_30')

    const parsedIng = parseIngredientLine('2 tbsp olive oil')
    expect(parsedIng.amount).toBe('2 tbsp')
    expect(parsedIng.name).toBe('olive oil')

    const draft = extractedRecipeToDraft('https://example.com/tacos', {
      title: 'Sheet-Pan Chicken Fajita Bowls',
      servings: '4 servings',
      prepTime: 'PT10M',
      cookTime: 'PT20M',
      ingredients: ['1.5 lbs chicken breast', '2 bell peppers'],
      instructions: ['Slice peppers and chicken.', 'Roast at 425F for 20 minutes.'],
      nutrition: {
        calories: '410 kcal',
        proteinContent: '44 g',
        carbohydrateContent: '28 g',
        fatContent: '12 g',
        fiberContent: '7 g',
      },
    })

    expect(draft.servings).toBe(4)
    expect(draft.prepMinutes).toBe(10)
    expect(draft.cookMinutes).toBe(20)
    expect(draft.effortLevel).toBe('weeknight_30')
    expect(draft.caloriesPerServing).toBe(410)
    expect(draft.proteinPerServingG).toBe(44)
    expect(draft.ingredientsJson.length).toBe(2)
  })

  test('infers store chainSlug and role accurately for local discovery', () => {
    expect(inferChainAndRole('Walmart Supercenter').chainSlug).toBe('walmart')
    expect(inferChainAndRole('Walmart Supercenter').storeRole).toBe('primary')
    expect(inferChainAndRole('Costco Wholesale').storeRole).toBe('bulk')
    expect(inferChainAndRole("Martin's Super Markets").chainSlug).toBe('martins')
    expect(inferChainAndRole('South Bend Farmers Market').storeRole).toBe('farmers_market')
    expect(slugifyStoreName("Trader Joe's #42")).toBe('trader-joe-s-42')
  })

  test('loads local markdown agent docs cleanly even when agents server is offline', () => {
    const docs = loadLocalSourceDocs()
    expect(Object.keys(docs).length).toBeGreaterThanOrEqual(6)
    expect(docs['profiles/kitchen-chat']).toBeDefined()
    expect(docs['profiles/product-researcher']).toBeDefined()
    expect(docs['profiles/vision-calibrator']).toBeDefined()
  })
})

describe('HTTP Error Handling, UUID Validation & Extension CORS Headers', () => {
  test('detects DB unavailable errors cleanly and returns structured 503 JSON', async () => {
    const connErr = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5435'), {
      code: 'ECONNREFUSED',
    })
    expect(isDbUnavailableError(connErr)).toBe(true)

    const res = handleApiError(connErr, 'test-context')
    expect(res.status).toBe(503)
    const body = (await res.json()) as { ok: boolean; code: string; error: string }
    expect(body.ok).toBe(false)
    expect(body.code).toBe('DB_UNAVAILABLE')
    expect(body.error.length).toBeGreaterThan(10)
  })

  test('builds CORS headers for Chrome/Firefox extensions and localhost', () => {
    const extReq = new Request('http://localhost:5173/api/shopping-lists/123/extension-payload', {
      headers: { Origin: 'chrome-extension://abcdefghijklmnop' },
    })
    const extHeaders = buildExtensionCorsHeaders(extReq)
    expect(extHeaders['Access-Control-Allow-Origin']).toBe('chrome-extension://abcdefghijklmnop')
    expect(extHeaders['Access-Control-Allow-Credentials']).toBe('true')

    expect(isUuid('550e8400-e29b-41d4-a716-446655440000')).toBe(true)
    expect(isUuid('not-a-uuid')).toBe(false)
  })
})

describe('SvelteKit Route Handlers (Graceful Offline & Security Behavior)', () => {
  const adminLocals: App.Locals = {
    user: {
      id: '11111111-1111-4111-8111-111111111111',
      email: 'owner@family.test',
      name: 'Owner',
      isAdmin: true,
      themePreference: null,
    },
    householdId: '22222222-2222-4222-8222-222222222222',
    sessionToken: 'test-token',
  }

  test('GET /api/auth/me returns clean unauthenticated payload without throwing', async () => {
    const res = await getAuthMe({
      locals: { user: null, householdId: null, sessionToken: null },
      url: new URL('http://localhost:5173/api/auth/me'),
    } as never)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { ok: boolean; authenticated: boolean; user: unknown }
    expect(body.ok).toBe(true)
    expect(body.authenticated).toBe(false)
    expect(body.user).toBeNull()
  })

  test('GET /api/nutrition-kb searches clinical nutrition RAG docs cleanly', async () => {
    const res = await getNutritionKb({
      url: new URL('http://localhost:5173/api/nutrition-kb?q=creamer'),
    } as never)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { ok: boolean; docs: Array<{ id: string }> }
    expect(body.ok).toBe(true)
    expect(body.docs.length).toBeGreaterThanOrEqual(1)
    expect(body.docs.some((d) => d.id === 'liquid-calories-and-condiment-leaks')).toBe(true)
  })

  test('GET /api/products/search rejects unauthenticated requests with 401', async () => {
    const res = await searchProductsHandler({
      locals: { user: null, householdId: null, sessionToken: null },
      url: new URL('http://localhost:5173/api/products/search?q='),
    } as never)
    expect(res.status).toBe(401)
  })

  test('GET /api/products/search returns real DB results with zero hardcoded starter demos', async () => {
    const res = await searchProductsHandler({
      locals: adminLocals,
      url: new URL('http://localhost:5173/api/products/search?q='),
    } as never)
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      ok: boolean
      products: Array<{ externalId?: string | null }>
      engine: string
    }
    expect(body.ok).toBe(true)
    expect(Array.isArray(body.products)).toBe(true)
    expect(body.products.some((p) => String(p.externalId ?? '').startsWith('seed:'))).toBe(false)
  })

  const nonAdminMemberLocals: App.Locals = {
    user: {
      id: '33333333-3333-4333-8333-333333333333',
      email: 'member@family.test',
      name: 'Member',
      isAdmin: false,
      themePreference: null,
    },
    householdId: '22222222-2222-4222-8222-222222222222',
    householdRole: 'adult',
    isManagedProfile: false,
    sessionToken: 'member-token',
  }

  test('requireSiteAdmin and requireHouseholdAdmin enforce two-tier role boundaries', async () => {
    expect(() => requireSiteAdmin(nonAdminMemberLocals)).toThrow()
    expect(requireSiteAdmin(adminLocals).id).toBe(adminLocals.user!.id)

    const ownerLocals: App.Locals = {
      ...nonAdminMemberLocals,
      householdRole: 'owner',
      isManagedProfile: false,
    }
    const adultLocals: App.Locals = {
      ...nonAdminMemberLocals,
      householdRole: 'adult',
      isManagedProfile: false,
    }
    const childLocals: App.Locals = {
      ...nonAdminMemberLocals,
      householdRole: 'child',
      isManagedProfile: false,
    }
    const managedAdultLocals: App.Locals = {
      ...nonAdminMemberLocals,
      householdRole: 'adult',
      isManagedProfile: true,
    }

    expect((await requireHouseholdAdmin(ownerLocals)).role).toBe('owner')
    expect((await requireHouseholdAdmin(adultLocals)).role).toBe('adult')
    await expect(requireHouseholdAdmin(childLocals)).rejects.toThrow()
    await expect(requireHouseholdAdmin(managedAdultLocals)).rejects.toThrow()
  })

  test('GET /api/admin/** rejects unauthenticated and non-admin requests with 401/403 and allows site admins', async () => {
    const unauth = await getAdminProviders({
      locals: { user: null, householdId: null, sessionToken: null },
    } as never)
    expect(unauth.status).toBe(401)

    const nonAdminProviders = await getAdminProviders({ locals: nonAdminMemberLocals } as never)
    expect(nonAdminProviders.status).toBe(403)
    const nonAdminModels = await getAdminProviderModels({
      locals: nonAdminMemberLocals,
      params: { id: 'xai' },
    } as never)
    expect(nonAdminModels.status).toBe(403)
    const nonAdminOAuth = await getAdminProviderOAuth({
      locals: nonAdminMemberLocals,
      params: { id: 'xai' },
    } as never)
    expect(nonAdminOAuth.status).toBe(403)
    const nonAdminAgents = await getAdminAgents({ locals: nonAdminMemberLocals } as never)
    expect(nonAdminAgents.status).toBe(403)
    const nonAdminAgent = await getAdminAgentById({
      locals: nonAdminMemberLocals,
      params: { agentId: 'kitchen-chat' },
    } as never)
    expect(nonAdminAgent.status).toBe(403)
    const nonAdminDocs = await getAdminDocs({ locals: nonAdminMemberLocals } as never)
    expect(nonAdminDocs.status).toBe(403)
    const nonAdminDoc = await getAdminDocById({
      locals: nonAdminMemberLocals,
      params: { docId: 'profiles/kitchen-chat' },
    } as never)
    expect(nonAdminDoc.status).toBe(403)

    const okRes = await getAdminProviders({ locals: adminLocals } as never)
    expect(okRes.status).toBe(200)
    const body = (await okRes.json()) as {
      ok: boolean
      byLane: { chat: unknown[]; decision: unknown[]; stt: unknown[]; voice: unknown[] }
    }
    expect(body.ok).toBe(true)
    expect(body.byLane.chat.length).toBeGreaterThanOrEqual(6)
    expect(body.byLane.decision.length).toBeGreaterThanOrEqual(2)
    expect(body.byLane.stt.length).toBeGreaterThanOrEqual(4)
    expect(body.byLane.voice.length).toBeGreaterThanOrEqual(4)
  })

  test('GET /api/admin/docs falls back cleanly to local apps/agents/docs markdown files', async () => {
    const res = await getAdminDocs({ locals: adminLocals } as never)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { ok: boolean; docs: Array<{ id: string }> }
    expect(body.ok).toBe(true)
    expect(body.docs.length).toBeGreaterThanOrEqual(6)
  })

  test('POST /api/recipes/import-url blocks SSRF private/localhost URLs', async () => {
    const req = new Request('http://localhost:5173/api/recipes/import-url', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'http://127.0.0.1:5435/secret' }),
    })
    const res = await importRecipeUrl({ locals: adminLocals, request: req } as never)
    expect(res.status).toBe(400)
    const body = (await res.json()) as { ok: boolean; error: string }
    expect(body.ok).toBe(false)
    expect(body.error.toLowerCase()).toContain('blocked')
  })

  test('OPTIONS /api/shopping-lists/[id]/extension-payload returns CORS headers for browser extension', async () => {
    const req = new Request(
      'http://localhost:5173/api/shopping-lists/550e8400-e29b-41d4-a716-446655440000/extension-payload',
      {
        method: 'OPTIONS',
        headers: { Origin: 'chrome-extension://mealplanext123' },
      },
    )
    const res = await extensionOptions({ request: req } as never)
    expect(res.status).toBe(204)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('chrome-extension://mealplanext123')
  })
})

