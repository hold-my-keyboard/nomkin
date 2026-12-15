import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'

export interface MobileReleaseMetadata {
  available: true
  appId: string
  versionCode: number
  versionName: string
  sha256: string
  sizeBytes: number
  builtAt: string
  notes: string
  downloadUrl: string
  filename: string
  apkPath: string
}

export interface MobileReleaseUnavailable {
  available: false
  appId: string
  downloadUrl: string
}

export type MobileReleaseResult = MobileReleaseMetadata | MobileReleaseUnavailable

const APP_ID = 'lab.home.mealplan'
const DOWNLOAD_URL = '/api/mobile/download'

function candidateDistDirs(): string[] {
  const dirs: string[] = []
  const envDir = process.env.MOBILE_DIST_DIR?.trim()
  if (envDir) dirs.push(resolve(envDir))
  dirs.push(
    resolve('/app/apps/web/mobile-dist'),
    resolve(process.cwd(), 'mobile-dist'),
    resolve(process.cwd(), 'apps/web/mobile-dist'),
    resolve(process.cwd(), '../mobile/dist'),
    resolve(process.cwd(), 'apps/mobile/dist'),
  )
  return [...new Set(dirs)]
}

function findApkDir(): string | null {
  for (const dir of candidateDistDirs()) {
    const apk = resolve(dir, 'meal-plan.apk')
    if (existsSync(apk)) return dir
  }
  return null
}

function computeFileSha256(path: string): string {
  const bytes = readFileSync(path)
  return createHash('sha256').update(bytes).digest('hex')
}

let cachedRelease: { mtimeMs: number; apkPath: string; value: MobileReleaseMetadata } | null = null

export function readLatestMobileRelease(): MobileReleaseResult {
  const dir = findApkDir()
  if (!dir) {
    return { available: false, appId: APP_ID, downloadUrl: DOWNLOAD_URL }
  }

  const apkPath = resolve(dir, 'meal-plan.apk')
  const stat = statSync(apkPath)
  if (cachedRelease && cachedRelease.apkPath === apkPath && cachedRelease.mtimeMs === stat.mtimeMs) {
    return cachedRelease.value
  }

  let versionCode = 1
  let versionName = '0.1.0'
  let notes = ''
  let builtAt = stat.mtime.toISOString()
  let sha256 = ''

  const metaPath = resolve(dir, 'latest.json')
  if (existsSync(metaPath)) {
    try {
      const parsed = JSON.parse(readFileSync(metaPath, 'utf8')) as Record<string, unknown>
      if (typeof parsed.versionCode === 'number' && Number.isFinite(parsed.versionCode)) {
        versionCode = parsed.versionCode
      }
      if (typeof parsed.versionName === 'string' && parsed.versionName.trim()) {
        versionName = parsed.versionName.trim()
      }
      if (typeof parsed.notes === 'string') notes = parsed.notes.trim()
      if (typeof parsed.builtAt === 'string' && parsed.builtAt.trim()) builtAt = parsed.builtAt.trim()
      if (typeof parsed.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(parsed.sha256.trim())) {
        sha256 = parsed.sha256.trim().toLowerCase()
      }
    } catch {
      // Fall back to computed file metadata below
    }
  }

  if (!sha256) {
    sha256 = computeFileSha256(apkPath)
  }

  const safeVer = versionName.replace(/[^A-Za-z0-9._-]/g, '_')
  const value: MobileReleaseMetadata = {
    available: true,
    appId: APP_ID,
    versionCode,
    versionName,
    sha256,
    sizeBytes: stat.size,
    builtAt,
    notes,
    downloadUrl: DOWNLOAD_URL,
    filename: `nomkin-v${safeVer}.apk`,
    apkPath,
  }

  cachedRelease = { mtimeMs: stat.mtimeMs, apkPath, value }
  return value
}
