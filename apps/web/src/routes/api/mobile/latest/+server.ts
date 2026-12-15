import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { readLatestMobileRelease } from '$lib/server/mobile-release'

export const GET: RequestHandler = async () => {
  const release = readLatestMobileRelease()
  if (!release.available) {
    return json(release, {
      headers: { 'Cache-Control': 'no-store' },
    })
  }
  const { apkPath: _omit, ...publicMeta } = release
  return json(publicMeta, {
    headers: { 'Cache-Control': 'no-store' },
  })
}
