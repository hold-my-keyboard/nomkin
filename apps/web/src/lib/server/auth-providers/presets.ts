import type { AuthProviderIcon, AuthProviderPresetId } from './types'

export interface AuthProviderPreset {
  id: AuthProviderPresetId
  defaultName: string
  icon: AuthProviderIcon
  defaultScopes: string[]
}

export const AUTH_PROVIDER_PRESETS: Record<AuthProviderPresetId, AuthProviderPreset> = {
  authentik: {
    id: 'authentik',
    defaultName: 'Authentik',
    icon: 'shield',
    defaultScopes: ['openid', 'email', 'profile'],
  },
  authelia: {
    id: 'authelia',
    defaultName: 'Authelia',
    icon: 'shield',
    defaultScopes: ['openid', 'email', 'profile'],
  },
  'pocket-id': {
    id: 'pocket-id',
    defaultName: 'Pocket ID',
    icon: 'key',
    defaultScopes: ['openid', 'email', 'profile'],
  },
  keycloak: {
    id: 'keycloak',
    defaultName: 'Keycloak',
    icon: 'shield',
    defaultScopes: ['openid', 'email', 'profile'],
  },
  google: {
    id: 'google',
    defaultName: 'Google',
    icon: 'globe',
    defaultScopes: ['openid', 'email', 'profile'],
  },
  oidc: {
    id: 'oidc',
    defaultName: 'SSO',
    icon: 'shield',
    defaultScopes: ['openid', 'email', 'profile'],
  },
}

export function getAuthProviderPreset(raw: string | undefined | null): AuthProviderPreset {
  const normalized = (raw ?? 'oidc').trim().toLowerCase() as AuthProviderPresetId
  return AUTH_PROVIDER_PRESETS[normalized] ?? AUTH_PROVIDER_PRESETS.oidc
}
