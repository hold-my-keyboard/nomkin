import { describe, expect, test } from 'bun:test'
import { createBrowserApp, detectChallengeWall } from '../src/app'

describe('@meal-plan/browser', () => {
  test('enforces auth and SSRF URL blocks cleanly', async () => {
    const app = createBrowserApp({ apiToken: 'test-token' })

    const health = await app.request('/health')
    expect(health.status).toBe(200)

    const unauth = await app.request('/sessions/s1/open', {
      method: 'POST',
      body: JSON.stringify({ url: 'https://example.com' }),
    })
    expect(unauth.status).toBe(401)

    const ssrf = await app.request('/sessions/s1/open', {
      method: 'POST',
      headers: { Authorization: 'Bearer test-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'http://127.0.0.1:5435' }),
    })
    expect(ssrf.status).toBe(400)
  })

  test('detects CAPTCHA and bot-challenge walls cleanly without bypassing', () => {
    const blocked = detectChallengeWall('Just a moment...', 'Verify you are human before continuing.', 403)
    expect(blocked.blocked).toBe(true)

    const clean = detectChallengeWall('Chicken Recipe', '2 lbs boneless skinless chicken breast...', 200)
    expect(clean.blocked).toBe(false)
  })
})
