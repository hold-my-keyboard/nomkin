export * from './providers'
export * from './tuning'
export * from './agent-docs'
export * from './clients'
export * from './capabilities'
export type { SecretScope } from './secrets'
// Note: `./secrets` uses `node:crypto` and is exported strictly via `@meal-plan/ai/secrets`
// so importing `@meal-plan/ai` from browser/Svelte components stays 100% browser-safe.
