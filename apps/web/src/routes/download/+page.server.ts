import type { PageServerLoad } from './$types'
import { readLatestMobileRelease } from '$lib/server/mobile-release'

export const load: PageServerLoad = async ({ url }) => {
  const release = readLatestMobileRelease()
  const serverOrigin = `${url.protocol}//${url.host}`
  if (!release.available) {
    return {
      available: false as const,
      serverOrigin,
    }
  }
  const { apkPath: _omit, ...publicMeta } = release
  return {
    ...publicMeta,
    serverOrigin,
  }
}
