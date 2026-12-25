export const SSO_ERROR_MESSAGES = {
  provider_denied: 'SSO sign-in was cancelled or denied by the provider.',
  state_expired: 'Your SSO sign-in session expired. Please try again.',
  invalid_state: 'Invalid SSO state verification. Please try again.',
  missing_code: 'SSO provider did not return an authorization code.',
  provider_disabled: 'SSO provider is no longer enabled.',
  rate_limited: 'Too many SSO sign-in attempts. Please wait a few minutes and try again.',
  email_missing: 'Your SSO provider did not supply an email address.',
  email_link_disabled: 'An account with this email already exists. Sign in with your password.',
  email_link_password_account:
    'An account with this email already uses password sign-in and cannot be linked automatically. Sign in with your password.',
  email_link_unverified:
    'An account with this email already exists, but automatic SSO linking requires a verified email on both your Nomkin account and your SSO provider. Sign in with the SSO provider that you used to create this account.',
  registration_disabled:
    'SSO account creation is restricted. Ask a household admin for an invite link.',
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
    default:
      return 'auth_failed'
  }
}
