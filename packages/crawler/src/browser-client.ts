export interface BrowserPageSnapshot {
  ok: boolean
  url: string
  title: string
  blocked?: boolean
  blockReason?: string
  text: string
  totalLength: number
  structuredJsonLd?: unknown[]
  error?: string
}

export class BrowserServiceClient {
  private readonly baseUrl: string
  private readonly apiToken: string

  constructor(params?: { baseUrl?: string; apiToken?: string }) {
    this.baseUrl = (params?.baseUrl ?? process.env.BROWSER_SERVICE_URL ?? 'http://localhost:4200').replace(/\/+$/, '')
    this.apiToken = params?.apiToken ?? process.env.BROWSER_API_TOKEN ?? 'dev-browser-token-change-me'
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${this.apiToken}`,
        'Content-Type': 'application/json',
        ...(init?.headers ?? {}),
      },
      signal: AbortSignal.timeout(30000),
    })
    if (!res.ok) {
      throw new Error(`Browser service HTTP ${res.status}: ${await res.text()}`)
    }
    return (await res.json()) as T
  }

  health(): Promise<{ ok: boolean; chromiumState: string; activeSessions: number; maxSessions: number }> {
    return this.request('/health')
  }

  open(sessionId: string, url: string): Promise<BrowserPageSnapshot> {
    return this.request(`/sessions/${encodeURIComponent(sessionId)}/open`, {
      method: 'POST',
      body: JSON.stringify({ url }),
    })
  }

  read(sessionId: string, offset = 0, length = 8000): Promise<BrowserPageSnapshot> {
    return this.request(`/sessions/${encodeURIComponent(sessionId)}/read`, {
      method: 'POST',
      body: JSON.stringify({ offset, length }),
    })
  }

  find(sessionId: string, query: string): Promise<{ ok: boolean; matches: Array<{ offset: number; excerpt: string }> }> {
    return this.request(`/sessions/${encodeURIComponent(sessionId)}/find`, {
      method: 'POST',
      body: JSON.stringify({ query }),
    })
  }

  close(sessionId: string): Promise<{ ok: boolean }> {
    return this.request(`/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' })
  }
}
