export function getAgentsUrl(): string {
  return (process.env.AGENTS_URL?.trim() || 'http://localhost:4100').replace(/\/+$/, '')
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
  return (
    process.env.SECRETS_MASTER_KEY?.trim() ||
    '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
  )
}

export function getAuthSecret(): string {
  return (
    process.env.AUTH_SECRET?.trim() ||
    'dev-auth-secret-change-me-in-production-32-chars-min'
  )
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
