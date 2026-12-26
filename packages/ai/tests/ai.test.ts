import { createCipheriv, createHash, randomBytes } from 'node:crypto'
import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import {
  AGENT_ROSTER,
  BUILTIN_CHAT_PROVIDERS,
  BUILTIN_DECISION_PROVIDERS,
  BUILTIN_STT_PROVIDERS,
  BUILTIN_VOICE_PROVIDERS,
  clampEffort,
  createAgentDocsRegistry,
  effectiveChatProviders,
  parseMarkdownDoc,
  runDecisionQuery,
} from '../src/index'
import { decryptSecret, encryptSecret, maskSecret, normalizeSecretScope } from '../src/secrets'

describe('@meal-plan/ai', () => {
  test('leaves agent roster unassigned by default while supporting custom Radiance endpoints everywhere', () => {
    for (const agent of AGENT_ROSTER) {
      expect(agent.defaultProvider).toBe('')
      expect(agent.defaultModel).toBe('')
    }
    const providers = effectiveChatProviders([
      {
        id: 'radiance-local',
        label: 'Local Radiance Stack',
        baseUrl: 'https://llm.local.example/v1',
        runtimeApi: 'openai-completions',
        apiKey: 'optional',
        modelIds: ['qwen3-32b-rad', 'qwen2.5-vl-72b'],
        visionCapable: true,
        reasoning: true,
        enabled: true,
        maxParallel: 4,
      },
    ])
    expect(providers.some((p) => p.id === 'xai')).toBe(true)
    expect(providers.some((p) => p.id === 'openai')).toBe(true)
    expect(providers.some((p) => p.id === 'deepseek')).toBe(true)
    expect(providers.some((p) => p.id === 'meta')).toBe(true)
    const radiance = providers.find((p) => p.id === 'radiance-local')
    expect(radiance?.custom).toBe(true)
    expect(radiance?.fallbackModels.length).toBe(2)
    expect(BUILTIN_DECISION_PROVIDERS.some((p) => p.id === 'typesafe-jev')).toBe(true)
    expect(BUILTIN_STT_PROVIDERS.some((p) => p.id === 'local-whisper')).toBe(true)
    expect(BUILTIN_VOICE_PROVIDERS.some((p) => p.id === 'xai-realtime')).toBe(true)
  })

  test('clamps thinking efforts cleanly to nearest supported model level', () => {
    expect(clampEffort(['off', 'low', 'medium', 'high'], 'xhigh')).toBe('high')
    expect(clampEffort(['low', 'high'], 'medium')).toBe('high')
    expect(clampEffort(['off', 'low', 'medium', 'high'], 'medium')).toBe('medium')
    expect(clampEffort([], 'high')).toBeNull()
  })

  test('parses Markdown agent docs and applies 3-layer overlays with templates', () => {
    const source = `# Product Researcher\n\n## Instructions\nYou help {{familyName}} find real products.\n\n## Rules\nAlways cite UPC.`
    const doc = parseMarkdownDoc('profiles/product-researcher', source)
    expect(doc.title).toBe('Product Researcher')
    expect(doc.sections.length).toBe(2)

    const registry = createAgentDocsRegistry({ 'profiles/product-researcher': source })
    expect(registry.render('profiles/product-researcher', 'Instructions', { familyName: 'The Reck family' })).toBe(
      'You help The Reck family find real products.',
    )

    const overlaid = registry.withOverlays([
      {
        doc: 'profiles/product-researcher',
        section: 'Rules',
        text: 'Always prefer Kirkland or Walmart Great Value alternatives when cheaper.',
      },
    ])
    expect(overlaid.sectionText('profiles/product-researcher', 'Rules')).toContain('Kirkland')
    expect(overlaid.getSource('profiles/product-researcher').raw).toContain('Always cite UPC.')
  })

  test('encrypts and decrypts secrets safely with tenant-bound AES-256-GCM (v2) and site-only v1 compat', () => {
    const master = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
    const token = 'xai-secret-key-9876543210'
    const siteCipher = encryptSecret(token, master)
    expect(siteCipher.startsWith('v2:')).toBe(true)
    expect(siteCipher).not.toContain(token)
    expect(decryptSecret(siteCipher, master)).toBe(token)
    expect(decryptSecret(siteCipher, master, 'site')).toBe(token)
    expect(() => decryptSecret(siteCipher, master, 'household:fam-a')).toThrow()
    expect(maskSecret(token)).toBe('xai-••••3210')

    const famACipher = encryptSecret('fam-a-key', master, 'household:fam-a')
    expect(famACipher.startsWith('v2:')).toBe(true)
    expect(decryptSecret(famACipher, master, 'household:fam-a')).toBe('fam-a-key')
    expect(() => decryptSecret(famACipher, master, 'household:fam-b')).toThrow()
    expect(() => decryptSecret(famACipher, master, 'site')).toThrow()

    // Legacy v1 ciphertext decrypts ONLY in 'site' scope and is rejected for household scopes
    const iv = randomBytes(12)
    const rootKey = Buffer.from(master, 'hex')
    const legacyCipher = createCipheriv('aes-256-gcm', rootKey, iv)
    const encrypted = Buffer.concat([legacyCipher.update('legacy-site-key', 'utf8'), legacyCipher.final()])
    const tag = legacyCipher.getAuthTag()
    const v1Payload = `v1:${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`
    expect(decryptSecret(v1Payload, master, 'site')).toBe('legacy-site-key')
    expect(() => decryptSecret(v1Payload, master, 'household:fam-a')).toThrow(/Legacy v1/)

    // Invalid scopes are rejected (including whitespace, trailing space, and path traversal)
    expect(() => normalizeSecretScope('household:')).toThrow()
    expect(() => normalizeSecretScope('household:   ')).toThrow()
    expect(() => normalizeSecretScope('household:fam-a ')).toThrow()
    expect(() => normalizeSecretScope('household: fam-a')).toThrow()
    expect(() => normalizeSecretScope('household:../site')).toThrow()
    expect(() => normalizeSecretScope('household:a/b')).toThrow()
    expect(() => normalizeSecretScope('household:a\\b')).toThrow()
    expect(() => normalizeSecretScope('site ' as never)).toThrow()
    expect(() => normalizeSecretScope('   ' as never)).toThrow()
    expect(() => normalizeSecretScope('' as never)).toThrow()
    expect(() => normalizeSecretScope('other' as never)).toThrow()
    expect(() => decryptSecret(famACipher, master, 'household:fam-a ')).toThrow()
    expect(() => createHash('sha256')).not.toThrow()
  })

  let fetchSpy: ReturnType<typeof spyOn> | null = null
  afterEach(() => {
    fetchSpy?.mockRestore()
    fetchSpy = null
  })

  test('typesafe-jev requires apiKey by default with pinned jev-1.14.0 fallback models, and remote https built-ins never default optional', () => {
    const jev = BUILTIN_DECISION_PROVIDERS.find((p) => p.id === 'typesafe-jev')
    expect(jev).toBeDefined()
    expect(jev?.apiKey).toBe('required')
    expect(jev?.fallbackModelIds).toEqual(['jev-1.14.0', 'jev-latest'])

    const allBuiltins = [
      ...BUILTIN_CHAT_PROVIDERS,
      ...BUILTIN_DECISION_PROVIDERS,
      ...BUILTIN_STT_PROVIDERS,
      ...BUILTIN_VOICE_PROVIDERS,
    ]
    for (const def of allBuiltins) {
      if (def.defaultBaseUrl.startsWith('https://') || def.defaultBaseUrl.startsWith('wss://')) {
        expect(def.apiKey).toBe('required')
      }
    }
  })

  test('runDecisionQuery speaks TypeSafe System One wire format (questions dict, Bearer auth, jev-1 normalization, and image/box headers)', async () => {
    const requests: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = []
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      requests.push({
        url,
        headers: (init?.headers as Record<string, string>) ?? {},
        body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
      })
      return new Response(JSON.stringify({ model: 'jev-1.14.0', answers: { umbrella: { type: 'noul', noul: 0.99 } } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }) as unknown as typeof fetch)

    // 1. Legacy jev-1 model normalizes to jev-1.14.0 and formats questions as a Record dict
    const textRes = await runDecisionQuery({
      api: 'systemone',
      baseUrl: 'https://api.typesafe.ai/v1/',
      apiKey: 'ts-live-secret',
      model: 'jev-1',
      state: { text: 'Holding an open umbrella in heavy rain.' },
      questions: [
        { id: 'umbrella', kind: 'noul', prompt: 'Holding an umbrella?' },
        { id: 'meal', kind: 'choice', prompt: 'Meal type?', options: ['breakfast', 'dinner'] },
        { id: 'quality', kind: 'score', prompt: 'Confidence?', min: 1, max: 3 },
      ],
    })
    expect(textRes.ok).toBe(true)
    expect(textRes.model).toBe('jev-1.14.0')
    expect(requests).toHaveLength(1)
    expect(requests[0]?.url).toBe('https://api.typesafe.ai/v1/systemone')
    expect(requests[0]?.headers.Authorization).toBe('Bearer ts-live-secret')
    expect(requests[0]?.headers['TypeSafe-Danger-Zone-Images']).toBeUndefined()
    expect(requests[0]?.body.model).toBe('jev-1.14.0')
    expect(requests[0]?.body.state).toBe('Holding an open umbrella in heavy rain.')
    const qDict = requests[0]?.body.questions as Record<string, { type: string; instructions: string; criteria?: unknown }>
    expect(Array.isArray(qDict)).toBe(false)
    expect(qDict.umbrella).toEqual({
      type: 'noul',
      instructions: 'Holding an umbrella?',
      criteria: { true: 'The statement is true', false: 'The statement is false' },
    })
    expect(qDict.meal).toEqual({
      type: 'choice',
      instructions: 'Meal type?',
      criteria: { breakfast: 'breakfast', dinner: 'dinner' },
    })
    expect(qDict.quality).toEqual({
      type: 'score',
      instructions: 'Confidence?',
      criteria: ['Level 1', 'Level 2', 'Level 3'],
    })

    // 2. Image / box queries set TypeSafe-Danger-Zone-Images: true, attach <image:plate> assets, and pin jev-latest -> jev-1.14.0
    const boxRes = await runDecisionQuery({
      api: 'systemone',
      baseUrl: 'http://lan-jev.local:8080/v1',
      apiKey: null,
      model: 'jev-latest',
      state: { text: 'Plate photo', imageBase64: 'data:image/png;base64,AAAA', imageMime: 'image/png' },
      questions: [{ id: 'plate_box', kind: 'box', prompt: 'Plate bounds' }],
    })
    expect(boxRes.ok).toBe(true)
    expect(requests).toHaveLength(2)
    expect(requests[1]?.headers.Authorization).toBeUndefined()
    expect(requests[1]?.headers['TypeSafe-Danger-Zone-Images']).toBe('true')
    expect(requests[1]?.body.model).toBe('jev-1.14.0')
    expect(requests[1]?.body.state).toBe('Plate photo\n<image:plate>')
    expect(requests[1]?.body.assets).toEqual({
      '<image:plate>': { type: 'image', format: 'png', data_base64: 'AAAA' },
    })
    expect((requests[1]?.body.questions as Record<string, unknown>).plate_box).toEqual({
      type: 'box',
      instructions: 'Plate bounds',
    })
  })
})
