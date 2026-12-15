export type ThemeMode = 'system' | 'light' | 'dark'

export interface ThemeTokens {
  bg: string
  surface: string
  surfaceRaised: string
  hover: string
  border: string
  input: string
  fg: string
  muted: string
  primary: string
  primaryFg: string
  sidebar: string
  sidebarAccent: string
  sidebarAccentFg: string
  danger: string
  success: string
  warning: string
  gold: string
  xp: string
  streak: string
  level: string
}

export interface ThemePreset {
  id: string
  label: string
  tagline: string
  mode: 'light' | 'dark'
  tokens: ThemeTokens
  swatch: [string, string, string]
}

export interface ThemePreference {
  mode: ThemeMode
  lightTheme: string
  darkTheme: string
}

export const DEFAULT_LIGHT_THEME = 'nomkin-meadow'
export const DEFAULT_DARK_THEME = 'nomkin-arcade'

export const DEFAULT_THEME_PREFERENCE: ThemePreference = {
  mode: 'system',
  lightTheme: DEFAULT_LIGHT_THEME,
  darkTheme: DEFAULT_DARK_THEME,
}

const LEGACY_THEME_MAP: Record<string, string> = {
  'olive-light': 'nomkin-meadow',
  'sand-light': 'sunlit-hearth',
  'slate-light': 'sky-quest',
  'mauve-light': 'crystal-day',
  'github-light': 'sky-quest',
  'geist-light': 'nomkin-meadow',
  'nord-light': 'sky-quest',
  'catppuccin-latte': 'crystal-day',
  'rose-pine-dawn': 'sakura-bento',
  'solarized-light': 'pocket-cart',
  olive: 'nomkin-arcade',
  'olive-dark': 'nomkin-arcade',
  'sand-dark': 'cozy-tavern',
  'slate-dark': 'starlight-cart',
  'classic-dark': 'nomkin-arcade',
  'mauve-dark': 'dungeon-amethyst',
  'github-dimmed': 'starlight-cart',
  'geist-dark': 'nomkin-arcade',
  'nord-dark': 'starlight-cart',
  'catppuccin-mocha': 'dungeon-amethyst',
  'tokyo-night': 'starlight-cart',
  'rose-pine': 'ember-boss',
  'one-dark': 'starlight-cart',
}

function makePreset(
  id: string,
  label: string,
  tagline: string,
  mode: 'light' | 'dark',
  t: [
    string, // 0 bg
    string, // 1 surface
    string, // 2 surfaceRaised
    string, // 3 hover
    string, // 4 border
    string, // 5 input
    string, // 6 fg
    string, // 7 muted
    string, // 8 primary
    string, // 9 primaryFg
    string, // 10 sidebar
    string, // 11 sidebarAccent
    string, // 12 sidebarAccentFg
    string, // 13 danger
    string, // 14 gold
    string, // 15 xp
    string, // 16 streak
    string, // 17 level
  ],
): ThemePreset {
  return {
    id,
    label,
    tagline,
    mode,
    swatch: [t[0], t[8], t[14]],
    tokens: {
      bg: t[0],
      surface: t[1],
      surfaceRaised: t[2],
      hover: t[3],
      border: t[4],
      input: t[5],
      fg: t[6],
      muted: t[7],
      primary: t[8],
      primaryFg: t[9],
      sidebar: t[10],
      sidebarAccent: t[11],
      sidebarAccentFg: t[12],
      danger: t[13],
      success: mode === 'dark' ? '#38d97c' : '#1b8a4b',
      warning: mode === 'dark' ? '#f7c548' : '#c98200',
      gold: t[14],
      xp: t[15],
      streak: t[16],
      level: t[17],
    },
  }
}

export const THEME_PRESETS: readonly ThemePreset[] = [
  // --- Gamified Retro-Modern Light Themes ---
  makePreset('nomkin-meadow', 'Nomkin Meadow', 'Cozy RPG parchment', 'light', [
    '#f8f6ee', '#ffffff', '#fcfbf6', '#ece9dc', '#dcd7c5', '#cec8b2',
    '#1b231d', '#5d685e', '#1e8e4e', '#ffffff',
    '#f0ede2', '#dcf5e5', '#146637', '#dc3e42',
    '#d99000', '#0ea5e9', '#ea580c', '#7c3aed',
  ]),
  makePreset('pocket-cart', 'Pocket Cartridge', 'Retro handheld sage', 'light', [
    '#edf2e4', '#f8faf3', '#fcfdf9', '#dfe7d2', '#cad5ba', '#b8c7a5',
    '#1b2619', '#546350', '#1d7a58', '#ffffff',
    '#e3ead6', '#d4eee2', '#13573e', '#d63b42',
    '#c88400', '#0284c7', '#e05a2b', '#6d4aff',
  ]),
  makePreset('sky-quest', 'Sky Quest', 'Sunny overworld blue', 'light', [
    '#f3f7fd', '#ffffff', '#fafcff', '#e4edf9', '#d1dff2', '#bfcfe8',
    '#141d2e', '#56647d', '#2563eb', '#ffffff',
    '#eaf1fb', '#dbeafe', '#1d4ed8', '#dc3e42',
    '#d98600', '#06b6d4', '#f97316', '#7c3aed',
  ]),
  makePreset('sunlit-hearth', 'Sunlit Hearth', 'Tavern cream & ember', 'light', [
    '#fbf6ef', '#ffffff', '#fefbf7', '#f0e6d8', '#e3d4c0', '#d5c1a8',
    '#281d15', '#746151', '#d15229', '#ffffff',
    '#f4ece0', '#fde8dd', '#a63a18', '#cf323a',
    '#cf8700', '#0ea5e9', '#ea580c', '#8b5cf6',
  ]),
  makePreset('sakura-bento', 'Sakura Bento', 'Blossom arcade pink', 'light', [
    '#fcf5f9', '#ffffff', '#fefafd', '#f3e5ee', '#e6d0de', '#d8bcd0',
    '#291825', '#73586d', '#c9387d', '#ffffff',
    '#f6ebf2', '#fce2ef', '#9c235d', '#d63348',
    '#d68a00', '#06b6d4', '#f97316', '#8b5cf6',
  ]),
  makePreset('crystal-day', 'Crystal Kingdom', 'Royal amethyst glow', 'light', [
    '#f6f5fc', '#ffffff', '#fbfaff', '#e9e6f7', '#d8d3ee', '#c6bee6',
    '#1d1930', '#605a7d', '#6d4aff', '#ffffff',
    '#eeeaf9', '#e8e0ff', '#5230d6', '#dc3e42',
    '#d98c00', '#0ea5e9', '#f97316', '#9333ea',
  ]),

  // --- Gamified Retro-Modern Dark Themes ---
  makePreset('nomkin-arcade', 'Nomkin Arcade', '16-bit emerald & gold', 'dark', [
    '#0b120f', '#121c18', '#182620', '#20322a', '#263b32', '#304a3f',
    '#eef7f1', '#95aea0', '#38d97c', '#061a0e',
    '#0e1713', '#153425', '#a9f7c9', '#f25c61',
    '#f7c548', '#38bdf8', '#fb714c', '#c084fc',
  ]),
  makePreset('starlight-cart', 'Starlight Cart', 'SNES midnight indigo', 'dark', [
    '#0b101d', '#12192c', '#18223a', '#212e4d', '#28375c', '#334673',
    '#eef3ff', '#94a5c9', '#4da3ff', '#061326',
    '#0e1424', '#182b4d', '#bfdfff', '#f45d66',
    '#f7c548', '#38d9f5', '#fb7c4c', '#b794f4',
  ]),
  makePreset('cozy-tavern', 'Cozy Tavern', 'Hearthstone & amber', 'dark', [
    '#14100d', '#1d1713', '#261f19', '#322921', '#3b3027', '#4a3c31',
    '#f6efe7', '#b2a292', '#f5a524', '#1d1100',
    '#181310', '#382714', '#ffe0a6', '#f25c54',
    '#ffd166', '#38bdf8', '#ff7b47', '#c084fc',
  ]),
  makePreset('crt-phosphor', 'Retro Phosphor', 'Crisp CRT mint glow', 'dark', [
    '#08100b', '#0e1b13', '#14261b', '#1b3324', '#21402d', '#2b523b',
    '#e8fced', '#8ab098', '#2ee58a', '#041a0e',
    '#0b160f', '#123320', '#9ef7c8', '#f25c61',
    '#f5c451', '#38e8ff', '#ff7b47', '#b794f4',
  ]),
  makePreset('dungeon-amethyst', 'Potion Violet', 'Arcane RPG plum', 'dark', [
    '#110d1b', '#191428', '#221b36', '#2c2345', '#352b54', '#423668',
    '#f2eeff', '#a79cc4', '#a77bff', '#140929',
    '#151022', '#2b1e4d', '#dfd1ff', '#f4607a',
    '#f7c548', '#38bdf8', '#fb7c4c', '#d8b4fe',
  ]),
  makePreset('ember-boss', 'Ember Quest', 'Volcanic coral & loot', 'dark', [
    '#150e10', '#1f1518', '#291c20', '#36242a', '#422c33', '#523740',
    '#faeff1', '#ba9ea5', '#ff6b4a', '#240903',
    '#191114', '#3d1e1c', '#ffc9bc', '#ff5268',
    '#f7c548', '#38bdf8', '#ff9248', '#d8b4fe',
  ]),
]

export const THEME_STORAGE_KEY = 'nomkin:theme-pref:v1'
const LEGACY_THEME_STORAGE_KEY = 'meal-plan:theme-pref:v1'

export function normalizeThemeId(id: string | null | undefined, mode?: 'light' | 'dark'): string {
  const raw = typeof id === 'string' ? id.trim() : ''
  const mapped = LEGACY_THEME_MAP[raw] ?? raw
  if (mode) {
    const exact = THEME_PRESETS.find((t) => t.id === mapped && t.mode === mode)
    if (exact) return exact.id
    return mode === 'dark' ? DEFAULT_DARK_THEME : DEFAULT_LIGHT_THEME
  }
  const hit = THEME_PRESETS.find((t) => t.id === mapped)
  return hit ? hit.id : DEFAULT_LIGHT_THEME
}

export function getThemePreset(id: string): ThemePreset {
  const mapped = LEGACY_THEME_MAP[id] ?? id
  return THEME_PRESETS.find((t) => t.id === mapped) ?? THEME_PRESETS[0]!
}

export function resolveEffectiveTheme(pref: ThemePreference, osPrefersDark: boolean): ThemePreset {
  const mode: 'light' | 'dark' = pref.mode === 'system' ? (osPrefersDark ? 'dark' : 'light') : pref.mode
  const id = normalizeThemeId(mode === 'dark' ? pref.darkTheme : pref.lightTheme, mode)
  const preset = THEME_PRESETS.find((t) => t.id === id && t.mode === mode)
  return preset ?? THEME_PRESETS.find((t) => t.mode === mode) ?? THEME_PRESETS[0]!
}

export function applyThemeToElement(el: HTMLElement, preset: ThemePreset): void {
  el.dataset.theme = preset.id
  el.dataset.mode = preset.mode
  el.style.colorScheme = preset.mode
  const map: Record<string, string> = {
    '--mp-bg': preset.tokens.bg,
    '--mp-surface': preset.tokens.surface,
    '--mp-surface-raised': preset.tokens.surfaceRaised,
    '--mp-hover': preset.tokens.hover,
    '--mp-border': preset.tokens.border,
    '--mp-input': preset.tokens.input,
    '--mp-fg': preset.tokens.fg,
    '--mp-muted': preset.tokens.muted,
    '--mp-primary': preset.tokens.primary,
    '--mp-primary-fg': preset.tokens.primaryFg,
    '--mp-sidebar': preset.tokens.sidebar,
    '--mp-sidebar-accent': preset.tokens.sidebarAccent,
    '--mp-sidebar-accent-fg': preset.tokens.sidebarAccentFg,
    '--mp-danger': preset.tokens.danger,
    '--mp-success': preset.tokens.success,
    '--mp-warning': preset.tokens.warning,
    '--mp-gold': preset.tokens.gold,
    '--mp-xp': preset.tokens.xp,
    '--mp-streak': preset.tokens.streak,
    '--mp-level': preset.tokens.level,
  }
  for (const [k, v] of Object.entries(map)) {
    el.style.setProperty(k, v)
  }
}

export function loadStoredThemePreference(): ThemePreference {
  if (typeof window === 'undefined') return DEFAULT_THEME_PREFERENCE
  try {
    const raw =
      window.localStorage.getItem(THEME_STORAGE_KEY) ??
      window.localStorage.getItem(LEGACY_THEME_STORAGE_KEY)
    if (!raw) return DEFAULT_THEME_PREFERENCE
    const parsed = JSON.parse(raw) as Partial<ThemePreference>
    return {
      mode: parsed.mode === 'light' || parsed.mode === 'dark' || parsed.mode === 'system' ? parsed.mode : 'system',
      lightTheme: normalizeThemeId(parsed.lightTheme, 'light'),
      darkTheme: normalizeThemeId(parsed.darkTheme, 'dark'),
    }
  } catch {
    return DEFAULT_THEME_PREFERENCE
  }
}

export function saveThemePreference(pref: ThemePreference): void {
  if (typeof window === 'undefined') return
  const normalized: ThemePreference = {
    mode: pref.mode,
    lightTheme: normalizeThemeId(pref.lightTheme, 'light'),
    darkTheme: normalizeThemeId(pref.darkTheme, 'dark'),
  }
  window.localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify(normalized))
}
