export type AuthProviderKind = 'oidc'

export type AuthProviderPresetId =
  | 'authentik'
  | 'authelia'
  | 'pocket-id'
  | 'keycloak'
  | 'google'
  | 'oidc'

export type AuthProviderIcon = 'shield' | 'key' | 'globe'

export interface PublicAuthProvider {
  id: string
  name: string
  kind: AuthProviderKind
  preset: AuthProviderPresetId
  icon: AuthProviderIcon
}

export interface OidcProviderConfig {
  id: string
  name: string
  kind: 'oidc'
  preset: AuthProviderPresetId
  icon: AuthProviderIcon
  issuerUrl: string
  clientId: string
  clientSecret: string
  scopes: string[]
  autoLinkVerifiedEmail: boolean
  autoRegister: boolean
  adminGroups: string[]
}

export interface VerifiedExternalIdentity {
  providerId: string
  issuer: string
  subject: string
  email: string | null
  emailVerified: boolean
  name: string | null
  avatarUrl: string | null
  groups: string[]
  rawClaims: Record<string, unknown>
}

export interface AuthProviderDriver {
  readonly config: OidcProviderConfig
  publicInfo(): PublicAuthProvider
  buildAuthorizationUrl(params: {
    redirectUri: string
    state: string
    nonce: string
    codeChallenge: string
  }): Promise<string>
  exchangeCodeAndVerify(params: {
    code: string
    codeVerifier: string
    expectedNonce: string
    redirectUri: string
  }): Promise<VerifiedExternalIdentity>
}
