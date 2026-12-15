import { createAgentsApp } from './app'

const port = Number(process.env.PORT ?? 4100)
const { app, close } = createAgentsApp({
  startSolidifierPoller: true,
  solidifierPollIntervalMs: Number(process.env.SOLIDIFIER_POLL_MS ?? 15_000),
})

console.log(`@meal-plan/agents listening on http://localhost:${port}`)

process.on('SIGINT', () => {
  void close().finally(() => process.exit(0))
})
process.on('SIGTERM', () => {
  void close().finally(() => process.exit(0))
})

export default {
  port,
  idleTimeout: 180,
  fetch: app.fetch,
}
