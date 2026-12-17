const DEFAULT_SECRETS_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
const DEFAULT_AUTH_SECRET = 'dev-auth-secret-change-me-in-production-32-chars-min'

function isProductionRuntime(): boolean {
  return process.env.NODE_ENV === 'production' && process.env.npm_lifecycle_event !== 'build'
}

export function getAgentsUrl(): string {
  return (process.env.AGENTS_URL?.trim() || 'http://localhost:4100').replace(/\/+$/, '')
}

export function getAgentsApiToken(): string | null {
  return process.env.AGENTS_API_TOKEN?.trim() || null
}

export function getAgentsAuthHeaders(): Record<string, string> {
  const token = getAgentsApiToken()
  return token ? { Authorization: `Bearer ${token}` } : {}
}

export function getBrowserServiceUrl(): string {
  return (process.env.BROWSER_SERVICE_URL?.trim() || 'http://localhost:4200').replace(/\/+$/, '')
}

export function getAppUrl(request?: Request): string {
  const configured = process.env.APP_URL?.trim()
  if (configured) return configured.replace(/\/+$/, '')
  if (request) {
    try {
      return new URL(request.url).origin
    } catch {
      // fall through
    }
  }
  return 'http://localhost:5173'
}

export function getSecretsMasterKey(): string {
  const configured = process.env.SECRETS_MASTER_KEY?.trim()
  if (isProductionRuntime() && (!configured || configured === DEFAULT_SECRETS_KEY)) {
    throw new Error('SECRETS_MASTER_KEY must be set to a unique 64-hex secret in production')
  }
  return configured || DEFAULT_SECRETS_KEY
}

export function getAuthSecret(): string {
  const configured = process.env.AUTH_SECRET?.trim()
  if (isProductionRuntime() && (!configured || configured === DEFAULT_AUTH_SECRET)) {
    throw new Error('AUTH_SECRET must be set to a strong unique secret in production')
  }
  return configured || DEFAULT_AUTH_SECRET
}

export interface SmtpConfig {
  host: string
  port: number
  user: string
  pass: string
  from: string
}

export function getSmtpConfig(): SmtpConfig | null {
  const host = process.env.SMTP_HOST?.trim()
  if (!host) return null
  const port = Number(process.env.SMTP_PORT || 587)
  const user = process.env.SMTP_USER?.trim() || ''
  const pass = process.env.SMTP_PASS?.trim() || ''
  const from = process.env.SMTP_FROM?.trim() || user || 'noreply@mealplan.local'
  return { host, port: Number.isFinite(port) ? port : 587, user, pass, from }
}
