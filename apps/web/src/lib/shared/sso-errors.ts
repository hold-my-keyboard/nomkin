export const SSO_ERROR_MESSAGES = {
  provider_denied: 'SSO sign-in was cancelled or denied by the provider.',
  state_expired: 'Your SSO sign-in session expired. Please try again.',
  invalid_state: 'Invalid SSO state verification. Please try again.',
  missing_code: 'SSO provider did not return an authorization code.',
  provider_disabled: 'SSO provider is no longer enabled.',
  rate_limited: 'Too many SSO sign-in attempts. Please wait a few minutes and try again.',
  email_missing: 'Your SSO provider did not supply an email address.',
  email_link_disabled:
    'An account with this email already exists. Sign in with your password, then link SSO in Settings → My Profile.',
  email_link_password_account:
    'An account with this email already uses password sign-in and cannot be linked automatically. Sign in with your password, then link this SSO provider in Settings → My Profile.',
  email_link_unverified:
    'An account with this email already exists, but automatic SSO linking requires a verified email on both your Nomkin account and your SSO provider. Sign in with the SSO provider that you used to create this account.',
  registration_disabled:
    'SSO account creation is restricted. Ask a household admin for an invite link.',
  link_auth_required: 'Sign in to your Nomkin account before linking an SSO provider.',
  link_session_mismatch:
    'Your signed-in session changed while linking SSO. Please try linking again.',
  identity_already_linked: 'This SSO account is already linked to another Nomkin user.',
  provider_already_linked:
    'This SSO provider is already linked to your account. Disconnect it first to connect a different login.',
  auth_failed:
    'Unable to complete SSO sign-in. You can try again or sign in with email and password.',
} as const

export type SsoErrorCode = keyof typeof SSO_ERROR_MESSAGES

export function resolveSsoErrorMessage(rawCode: string | null | undefined): string | null {
  if (!rawCode) return null
  if (Object.prototype.hasOwnProperty.call(SSO_ERROR_MESSAGES, rawCode)) {
    return SSO_ERROR_MESSAGES[rawCode as SsoErrorCode]
  }
  return null
}

export function resolveSsoLinkedMessage(
  rawProviderId: string | null | undefined,
  providers: ReadonlyArray<{ id: string; name: string }>,
  linkedIdentities: ReadonlyArray<{ providerId: string }>,
): string | null {
  const providerId = rawProviderId?.trim()
  if (!providerId) return null
  const matchedProvider = providers.find((provider) => provider.id === providerId)
  if (!matchedProvider) return null
  const providerName = matchedProvider.name.trim()
  if (!providerName) return null
  if (!linkedIdentities.some((identity) => identity.providerId === matchedProvider.id)) {
    return null
  }
  return `Connected ${providerName} to your Nomkin account.`
}

export function mapApiErrorCodeToSsoError(code: string | undefined): SsoErrorCode {
  switch (code) {
    case 'SSO_EMAIL_MISSING':
      return 'email_missing'
    case 'SSO_EMAIL_LINK_DISABLED':
      return 'email_link_disabled'
    case 'SSO_EMAIL_LINK_PASSWORD_ACCOUNT':
      return 'email_link_password_account'
    case 'SSO_EMAIL_LINK_UNVERIFIED':
      return 'email_link_unverified'
    case 'SSO_REGISTRATION_DISABLED':
      return 'registration_disabled'
    case 'SSO_LINK_AUTH_REQUIRED':
      return 'link_auth_required'
    case 'SSO_LINK_SESSION_MISMATCH':
      return 'link_session_mismatch'
    case 'SSO_IDENTITY_ALREADY_LINKED':
      return 'identity_already_linked'
    case 'SSO_PROVIDER_ALREADY_LINKED':
      return 'provider_already_linked'
    default:
      return 'auth_failed'
  }
}
