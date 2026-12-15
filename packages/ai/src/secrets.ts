import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto'

const ALGO = 'aes-256-gcm'
const IV_BYTES = 12
const TAG_BYTES = 16
const V2_HKDF_SALT = Buffer.from('meal-plan:ai-secrets:v2', 'utf8')

export type SecretScope = 'site' | `household:${string}`

export function normalizeSecretScope(scope: SecretScope = 'site'): SecretScope {
  if (scope === 'site') return 'site'
  if (typeof scope === 'string' && scope.startsWith('household:')) {
    const householdId = scope.slice('household:'.length)
    if (
      !householdId ||
      /\s/.test(householdId) ||
      householdId.includes('..') ||
      householdId.includes('/') ||
      householdId.includes('\\')
    ) {
      throw new Error(`Invalid household secret scope: ${scope}`)
    }
    return `household:${householdId}`
  }
  throw new Error(`Invalid secret scope: ${String(scope)}`)
}

function deriveRootKey(masterKey: string): Buffer {
  const trimmed = masterKey.trim()
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex')
  }
  return createHash('sha256').update(trimmed).digest()
}

function deriveScopedKey(masterKey: string, scope: SecretScope): Buffer {
  const rootKey = deriveRootKey(masterKey)
  return Buffer.from(
    hkdfSync('sha256', rootKey, V2_HKDF_SALT, Buffer.from(scope, 'utf8'), 32),
  )
}

/**
 * Encrypts an API key or OAuth token using AES-256-GCM bound to a tenant scope (`site` or `household:<id>`).
 * Returns a versioned base64url payload: `v2:<iv>.<tag>.<ciphertext>`.
 */
export function encryptSecret(
  plaintext: string,
  masterKey: string,
  scope: SecretScope = 'site',
): string {
  const normalizedScope = normalizeSecretScope(scope)
  const key = deriveScopedKey(masterKey, normalizedScope)
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv(ALGO, key, iv)
  cipher.setAAD(Buffer.from(normalizedScope, 'utf8'))
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `v2:${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`
}

export function decryptSecret(
  payload: string,
  masterKey: string,
  scope: SecretScope = 'site',
): string {
  const normalizedScope = normalizeSecretScope(scope)
  if (payload.startsWith('v2:')) {
    const parts = payload.slice(3).split('.')
    if (parts.length !== 3) {
      throw new Error('Malformed encrypted secret payload')
    }
    const [ivB64, tagB64, dataB64] = parts
    const key = deriveScopedKey(masterKey, normalizedScope)
    const iv = Buffer.from(ivB64!, 'base64url')
    const tag = Buffer.from(tagB64!, 'base64url')
    const data = Buffer.from(dataB64!, 'base64url')
    if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
      throw new Error('Invalid secret IV or auth tag length')
    }
    const decipher = createDecipheriv(ALGO, key, iv)
    decipher.setAAD(Buffer.from(normalizedScope, 'utf8'))
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
  }

  if (payload.startsWith('v1:')) {
    if (normalizedScope !== 'site') {
      throw new Error('Legacy v1 secrets are only valid in site scope')
    }
    const parts = payload.slice(3).split('.')
    if (parts.length !== 3) {
      throw new Error('Malformed encrypted secret payload')
    }
    const [ivB64, tagB64, dataB64] = parts
    const key = deriveRootKey(masterKey)
    const iv = Buffer.from(ivB64!, 'base64url')
    const tag = Buffer.from(tagB64!, 'base64url')
    const data = Buffer.from(dataB64!, 'base64url')
    if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
      throw new Error('Invalid secret IV or auth tag length')
    }
    const decipher = createDecipheriv(ALGO, key, iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
  }

  throw new Error('Unsupported encrypted secret format')
}

export function maskSecret(plaintext: string): string {
  if (!plaintext) return ''
  if (plaintext.length <= 8) return '••••••••'
  return `${plaintext.slice(0, 4)}••••${plaintext.slice(-4)}`
}
