import { z } from 'zod'
import type { AgentEffort, AgentSpeed } from './tuning'

export type ProviderLane = 'chat' | 'decision' | 'stt' | 'voice'

export type ChatProviderApi =
  | 'openai-completions'
  | 'openai-responses'
  | 'openai-codex-responses'
  | 'anthropic-messages'
  | 'google-generative-ai'
  | 'google-interactions'

export type DecisionProviderApi = 'systemone' | 'openai-decisions'
export type SttProviderApi = 'openai-whisper' | 'groq-whisper' | 'elevenlabs-scribe' | 'deepgram' | 'browser-web-speech'
export type VoiceProviderApi = 'xai-realtime' | 'openai-realtime' | 'elevenlabs-tts' | 'openai-tts'

export type AuthMode = 'api-key' | 'oauth' | 'none' | 'custom-header'

export type OAuthSignInFlow = 'xai' | 'openai-codex' | 'google-ai-ultra'

/** OAuth sign-in flows the agents service can drive headlessly (device-code or PKCE loopback + manual paste). */
export const OAUTH_SUPPORTED_PROVIDERS: readonly OAuthSignInFlow[] = ['xai', 'openai-codex', 'google-ai-ultra']

/** Maps any provider id alias (e.g. `openai`) to its OAuth sign-in flow, or null when the provider has none. */
export function normalizeOAuthProviderId(providerId: string | null | undefined): OAuthSignInFlow | null {
  const normalized = (providerId ?? '').trim().toLowerCase()
  if (normalized === 'xai') return 'xai'
  if (normalized === 'openai' || normalized === 'openai-codex') return 'openai-codex'
  if (normalized === 'google-ai-ultra' || normalized === 'google-ultra') return 'google-ai-ultra'
  return null
}

export function isOAuthSupportedProvider(providerId: string | null | undefined): boolean {
  return normalizeOAuthProviderId(providerId) !== null
}

export interface ProviderSignInSpec {
  flow: OAuthSignInFlow
  label: string
  verificationBaseUrl?: string
  runtimeApi?: ChatProviderApi
  baseUrl?: string
  models?: 'listing' | 'catalog'
  /** PKCE flows that need the app's own OAuth client (e.g. Google AI Ultra Desktop-app Client ID + Secret). */
  requiresClientCredentials?: boolean
  /** Loopback-redirect flows where remote/LAN users paste the final callback URL (or code) back in. */
  manualCallback?: boolean
}

export interface SignInLoginState {
  phase: 'starting' | 'waiting' | 'done' | 'failed' | 'cancelled'
  userCode: string | null
  verificationUri: string | null
  expiresAt: number | null
  message: string | null
  error: string | null
  startedAt: number
  /** True while the flow accepts a pasted callback URL / authorization code via `/oauth/:id/input`. */
  inputRequired?: boolean
  inputMessage?: string | null
  inputPlaceholder?: string | null
  /** Provider-mandated notices (e.g. Google Unpaid Services terms) shown next to the sign-in link. */
  notice?: string | null
  noticeLinks?: Array<{ label: string; url: string }>
}

export interface SignInStatus {
  signedIn: boolean
  account: string | null
  expiresAt: number | null
  login: SignInLoginState | null
}

export interface ProviderModelInfo {
  id: string
  label: string
  contextWindow?: number
  maxTokens?: number
  vision?: boolean
  reasoning?: boolean
  supportedEfforts?: AgentEffort[]
  serviceTiers?: AgentSpeed[]
  detail?: string
}

export interface ChatProviderDefinition {
  id: string
  lane: 'chat'
  label: string
  description: string
  defaultBaseUrl: string
  runtimeApi: ChatProviderApi
  fallbackModels: ProviderModelInfo[]
  apiKey: 'required' | 'optional'
  signIn?: ProviderSignInSpec
  serviceTiers?: AgentSpeed[]
  reasoningModelPattern?: string
  visionCapable?: boolean
  custom?: boolean
  concurrency: { parallel: boolean; maxParallel: number }
  /** Auth modes offered in Settings (defaults to api-key, plus oauth when `signIn` is present). */
  authModes?: AuthMode[]
  /** OAuth flow id used by `/api/oauth/:id/*` when it differs from the provider id. */
  oauthProviderId?: OAuthSignInFlow
  supportsTools?: boolean
  supportsReasoning?: boolean
}

/**
 * OAuth client credentials stored inside a provider row's `configJson` for PKCE flows that need the
 * app's own client (Google AI Ultra Desktop-app client). The secret is always stored encrypted
 * (AES-GCM, scoped like every other provider secret) and only its mask is ever returned to browsers.
 */
export interface OAuthClientConfigFields {
  oauthClientId?: string
  oauthClientSecretEncrypted?: string
  oauthClientSecretMask?: string
}

export function readOAuthClientConfig(configJson: unknown): OAuthClientConfigFields {
  if (!configJson || typeof configJson !== 'object') return {}
  const c = configJson as Record<string, unknown>
  const str = (v: unknown) => (typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined)
  return {
    oauthClientId: str(c.oauthClientId),
    oauthClientSecretEncrypted: str(c.oauthClientSecretEncrypted),
    oauthClientSecretMask: str(c.oauthClientSecretMask),
  }
}

/** Removes server-only OAuth client secret material from a configJson before it reaches a browser. */
export function stripOAuthClientSecret<T extends object>(configJson: T): T {
  if (!configJson || typeof configJson !== 'object' || !('oauthClientSecretEncrypted' in configJson)) return configJson
  const { oauthClientSecretEncrypted: _omit, ...rest } = configJson as T & { oauthClientSecretEncrypted?: string }
  return rest as T
}

/** Auth modes a built-in chat provider supports (OAuth-only providers such as Google AI Ultra return ['oauth']). */
export function chatProviderAuthModes(def: ChatProviderDefinition): AuthMode[] {
  if (def.authModes && def.authModes.length > 0) return [...def.authModes]
  return def.signIn ? ['api-key', 'oauth'] : ['api-key']
}

/** True when the provider can only be used via OAuth sign-in (no API key option). */
export function isOAuthOnlyChatProvider(def: ChatProviderDefinition | undefined | null): boolean {
  if (!def) return false
  const modes = chatProviderAuthModes(def)
  return modes.length === 1 && modes[0] === 'oauth'
}

export interface DecisionProviderDefinition {
  id: string
  lane: 'decision'
  label: string
  description: string
  defaultBaseUrl: string
  runtimeApi: DecisionProviderApi
  fallbackModelIds: string[]
  modalities: ('text' | 'image')[]
  primitives: ('choice' | 'score' | 'noul' | 'box')[]
  apiKey: 'required' | 'optional'
  customBaseUrl?: boolean
  concurrency: { parallel: boolean; maxParallel: number }
}

export interface SttProviderDefinition {
  id: string
  lane: 'stt'
  label: string
  description: string
  defaultBaseUrl: string
  runtimeApi: SttProviderApi
  fallbackModelIds: string[]
  apiKey: 'required' | 'optional'
  supportsVocabularyPrompt: boolean
  custom?: boolean
}

export interface VoiceProviderDefinition {
  id: string
  lane: 'voice'
  label: string
  description: string
  defaultBaseUrl: string
  runtimeApi: VoiceProviderApi
  mode: 'realtime' | 'tts'
  fallbackVoices: string[]
  fallbackModelIds: string[]
  apiKey: 'required' | 'optional'
  custom?: boolean
}

export const CustomChatEndpointSchema = z.object({
  id: z.string().min(2).max(64).regex(/^[a-z0-9-]+$/),
  label: z.string().min(1).max(80),
  baseUrl: z.string().url(),
  runtimeApi: z.enum([
    'openai-completions',
    'openai-responses',
    'openai-codex-responses',
    'anthropic-messages',
    'google-generative-ai',
  ]).default('openai-completions'),
  apiKey: z.enum(['required', 'optional']).default('optional'),
  modelIds: z.array(z.string()).default([]),
  visionCapable: z.boolean().default(false),
  reasoning: z.boolean().default(true),
  enabled: z.boolean().default(true),
  maxParallel: z.number().int().min(1).max(32).default(4),
  customCaPem: z.string().optional(),
})

export type CustomChatEndpoint = z.infer<typeof CustomChatEndpointSchema>

export const BUILTIN_CHAT_PROVIDERS: readonly ChatProviderDefinition[] = [
  {
    id: 'xai',
    lane: 'chat',
    label: 'xAI / Grok',
    description: 'Reasoning, research & Grok Vision via api.x.ai (API key or SuperGrok/X OAuth — live model discovery)',
    defaultBaseUrl: 'https://api.x.ai/v1',
    runtimeApi: 'openai-completions',
    apiKey: 'required',
    visionCapable: true,
    supportsTools: true,
    supportsReasoning: true,
    signIn: {
      flow: 'xai',
      label: 'Sign in with SuperGrok / X OAuth',
      baseUrl: 'https://api.x.ai/v1',
      runtimeApi: 'openai-completions',
      models: 'listing',
    },
    reasoningModelPattern: 'grok-3|grok-4|grok-5',
    // No hardcoded defaults: models are discovered live from GET /v1/models and cached in Postgres.
    fallbackModels: [],
    concurrency: { parallel: true, maxParallel: 8 },
  },
  {
    id: 'openai',
    lane: 'chat',
    label: 'OpenAI',
    description: 'GPT / Codex models via Developer API Key or ChatGPT/Codex OAuth (live model discovery)',
    defaultBaseUrl: 'https://api.openai.com/v1',
    runtimeApi: 'openai-responses',
    apiKey: 'required',
    visionCapable: true,
    supportsTools: true,
    supportsReasoning: true,
    serviceTiers: ['standard', 'flex', 'priority'],
    signIn: {
      flow: 'openai-codex',
      label: 'Sign in with OpenAI / ChatGPT OAuth',
      runtimeApi: 'openai-codex-responses',
      models: 'catalog',
    },
    reasoningModelPattern: 'gpt-5|gpt-6|o3|o4|codex',
    // No hardcoded defaults: models are discovered live from GET /v1/models (or Codex OAuth catalog) and cached.
    fallbackModels: [],
    concurrency: { parallel: true, maxParallel: 8 },
  },
  {
    id: 'deepseek',
    lane: 'chat',
    label: 'DeepSeek',
    description: 'DeepSeek V4.1 Flash, V4 Pro & reasoning via api.deepseek.com (API Key — live model discovery)',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    runtimeApi: 'openai-completions',
    apiKey: 'required',
    visionCapable: true,
    supportsTools: true,
    supportsReasoning: true,
    reasoningModelPattern: 'reasoner|r1|v4|flash|pro',
    // No hardcoded defaults: models are discovered live from GET /v1/models and cached in Postgres.
    fallbackModels: [],
    concurrency: { parallel: true, maxParallel: 6 },
  },
  {
    id: 'meta',
    lane: 'chat',
    label: 'Meta / Llama API',
    description: 'Llama models via Meta Llama API or compatible endpoint (live model discovery)',
    defaultBaseUrl: 'https://api.llama.com/compat/v1',
    runtimeApi: 'openai-completions',
    apiKey: 'required',
    visionCapable: true,
    supportsTools: true,
    // No hardcoded defaults: models are discovered live from GET /v1/models and cached in Postgres.
    fallbackModels: [],
    concurrency: { parallel: true, maxParallel: 6 },
  },
  {
    id: 'anthropic',
    lane: 'chat',
    label: 'Anthropic',
    description: 'Claude models via Anthropic Messages API (live model discovery)',
    defaultBaseUrl: 'https://api.anthropic.com',
    runtimeApi: 'anthropic-messages',
    apiKey: 'required',
    visionCapable: true,
    supportsTools: true,
    supportsReasoning: true,
    reasoningModelPattern: 'claude-4|claude-5|claude-sonnet-4|claude-opus-4',
    // No hardcoded defaults: models are discovered live from GET /v1/models and cached in Postgres.
    fallbackModels: [],
    concurrency: { parallel: true, maxParallel: 6 },
  },
  {
    id: 'google',
    lane: 'chat',
    label: 'Google AI (Gemini API)',
    description: 'Gemini multimodal reasoning & vision models via a Google AI Studio Gemini API key (live model discovery)',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    runtimeApi: 'google-generative-ai',
    apiKey: 'required',
    authModes: ['api-key'],
    visionCapable: true,
    supportsTools: true,
    supportsReasoning: true,
    reasoningModelPattern: 'gemini-2\\.5|gemini-[3-9]|thinking',
    // No hardcoded defaults: models are discovered live from GET /v1beta/models.
    fallbackModels: [],
    concurrency: { parallel: true, maxParallel: 8 },
  },
  {
    id: 'google-ai-ultra',
    lane: 'chat',
    label: 'Google AI Ultra Plan',
    description: 'Gemini via your Google AI Ultra subscription.',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    runtimeApi: 'google-interactions',
    apiKey: 'required',
    authModes: ['oauth'],
    oauthProviderId: 'google-ai-ultra',
    visionCapable: true,
    supportsTools: true,
    supportsReasoning: true,
    signIn: {
      flow: 'google-ai-ultra',
      label: 'Sign in with Google AI Ultra',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      runtimeApi: 'google-interactions',
      models: 'listing',
      requiresClientCredentials: true,
      manualCallback: true,
    },
    reasoningModelPattern: 'gemini-2\\.5|gemini-[3-9]|thinking',
    // No hardcoded defaults: models are discovered live after sign-in.
    fallbackModels: [],
    concurrency: { parallel: true, maxParallel: 4 },
  },
]

export const BUILTIN_DECISION_PROVIDERS: readonly DecisionProviderDefinition[] = [
  {
    id: 'typesafe-jev',
    lane: 'decision',
    label: 'TypeSafe Jev (System One)',
    description: 'Parallel System-1 decision model supporting choice, score, noul, and image bounding-box primitives',
    defaultBaseUrl: 'https://api.typesafe.ai/v1',
    runtimeApi: 'systemone',
    fallbackModelIds: ['jev-1.14.0', 'jev-latest'],
    modalities: ['text', 'image'],
    primitives: ['choice', 'score', 'noul', 'box'],
    apiKey: 'required',
    customBaseUrl: true,
    concurrency: { parallel: true, maxParallel: 12 },
  },
  {
    id: 'openai-decisions',
    lane: 'decision',
    label: 'OpenAI Decisions API',
    description: 'Structured parallel choice, rubric scoring, probability, and box decisions',
    defaultBaseUrl: 'https://api.openai.com/v1',
    runtimeApi: 'openai-decisions',
    fallbackModelIds: ['gpt-6-luna', 'gpt-5-decisions'],
    modalities: ['text', 'image'],
    primitives: ['choice', 'score', 'noul', 'box'],
    apiKey: 'required',
    customBaseUrl: true,
    concurrency: { parallel: true, maxParallel: 12 },
  },
]

export const BUILTIN_STT_PROVIDERS: readonly SttProviderDefinition[] = [
  {
    id: 'openai-whisper',
    lane: 'stt',
    label: 'OpenAI Transcribe / Whisper',
    description: 'High-accuracy dictation via /v1/audio/transcriptions (gpt-4o-transcribe / whisper-1)',
    defaultBaseUrl: 'https://api.openai.com/v1',
    runtimeApi: 'openai-whisper',
    fallbackModelIds: ['gpt-4o-transcribe', 'gpt-4o-mini-transcribe', 'whisper-1'],
    apiKey: 'required',
    supportsVocabularyPrompt: true,
  },
  {
    id: 'groq-whisper',
    lane: 'stt',
    label: 'Groq Whisper',
    description: 'Sub-second whisper-large-v3-turbo dictation',
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    runtimeApi: 'groq-whisper',
    fallbackModelIds: ['whisper-large-v3-turbo', 'whisper-large-v3'],
    apiKey: 'required',
    supportsVocabularyPrompt: true,
  },
  {
    id: 'elevenlabs-scribe',
    lane: 'stt',
    label: 'ElevenLabs Scribe',
    description: 'High-precision speech-to-text with multi-speaker & product-name accuracy',
    defaultBaseUrl: 'https://api.elevenlabs.io/v1',
    runtimeApi: 'elevenlabs-scribe',
    fallbackModelIds: ['scribe_v2', 'scribe_v1'],
    apiKey: 'required',
    supportsVocabularyPrompt: false,
  },
  {
    id: 'deepgram',
    lane: 'stt',
    label: 'Deepgram Nova',
    description: 'Streaming & batch low-latency transcription',
    defaultBaseUrl: 'https://api.deepgram.com/v1',
    runtimeApi: 'deepgram',
    fallbackModelIds: ['nova-3', 'nova-2'],
    apiKey: 'required',
    supportsVocabularyPrompt: true,
  },
  {
    id: 'local-whisper',
    lane: 'stt',
    label: 'Local OpenAI-Compat STT (Radiance / Speaches / faster-whisper)',
    description: 'Self-hosted /v1/audio/transcriptions on your LAN at $0 cost',
    defaultBaseUrl: 'http://localhost:8000/v1',
    runtimeApi: 'openai-whisper',
    fallbackModelIds: ['Systran/faster-whisper-large-v3', 'whisper-1'],
    apiKey: 'optional',
    supportsVocabularyPrompt: true,
    custom: true,
  },
  {
    id: 'browser-speech',
    lane: 'stt',
    label: 'Browser Web Speech (Fallback)',
    description: 'Zero-config built-in browser dictation when no server STT key is configured',
    defaultBaseUrl: '',
    runtimeApi: 'browser-web-speech',
    fallbackModelIds: ['browser-default'],
    apiKey: 'optional',
    supportsVocabularyPrompt: false,
  },
]

export const BUILTIN_VOICE_PROVIDERS: readonly VoiceProviderDefinition[] = [
  {
    id: 'xai-realtime',
    lane: 'voice',
    label: 'xAI Grok Voice (Realtime)',
    description: 'Default low-latency native speech-to-speech Grok Voice mode with barge-in & live tool calls',
    defaultBaseUrl: 'wss://api.x.ai/v1/realtime',
    runtimeApi: 'xai-realtime',
    mode: 'realtime',
    fallbackModelIds: ['grok-voice-realtime'],
    fallbackVoices: ['ara', 'rex', 'sal', 'eve', 'leo'],
    apiKey: 'required',
  },
  {
    id: 'openai-realtime',
    lane: 'voice',
    label: 'OpenAI Realtime Voice',
    description: 'Native speech-to-speech Realtime API with tool calling',
    defaultBaseUrl: 'wss://api.openai.com/v1/realtime',
    runtimeApi: 'openai-realtime',
    mode: 'realtime',
    fallbackModelIds: ['gpt-realtime', 'gpt-4o-realtime-preview'],
    fallbackVoices: ['alloy', 'ash', 'coral', 'sage', 'shimmer'],
    apiKey: 'required',
  },
  {
    id: 'elevenlabs-tts',
    lane: 'voice',
    label: 'ElevenLabs TTS (Modular Voice Mode)',
    description: 'Ultra-natural streaming TTS paired with any chat model (including Grok, DeepSeek, Radiance)',
    defaultBaseUrl: 'https://api.elevenlabs.io/v1',
    runtimeApi: 'elevenlabs-tts',
    mode: 'tts',
    fallbackModelIds: ['eleven_flash_v2_5', 'eleven_multilingual_v2'],
    fallbackVoices: ['Rachel', 'Adam', 'Bella'],
    apiKey: 'required',
  },
  {
    id: 'openai-tts',
    lane: 'voice',
    label: 'OpenAI TTS (Modular Voice Mode)',
    description: 'Fast streaming speech synthesis via /v1/audio/speech',
    defaultBaseUrl: 'https://api.openai.com/v1',
    runtimeApi: 'openai-tts',
    mode: 'tts',
    fallbackModelIds: ['gpt-4o-mini-tts', 'tts-1'],
    fallbackVoices: ['coral', 'sage', 'alloy', 'onyx'],
    apiKey: 'required',
  },
  {
    id: 'local-tts',
    lane: 'voice',
    label: 'Local OpenAI-Compat TTS (Kokoro / Piper / Radiance)',
    description: 'Self-hosted /v1/audio/speech on your LAN at $0 cost',
    defaultBaseUrl: 'http://localhost:8880/v1',
    runtimeApi: 'openai-tts',
    mode: 'tts',
    fallbackModelIds: ['kokoro', 'piper'],
    fallbackVoices: ['af_heart', 'am_michael'],
    apiKey: 'optional',
    custom: true,
  },
]

/**
 * Turns a user-configured Custom Endpoint (e.g. Local Radiance Stack) into a first-class
 * ChatProviderDefinition so it appears identically in every agent default and chat header picker.
 */
export function customEndpointToChatProvider(entry: CustomChatEndpoint): ChatProviderDefinition {
  return {
    id: entry.id,
    lane: 'chat',
    label: entry.label,
    description: `Custom endpoint (${entry.baseUrl})`,
    defaultBaseUrl: entry.baseUrl,
    runtimeApi: entry.runtimeApi,
    apiKey: entry.apiKey,
    visionCapable: entry.visionCapable,
    reasoningModelPattern: entry.reasoning ? '.' : undefined,
    fallbackModels: entry.modelIds.map((id) => ({
      id,
      label: id,
      vision: entry.visionCapable,
      reasoning: entry.reasoning,
      supportedEfforts: entry.reasoning ? ['off', 'low', 'medium', 'high'] : undefined,
    })),
    custom: true,
    concurrency: { parallel: entry.maxParallel > 1, maxParallel: entry.maxParallel },
  }
}

export function effectiveChatProviders(customEndpoints: readonly CustomChatEndpoint[] = []): ChatProviderDefinition[] {
  return [...BUILTIN_CHAT_PROVIDERS, ...customEndpoints.filter((c) => c.enabled).map(customEndpointToChatProvider)]
}

/** Default agent lineup — agents start unassigned (disabled) until an admin assigns a configured provider. */
export interface AgentRoleDefinition {
  id: string
  label: string
  description: string
  docId: string
  defaultProvider: string
  defaultModel: string
  defaultEffort: AgentEffort
  defaultSpeed: AgentSpeed
  requiresVision?: boolean
  /** True for internal pipeline/background workers that must never be chatted with directly in Kitchen AI or Voice Mode. */
  isBackgroundWorker?: boolean
  defaultTools: string[]
}

export const AGENT_ROSTER: readonly AgentRoleDefinition[] = [
  {
    id: 'kitchen-chat',
    label: 'Pip — Kitchen Buddy',
    description: 'Your personal kitchen buddy for food logging, daily targets, recipes, meal plans, grocery lists, product lookups, and family messages.',
    docId: 'profiles/kitchen-chat',
    defaultProvider: '',
    defaultModel: '',
    defaultEffort: 'medium',
    defaultSpeed: 'standard',
    defaultTools: [
      'get_day_food_logs',
      'log_meal_capture',
      'log_food',
      'update_food_log',
      'delete_food_log',
      'get_household_overview',
      'update_member_targets',
      'send_family_message',
      'get_family_messages',
      'mark_family_message_read',
      'search_catalog',
      'research_product',
      'save_product_card',
      'compare_swaps',
      'archive_product_card',
      'recipe_search',
      'list_cookbooks',
      'search_dish_families',
      'get_recipe_wiki',
      'hunt_recipes',
      'import_recipe_url',
      'propose_recipe_promotion',
      'get_meal_plan',
      'save_meal_plan',
      'get_meal_plan_needs',
      'match_recipe_to_stores',
      'discover_local_stores',
      'get_store_deals',
      'optimize_haul',
      'get_shopping_lists',
      'add_to_shopping_list',
      'log_workout',
      'get_workouts',
      'suggest_workout',
      'log_body_metrics',
      'get_habits_today',
      'complete_habit',
      'manage_checklist',
      'create_daily_routine',
      'search_web',
      'extract_page',
      'medical_rag',
      'pantry_lookup',
      'get_diabetes_profile',
      'get_glucose_summary',
      'log_glucose_reading',
      'log_insulin_dose',
    ],
  },
  {
    id: 'product-researcher',
    label: 'Product Research & Card Builder',
    description: 'Researches products via Kagi, SearXNG, Playwright & OpenNutrition and persists rich Postgres Product Cards.',
    docId: 'profiles/product-researcher',
    defaultProvider: '',
    defaultModel: '',
    defaultEffort: 'low',
    defaultSpeed: 'standard',
    isBackgroundWorker: true,
    defaultTools: ['search_catalog', 'research_product', 'search_web', 'extract_page', 'browser_session', 'save_product_card', 'compare_swaps'],
  },
  {
    id: 'log-solidifier',
    label: 'Background Log Solidifier',
    description: 'Async worker that deeply researches quick/offline mobile captures and turns them into verified type-safe nutrition records.',
    docId: 'profiles/log-solidifier',
    defaultProvider: '',
    defaultModel: '',
    defaultEffort: 'low',
    defaultSpeed: 'standard',
    isBackgroundWorker: true,
    defaultTools: [
      'search_catalog',
      'research_product',
      'search_web',
      'extract_page',
      'browser_session',
      'save_product_card',
      'solidify_log_item',
      'solidify_meal_log',
      'decompose_meal_capture',
      'save_meal_items',
      'pantry_lookup',
      'recipe_search',
      'run_decision_judge',
    ],
  },
  {
    id: 'vision-calibrator',
    label: 'Calibrated Meal Photo & Receipt Vision',
    description: 'Grok Vision + household dinnerware dimensions + scale references + System-1 box detection grounded in OpenNutrition.',
    docId: 'profiles/vision-calibrator',
    defaultProvider: '',
    defaultModel: '',
    defaultEffort: 'medium',
    defaultSpeed: 'standard',
    requiresVision: true,
    isBackgroundWorker: true,
    defaultTools: ['search_catalog', 'get_dinnerware_profiles', 'run_decision_box', 'save_product_card', 'solidify_log_item'],
  },
  {
    id: 'meal-planner',
    label: 'Meal Planner & Clinical Nutritionist',
    description: 'Builds modular weeknight family meal plans using easy recipes, active deals, needed-ingredient tracking, and evidence-based medical/diet RAG.',
    docId: 'profiles/meal-planner',
    defaultProvider: '',
    defaultModel: '',
    defaultEffort: 'medium',
    defaultSpeed: 'standard',
    defaultTools: [
      'medical_rag',
      'pantry_lookup',
      'get_diabetes_profile',
      'get_glucose_summary',
      'recipe_search',
      'get_recipe_wiki',
      'list_cookbooks',
      'search_dish_families',
      'hunt_recipes',
      'match_recipe_to_stores',
      'get_store_deals',
      'get_meal_plan',
      'save_meal_plan',
      'get_meal_plan_needs',
      'add_to_shopping_list',
    ],
  },
  {
    id: 'store-scout',
    label: 'Geo Store & Deal Scout',
    description: 'Discovers local grocers & farmers markets inside your travel radius, tracks circulars/coupons, and optimizes multi-store hauls.',
    docId: 'profiles/store-scout',
    defaultProvider: '',
    defaultModel: '',
    defaultEffort: 'medium',
    defaultSpeed: 'standard',
    defaultTools: [
      'search_web',
      'browser_session',
      'discover_local_stores',
      'report_discovered_store',
      'flag_non_grocery_stores',
      'save_store_deal',
      'optimize_haul',
    ],
  },
  {
    id: 'recipe-canonicalizer',
    label: 'Recipe Canonicalizer & Deduplicator',
    description: 'Evaluates household recipes promoted to Global, strips brand bias, matches Dish Families, and detects variants or wiki merges.',
    docId: 'profiles/recipe-canonicalizer',
    defaultProvider: '',
    defaultModel: '',
    defaultEffort: 'low',
    defaultSpeed: 'standard',
    isBackgroundWorker: true,
    defaultTools: ['recipe_search', 'search_dish_families'],
  },
  {
    id: 'recipe-hunter',
    label: 'AI Recipe Hunter & Importer',
    description: 'Searches trusted culinary sources, filters paywalls/listicles, and extracts clean structured recipes into Cookbooks.',
    docId: 'profiles/recipe-hunter',
    defaultProvider: '',
    defaultModel: '',
    defaultEffort: 'low',
    defaultSpeed: 'standard',
    isBackgroundWorker: true,
    defaultTools: ['search_web', 'hunt_recipes', 'import_recipe_url', 'recipe_search', 'search_dish_families'],
  },
  {
    id: 'fitness-coach',
    label: 'Bolt — Exercise & Movement Coach',
    description: 'Your upbeat movement & strength coach for logging workouts, tracking PRs and hydration, and building safe routines.',
    docId: 'profiles/fitness-coach',
    defaultProvider: '',
    defaultModel: '',
    defaultEffort: 'medium',
    defaultSpeed: 'standard',
    defaultTools: [
      'get_household_overview',
      'get_day_food_logs',
      'medical_rag',
      'log_workout',
      'get_workouts',
      'suggest_workout',
      'log_body_metrics',
      'get_habits_today',
      'get_diabetes_profile',
      'get_glucose_summary',
    ],
  },
  {
    id: 'quest-keeper',
    label: 'Tally — Quests, Routines & Habits Keeper',
    description: 'Your organized streak & checklist companion for daily routines, auto-habits, meal-prep boards, and family quests.',
    docId: 'profiles/quest-keeper',
    defaultProvider: '',
    defaultModel: '',
    defaultEffort: 'low',
    defaultSpeed: 'standard',
    defaultTools: [
      'get_household_overview',
      'get_day_food_logs',
      'get_meal_plan',
      'get_shopping_lists',
      'get_habits_today',
      'complete_habit',
      'manage_checklist',
      'create_daily_routine',
      'send_family_message',
    ],
  },
  {
    id: 'bug-reporter',
    label: 'Dev — Bug Reporter & Triage',
    description: 'Helps household members capture reproducible bug reports with screenshots and context, saved to Admin Bug Reports for GitHub export.',
    docId: 'profiles/bug-reporter',
    defaultProvider: '',
    defaultModel: '',
    defaultEffort: 'low',
    defaultSpeed: 'standard',
    defaultTools: [
      'create_bug_report',
      'list_bug_reports',
      'get_household_overview',
    ],
  },
]

const LEGACY_BACKGROUND_AGENT_ALIASES: readonly string[] = ['vision-analyzer']

/** Single source of truth for internal background worker agent IDs (never user-chat agents). */
export const BACKGROUND_AGENT_IDS: readonly string[] = [
  ...AGENT_ROSTER.filter((a) => a.isBackgroundWorker).map((a) => a.id),
  ...LEGACY_BACKGROUND_AGENT_ALIASES,
]

const BACKGROUND_AGENT_ID_SET = new Set(BACKGROUND_AGENT_IDS.map((id) => id.toLowerCase()))

/** True when `agentId` is an internal background worker rather than an interactive Kitchen AI / Voice agent. */
export function isBackgroundAgent(agentId: string | null | undefined): boolean {
  if (!agentId) return false
  return BACKGROUND_AGENT_ID_SET.has(agentId.trim().toLowerCase())
}
