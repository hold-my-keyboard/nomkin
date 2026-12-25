import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { createOidcDriver } from './oidc'
import { getAuthProviderPreset } from './presets'
import type { AuthProviderDriver, OidcProviderConfig, PublicAuthProvider } from './types'

const PROVIDER_ID_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/

const JsonProviderSchema = z.object({
  id: z.string().trim().regex(PROVIDER_ID_RE, 'Provider id must be lowercase alphanumeric/slug'),
  name: z.string().trim().min(1).max(60).optional(),
  kind: z.literal('oidc').default('oidc'),
  preset: z
    .enum(['authentik', 'authelia', 'pocket-id', 'keycloak', 'google', 'oidc'])
    .optional(),
  icon: z.enum(['shield', 'key', 'globe']).optional(),
  issuerUrl: z.string().trim().url(),
  clientId: z.string().trim().optional(),
  clientIdFile: z.string().trim().optional(),
  clientSecret: z.string().optional(),
  clientSecretFile: z.string().trim().optional(),
  scopes: z.array(z.string().trim().min(1)).optional(),
  autoLinkVerifiedEmail: z.boolean().optional(),
  autoRegister: z.boolean().optional(),
  adminGroups: z.array(z.string().trim().min(1)).optional(),
})

const JsonProvidersArraySchema = z.array(JsonProviderSchema)

function readSecretFromFile(filePath: string | undefined): string {
  const clean = filePath?.trim()
  if (!clean) return ''
  try {
    return readFileSync(clean, 'utf8').trim()
  } catch (err) {
    console.warn(`[nomkin:auth] Failed to read OIDC secret file "${clean}":`, err)
    return ''
  }
}

function parseBoolEnv(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === '') return fallback
  const lower = raw.trim().toLowerCase()
  if (lower === 'true' || lower === '1' || lower === 'yes') return true
  if (lower === 'false' || lower === '0' || lower === 'no') return false
  return fallback
}

function parseCommaList(raw: string | undefined): string[] {
  if (!raw?.trim()) return []
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}

function parseScopes(raw: string | undefined, fallback: string[]): string[] {
  if (!raw?.trim()) return fallback
  const parts = raw
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean)
  if (!parts.includes('openid')) parts.unshift('openid')
  return [...new Set(parts)]
}

function normalizeProviderConfig(
  input: z.infer<typeof JsonProviderSchema>,
  env: Record<string, string | undefined>,
): OidcProviderConfig | null {
  const preset = getAuthProviderPreset(input.preset ?? input.id)
  const clientId = input.clientId?.trim() || readSecretFromFile(input.clientIdFile)
  if (!clientId) return null

  const clientSecret =
    input.clientSecret !== undefined && input.clientSecret !== ''
      ? input.clientSecret.trim()
      : readSecretFromFile(input.clientSecretFile)

  const defaultAutoRegister = env.ALLOW_PUBLIC_REGISTRATION?.trim().toLowerCase() !== 'false'
  const scopes = input.scopes?.length ? [...new Set(['openid', ...input.scopes])] : preset.defaultScopes

  return {
    id: input.id.toLowerCase(),
    name: input.name?.trim() || preset.defaultName,
    kind: 'oidc',
    preset: preset.id,
    icon: input.icon ?? preset.icon,
    issuerUrl: input.issuerUrl.trim().replace(/\/+$/, ''),
    clientId,
    clientSecret,
    scopes,
    autoLinkVerifiedEmail: input.autoLinkVerifiedEmail ?? false,
    autoRegister: input.autoRegister ?? defaultAutoRegister,
    adminGroups: input.adminGroups ?? [],
  }
}

export function loadAuthProviderConfigs(
  env: Record<string, string | undefined> = process.env,
): OidcProviderConfig[] {
  // Single master switch: off unless AUTH_OIDC_ENABLED is true, 1 or yes, in any letter case.
  if (!parseBoolEnv(env.AUTH_OIDC_ENABLED, false)) {
    return []
  }

  const byId = new Map<string, OidcProviderConfig>()

  const rawJson = env.AUTH_PROVIDERS_JSON?.trim()
  if (rawJson) {
    try {
      const parsed = JsonProvidersArraySchema.parse(JSON.parse(rawJson))
      for (const entry of parsed) {
        const cfg = normalizeProviderConfig(entry, env)
        if (cfg && !byId.has(cfg.id)) {
          byId.set(cfg.id, cfg)
        }
      }
    } catch (err) {
      console.error('[nomkin:auth] Invalid AUTH_PROVIDERS_JSON configuration:', err)
    }
  }

  // Single-provider configuration. Off unless AUTH_OIDC_ENABLED is true, 1 or yes, in any letter case.
  const preset = getAuthProviderPreset(env.AUTH_OIDC_PROVIDER)
  const id = (env.AUTH_OIDC_ID?.trim() || preset.id).toLowerCase()
  const issuerUrl = env.AUTH_OIDC_ISSUER?.trim()
  if (issuerUrl && PROVIDER_ID_RE.test(id) && !byId.has(id)) {
    const defaultAutoRegister = env.ALLOW_PUBLIC_REGISTRATION?.trim().toLowerCase() !== 'false'
    const clientId =
      env.AUTH_OIDC_CLIENT_ID?.trim() || readSecretFromFile(env.AUTH_OIDC_CLIENT_ID_FILE)
    const clientSecret =
      env.AUTH_OIDC_CLIENT_SECRET?.trim() || readSecretFromFile(env.AUTH_OIDC_CLIENT_SECRET_FILE)

    if (clientId) {
      byId.set(id, {
        id,
        name: env.AUTH_OIDC_NAME?.trim() || preset.defaultName,
        kind: 'oidc',
        preset: preset.id,
        icon: preset.icon,
        issuerUrl: issuerUrl.replace(/\/+$/, ''),
        clientId,
        clientSecret,
        scopes: parseScopes(env.AUTH_OIDC_SCOPES, preset.defaultScopes),
        autoLinkVerifiedEmail: parseBoolEnv(env.AUTH_OIDC_AUTO_LINK_VERIFIED_EMAIL, false),
        autoRegister: parseBoolEnv(env.AUTH_OIDC_AUTO_REGISTER, defaultAutoRegister),
        adminGroups: parseCommaList(env.AUTH_OIDC_ADMIN_GROUPS),
      })
    }
  }

  return [...byId.values()]
}

export function listPublicAuthProviders(
  env: Record<string, string | undefined> = process.env,
): PublicAuthProvider[] {
  return loadAuthProviderConfigs(env).map((cfg) => ({
    id: cfg.id,
    name: cfg.name,
    kind: cfg.kind,
    preset: cfg.preset,
    icon: cfg.icon,
  }))
}

export function getAuthProviderDriver(
  providerId: string,
  env: Record<string, string | undefined> = process.env,
  deps?: { fetchImpl?: typeof fetch },
): AuthProviderDriver | null {
  const normalized = providerId.trim().toLowerCase()
  const config = loadAuthProviderConfigs(env).find((cfg) => cfg.id === normalized)
  if (!config) return null
  return createOidcDriver(config, deps)
}
