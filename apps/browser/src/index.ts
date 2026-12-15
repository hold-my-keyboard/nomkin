import { createBrowserApp } from './app'

const port = Number(process.env.PORT ?? 4200)
const app = createBrowserApp()

console.log(`@meal-plan/browser listening on http://localhost:${port}`)

export default {
  port,
  idleTimeout: 180,
  fetch: app.fetch,
}
