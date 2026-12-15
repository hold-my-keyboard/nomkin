import { createReadStream } from 'node:fs'
import { Readable } from 'node:stream'
import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { readLatestMobileRelease } from '$lib/server/mobile-release'

export const GET: RequestHandler = async ({ request }) => {
  const release = readLatestMobileRelease()
  if (!release.available) {
    return json(
      { ok: false, error: 'Android APK is not built on this server yet.' },
      { status: 404, headers: { 'Cache-Control': 'no-store' } },
    )
  }

  const etag = `"${release.sha256}"`
  if (request.headers.get('if-none-match') === etag) {
    return new Response(null, { status: 304, headers: { ETag: etag, 'Cache-Control': 'no-cache' } })
  }

  const stream = Readable.toWeb(createReadStream(release.apkPath)) as unknown as BodyInit
  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'application/vnd.android.package-archive',
      'Content-Disposition': `attachment; filename="${release.filename}"`,
      'Content-Length': String(release.sizeBytes),
      ETag: etag,
      'Cache-Control': 'no-cache',
      'X-App-Version-Code': String(release.versionCode),
      'X-App-Version-Name': release.versionName,
    },
  })
}
