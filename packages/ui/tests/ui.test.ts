import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { compile } from 'svelte/compiler'
import {
  DEFAULT_DARK_THEME,
  DEFAULT_LIGHT_THEME,
  DEFAULT_THEME_PREFERENCE,
  THEME_PRESETS,
  THEME_STORAGE_KEY,
  applyThemeToElement,
  getThemePreset,
  loadStoredThemePreference,
  normalizeThemeId,
  resolveEffectiveTheme,
  saveThemePreference,
} from '../src/themes'

const pkgRoot = resolve(import.meta.dir, '..')
const srcDir = join(pkgRoot, 'src')
const componentsDir = join(srcDir, 'components')

describe('@meal-plan/ui themes', () => {
  test('THEME_PRESETS contains distinct gamified light and dark presets with valid tokens', () => {
    expect(THEME_PRESETS.length).toBeGreaterThanOrEqual(12)
    const ids = new Set(THEME_PRESETS.map((p) => p.id))
    expect(ids.size).toBe(THEME_PRESETS.length)

    const lightCount = THEME_PRESETS.filter((p) => p.mode === 'light').length
    const darkCount = THEME_PRESETS.filter((p) => p.mode === 'dark').length
    expect(lightCount).toBeGreaterThanOrEqual(6)
    expect(darkCount).toBeGreaterThanOrEqual(6)

    for (const preset of THEME_PRESETS) {
      expect(preset.swatch).toHaveLength(3)
      expect(preset.tagline.length).toBeGreaterThan(0)
      expect(preset.tokens.bg).toMatch(/^#/)
      expect(preset.tokens.fg).toMatch(/^#/)
      expect(preset.tokens.primary).toMatch(/^#/)
      expect(preset.tokens.danger).toMatch(/^#/)
      expect(preset.tokens.gold).toMatch(/^#/)
      expect(preset.tokens.xp).toMatch(/^#/)
      expect(preset.tokens.streak).toMatch(/^#/)
      expect(preset.tokens.level).toMatch(/^#/)
    }
  })

  test('getThemePreset and normalizeThemeId migrate legacy ids cleanly', () => {
    const arcade = getThemePreset('nomkin-arcade')
    expect(arcade.id).toBe('nomkin-arcade')
    expect(arcade.mode).toBe('dark')

    expect(normalizeThemeId('olive-dark', 'dark')).toBe(DEFAULT_DARK_THEME)
    expect(normalizeThemeId('olive-light', 'light')).toBe(DEFAULT_LIGHT_THEME)
    expect(normalizeThemeId('catppuccin-mocha', 'dark')).toBe('dungeon-amethyst')
    expect(normalizeThemeId('github-light', 'light')).toBe('sky-quest')

    const fallback = getThemePreset('non-existent-theme-id')
    expect(fallback.id).toBe(THEME_PRESETS[0]!.id)
  })

  test('resolveEffectiveTheme handles system, light, dark, and mismatched theme ids', () => {
    expect(resolveEffectiveTheme(DEFAULT_THEME_PREFERENCE, false).id).toBe(DEFAULT_LIGHT_THEME)
    expect(resolveEffectiveTheme(DEFAULT_THEME_PREFERENCE, true).id).toBe(DEFAULT_DARK_THEME)

    const forcedLight = resolveEffectiveTheme(
      { mode: 'light', lightTheme: 'pocket-cart', darkTheme: 'starlight-cart' },
      true,
    )
    expect(forcedLight.id).toBe('pocket-cart')
    expect(forcedLight.mode).toBe('light')

    const forcedDark = resolveEffectiveTheme(
      { mode: 'dark', lightTheme: 'pocket-cart', darkTheme: 'cozy-tavern' },
      false,
    )
    expect(forcedDark.id).toBe('cozy-tavern')
    expect(forcedDark.mode).toBe('dark')

    // Mismatched mode/id falls back to a valid preset of the requested mode
    const invalidDark = resolveEffectiveTheme(
      { mode: 'dark', lightTheme: 'sky-quest', darkTheme: 'sky-quest' },
      true,
    )
    expect(invalidDark.mode).toBe('dark')
    expect(invalidDark.id).toBe(DEFAULT_DARK_THEME)
  })

  test('applyThemeToElement writes dataset, colorScheme, and all --mp-* CSS variables including gamified tokens', () => {
    const preset = getThemePreset('dungeon-amethyst')
    const props = new Map<string, string>()
    const fakeElement = {
      dataset: {} as DOMStringMap,
      style: {
        colorScheme: '',
        setProperty(name: string, val: string) {
          props.set(name, val)
        },
      },
    } as unknown as HTMLElement

    applyThemeToElement(fakeElement, preset)

    expect(fakeElement.dataset.theme).toBe('dungeon-amethyst')
    expect(fakeElement.dataset.mode).toBe('dark')
    expect(fakeElement.style.colorScheme).toBe('dark')
    expect(props.get('--mp-bg')).toBe(preset.tokens.bg)
    expect(props.get('--mp-surface')).toBe(preset.tokens.surface)
    expect(props.get('--mp-surface-raised')).toBe(preset.tokens.surfaceRaised)
    expect(props.get('--mp-hover')).toBe(preset.tokens.hover)
    expect(props.get('--mp-border')).toBe(preset.tokens.border)
    expect(props.get('--mp-input')).toBe(preset.tokens.input)
    expect(props.get('--mp-fg')).toBe(preset.tokens.fg)
    expect(props.get('--mp-muted')).toBe(preset.tokens.muted)
    expect(props.get('--mp-primary')).toBe(preset.tokens.primary)
    expect(props.get('--mp-primary-fg')).toBe(preset.tokens.primaryFg)
    expect(props.get('--mp-sidebar')).toBe(preset.tokens.sidebar)
    expect(props.get('--mp-sidebar-accent')).toBe(preset.tokens.sidebarAccent)
    expect(props.get('--mp-sidebar-accent-fg')).toBe(preset.tokens.sidebarAccentFg)
    expect(props.get('--mp-danger')).toBe(preset.tokens.danger)
    expect(props.get('--mp-success')).toBe(preset.tokens.success)
    expect(props.get('--mp-warning')).toBe(preset.tokens.warning)
    expect(props.get('--mp-gold')).toBe(preset.tokens.gold)
    expect(props.get('--mp-xp')).toBe(preset.tokens.xp)
    expect(props.get('--mp-streak')).toBe(preset.tokens.streak)
    expect(props.get('--mp-level')).toBe(preset.tokens.level)
  })

  test('loadStoredThemePreference and saveThemePreference gracefully handle SSR/no-window environment', () => {
    expect(THEME_STORAGE_KEY).toBe('nomkin:theme-pref:v1')
    expect(loadStoredThemePreference()).toEqual(DEFAULT_THEME_PREFERENCE)
    expect(() => saveThemePreference(DEFAULT_THEME_PREFERENCE)).not.toThrow()
  })
})

describe('@meal-plan/ui tokens and exports', () => {
  test('tokens.css defines Tailwind theme mappings and all --mp-* tokens', () => {
    const tokensCss = readFileSync(join(srcDir, 'styles', 'tokens.css'), 'utf8')
    expect(tokensCss).toContain('@import "tailwindcss";')
    expect(tokensCss).toContain('@theme')

    const requiredVars = [
      '--mp-bg',
      '--mp-surface',
      '--mp-surface-raised',
      '--mp-hover',
      '--mp-border',
      '--mp-input',
      '--mp-fg',
      '--mp-muted',
      '--mp-primary',
      '--mp-primary-fg',
      '--mp-sidebar',
      '--mp-sidebar-accent',
      '--mp-sidebar-accent-fg',
      '--mp-danger',
      '--mp-success',
      '--mp-warning',
      '--mp-gold',
      '--mp-xp',
      '--mp-streak',
      '--mp-level',
    ]
    for (const cssVar of requiredVars) {
      expect(tokensCss).toContain(cssVar)
    }
  })

  test('src/index.ts exports every component in src/components/ and required type exports', () => {
    const indexSrc = readFileSync(join(srcDir, 'index.ts'), 'utf8')
    const componentFiles = readdirSync(componentsDir)
      .filter((f) => f.endsWith('.svelte'))
      .map((f) => f.replace(/\.svelte$/, ''))
      .sort()

    const expectedComponents = [
      'Badge',
      'Button',
      'Card',
      'CodeDiff',
      'CodeEditor',
      'Dialog',
      'MacroRing',
      'Popover',
      'ProductCard',
      'Select',
      'Sheet',
      'Switch',
      'Tabs',
      'TabsContent',
      'TabsList',
      'TabsTrigger',
      'ThemePicker',
      'VoiceInput',
    ]

    for (const name of expectedComponents) {
      expect(componentFiles).toContain(name)
      expect(indexSrc).toContain(`default as ${name}`)
    }

    for (const fileComponent of componentFiles) {
      expect(indexSrc).toContain(`default as ${fileComponent}`)
    }

    expect(indexSrc).toContain('ProductCardData')
    expect(indexSrc).toContain('SelectOption')
    expect(indexSrc).toContain('TabItem')
  })
})

describe('@meal-plan/ui Svelte 5 compilation & primitive contracts', () => {
  const svelteFiles = readdirSync(componentsDir)
    .filter((f) => f.endsWith('.svelte'))
    .sort()

  for (const file of svelteFiles) {
    test(`${file} compiles cleanly for both client and server targets`, () => {
      const fullPath = join(componentsDir, file)
      const source = readFileSync(fullPath, 'utf8')

      const clientResult = compile(source, {
        filename: fullPath,
        generate: 'client',
      })
      expect(clientResult.js.code.length).toBeGreaterThan(0)
      expect(clientResult.warnings).toEqual([])

      const serverResult = compile(source, {
        filename: fullPath,
        generate: 'server',
      })
      expect(serverResult.js.code.length).toBeGreaterThan(0)
      expect(serverResult.warnings).toEqual([])
    })
  }

  test('VoiceInput defaults sttReady to false and guards dictation against !sttReady', () => {
    const voiceInputSrc = readFileSync(join(componentsDir, 'VoiceInput.svelte'), 'utf8')
    expect(voiceInputSrc).toContain('sttReady = false')
    expect(voiceInputSrc).toContain('disabled || !sttReady')
    expect(voiceInputSrc).toContain('disabled={micDisabled}')
    expect(voiceInputSrc).toContain('aria-disabled={micDisabled}')
  })

  test('Dialog and Sheet close buttons explicitly set type="button" and aria-label="Close"', () => {
    for (const file of ['Dialog.svelte', 'Sheet.svelte']) {
      const src = readFileSync(join(componentsDir, file), 'utf8')
      expect(src).toContain('BitsDialog.Close')
      expect(src).toContain('type="button"')
      expect(src).toContain('aria-label="Close"')
    }
  })

  test('Select and Popover use fixed portal strategy with elevated z-index above modals', () => {
    const selectSrc = readFileSync(join(componentsDir, 'Select.svelte'), 'utf8')
    expect(selectSrc).toContain('strategy="fixed"')
    expect(selectSrc).toContain('z-[70]')

    const popoverSrc = readFileSync(join(componentsDir, 'Popover.svelte'), 'utf8')
    expect(popoverSrc).toContain('strategy="fixed"')
    expect(popoverSrc).toContain('z-[60]')
  })
})
