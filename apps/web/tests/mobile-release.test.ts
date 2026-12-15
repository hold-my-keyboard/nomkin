import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { readLatestMobileRelease } from '../src/lib/server/mobile-release'

describe('Mobile OTA release metadata', () => {
  const originalEnv = process.env.MOBILE_DIST_DIR
  const tempDirs: string[] = []

  afterEach(() => {
    if (originalEnv === undefined) delete process.env.MOBILE_DIST_DIR
    else process.env.MOBILE_DIST_DIR = originalEnv
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('reads signed APK metadata from latest.json and verifies sha256/size', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mealplan-mobile-dist-'))
    tempDirs.push(dir)
    const fakeApk = Buffer.from('PK\x03\x04mealplan-apk-bytes-test-payload')
    const expectedSha = createHash('sha256').update(fakeApk).digest('hex')

    writeFileSync(join(dir, 'meal-plan.apk'), fakeApk)
    writeFileSync(
      join(dir, 'latest.json'),
      JSON.stringify({
        available: true,
        versionCode: 7,
        versionName: '0.7.0',
        notes: 'OTA test build',
        sha256: expectedSha,
        builtAt: '2026-12-14T20:00:00Z',
      }),
    )

    process.env.MOBILE_DIST_DIR = dir
    const release = readLatestMobileRelease()
    expect(release.available).toBe(true)
    if (release.available) {
      expect(release.versionCode).toBe(7)
      expect(release.versionName).toBe('0.7.0')
      expect(release.notes).toBe('OTA test build')
      expect(release.sha256).toBe(expectedSha)
      expect(release.sizeBytes).toBe(fakeApk.length)
      expect(release.filename).toBe('nomkin-v0.7.0.apk')
      expect(release.downloadUrl).toBe('/api/mobile/download')
    }
  })

  test('computes sha256 on the fly when latest.json omits it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mealplan-mobile-dist-'))
    tempDirs.push(dir)
    const fakeApk = Buffer.from('PK\x03\x04mealplan-fallback-sha-test')
    const expectedSha = createHash('sha256').update(fakeApk).digest('hex')

    writeFileSync(join(dir, 'meal-plan.apk'), fakeApk)
    process.env.MOBILE_DIST_DIR = dir

    const release = readLatestMobileRelease()
    expect(release.available).toBe(true)
    if (release.available) {
      expect(release.sha256).toBe(expectedSha)
      expect(release.sizeBytes).toBe(fakeApk.length)
    }
  })
})
