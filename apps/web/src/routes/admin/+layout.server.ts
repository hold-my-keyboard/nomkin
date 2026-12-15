import { error, redirect } from '@sveltejs/kit'
import type { LayoutServerLoad } from './$types'

export const load: LayoutServerLoad = async ({ locals, url }) => {
  if (!locals.user) {
    redirect(303, `/login?next=${encodeURIComponent(url.pathname + url.search)}`)
  }
  if (!locals.user.isAdmin) {
    error(403, 'Site administrator access required')
  }
  return {
    user: locals.user,
  }
}
