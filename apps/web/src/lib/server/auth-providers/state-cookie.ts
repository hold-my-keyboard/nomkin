import { createHmac, timingSafeEqual } from 'node:crypto'
import type { Cookies } from '@sveltejs/kit'
import { getAuthSecret } from '../env'

export const OAUTH_STATE_COOKIE_NAME = 'mp_oauth_state'
const OAUTH_STATE_TTL_SEC = 10 * 60
const OAUTH_STATE_PATH = '/api/auth/oauth'

export type OAuthFlowMode = 'login' | 'link'

export interface OAuthStatePayload {
  mode: OAuthFlowMode
  linkUserId: string | null
  providerId: string
  state: string
  nonce: string
  codeVerifier: string
  redirectUri: string
  next: string
  exp: number
}

export type EncodeOAuthStateInput = Omit<OAuthStatePayload, 'exp' | 'mode' | 'linkUserId'> & {
  mode?: OAuthFlowMode
  linkUserId?: string | null
  exp?: number
}

function isSecureRequest(request: Request): boolean {
  const forwarded = request.headers.get('x-forwarded-proto')
  if (forwarded) return forwarded.split(',')[0]?.trim().toLowerCase() === 'https'
  try {
    return new URL(request.url).protocol === 'https:'
  } catch {
    return false
  }
}

function sign(bodyB64: string, secret: string): string {
  return createHmac('sha256', secret).update(`oauth-state:${bodyB64}`).digest('base64url')
}

export function encodeOAuthStateCookie(
  payload: EncodeOAuthStateInput,
  secret = getAuthSecret(),
): string {
  const mode: OAuthFlowMode = payload.mode ?? 'login'
  const linkUserId = mode === 'link' ? (payload.linkUserId?.trim() || null) : null
  if (mode === 'link' && !linkUserId) {
    throw new Error('OAuth link state cookie requires a non-empty linkUserId')
  }
  const full: OAuthStatePayload = {
    mode,
    linkUserId,
    providerId: payload.providerId,
    state: payload.state,
    nonce: payload.nonce,
    codeVerifier: payload.codeVerifier,
    redirectUri: payload.redirectUri,
    next: payload.next,
    exp: payload.exp ?? Math.floor(Date.now() / 1000) + OAUTH_STATE_TTL_SEC,
  }
  const bodyB64 = Buffer.from(JSON.stringify(full), 'utf8').toString('base64url')
  const sig = sign(bodyB64, secret)
  return `${bodyB64}.${sig}`
}

export function decodeOAuthStateCookie(
  rawValue: string | undefined,
  secret = getAuthSecret(),
  nowSec = Math.floor(Date.now() / 1000),
): OAuthStatePayload | null {
  if (!rawValue) return null
  const dot = rawValue.lastIndexOf('.')
  if (dot <= 0) return null
  const bodyB64 = rawValue.slice(0, dot)
  const providedSig = rawValue.slice(dot + 1)
  if (!bodyB64 || !providedSig) return null

  const expectedSig = sign(bodyB64, secret)
  const a = Buffer.from(providedSig)
  const b = Buffer.from(expectedSig)
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null

  try {
    const parsed = JSON.parse(
      Buffer.from(bodyB64, 'base64url').toString('utf8'),
    ) as Partial<OAuthStatePayload>
    if (
      (parsed.mode !== 'login' && parsed.mode !== 'link') ||
      typeof parsed.providerId !== 'string' ||
      typeof parsed.state !== 'string' ||
      typeof parsed.nonce !== 'string' ||
      typeof parsed.codeVerifier !== 'string' ||
      typeof parsed.redirectUri !== 'string' ||
      typeof parsed.next !== 'string' ||
      typeof parsed.exp !== 'number'
    ) {
      return null
    }
    if (parsed.mode === 'link') {
      if (typeof parsed.linkUserId !== 'string' || !parsed.linkUserId.trim()) {
        return null
      }
    } else if (parsed.linkUserId !== null && parsed.linkUserId !== undefined) {
      return null
    }
    if (parsed.exp <= nowSec) return null
    return {
      mode: parsed.mode,
      linkUserId: parsed.mode === 'link' ? parsed.linkUserId!.trim() : null,
      providerId: parsed.providerId,
      state: parsed.state,
      nonce: parsed.nonce,
      codeVerifier: parsed.codeVerifier,
      redirectUri: parsed.redirectUri,
      next: parsed.next,
      exp: parsed.exp,
    }
  } catch {
    return null
  }
}

export function setOAuthStateCookie(
  cookies: Cookies,
  payload: Omit<EncodeOAuthStateInput, 'exp'>,
  request: Request,
): void {
  const value = encodeOAuthStateCookie(payload)
  cookies.set(OAUTH_STATE_COOKIE_NAME, value, {
    path: OAUTH_STATE_PATH,
    httpOnly: true,
    sameSite: 'lax',
    secure: isSecureRequest(request),
    maxAge: OAUTH_STATE_TTL_SEC,
  })
}

export function readAndVerifyOAuthStateCookie(cookies: Cookies): OAuthStatePayload | null {
  return decodeOAuthStateCookie(cookies.get(OAUTH_STATE_COOKIE_NAME))
}

export function clearOAuthStateCookie(cookies: Cookies, request: Request): void {
  cookies.delete(OAUTH_STATE_COOKIE_NAME, {
    path: OAUTH_STATE_PATH,
    httpOnly: true,
    sameSite: 'lax',
    secure: isSecureRequest(request),
  })
}
