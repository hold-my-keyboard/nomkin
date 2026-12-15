<script lang="ts">
  import '../app.css'
  import { onMount, setContext, type Snippet } from 'svelte'
  import {
    DEFAULT_THEME_PREFERENCE,
    applyThemeToElement,
    loadStoredThemePreference,
    normalizeThemeId,
    resolveEffectiveTheme,
    saveThemePreference,
    type ThemePreference,
  } from '@meal-plan/ui'
  import { appState } from '$lib/client/state.svelte'

  type UnitSystem = 'imperial' | 'metric'

  const UNIT_SYSTEM_STORAGE_KEY = 'meal-plan:unit-system:v1'

  interface Props {
    children?: Snippet
  }

  let { children }: Props = $props()

  function loadStoredUnitSystem(): UnitSystem {
    if (typeof window === 'undefined') return 'imperial'
    try {
      const val = window.localStorage.getItem(UNIT_SYSTEM_STORAGE_KEY)
      return val === 'metric' ? 'metric' : 'imperial'
    } catch {
      return 'imperial'
    }
  }

  function saveStoredUnitSystem(next: UnitSystem) {
    if (typeof window === 'undefined') return
    try {
      window.localStorage.setItem(UNIT_SYSTEM_STORAGE_KEY, next)
    } catch {
      // ignore storage quota / privacy mode errors
    }
  }

  function normalizeThemePreference(raw: unknown): ThemePreference | null {
    if (!raw || typeof raw !== 'object') return null
    const obj = raw as { mode?: unknown; lightTheme?: unknown; darkTheme?: unknown }
    const mode =
      obj.mode === 'light' || obj.mode === 'dark' || obj.mode === 'system'
        ? obj.mode
        : DEFAULT_THEME_PREFERENCE.mode

    const lightTheme = normalizeThemeId(
      typeof obj.lightTheme === 'string' ? obj.lightTheme : DEFAULT_THEME_PREFERENCE.lightTheme,
      'light',
    )
    const darkTheme = normalizeThemeId(
      typeof obj.darkTheme === 'string' ? obj.darkTheme : DEFAULT_THEME_PREFERENCE.darkTheme,
      'dark',
    )

    return { mode, lightTheme, darkTheme }
  }

  let themePref = $state<ThemePreference>(loadStoredThemePreference())
  let unitSystem = $state<UnitSystem>(loadStoredUnitSystem())
  let osDark = $state(false)
  let hydratedUserId = $state<string | null>(null)
  let mounted = $state(false)

  const activeTheme = $derived(resolveEffectiveTheme(themePref, osDark))

  function applyAndStoreTheme(next: ThemePreference) {
    themePref = next
    saveThemePreference(next)
    if (typeof document !== 'undefined') {
      applyThemeToElement(document.documentElement, resolveEffectiveTheme(next, osDark))
    }
  }

  function persistAccountPrefs(patch: { themePreference?: ThemePreference & { unitSystem?: UnitSystem }; unitSystem?: UnitSystem }) {
    if (typeof window === 'undefined') return
    const isSignedIn = Boolean(hydratedUserId || appState.user?.id)
    if (!isSignedIn) return
    void fetch('/api/auth/me', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(patch),
    }).catch(() => {
      // Non-blocking background sync — localStorage remains up-to-date
    })
  }

  function updateTheme(next: ThemePreference) {
    applyAndStoreTheme(next)
    persistAccountPrefs({
      themePreference: {
        ...next,
        unitSystem,
      },
    })
  }

  function updateUnitSystem(next: UnitSystem) {
    unitSystem = next
    saveStoredUnitSystem(next)
    persistAccountPrefs({ unitSystem: next })
  }

  async function hydrateFromAccount() {
    if (typeof window === 'undefined') return
    try {
      const res = await fetch('/api/auth/me', { credentials: 'include' })
      if (!res.ok) return
      const data = (await res.json().catch(() => null)) as {
        authenticated?: boolean
        user?: {
          id?: string
          themePreference?: {
            mode?: string
            lightTheme?: string
            darkTheme?: string
            unitSystem?: string
          } | null
        } | null
        unitSystem?: string
      } | null

      if (!data?.authenticated || !data.user?.id) {
        hydratedUserId = null
        return
      }

      hydratedUserId = data.user.id

      const accountTheme = normalizeThemePreference(data.user.themePreference)
      if (accountTheme) {
        applyAndStoreTheme(accountTheme)
      }

      const rawUnit = data.unitSystem ?? data.user.themePreference?.unitSystem
      if (rawUnit === 'imperial' || rawUnit === 'metric') {
        unitSystem = rawUnit
        saveStoredUnitSystem(rawUnit)
      }
    } catch {
      // Fall back cleanly to device localStorage when offline or unauthenticated
    }
  }

  const themeAndPrefsApi = {
    get preference() {
      return themePref
    },
    get active() {
      return activeTheme
    },
    setPreference: updateTheme,
    get unitSystem() {
      return unitSystem
    },
    setUnitSystem: updateUnitSystem,
  }

  setContext('meal-plan:theme', themeAndPrefsApi)
  setContext('meal-plan:prefs', {
    get unitSystem() {
      return unitSystem
    },
    setUnitSystem: updateUnitSystem,
    get themePreference() {
      return themePref
    },
    setThemePreference: updateTheme,
  })

  onMount(() => {
    mounted = true
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    osDark = mq.matches
    applyThemeToElement(document.documentElement, resolveEffectiveTheme(themePref, osDark))

    const onChange = (e: MediaQueryListEvent) => {
      osDark = e.matches
      applyThemeToElement(document.documentElement, resolveEffectiveTheme(themePref, osDark))
    }
    mq.addEventListener('change', onChange)

    void hydrateFromAccount()

    return () => mq.removeEventListener('change', onChange)
  })

  // Re-hydrate if user signs in / switches accounts during SPA navigation
  $effect(() => {
    const uid = appState.user?.id ?? null
    if (!mounted) return
    if (uid && uid !== hydratedUserId) {
      void hydrateFromAccount()
    } else if (!uid && hydratedUserId) {
      hydratedUserId = null
    }
  })
</script>

{@render children?.()}
