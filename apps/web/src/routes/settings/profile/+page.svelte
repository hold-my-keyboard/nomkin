<script lang="ts">
  import { getContext, onMount, untrack } from 'svelte'
  import { page } from '$app/state'
  import { replaceState } from '$app/navigation'
  import {
    ACTIVITY_MULTIPLIERS,
    DIABETES_TYPE_LABELS,
    calculateDailyTargets,
    cmToFeetInches,
    computeAgeYearsFromBirthDate,
    feetInchesToCm,
    formatGlucoseValue,
    hasDiabetesManagement,
    kgToLbs,
    lbsToKg,
    normalizeDiabetesProfile,
    resolveEffectiveDietaryInstructions,
    type ActivityLevel,
    type GoalKind,
  } from '@meal-plan/domain'
  import {
    Badge,
    Button,
    Card,
    Select,
    Switch,
    ThemePicker,
    type SelectOption,
    type ThemePreference,
    type ThemePreset,
  } from '@meal-plan/ui'
  import {
    Activity,
    ArrowRight,
    BookOpen,
    CheckCircle2,
    ChevronDown,
    ChevronRight,
    Droplets,
    Flame,
    Globe,
    HeartPulse,
    KeyRound,
    Link2,
    Loader2,
    Palette,
    RotateCcw,
    Ruler,
    Save,
    Scale,
    ShieldCheck,
    SlidersHorizontal,
    Sparkles,
    Sprout,
    Target,
    TrendingDown,
    TrendingUp,
    Unlink,
    User,
    Users,
  } from '@lucide/svelte'
  import {
    api,
    type AuthProviderDTO,
    type HouseholdMemberDTO,
    type LinkedIdentityDTO,
  } from '$lib/client/api'
  import { clearDraft, loadDraft, saveDraft, toDraftNumericString } from '$lib/client/draft-storage'
  import { isSfxEnabled, playSfx, setSfxEnabled } from '$lib/client/nomkin-sfx'
  import { appState, isMemberChild } from '$lib/client/state.svelte'
  import { resolveSsoErrorMessage, resolveSsoLinkedMessage } from '$lib/shared/sso-errors'
  import DiabetesProfileEditor, {
    buildDiabetesProfilePayload,
    createDiabetesDraft,
    rehydrateDiabetesDraft,
    type DiabetesProfileDraft,
  } from '$lib/components/DiabetesProfileEditor.svelte'
  import DietaryInstructionsEditor, {
    buildDietaryInstructionsPayload,
    createDietaryInstructionsDraft,
    normalizeDietaryDraftForCompare,
    rehydrateDietaryInstructionsDraft,
    type DietaryInstructionsDraft,
  } from '$lib/components/DietaryInstructionsEditor.svelte'

  type UnitSystem = 'imperial' | 'metric'

  interface ThemeAndPrefsContext {
    preference: ThemePreference
    active: ThemePreset
    setPreference: (next: ThemePreference) => void
    unitSystem?: UnitSystem
    setUnitSystem?: (next: UnitSystem) => void
  }

  const themeCtx = getContext<ThemeAndPrefsContext | undefined>('meal-plan:theme')

  const SEX_OPTIONS: SelectOption[] = [
    { value: 'male', label: 'Male' },
    { value: 'female', label: 'Female' },
    { value: 'unspecified', label: 'Prefer not to say / Average' },
  ]

  const ACTIVITY_CARDS: Array<{
    id: ActivityLevel
    label: string
    multiplier: string
    steps: string
    workouts: string
  }> = [
    {
      id: 'sedentary',
      label: 'Sedentary',
      multiplier: '×1.20',
      steps: '< 5,000 steps/day',
      workouts: 'Desk job, little or no structured exercise',
    },
    {
      id: 'light',
      label: 'Lightly Active',
      multiplier: '×1.38',
      steps: '5,000–7,500 steps/day',
      workouts: '1–3 light workouts or brisk walks/week',
    },
    {
      id: 'moderate',
      label: 'Moderately Active',
      multiplier: '×1.55',
      steps: '7,500–10,000 steps/day',
      workouts: '3–5 moderate workouts or lifting sessions/week',
    },
    {
      id: 'active',
      label: 'Active',
      multiplier: '×1.73',
      steps: '10,000–13,000 steps/day',
      workouts: '6–7 intense workouts or active daily work',
    },
    {
      id: 'very_active',
      label: 'Very Active',
      multiplier: '×1.90',
      steps: '14,000+ steps/day',
      workouts: 'Physical labor or twice-daily athletic training',
    },
  ]

  const ADULT_GOAL_CARDS: Array<{
    id: Exclude<GoalKind, 'child_growth'>
    label: string
    pace: string
    deltaLabel: string
    description: string
  }> = [
    {
      id: 'lose_slow',
      label: 'Lose Slowly',
      pace: '~0.6 lb/wk',
      deltaLabel: '-300 kcal/day',
      description: 'Gentle deficit that preserves lean mass & energy.',
    },
    {
      id: 'lose_moderate',
      label: 'Lose Moderately',
      pace: '~1.0 lb/wk',
      deltaLabel: '-500 kcal/day',
      description: 'Steady evidence-based fat loss with high satiety protein.',
    },
    {
      id: 'maintain',
      label: 'Maintain',
      pace: '0.0 lb/wk',
      deltaLabel: 'At TDEE',
      description: 'Hold steady weight, body recomposition & performance.',
    },
    {
      id: 'lean_gain',
      label: 'Lean Gain',
      pace: '~+0.5 lb/wk',
      deltaLabel: '+250 kcal/day',
      description: 'Controlled surplus for lean muscle accretion.',
    },
  ]

  // Fallback local unit state if context wasn't mounted
  let localUnitFallback = $state<UnitSystem>('imperial')
  const unitSystem = $derived<UnitSystem>(themeCtx?.unitSystem ?? localUnitFallback)

  function setUnitSystem(next: UnitSystem) {
    if (themeCtx?.setUnitSystem) {
      themeCtx.setUnitSystem(next)
    } else {
      localUnitFallback = next
    }
    syncDisplayFromCanonical(next)
  }

  // Personal member record for signed-in user
  const myMember = $derived<HouseholdMemberDTO | null>(
    appState.currentUserMember ?? appState.activeMember ?? appState.members[0] ?? null,
  )
  const canEditProfile = $derived(Boolean(appState.user && myMember && appState.isHouseholdAdmin))

  // Form state (canonical metric + synced imperial display fields)
  let displayName = $state('')
  let birthYear = $state(1990)
  let sex = $state<'male' | 'female' | 'unspecified'>('unspecified')
  let heightCm = $state(175)
  let weightKg = $state(80)
  let bodyFatPctStr = $state('')
  let activityLevel = $state<ActivityLevel>('moderate')
  let goalKind = $state<GoalKind>('maintain')

  // Lossless Imperial input mirrors
  let heightFeet = $state(5)
  let heightInches = $state(9)
  let weightLbs = $state(176.4)

  // Quick weigh-in input (in active units)
  let checkInWeightInput = $state('')
  let savingCheckIn = $state(false)

  // Custom Doctor / Dietitian Target Override
  let useCustomOverride = $state(false)
  let customCalories = $state(2000)
  let customProteinG = $state(150)
  let customCarbsG = $state(200)
  let customFatG = $state(65)
  let customFiberG = $state(32)

  let showMethodology = $state(false)
  let savingProfile = $state(false)
  let savingDiabetes = $state(false)
  let savingDietary = $state(false)
  let regeneratingDietary = $state(false)
  let diabetesDraft = $state<DiabetesProfileDraft>(createDiabetesDraft())
  let dietaryDraft = $state<DietaryInstructionsDraft>(createDietaryInstructionsDraft())
  let hydratedMemberId = $state<string | null>(null)
  let birthDate = $state('')
  let sfxEnabled = $state(false)
  let serverSnapshotJson = $state('')
  let restoredFromDraft = $state(false)

  interface ProfileFormDraft {
    displayName: string
    birthYear: number
    birthDate: string
    sex: 'male' | 'female' | 'unspecified'
    heightCm: number
    weightKg: number
    bodyFatPctStr: string
    activityLevel: ActivityLevel
    goalKind: GoalKind
    useCustomOverride: boolean
    customCalories: number
    customProteinG: number
    customCarbsG: number
    customFatG: number
    customFiberG: number
    diabetesDraft: DiabetesProfileDraft
    dietaryDraft: DietaryInstructionsDraft
  }

  function buildProfileDraft(): ProfileFormDraft {
    return {
      displayName,
      birthYear,
      birthDate,
      sex,
      heightCm,
      weightKg,
      bodyFatPctStr: toDraftNumericString(bodyFatPctStr) ?? '',
      activityLevel,
      goalKind,
      useCustomOverride,
      customCalories,
      customProteinG,
      customCarbsG,
      customFatG,
      customFiberG,
      diabetesDraft,
      dietaryDraft,
    }
  }

  function serializeProfileForCompare(draft: ProfileFormDraft): string {
    return JSON.stringify({
      ...draft,
      bodyFatPctStr: toDraftNumericString(draft.bodyFatPctStr) ?? '',
      customCalories: draft.useCustomOverride ? draft.customCalories : null,
      customProteinG: draft.useCustomOverride ? draft.customProteinG : null,
      customCarbsG: draft.useCustomOverride ? draft.customCarbsG : null,
      customFatG: draft.useCustomOverride ? draft.customFatG : null,
      customFiberG: draft.useCustomOverride ? draft.customFiberG : null,
      diabetesDraft: rehydrateDiabetesDraft(draft.diabetesDraft),
      dietaryDraft: normalizeDietaryDraftForCompare(draft.dietaryDraft),
    })
  }

  function applyProfileDraft(d: Partial<ProfileFormDraft>) {
    if (typeof d.displayName === 'string') displayName = d.displayName
    if (typeof d.birthYear === 'number' && Number.isFinite(d.birthYear)) birthYear = d.birthYear
    if (typeof d.birthDate === 'string') birthDate = d.birthDate
    if (d.sex === 'male' || d.sex === 'female' || d.sex === 'unspecified') sex = d.sex
    if (typeof d.heightCm === 'number' && Number.isFinite(d.heightCm)) heightCm = d.heightCm
    if (typeof d.weightKg === 'number' && Number.isFinite(d.weightKg)) weightKg = d.weightKg
    const normBodyFat = toDraftNumericString(d.bodyFatPctStr)
    if (normBodyFat !== null) bodyFatPctStr = normBodyFat
    if (
      d.activityLevel === 'sedentary' ||
      d.activityLevel === 'light' ||
      d.activityLevel === 'moderate' ||
      d.activityLevel === 'active' ||
      d.activityLevel === 'very_active'
    ) {
      activityLevel = d.activityLevel
    }
    if (
      d.goalKind === 'lose_slow' ||
      d.goalKind === 'lose_moderate' ||
      d.goalKind === 'maintain' ||
      d.goalKind === 'lean_gain' ||
      d.goalKind === 'child_growth'
    ) {
      goalKind = d.goalKind
    }
    if (typeof d.useCustomOverride === 'boolean') useCustomOverride = d.useCustomOverride
    if (typeof d.customCalories === 'number' && Number.isFinite(d.customCalories)) customCalories = d.customCalories
    if (typeof d.customProteinG === 'number' && Number.isFinite(d.customProteinG)) customProteinG = d.customProteinG
    if (typeof d.customCarbsG === 'number' && Number.isFinite(d.customCarbsG)) customCarbsG = d.customCarbsG
    if (typeof d.customFatG === 'number' && Number.isFinite(d.customFatG)) customFatG = d.customFatG
    if (typeof d.customFiberG === 'number' && Number.isFinite(d.customFiberG)) customFiberG = d.customFiberG
    if (d.diabetesDraft && typeof d.diabetesDraft === 'object') {
      diabetesDraft = rehydrateDiabetesDraft(d.diabetesDraft)
    }
    if (d.dietaryDraft && typeof d.dietaryDraft === 'object') {
      dietaryDraft = rehydrateDietaryInstructionsDraft(d.dietaryDraft)
    }
    syncDisplayFromCanonical()
  }

  function updateServerSnapshotFields(patch: Partial<ProfileFormDraft>) {
    if (!serverSnapshotJson) return
    try {
      const parsed = JSON.parse(serverSnapshotJson) as ProfileFormDraft
      const next = { ...parsed, ...patch }
      serverSnapshotJson = serializeProfileForCompare(next)
    } catch {
      serverSnapshotJson = serializeProfileForCompare(buildProfileDraft())
    }
  }

  const profileDraftKey = $derived(
    appState.user && myMember ? `profile:${appState.user.id}:${myMember.id}` : null,
  )
  const currentProfileDraft = $derived<ProfileFormDraft>(buildProfileDraft())
  const currentProfileDraftJson = $derived(serializeProfileForCompare(currentProfileDraft))
  const hasUnsavedChanges = $derived(
    Boolean(
      canEditProfile && hydratedMemberId && serverSnapshotJson && currentProfileDraftJson !== serverSnapshotJson,
    ),
  )

  // Connected SSO / external sign-in accounts (available to any signed-in user)
  let authIdentitiesLoading = $state(false)
  let authIdentitiesLoadedForUserId = $state<string | null>(null)
  let hasPassword = $state(true)
  let authProviders = $state<AuthProviderDTO[]>([])
  let linkedIdentities = $state<LinkedIdentityDTO[]>([])
  let linkingProviderId = $state<string | null>(null)
  let unlinkingIdentityId = $state<string | null>(null)
  let ssoBannerError = $state<string | null>(null)
  let ssoLoadError = $state<string | null>(null)
  let identitiesInFlight: Promise<void> | null = null
  let identitiesReqSeq = 0

  const enabledProviderIds = $derived(new Set(authProviders.map((p) => p.id)))
  const disabledLinkedIdentities = $derived(
    linkedIdentities.filter((item) => !enabledProviderIds.has(item.providerId)),
  )
  const showConnectedAccountsCard = $derived(
    Boolean(
      appState.user &&
        (authProviders.length > 0 || linkedIdentities.length > 0 || ssoBannerError || ssoLoadError),
    ),
  )

  async function loadAuthIdentities(force = false): Promise<void> {
    if (!appState.user) return
    if (identitiesInFlight && !force) return identitiesInFlight
    const seq = ++identitiesReqSeq
    authIdentitiesLoading = true
    ssoLoadError = null
    const run = (async () => {
      try {
        const res = await api.getAuthIdentities()
        if (seq !== identitiesReqSeq) return
        hasPassword = res.hasPassword
        authProviders = res.providers
        linkedIdentities = res.identities
      } catch (err) {
        if (seq !== identitiesReqSeq) return
        ssoLoadError = err instanceof Error ? err.message : 'Failed to load connected sign-in accounts'
      } finally {
        if (seq === identitiesReqSeq) {
          authIdentitiesLoading = false
          identitiesInFlight = null
        }
      }
    })()
    identitiesInFlight = run
    return run
  }

  $effect(() => {
    const uid = appState.user?.id ?? null
    if (uid && uid !== authIdentitiesLoadedForUserId) {
      authIdentitiesLoadedForUserId = uid
      void untrack(() => loadAuthIdentities())
    } else if (!uid && authIdentitiesLoadedForUserId) {
      authIdentitiesLoadedForUserId = null
      authProviders = []
      linkedIdentities = []
      hasPassword = true
      ssoLoadError = null
    }
  })

  onMount(() => {
    const rawSsoLinked = page.url.searchParams.get('ssoLinked')
    const linkedProvider = rawSsoLinked?.trim()
    const rawSsoError = page.url.searchParams.get('ssoError')
    const resolvedErr = resolveSsoErrorMessage(rawSsoError)

    if (resolvedErr) {
      ssoBannerError = resolvedErr
      appState.pushToast(resolvedErr, 'danger', 6000)
    }

    if (linkedProvider) {
      void (async () => {
        await appState.refreshSession()
        await loadAuthIdentities(true)
        const linkedMessage = resolveSsoLinkedMessage(
          linkedProvider,
          authProviders,
          linkedIdentities,
        )
        if (linkedMessage) {
          ssoBannerError = null
          appState.pushToast(linkedMessage, 'success', 5000)
        }
      })()
    }

    if (rawSsoLinked !== null || rawSsoError !== null) {
      const cleanUrl = new URL(window.location.href)
      cleanUrl.searchParams.delete('ssoLinked')
      cleanUrl.searchParams.delete('ssoError')
      const nextHref = `${cleanUrl.pathname}${cleanUrl.search}${cleanUrl.hash}`
      try {
        replaceState(nextHref, {})
      } catch {
        window.history.replaceState(window.history.state, '', nextHref)
      }
    }
  })

  async function handleConnectProvider(providerId: string) {
    if (linkingProviderId || unlinkingIdentityId) return
    linkingProviderId = providerId
    ssoBannerError = null
    try {
      const res = await api.startOAuthLink(providerId, '/settings/profile')
      window.location.assign(res.authorizationUrl)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to start SSO linking'
      ssoBannerError = msg
      appState.pushToast(msg, 'danger', 5500)
      linkingProviderId = null
    }
  }

  async function handleDisconnectIdentity(identity: LinkedIdentityDTO) {
    if (!identity.canUnlink || unlinkingIdentityId || linkingProviderId) return
    unlinkingIdentityId = identity.id
    ssoBannerError = null
    try {
      await api.unlinkAuthIdentity(identity.id)
      await loadAuthIdentities(true)
      appState.pushToast(`Disconnected ${identity.providerName} from your account.`, 'success')
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to disconnect SSO account'
      ssoBannerError = msg
      appState.pushToast(msg, 'danger', 5500)
    } finally {
      unlinkingIdentityId = null
    }
  }

  function formatIdentityTimestamp(iso: string): string {
    const dt = new Date(iso)
    if (Number.isNaN(dt.getTime())) return ''
    return dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
  }

  const DELIVERY_LABELS: Record<string, string> = {
    mdi: 'MDI / Pens',
    pump: 'Insulin Pump',
    aid_pump: 'AID / Closed-Loop',
    other: 'Other',
  }

  $effect(() => {
    if (typeof window !== 'undefined') {
      sfxEnabled = isSfxEnabled()
    }
  })

  function handleSfxToggle(next: boolean) {
    sfxEnabled = next
    setSfxEnabled(next)
    if (next) playSfx('complete', true)
  }

  function syncDisplayFromCanonical(units: UnitSystem = unitSystem) {
    const ftIn = cmToFeetInches(heightCm)
    heightFeet = ftIn.feet
    heightInches = ftIn.inches
    weightLbs = kgToLbs(weightKg)
    checkInWeightInput =
      units === 'imperial'
        ? String(kgToLbs(weightKg))
        : String(Math.round(weightKg * 10) / 10)
  }

  function computeMemberCustomOverrideState(m: HouseholdMemberDTO) {
    const mBirthYear = m.birthYear ?? (m.role === 'child' ? new Date().getFullYear() - 8 : 1990)
    const mBirthDate = m.birthDate ?? ''
    const mSex = m.sex ?? 'unspecified'
    const mHeightCm = m.heightCm && m.heightCm > 40 ? m.heightCm : m.role === 'child' ? 128 : 175
    const mWeightKg = m.weightKg && m.weightKg > 8 ? m.weightKg : m.role === 'child' ? 27 : 80
    const mActivityLevel = m.activityLevel ?? 'moderate'
    const mGoalKind = m.role === 'child' ? 'child_growth' : (m.goalKind ?? 'maintain')
    const age = Math.max(
      2,
      computeAgeYearsFromBirthDate(mBirthDate) ?? (new Date().getFullYear() - mBirthYear),
    )
    const formula = calculateDailyTargets({
      ageYears: age,
      sex: mSex,
      heightCm: mHeightCm,
      weightKg: mWeightKg,
      bodyFatPct: !isMemberChild(m) && m.bodyFatPct != null ? m.bodyFatPct : null,
      activityLevel: mActivityLevel,
      goal: m.role === 'child' ? 'child_growth' : mGoalKind,
      isChild: isMemberChild(m),
    })

    const savedCal = m.dailyCalorieTarget ?? formula.dailyCalories
    const savedPro = m.dailyProteinTargetG ?? formula.proteinG
    const savedCarb = m.dailyCarbsTargetG ?? formula.carbsG
    const savedFat = m.dailyFatTargetG ?? formula.fatG
    const savedFib = m.dailyFiberTargetG ?? formula.fiberG

    const hasExplicitStats = m.heightCm !== null && m.weightKg !== null
    const diverges =
      hasExplicitStats &&
      !isMemberChild(m) &&
      (Math.abs(savedCal - formula.dailyCalories) > 25 ||
        Math.abs(savedPro - formula.proteinG) > 10 ||
        Math.abs(savedCarb - formula.carbsG) > 10 ||
        Math.abs(savedFat - formula.fatG) > 6 ||
        Math.abs(savedFib - formula.fiberG) > 4)

    return { savedCal, savedPro, savedCarb, savedFat, savedFib, diverges }
  }

  function syncProfileFormFromMember(m: HouseholdMemberDTO) {
    displayName = m.displayName || appState.user?.name || ''
    birthYear = m.birthYear ?? (m.role === 'child' ? new Date().getFullYear() - 8 : 1990)
    birthDate = m.birthDate ?? ''
    sex = m.sex ?? 'unspecified'
    heightCm = m.heightCm && m.heightCm > 40 ? m.heightCm : m.role === 'child' ? 128 : 175
    weightKg = m.weightKg && m.weightKg > 8 ? m.weightKg : m.role === 'child' ? 27 : 80
    activityLevel = m.activityLevel ?? 'moderate'
    goalKind = m.role === 'child' ? 'child_growth' : (m.goalKind ?? 'maintain')
    bodyFatPctStr = !isMemberChild(m) && m.bodyFatPct ? String(m.bodyFatPct) : ''
    syncDisplayFromCanonical()

    const { savedCal, savedPro, savedCarb, savedFat, savedFib, diverges } =
      computeMemberCustomOverrideState(m)
    customCalories = savedCal
    customProteinG = savedPro
    customCarbsG = savedCarb
    customFatG = savedFat
    customFiberG = savedFib
    useCustomOverride = diverges
    diabetesDraft = createDiabetesDraft(m.diabetesProfileJson)
    dietaryDraft = createDietaryInstructionsDraft(resolveEffectiveDietaryInstructions(m))
  }

  function hydrateFromMember(m: HouseholdMemberDTO) {
    syncProfileFormFromMember(m)

    const serverSnap = serializeProfileForCompare(buildProfileDraft())
    serverSnapshotJson = serverSnap
    restoredFromDraft = false

    const uid = appState.user?.id
    if (canEditProfile && uid) {
      const key = `profile:${uid}:${m.id}`
      const savedDraft = loadDraft<{ baseSnapshotJson: string; draft: ProfileFormDraft }>(key, {
        userId: uid,
      })
      if (savedDraft?.data?.draft && savedDraft.data.baseSnapshotJson === serverSnap) {
        applyProfileDraft(savedDraft.data.draft)
        if (serializeProfileForCompare(buildProfileDraft()) !== serverSnap) {
          restoredFromDraft = true
        } else {
          clearDraft(key)
        }
      } else if (savedDraft) {
        clearDraft(key)
      }
    }
  }

  function discardUnsavedDraft() {
    if (!myMember) return
    if (profileDraftKey) clearDraft(profileDraftKey)
    restoredFromDraft = false
    hydrateFromMember(myMember)
  }

  function handleBirthDateInput() {
    if (/^\d{4}-\d{2}-\d{2}$/.test(birthDate)) {
      const yr = Number(birthDate.slice(0, 4))
      if (Number.isFinite(yr) && yr >= 1900 && yr <= new Date().getFullYear()) {
        birthYear = yr
      }
    }
  }

  $effect(() => {
    if (myMember && myMember.id !== hydratedMemberId) {
      hydratedMemberId = myMember.id
      hydrateFromMember(myMember)
    } else if (!myMember && hydratedMemberId) {
      hydratedMemberId = null
      serverSnapshotJson = ''
      restoredFromDraft = false
    }
  })

  $effect(() => {
    const key = profileDraftKey
    const hydrated = hydratedMemberId
    const uid = appState.user?.id
    if (!key || !hydrated || !serverSnapshotJson || !uid || !canEditProfile) return
    const draft = currentProfileDraft
    const draftJson = currentProfileDraftJson
    if (draftJson !== serverSnapshotJson) {
      saveDraft(
        key,
        {
          baseSnapshotJson: serverSnapshotJson,
          draft: {
            ...draft,
            diabetesDraft: rehydrateDiabetesDraft(draft.diabetesDraft),
          },
        },
        { userId: uid },
      )
    } else {
      clearDraft(key)
      if (restoredFromDraft) restoredFromDraft = false
    }
  })

  let lastSyncedUnitSystem: UnitSystem | null = null
  $effect(() => {
    const currentUnits = unitSystem
    if (lastSyncedUnitSystem !== null && lastSyncedUnitSystem !== currentUnits) {
      untrack(() => syncDisplayFromCanonical(currentUnits))
    }
    lastSyncedUnitSystem = currentUnits
  })

  function handleImperialHeightChange() {
    const safeFt = Math.max(2, Math.min(8, Number(heightFeet) || 0))
    const safeIn = Math.max(0, Math.min(11.9, Number(heightInches) || 0))
    heightCm = feetInchesToCm(safeFt, safeIn)
  }

  function handleMetricHeightChange() {
    const safeCm = Math.max(50, Math.min(250, Number(heightCm) || 170))
    heightCm = Math.round(safeCm * 10) / 10
    const ftIn = cmToFeetInches(heightCm)
    heightFeet = ftIn.feet
    heightInches = ftIn.inches
  }

  function handleImperialWeightChange() {
    const safeLbs = Math.max(15, Math.min(800, Number(weightLbs) || 0))
    weightKg = lbsToKg(safeLbs)
    checkInWeightInput = String(safeLbs)
  }

  function handleMetricWeightChange() {
    const safeKg = Math.max(7, Math.min(360, Number(weightKg) || 70))
    weightKg = Math.round(safeKg * 10) / 10
    weightLbs = kgToLbs(weightKg)
    checkInWeightInput = String(weightKg)
  }

  const parsedBodyFatPct = $derived.by((): number | null => {
    const trimmed = (toDraftNumericString(bodyFatPctStr) ?? '').trim()
    if (!trimmed) return null
    const n = Number(trimmed)
    if (!Number.isFinite(n) || n < 3 || n > 60) return null
    return Math.round(n * 10) / 10
  })

  const ageYears = $derived.by(() => {
    const fromDate = computeAgeYearsFromBirthDate(birthDate)
    if (fromDate !== null) return Math.max(2, fromDate)
    const yr = Number(birthYear)
    const nowYr = new Date().getFullYear()
    if (!Number.isFinite(yr) || yr < 1900 || yr > nowYr) return 34
    return Math.max(2, nowYr - yr)
  })

  const isPediatric = $derived(
    Boolean(myMember && isMemberChild(myMember)) || ageYears < 18 || goalKind === 'child_growth',
  )

  const calc = $derived(
    calculateDailyTargets({
      ageYears,
      sex,
      heightCm: heightCm > 40 ? heightCm : 172,
      weightKg: weightKg > 8 ? weightKg : 75,
      bodyFatPct: parsedBodyFatPct,
      activityLevel,
      goal: isPediatric ? 'child_growth' : goalKind,
      isChild: isPediatric,
    }),
  )

  const katchMcArdleActive = $derived(!isPediatric && parsedBodyFatPct !== null)

  const effectiveTargets = $derived.by(() => {
    if (!isPediatric && useCustomOverride) {
      return {
        dailyCalories: Math.max(1200, Math.min(10000, Math.round(Number(customCalories) || calc.dailyCalories))),
        proteinG: Math.max(20, Math.min(600, Math.round(Number(customProteinG) || calc.proteinG))),
        carbsG: Math.max(20, Math.min(1200, Math.round(Number(customCarbsG) || calc.carbsG))),
        fatG: Math.max(20, Math.min(400, Math.round(Number(customFatG) || calc.fatG))),
        fiberG: Math.max(10, Math.min(150, Math.round(Number(customFiberG) || calc.fiberG))),
      }
    }
    return {
      dailyCalories: calc.dailyCalories,
      proteinG: calc.proteinG,
      carbsG: calc.carbsG,
      fatG: calc.fatG,
      fiberG: calc.fiberG,
    }
  })

  const macroCalSplit = $derived.by(() => {
    const pCal = effectiveTargets.proteinG * 4
    const cCal = effectiveTargets.carbsG * 4
    const fCal = effectiveTargets.fatG * 9
    const total = Math.max(1, pCal + cCal + fCal)
    return {
      proteinPct: Math.round((pCal / total) * 100),
      carbsPct: Math.round((cCal / total) * 100),
      fatPct: Math.max(0, 100 - Math.round((pCal / total) * 100) - Math.round((cCal / total) * 100)),
    }
  })

  const waterfallScaleMax = $derived(
    Math.max(calc.bmr ?? 0, calc.tdee ?? 0, effectiveTargets.dailyCalories, 1),
  )

  const targetDeltaVsTdee = $derived(
    calc.tdee !== null ? effectiveTargets.dailyCalories - calc.tdee : 0,
  )

  function toggleCustomOverride(enabled: boolean) {
    useCustomOverride = enabled
    if (enabled) {
      customCalories = calc.dailyCalories
      customProteinG = calc.proteinG
      customCarbsG = calc.carbsG
      customFatG = calc.fatG
      customFiberG = calc.fiberG
    }
  }

  function resetToFormula() {
    useCustomOverride = false
    customCalories = calc.dailyCalories
    customProteinG = calc.proteinG
    customCarbsG = calc.carbsG
    customFatG = calc.fatG
    customFiberG = calc.fiberG
  }

  async function saveProfileAndTargets() {
    if (!myMember || !canEditProfile || savingProfile) return
    savingProfile = true

    try {
      const trimmedName = displayName.trim() || myMember.displayName

      // 1. Update Member Biometrics & Clinical Targets
      const derivedYear = birthDate && /^\d{4}-\d{2}-\d{2}$/.test(birthDate) ? Number(birthDate.slice(0, 4)) : Number(birthYear)
      const safeBirthYear = Math.max(1900, Math.min(new Date().getFullYear(), Math.round(derivedYear || 1990)))
      birthYear = safeBirthYear
      let dietaryChanged = false
      if (serverSnapshotJson) {
        try {
          const snap = JSON.parse(serverSnapshotJson) as Partial<ProfileFormDraft>
          dietaryChanged =
            JSON.stringify(normalizeDietaryDraftForCompare(dietaryDraft)) !==
            JSON.stringify(normalizeDietaryDraftForCompare(snap.dietaryDraft))
        } catch {
          dietaryChanged = true
        }
      }

      const memberPatch: Record<string, unknown> = {
        displayName: trimmedName,
        birthYear: safeBirthYear,
        birthDate: birthDate && /^\d{4}-\d{2}-\d{2}$/.test(birthDate) ? birthDate : null,
        sex,
        heightCm: Math.round(heightCm * 10) / 10,
        weightKg: Math.round(weightKg * 10) / 10,
        bodyFatPct: parsedBodyFatPct,
        activityLevel,
        goalKind: isPediatric ? 'child_growth' : goalKind,
        diabetesProfileJson: buildDiabetesProfilePayload(diabetesDraft),
        ...(dietaryChanged
          ? { dietaryInstructionsJson: buildDietaryInstructionsPayload(dietaryDraft) }
          : {}),
      }

      if (!isPediatric && useCustomOverride) {
        memberPatch.recalculateTargets = false
        memberPatch.customTargetOverrides = {
          dailyCalorieTarget: effectiveTargets.dailyCalories,
          dailyProteinTargetG: effectiveTargets.proteinG,
          dailyCarbsTargetG: effectiveTargets.carbsG,
          dailyFatTargetG: effectiveTargets.fatG,
          dailyFiberTargetG: effectiveTargets.fiberG,
        }
      } else {
        memberPatch.recalculateTargets = true
        memberPatch.customTargetOverrides = null
      }

      const memberRes = await fetch(`/api/household/members/${encodeURIComponent(myMember.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(memberPatch),
      })
      const memberData = (await memberRes.json().catch(() => ({}))) as {
        ok?: boolean
        error?: string
        member?: HouseholdMemberDTO
      }
      if (!memberRes.ok || memberData.ok === false) {
        throw new Error(memberData.error ?? `Could not save profile (HTTP ${memberRes.status})`)
      }
      if (memberData.member) {
        syncProfileFormFromMember(memberData.member)
      }

      // 2. Sync Account Display Name + Theme + Unit System via PATCH /api/auth/me
      const meBody: Record<string, unknown> = {
        name: trimmedName,
        unitSystem,
      }
      if (themeCtx?.preference) {
        meBody.themePreference = {
          ...themeCtx.preference,
          unitSystem,
        }
      }
      await fetch('/api/auth/me', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(meBody),
      }).catch(() => {
        // Non-fatal if profile member already persisted
      })

      // Dismiss starter dashboard banner once real stats are saved
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(`meal-plan:dismiss-starter-profile-banner:v1:${myMember.id}`, '1')
      }

      serverSnapshotJson = serializeProfileForCompare(buildProfileDraft())
      if (profileDraftKey) clearDraft(profileDraftKey)
      restoredFromDraft = false

      await appState.refreshSession()
      appState.pushToast(
        isPediatric
          ? 'Saved growth-positive profile & daily nutrition targets!'
          : `Saved profile & targets (${effectiveTargets.dailyCalories} kcal · ${effectiveTargets.proteinG}g protein)!`,
        'success',
        4500,
      )
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Failed to save profile', 'danger')
    } finally {
      savingProfile = false
    }
  }

  async function saveDiabetesProfile() {
    if (!myMember || !canEditProfile || savingDiabetes) return
    savingDiabetes = true
    try {
      const res = await api.updateMember(myMember.id, {
        diabetesProfileJson: buildDiabetesProfilePayload(diabetesDraft),
      })
      if (res.member) {
        diabetesDraft = createDiabetesDraft(res.member.diabetesProfileJson)
        dietaryDraft = createDietaryInstructionsDraft(
          resolveEffectiveDietaryInstructions(res.member),
        )
      }
      updateServerSnapshotFields({ diabetesDraft, dietaryDraft })
      await appState.refreshSession()
      appState.pushToast('Saved Diabetes & Blood Sugar Profile', 'success')
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Failed to save diabetes profile', 'danger')
    } finally {
      savingDiabetes = false
    }
  }

  async function saveDietaryInstructions() {
    if (!myMember || !canEditProfile || savingDietary) return
    savingDietary = true
    try {
      const res = await api.updateMember(myMember.id, {
        dietaryInstructionsJson: buildDietaryInstructionsPayload(dietaryDraft),
      })
      if (res.member) {
        dietaryDraft = createDietaryInstructionsDraft(
          resolveEffectiveDietaryInstructions(res.member),
        )
      }
      updateServerSnapshotFields({ dietaryDraft })
      await appState.refreshSession()
      appState.pushToast('Saved Dietary Instructions (AI-Safe Summary)', 'success')
    } catch (err) {
      appState.pushToast(
        err instanceof Error ? err.message : 'Failed to save dietary instructions',
        'danger',
      )
    } finally {
      savingDietary = false
    }
  }

  async function regenerateDietaryInstructions() {
    if (!myMember || !canEditProfile || regeneratingDietary) return
    regeneratingDietary = true
    try {
      const res = await api.updateMember(myMember.id, {
        regenerateDietaryInstructions: true,
      })
      if (res.member) {
        dietaryDraft = createDietaryInstructionsDraft(
          resolveEffectiveDietaryInstructions(res.member),
        )
      }
      updateServerSnapshotFields({ dietaryDraft })
      await appState.refreshSession()
      appState.pushToast('Regenerated Dietary Instructions from your profile', 'success')
    } catch (err) {
      appState.pushToast(
        err instanceof Error ? err.message : 'Failed to regenerate dietary instructions',
        'danger',
      )
    } finally {
      regeneratingDietary = false
    }
  }

  async function submitQuickWeighIn(e: SubmitEvent) {
    e.preventDefault()
    if (!myMember || !canEditProfile || savingCheckIn) return
    const raw = Number(checkInWeightInput)
    if (!Number.isFinite(raw) || raw <= 0) {
      appState.pushToast('Enter a valid weight to log a weigh-in.', 'warning')
      return
    }

    const nextKg = unitSystem === 'imperial' ? lbsToKg(raw) : Math.round(raw * 10) / 10
    if (nextKg < 7 || nextKg > 360) {
      appState.pushToast('Weight looks out of range — check your units.', 'warning')
      return
    }

    savingCheckIn = true
    try {
      const weighInPatch: Record<string, unknown> = {
        weightKg: nextKg,
        bodyFatPct: parsedBodyFatPct,
        recalculateTargets: isPediatric || !useCustomOverride,
      }
      if (!isPediatric && useCustomOverride) {
        weighInPatch.customTargetOverrides = {
          dailyCalorieTarget: effectiveTargets.dailyCalories,
          dailyProteinTargetG: effectiveTargets.proteinG,
          dailyCarbsTargetG: effectiveTargets.carbsG,
          dailyFatTargetG: effectiveTargets.fatG,
          dailyFiberTargetG: effectiveTargets.fiberG,
        }
      }
      const res = await fetch(`/api/household/members/${encodeURIComponent(myMember.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(weighInPatch),
      })
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean
        error?: string
        member?: HouseholdMemberDTO
        targetCalculation?: { dailyCalories?: number; proteinG?: number }
      }
      if (!res.ok || data.ok === false) {
        throw new Error(data.error ?? `Weigh-in failed (HTTP ${res.status})`)
      }

      const nextServerWeightKg =
        data.member?.weightKg && data.member.weightKg > 8 ? data.member.weightKg : nextKg
      weightKg = nextServerWeightKg
      weightLbs = kgToLbs(nextServerWeightKg)
      const submittedCustomOverrides = !isPediatric && useCustomOverride
      const overrideBaseline = data.member
        ? computeMemberCustomOverrideState(data.member)
        : null
      if (isPediatric) {
        useCustomOverride = false
      } else if (overrideBaseline) {
        customCalories = overrideBaseline.savedCal
        customProteinG = overrideBaseline.savedPro
        customCarbsG = overrideBaseline.savedCarb
        customFatG = overrideBaseline.savedFat
        customFiberG = overrideBaseline.savedFib
        useCustomOverride = overrideBaseline.diverges
      }
      let previousServerDietaryJson = ''
      try {
        const parsed = JSON.parse(serverSnapshotJson) as ProfileFormDraft
        previousServerDietaryJson = JSON.stringify(
          normalizeDietaryDraftForCompare(parsed.dietaryDraft),
        )
      } catch {
        // ignore
      }
      const currentDietaryJson = JSON.stringify(normalizeDietaryDraftForCompare(dietaryDraft))
      const hasUnsavedDietaryEdits =
        Boolean(previousServerDietaryJson) && currentDietaryJson !== previousServerDietaryJson
      const nextServerDietary = data.member
        ? createDietaryInstructionsDraft(resolveEffectiveDietaryInstructions(data.member))
        : null
      if (nextServerDietary && !hasUnsavedDietaryEdits) {
        dietaryDraft = nextServerDietary
      }
      const nextServerBodyFatStr =
        data.member && !isMemberChild(data.member) && data.member.bodyFatPct != null
          ? String(data.member.bodyFatPct)
          : parsedBodyFatPct != null
            ? String(parsedBodyFatPct)
            : ''
      updateServerSnapshotFields({
        weightKg: nextServerWeightKg,
        bodyFatPctStr: nextServerBodyFatStr,
        ...(overrideBaseline
          ? {
              useCustomOverride: overrideBaseline.diverges,
              customCalories: overrideBaseline.savedCal,
              customProteinG: overrideBaseline.savedPro,
              customCarbsG: overrideBaseline.savedCarb,
              customFatG: overrideBaseline.savedFat,
              customFiberG: overrideBaseline.savedFib,
            }
          : submittedCustomOverrides
            ? {
                useCustomOverride: true,
                customCalories: effectiveTargets.dailyCalories,
                customProteinG: effectiveTargets.proteinG,
                customCarbsG: effectiveTargets.carbsG,
                customFatG: effectiveTargets.fatG,
                customFiberG: effectiveTargets.fiberG,
              }
            : { useCustomOverride: false }),
        ...(nextServerDietary ? { dietaryDraft: nextServerDietary } : {}),
      })
      await appState.refreshSession()

      const displayWeight =
        unitSystem === 'imperial' ? `${kgToLbs(nextKg)} lbs` : `${nextKg} kg`
      const nextCal = data.targetCalculation?.dailyCalories
      appState.pushToast(
        `Weight updated to ${displayWeight}${nextCal && !useCustomOverride && !isPediatric ? ` — daily target recalculated to ${nextCal} kcal` : ''}`,
        'success',
      )
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Weigh-in update failed', 'danger')
    } finally {
      savingCheckIn = false
    }
  }
</script>

<div class="space-y-5">
  <!-- Top Profile Header Strip -->
  <div class="flex flex-wrap items-center justify-between gap-3">
    <div class="min-w-0">
      <div class="flex flex-wrap items-center gap-2">
        <h2 class="text-xl font-bold text-fg">My Profile &amp; Goals</h2>
        {#if appState.user}
          <Badge tone="primary">
            <User class="h-3 w-3" /> {appState.user.email}
          </Badge>
        {/if}
        {#if katchMcArdleActive}
          <Badge tone="success">
            <Sparkles class="h-3 w-3" /> Katch-McArdle Lean-Mass BMR active
          </Badge>
        {/if}
      </div>
      <p class="text-xs text-muted mt-0.5">
        Personalize your theme, measurement units, biometrics, and medically grounded daily nutrition targets.
      </p>
    </div>

    {#if canEditProfile}
      <div class="flex items-center gap-2">
        {#if hasUnsavedChanges}
          <Badge tone="warning">Unsaved changes</Badge>
        {/if}
        <Button type="button" size="sm" variant="primary" disabled={savingProfile} onclick={saveProfileAndTargets}>
          {#if savingProfile}
            <Loader2 class="h-3.5 w-3.5 animate-spin" /> Saving...
          {:else}
            <Save class="h-3.5 w-3.5" /> Save My Profile &amp; Targets
          {/if}
        </Button>
      </div>
    {/if}
  </div>

  {#if canEditProfile && hasUnsavedChanges}
    <div class="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-xs">
      <span class="font-medium text-fg">
        {restoredFromDraft
          ? 'Restored your unsaved profile edits from before the reload. Click Save to persist them to your account.'
          : 'You have unsaved profile edits (protected locally if the page reloads).'}
      </span>
      <div class="flex items-center gap-2 shrink-0">
        <Button type="button" size="sm" variant="ghost" disabled={savingProfile} onclick={discardUnsavedDraft}>
          Discard
        </Button>
        <Button type="button" size="sm" variant="primary" disabled={savingProfile} onclick={saveProfileAndTargets}>
          {#if savingProfile}
            <Loader2 class="h-3.5 w-3.5 animate-spin" /> Saving...
          {:else}
            <Save class="h-3.5 w-3.5" /> Save Now
          {/if}
        </Button>
      </div>
    </div>
  {/if}

  <!-- ========================================================================
       CARD 1: APPEARANCE & UNITS (ACCOUNT-SYNCED ACROSS DESKTOP & ANDROID)
       ======================================================================== -->
  <Card
    title="Appearance & Measurement Units"
    subtitle="Synced to your personal account — your theme and unit preferences follow you across desktop and Android."
  >
    {#snippet actions()}
      <Badge tone="success"><CheckCircle2 class="h-3 w-3" /> Account-Synced</Badge>
    {/snippet}

    <div class="grid grid-cols-1 lg:grid-cols-12 gap-5">
      <!-- Personal Theme Picker -->
      <div class="lg:col-span-7 space-y-2">
        <p class="text-xs font-semibold text-fg flex items-center gap-1.5">
          <Palette class="h-3.5 w-3.5 text-primary" /> Personal Color Palette &amp; Dark Mode
        </p>
        {#if themeCtx}
          <ThemePicker inline={true} preference={themeCtx.preference} onchange={themeCtx.setPreference} />
        {:else}
          <p class="text-xs text-muted">Theme context unavailable.</p>
        {/if}
      </div>

      <!-- Measurement Unit System Toggle -->
      <div class="lg:col-span-5 space-y-2.5 lg:border-l lg:border-border lg:pl-5">
        <p class="text-xs font-semibold text-fg flex items-center gap-1.5">
          <Ruler class="h-3.5 w-3.5 text-primary" /> Unit System
        </p>
        <p class="text-[11px] text-muted leading-relaxed">
          Choose how height and body weight display across your profile and weigh-ins. Conversions stay lossless in metric storage.
        </p>

        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-2 pt-1">
          <button
            type="button"
            onclick={() => setUnitSystem('imperial')}
            aria-pressed={unitSystem === 'imperial'}
            class={`flex items-center justify-between gap-2 rounded-xl border p-3 text-left transition cursor-pointer ${
              unitSystem === 'imperial'
                ? 'border-primary bg-sidebar-accent/45 ring-1 ring-primary/30'
                : 'border-border bg-surface-raised hover:bg-hover'
            }`}
          >
            <div>
              <p class="text-xs font-bold text-fg">US Imperial</p>
              <p class="text-[11px] text-muted">Feet &amp; inches (ft/in), pounds (lbs)</p>
            </div>
            {#if unitSystem === 'imperial'}
              <Badge tone="primary">Active</Badge>
            {/if}
          </button>

          <button
            type="button"
            onclick={() => setUnitSystem('metric')}
            aria-pressed={unitSystem === 'metric'}
            class={`flex items-center justify-between gap-2 rounded-xl border p-3 text-left transition cursor-pointer ${
              unitSystem === 'metric'
                ? 'border-primary bg-sidebar-accent/45 ring-1 ring-primary/30'
                : 'border-border bg-surface-raised hover:bg-hover'
            }`}
          >
            <div>
              <p class="text-xs font-bold text-fg">Metric (SI)</p>
              <p class="text-[11px] text-muted">Centimeters (cm), kilograms (kg)</p>
            </div>
            {#if unitSystem === 'metric'}
              <Badge tone="primary">Active</Badge>
            {/if}
          </button>
        </div>
      </div>
    </div>
  </Card>

  {#if ssoBannerError && !showConnectedAccountsCard}
    <div class="rounded-xl border border-danger/35 bg-danger/10 px-3.5 py-2.5 text-xs text-danger">
      {ssoBannerError}
    </div>
  {/if}

  {#if showConnectedAccountsCard}
    <!-- ======================================================================
         CONNECTED SIGN-IN ACCOUNTS (SSO LINKING / UNLINKING)
         ====================================================================== -->
    <Card
      title="Connected Sign-In Accounts"
      subtitle="Link an SSO login (such as Authentik) to sign in to this account alongside or instead of your password."
    >
      {#snippet actions()}
        {#if hasPassword}
          <Badge tone="success"><KeyRound class="h-3 w-3" /> Password enabled</Badge>
        {:else}
          <Badge tone="warning"><ShieldCheck class="h-3 w-3" /> SSO-only account</Badge>
        {/if}
      {/snippet}

      <div class="space-y-3">
        {#if ssoBannerError}
          <div class="rounded-lg border border-danger/35 bg-danger/10 px-3 py-2 text-xs text-danger">
            {ssoBannerError}
          </div>
        {/if}

        {#if ssoLoadError}
          <div class="rounded-lg border border-danger/35 bg-danger/10 px-3 py-2 text-xs text-danger">
            {ssoLoadError}
          </div>
        {/if}

        {#if authIdentitiesLoading && authProviders.length === 0 && linkedIdentities.length === 0}
          <div class="flex items-center gap-2 text-xs text-muted py-2">
            <Loader2 class="h-3.5 w-3.5 animate-spin" /> Loading connected accounts...
          </div>
        {:else}
          <div class="space-y-2">
            {#each authProviders as provider (provider.id)}
              {@const linked = linkedIdentities.find((item) => item.providerId === provider.id) ?? null}
              <div class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface-raised p-3">
                <div class="flex items-center gap-2.5 min-w-0">
                  <span class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border bg-surface text-primary">
                    {#if provider.icon === 'key'}
                      <KeyRound class="h-4 w-4" />
                    {:else if provider.icon === 'globe'}
                      <Globe class="h-4 w-4" />
                    {:else}
                      <ShieldCheck class="h-4 w-4" />
                    {/if}
                  </span>
                  <div class="min-w-0">
                    <div class="flex flex-wrap items-center gap-2">
                      <p class="text-xs font-bold text-fg">{provider.name}</p>
                      {#if linked}
                        <Badge tone="success">Connected</Badge>
                      {:else}
                        <Badge tone="neutral">Not connected</Badge>
                      {/if}
                    </div>
                    {#if linked}
                      <p class="text-[11px] text-muted truncate">
                        {#if linked.email}{linked.email} · {/if}Last sign-in {formatIdentityTimestamp(linked.lastLoginAt) || 'recently'}
                      </p>
                      {#if !linked.canUnlink}
                        <p class="text-[11px] text-muted">
                          Only active sign-in method (no password set on this account).
                        </p>
                      {/if}
                    {:else}
                      <p class="text-[11px] text-muted">
                        Connect your {provider.name} login to sign in with SSO.
                      </p>
                    {/if}
                  </div>
                </div>

                <div class="shrink-0">
                  {#if linked}
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      disabled={!linked.canUnlink || unlinkingIdentityId !== null || linkingProviderId !== null}
                      title={!linked.canUnlink ? 'Cannot disconnect your only sign-in method without a password' : `Disconnect ${provider.name}`}
                      onclick={() => handleDisconnectIdentity(linked)}
                    >
                      {#if unlinkingIdentityId === linked.id}
                        <Loader2 class="h-3.5 w-3.5 animate-spin" /> Disconnecting...
                      {:else}
                        <Unlink class="h-3.5 w-3.5" /> Disconnect
                      {/if}
                    </Button>
                  {:else}
                    <Button
                      type="button"
                      size="sm"
                      variant="primary"
                      disabled={linkingProviderId !== null || unlinkingIdentityId !== null}
                      onclick={() => handleConnectProvider(provider.id)}
                    >
                      {#if linkingProviderId === provider.id}
                        <Loader2 class="h-3.5 w-3.5 animate-spin" /> Redirecting...
                      {:else}
                        <Link2 class="h-3.5 w-3.5" /> Connect {provider.name}
                      {/if}
                    </Button>
                  {/if}
                </div>
              </div>
            {/each}

            {#each disabledLinkedIdentities as identity (identity.id)}
              <div class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface-raised p-3">
                <div class="flex items-center gap-2.5 min-w-0">
                  <span class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border bg-surface text-muted">
                    <ShieldCheck class="h-4 w-4" />
                  </span>
                  <div class="min-w-0">
                    <div class="flex flex-wrap items-center gap-2">
                      <p class="text-xs font-bold text-fg">{identity.providerName}</p>
                      <Badge tone="neutral">Provider disabled</Badge>
                    </div>
                    <p class="text-[11px] text-muted truncate">
                      {#if identity.email}{identity.email} · {/if}Last sign-in {formatIdentityTimestamp(identity.lastLoginAt) || 'recently'}
                    </p>
                  </div>
                </div>

                <div class="shrink-0">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={!identity.canUnlink || unlinkingIdentityId !== null || linkingProviderId !== null}
                    title={!identity.canUnlink ? 'Cannot disconnect your only sign-in method without a password' : `Disconnect ${identity.providerName}`}
                    onclick={() => handleDisconnectIdentity(identity)}
                  >
                    {#if unlinkingIdentityId === identity.id}
                      <Loader2 class="h-3.5 w-3.5 animate-spin" /> Disconnecting...
                    {:else}
                      <Unlink class="h-3.5 w-3.5" /> Disconnect
                    {/if}
                  </Button>
                </div>
              </div>
            {/each}
          </div>
        {/if}
      </div>
    </Card>
  {/if}

  {#if !appState.loadingSession && !appState.user}
    <Card title="Sign in to customize your nutrition targets">
      <p class="text-xs text-muted">
        Your personal biometrics, activity level, and clinical macro calculator require a signed-in household account.
      </p>
    </Card>
  {:else if myMember}
    <!-- ======================================================================
         CARD 2: BIOMETRICS, QUICK WEIGH-IN & ACTIVITY LEVEL
         ====================================================================== -->
    <Card
      title="Biometrics & Daily Activity"
      subtitle="Used to compute resting metabolism (BMR), daily energy expenditure (TDEE), and lean-mass protein targets."
    >
      {#snippet actions()}
        {#if katchMcArdleActive}
          <Badge tone="success"><Sparkles class="h-3 w-3" /> Katch-McArdle Lean-Mass BMR active</Badge>
        {:else if isPediatric}
          <Badge tone="success"><Sprout class="h-3 w-3" /> Pediatric Growth-Positive</Badge>
        {:else}
          <Badge tone="neutral">Mifflin-St Jeor (1990)</Badge>
        {/if}
      {/snippet}

      <div class="space-y-5">
        <!-- Quick Weight Check-In Strip -->
        <form
          onsubmit={submitQuickWeighIn}
          class="rounded-xl border border-primary/25 bg-sidebar-accent/30 p-3 flex flex-wrap items-center justify-between gap-3 text-xs"
        >
          <div class="flex items-center gap-2.5 min-w-0">
            <span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-surface text-primary border border-border">
              <Scale class="h-4 w-4" />
            </span>
            <div class="min-w-0">
              <p class="font-semibold text-fg">Quick Weight Check-In</p>
              <p class="text-[11px] text-muted">
                Update your current weight ({unitSystem === 'imperial' ? 'lbs' : 'kg'}) and refresh daily targets in 1 click.
              </p>
            </div>
          </div>

          <div class="flex items-center gap-2 shrink-0">
            <div class="relative w-32">
              <input
                type="number"
                step="any"
                min="10"
                max="800"
                bind:value={checkInWeightInput}
                disabled={!canEditProfile || savingCheckIn}
                aria-label={`Current weight in ${unitSystem === 'imperial' ? 'lbs' : 'kg'}`}
                class="h-8 w-full rounded-lg border border-input bg-surface pl-2.5 pr-9 text-xs font-semibold text-fg tabular-nums disabled:opacity-60"
              />
              <span class="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[10px] font-medium text-muted">
                {unitSystem === 'imperial' ? 'lbs' : 'kg'}
              </span>
            </div>
            <Button
              type="submit"
              size="sm"
              variant="secondary"
              disabled={!canEditProfile || savingCheckIn}
            >
              {#if savingCheckIn}
                <Loader2 class="h-3.5 w-3.5 animate-spin" /> Updating...
              {:else}
                <CheckCircle2 class="h-3.5 w-3.5 text-success" /> Log Weigh-In
              {/if}
            </Button>
          </div>
        </form>

        <!-- Biometrics Inputs Grid -->
        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 text-xs items-end">
          <label class="lg:col-span-2 flex flex-col gap-1">
            <span class="font-medium text-muted">Display Name</span>
            <input
              type="text"
              bind:value={displayName}
              disabled={!canEditProfile}
              placeholder="Your name"
              class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg disabled:opacity-60"
            />
          </label>

          <label class="flex flex-col gap-1">
            <span class="font-medium text-muted flex items-center justify-between">
              <span>Birth Year</span>
              <span class="text-[10px] text-primary tabular-nums">{ageYears} yrs</span>
            </span>
            <input
              type="number"
              min="1910"
              max={new Date().getFullYear()}
              bind:value={birthYear}
              disabled={!canEditProfile}
              class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg tabular-nums disabled:opacity-60"
            />
          </label>

          <label class="flex flex-col gap-1">
            <span class="font-medium text-muted block">Exact Birth Date (opt.)</span>
            <input
              type="date"
              bind:value={birthDate}
              oninput={handleBirthDateInput}
              onchange={handleBirthDateInput}
              disabled={!canEditProfile}
              class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg disabled:opacity-60"
            />
          </label>

          <div class="flex flex-col gap-1">
            <span class="font-medium text-muted block">Biological Sex</span>
            <Select
              ariaLabel="Biological sex for BMR equation"
              items={SEX_OPTIONS}
              value={sex}
              disabled={!canEditProfile}
              onchange={(v) => (sex = v as typeof sex)}
            />
          </div>

          <!-- Height (Imperial ft/in OR Metric cm) -->
          {#if unitSystem === 'imperial'}
            <div class="flex flex-col gap-1">
              <span class="font-medium text-muted flex items-center justify-between">
                <span>Height</span>
                <span class="text-[10px] text-muted tabular-nums">{Math.round(heightCm)} cm</span>
              </span>
              <div class="grid grid-cols-2 gap-1.5">
                <div class="relative">
                  <input
                    type="number"
                    min="2"
                    max="8"
                    bind:value={heightFeet}
                    oninput={handleImperialHeightChange}
                    onchange={handleImperialHeightChange}
                    disabled={!canEditProfile}
                    aria-label="Height feet"
                    class="h-9 w-full rounded-lg border border-input bg-surface-raised pl-2.5 pr-6 text-fg tabular-nums disabled:opacity-60"
                  />
                  <span class="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[10px] text-muted">ft</span>
                </div>
                <div class="relative">
                  <input
                    type="number"
                    min="0"
                    max="11"
                    step="any"
                    bind:value={heightInches}
                    oninput={handleImperialHeightChange}
                    onchange={handleImperialHeightChange}
                    disabled={!canEditProfile}
                    aria-label="Height inches"
                    class="h-9 w-full rounded-lg border border-input bg-surface-raised pl-2.5 pr-6 text-fg tabular-nums disabled:opacity-60"
                  />
                  <span class="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[10px] text-muted">in</span>
                </div>
              </div>
            </div>
          {:else}
            <label class="flex flex-col gap-1">
              <span class="font-medium text-muted flex items-center justify-between">
                <span>Height (cm)</span>
                <span class="text-[10px] text-muted tabular-nums">
                  {cmToFeetInches(heightCm).feet}'{cmToFeetInches(heightCm).inches}"
                </span>
              </span>
              <input
                type="number"
                min="60"
                max="250"
                step="any"
                bind:value={heightCm}
                oninput={handleMetricHeightChange}
                onchange={handleMetricHeightChange}
                disabled={!canEditProfile}
                class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg tabular-nums disabled:opacity-60"
              />
            </label>
          {/if}

          <!-- Weight (Imperial lbs OR Metric kg) -->
          {#if unitSystem === 'imperial'}
            <label class="flex flex-col gap-1">
              <span class="font-medium text-muted flex items-center justify-between">
                <span>Weight (lbs)</span>
                <span class="text-[10px] text-muted tabular-nums">{weightKg.toFixed(1)} kg</span>
              </span>
              <input
                type="number"
                min="15"
                max="800"
                step="any"
                bind:value={weightLbs}
                oninput={handleImperialWeightChange}
                onchange={handleImperialWeightChange}
                disabled={!canEditProfile}
                class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg tabular-nums disabled:opacity-60"
              />
            </label>
          {:else}
            <label class="flex flex-col gap-1">
              <span class="font-medium text-muted flex items-center justify-between">
                <span>Weight (kg)</span>
                <span class="text-[10px] text-muted tabular-nums">{kgToLbs(weightKg)} lbs</span>
              </span>
              <input
                type="number"
                min="7"
                max="360"
                step="0.2"
                bind:value={weightKg}
                oninput={handleMetricWeightChange}
                onchange={handleMetricWeightChange}
                disabled={!canEditProfile}
                class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg tabular-nums disabled:opacity-60"
              />
            </label>
          {/if}
        </div>

        <!-- Optional Body Fat % Row -->
        {#if !isPediatric}
          <div class="rounded-xl border border-border bg-surface-raised p-3 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div class="min-w-0 flex-1 space-y-0.5">
              <div class="flex flex-wrap items-center gap-2">
                <span class="font-semibold text-fg">Optional Body Fat %</span>
                {#if katchMcArdleActive}
                  <Badge tone="success">
                    <Sparkles class="h-3 w-3" /> Katch-McArdle Lean-Mass BMR active
                  </Badge>
                {:else}
                  <Badge tone="neutral">Leave blank for Mifflin-St Jeor</Badge>
                {/if}
              </div>
              <p class="text-[11px] text-muted">
                {#if katchMcArdleActive && calc.methodology.leanMassKg !== null}
                  Using lean body mass ({unitSystem === 'imperial'
                    ? `${kgToLbs(calc.methodology.leanMassKg)} lbs`
                    : `${calc.methodology.leanMassKg} kg`}) for higher-precision BMR &amp; ISSN protein targeting.
                {:else}
                  If you know your approximate body fat % (DEXA, calipers, smart scale), entering 3–60% activates the lean-mass Katch-McArdle equation.
                {/if}
              </p>
            </div>
            <div class="relative w-32 shrink-0">
              <input
                type="number"
                min="3"
                max="60"
                step="any"
                bind:value={bodyFatPctStr}
                disabled={!canEditProfile}
                placeholder="e.g. 18"
                aria-label="Optional body fat percentage"
                class="h-9 w-full rounded-lg border border-input bg-surface pl-2.5 pr-7 text-xs text-fg tabular-nums disabled:opacity-60"
              />
              <span class="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-xs text-muted">%</span>
            </div>
          </div>
        {/if}

        <!-- Visual Activity Level Selector Cards -->
        <div class="space-y-2">
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-semibold text-fg flex items-center gap-1.5">
              <Activity class="h-3.5 w-3.5 text-primary" /> Activity Level
            </span>
            <span class="text-[11px] text-muted">Pick the card matching your typical week</span>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2">
            {#each ACTIVITY_CARDS as card (card.id)}
              {@const active = activityLevel === card.id}
              <button
                type="button"
                disabled={!canEditProfile}
                onclick={() => (activityLevel = card.id)}
                aria-pressed={active}
                class={`flex flex-col justify-between gap-1.5 rounded-xl border p-3 text-left transition cursor-pointer disabled:cursor-not-allowed disabled:opacity-60 ${
                  active
                    ? 'border-primary bg-sidebar-accent/45 ring-1 ring-primary/30 shadow-2xs'
                    : 'border-border bg-surface-raised hover:bg-hover'
                }`}
              >
                <div class="flex items-center justify-between gap-1">
                  <span class="text-xs font-bold text-fg">{card.label}</span>
                  <span class={`text-[10px] font-semibold tabular-nums ${active ? 'text-primary' : 'text-muted'}`}>
                    {card.multiplier}
                  </span>
                </div>
                <p class="text-[11px] font-medium text-primary/90">{card.steps}</p>
                <p class="text-[10px] text-muted leading-snug">{card.workouts}</p>
              </button>
            {/each}
          </div>
        </div>
      </div>
    </Card>

    <!-- ======================================================================
         CARD 3: GOAL & CLINICAL TARGETS LIVE CALCULATOR
         ====================================================================== -->
    <Card
      title="Goal & Clinical Targets Live Calculator"
      subtitle="Transparent real-time targets powered by @meal-plan/domain clinical equations and DRI guardrails."
    >
      {#snippet actions()}
        {#if !isPediatric && useCustomOverride}
          <Button type="button" size="sm" variant="ghost" onclick={resetToFormula}>
            <RotateCcw class="h-3.5 w-3.5" /> Reset to Formula
          </Button>
        {/if}
      {/snippet}

      <div class="space-y-5">
        <!-- Goal Selection Cards (Strict Pediatric Guardrail if Child) -->
        {#if isPediatric}
          <div class="rounded-xl border border-success/40 bg-success/10 p-4 flex items-start gap-3 text-xs">
            <Sprout class="h-5 w-5 text-success shrink-0 mt-0.5" />
            <div class="space-y-1">
              <p class="font-bold text-fg">Pediatric Growth-Positive Nutrition Mode Active</p>
              <p class="text-muted leading-relaxed">
                {calc.note} Weight-loss and calorie-deficit goals are strictly disabled for profiles under 18.
              </p>
            </div>
          </div>
        {:else}
          <div class="space-y-2">
            <span class="text-xs font-semibold text-fg flex items-center gap-1.5">
              <Target class="h-3.5 w-3.5 text-primary" /> Nutrition Goal
            </span>
            <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
              {#each ADULT_GOAL_CARDS as g (g.id)}
                {@const active = goalKind === g.id}
                <button
                  type="button"
                  disabled={!canEditProfile}
                  onclick={() => (goalKind = g.id)}
                  aria-pressed={active}
                  class={`flex flex-col gap-1.5 rounded-xl border p-3 text-left transition cursor-pointer disabled:cursor-not-allowed disabled:opacity-60 ${
                    active
                      ? 'border-primary bg-sidebar-accent/45 ring-1 ring-primary/30 shadow-2xs'
                      : 'border-border bg-surface-raised hover:bg-hover'
                  }`}
                >
                  <div class="flex items-center justify-between gap-1.5">
                    <span class="text-xs font-bold text-fg flex items-center gap-1">
                      {#if g.id === 'lose_slow' || g.id === 'lose_moderate'}
                        <TrendingDown class="h-3.5 w-3.5 text-primary" />
                      {:else if g.id === 'lean_gain'}
                        <TrendingUp class="h-3.5 w-3.5 text-success" />
                      {:else}
                        <HeartPulse class="h-3.5 w-3.5 text-primary" />
                      {/if}
                      {g.label}
                    </span>
                    <Badge tone={active ? 'primary' : 'neutral'}>{g.pace}</Badge>
                  </div>
                  <p class="text-[11px] font-semibold text-primary tabular-nums">{g.deltaLabel}</p>
                  <p class="text-[11px] text-muted leading-snug">{g.description}</p>
                </button>
              {/each}
            </div>
          </div>
        {/if}

        <!-- Live BMR -> TDEE -> Daily Target Waterfall Bar -->
        <div class="rounded-xl border border-primary/25 bg-surface-raised p-4 space-y-4">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <Flame class="h-4 w-4 text-primary" />
              <h3 class="text-sm font-bold text-fg">
                {isPediatric ? 'Daily Growth Energy & Adequacy Target' : 'Live BMR → TDEE → Daily Target Waterfall'}
              </h3>
            </div>
            {#if !isPediatric}
              <Badge tone={useCustomOverride ? 'warning' : 'primary'}>
                {useCustomOverride
                  ? 'Custom Clinician Override'
                  : calc.methodology.weeklyRateLbs === 0
                    ? 'Maintenance'
                    : `${calc.methodology.weeklyRateLbs > 0 ? '+' : ''}${calc.methodology.weeklyRateLbs} lb/wk projected`}
              </Badge>
            {/if}
          </div>

          {#if !isPediatric && calc.bmr !== null && calc.tdee !== null}
            <div class="grid grid-cols-1 md:grid-cols-3 gap-3 items-stretch">
              <!-- Step 1: BMR -->
              <div class="rounded-xl border border-border bg-surface p-3 space-y-2">
                <div class="flex items-center justify-between text-[11px]">
                  <span class="font-semibold text-muted uppercase tracking-wide">1. Resting BMR</span>
                  <span class="text-[10px] text-muted">{calc.methodology.formulaUsed}</span>
                </div>
                <p class="text-xl font-bold text-fg tabular-nums">
                  {calc.bmr.toLocaleString()} <span class="text-xs font-normal text-muted">kcal</span>
                </p>
                <div class="h-2 w-full rounded-full bg-surface-raised overflow-hidden border border-border/70">
                  <div
                    class="h-full rounded-full bg-muted/60 transition-all duration-300"
                    style={`width: ${Math.min(100, Math.round((calc.bmr / waterfallScaleMax) * 100))}%`}
                  ></div>
                </div>
              </div>

              <!-- Step 2: TDEE -->
              <div class="rounded-xl border border-border bg-surface p-3 space-y-2">
                <div class="flex items-center justify-between text-[11px]">
                  <span class="font-semibold text-muted uppercase tracking-wide flex items-center gap-1">
                    <ArrowRight class="h-3 w-3 text-primary" /> 2. Maintenance TDEE
                  </span>
                  <span class="text-[10px] text-primary tabular-nums">×{ACTIVITY_MULTIPLIERS[activityLevel]}</span>
                </div>
                <p class="text-xl font-bold text-fg tabular-nums">
                  {calc.tdee.toLocaleString()} <span class="text-xs font-normal text-muted">kcal</span>
                </p>
                <div class="h-2 w-full rounded-full bg-surface-raised overflow-hidden border border-border/70">
                  <div
                    class="h-full rounded-full bg-primary/55 transition-all duration-300"
                    style={`width: ${Math.min(100, Math.round((calc.tdee / waterfallScaleMax) * 100))}%`}
                  ></div>
                </div>
              </div>

              <!-- Step 3: Daily Target -->
              <div class="rounded-xl border border-primary/45 bg-sidebar-accent/35 p-3 space-y-2">
                <div class="flex items-center justify-between text-[11px]">
                  <span class="font-bold text-sidebar-accent-fg uppercase tracking-wide flex items-center gap-1">
                    <ArrowRight class="h-3 w-3 text-primary" /> 3. Daily Target
                  </span>
                  <span class="text-[10px] font-semibold tabular-nums text-primary">
                    {targetDeltaVsTdee === 0 ? '±0 kcal' : `${targetDeltaVsTdee > 0 ? '+' : ''}${targetDeltaVsTdee} kcal`}
                  </span>
                </div>
                <p class="text-2xl font-extrabold text-fg tabular-nums">
                  {effectiveTargets.dailyCalories.toLocaleString()} <span class="text-xs font-normal text-muted">kcal/day</span>
                </p>
                <div class="h-2 w-full rounded-full bg-surface overflow-hidden border border-primary/30">
                  <div
                    class="h-full rounded-full bg-primary transition-all duration-300"
                    style={`width: ${Math.min(100, Math.round((effectiveTargets.dailyCalories / waterfallScaleMax) * 100))}%`}
                  ></div>
                </div>
              </div>
            </div>
          {:else}
            <div class="rounded-xl border border-success/35 bg-surface p-3.5 flex flex-wrap items-center justify-between gap-2">
              <div>
                <p class="text-xs font-semibold text-muted">Estimated Energy Requirement (EER)</p>
                <p class="text-2xl font-extrabold text-fg tabular-nums">
                  {calc.dailyCalories.toLocaleString()} <span class="text-xs font-normal text-muted">kcal/day</span>
                </p>
              </div>
              <Badge tone="success">{calc.methodology.formulaUsed}</Badge>
            </div>
          {/if}

          <!-- Proportional Macro Split Bar -->
          <div class="space-y-2">
            <div class="flex h-3 w-full overflow-hidden rounded-full border border-border bg-surface">
              <div
                class="h-full transition-all duration-300"
                style={`width: ${macroCalSplit.proteinPct}%; background: var(--color-macro-protein)`}
                title={`Protein ${macroCalSplit.proteinPct}%`}
              ></div>
              <div
                class="h-full transition-all duration-300"
                style={`width: ${macroCalSplit.carbsPct}%; background: var(--color-macro-carbs)`}
                title={`Carbs ${macroCalSplit.carbsPct}%`}
              ></div>
              <div
                class="h-full transition-all duration-300"
                style={`width: ${macroCalSplit.fatPct}%; background: var(--color-macro-fat)`}
                title={`Fat ${macroCalSplit.fatPct}%`}
              ></div>
            </div>

            <!-- Macro Breakdown Tiles -->
            <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 text-xs">
              <div class="rounded-lg border border-border bg-surface p-2.5">
                <p class="text-[10px] font-medium text-muted">Protein</p>
                <p class="text-base font-bold tabular-nums" style="color: var(--color-macro-protein)">
                  {effectiveTargets.proteinG}g
                </p>
                <p class="text-[10px] text-muted tabular-nums">{macroCalSplit.proteinPct}% kcal</p>
              </div>
              <div class="rounded-lg border border-border bg-surface p-2.5">
                <p class="text-[10px] font-medium text-muted">Carbs</p>
                <p class="text-base font-bold tabular-nums" style="color: var(--color-macro-carbs)">
                  {effectiveTargets.carbsG}g
                </p>
                <p class="text-[10px] text-muted tabular-nums">{macroCalSplit.carbsPct}% kcal</p>
              </div>
              <div class="rounded-lg border border-border bg-surface p-2.5">
                <p class="text-[10px] font-medium text-muted">Fat</p>
                <p class="text-base font-bold tabular-nums" style="color: var(--color-macro-fat)">
                  {effectiveTargets.fatG}g
                </p>
                <p class="text-[10px] text-muted tabular-nums">{macroCalSplit.fatPct}% kcal</p>
              </div>
              <div class="rounded-lg border border-border bg-surface p-2.5">
                <p class="text-[10px] font-medium text-muted">Fiber (IOM AI)</p>
                <p class="text-base font-bold tabular-nums" style="color: var(--color-macro-fiber)">
                  {effectiveTargets.fiberG}g
                </p>
                <p class="text-[10px] text-muted">14g / 1,000 kcal</p>
              </div>
              <div class="rounded-lg border border-border bg-surface p-2.5">
                <p class="text-[10px] font-medium text-muted">AHA Max Added Sugar</p>
                <p class="text-base font-bold text-fg tabular-nums">≤ {calc.maxAddedSugarG}g</p>
                <p class="text-[10px] text-muted">Clinical cap</p>
              </div>
              <div class="rounded-lg border border-border bg-surface p-2.5">
                <p class="text-[10px] font-medium text-muted">Max Sodium</p>
                <p class="text-base font-bold text-fg tabular-nums">≤ {calc.maxSodiumMg.toLocaleString()} mg</p>
                <p class="text-[10px] text-muted">AHA / NASEM</p>
              </div>
            </div>
          </div>

          <p class="text-[11px] text-muted">{calc.note}</p>
        </div>

        <!-- Collapsible Clinical Methodology & Citations Disclosure -->
        <div class="rounded-xl border border-border bg-surface-raised overflow-hidden">
          <button
            type="button"
            onclick={() => (showMethodology = !showMethodology)}
            class="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs font-semibold text-fg hover:bg-hover transition cursor-pointer"
          >
            <span class="flex items-center gap-2">
              <BookOpen class="h-3.5 w-3.5 text-primary" />
              Clinical Methodology &amp; Citations
              <Badge tone="neutral">{calc.methodology.formulaUsed}</Badge>
            </span>
            {#if showMethodology}
              <ChevronDown class="h-4 w-4 text-muted" />
            {:else}
              <ChevronRight class="h-4 w-4 text-muted" />
            {/if}
          </button>

          {#if showMethodology}
            <div class="border-t border-border bg-surface px-4 py-3 space-y-3 text-xs">
              <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                <div class="rounded-lg border border-border bg-surface-raised p-2.5">
                  <p class="text-[10px] text-muted uppercase tracking-wide">Energy Equation</p>
                  <p class="font-semibold text-fg mt-0.5">{calc.methodology.formulaUsed}</p>
                </div>
                <div class="rounded-lg border border-border bg-surface-raised p-2.5">
                  <p class="text-[10px] text-muted uppercase tracking-wide">Protein Basis</p>
                  <p class="font-semibold text-fg mt-0.5">{calc.methodology.proteinBasis}</p>
                </div>
                <div class="rounded-lg border border-border bg-surface-raised p-2.5">
                  <p class="text-[10px] text-muted uppercase tracking-wide">Computed BMI</p>
                  <p class="font-semibold text-fg mt-0.5 tabular-nums">
                    {calc.methodology.bmi !== null ? calc.methodology.bmi.toFixed(1) : '—'}
                  </p>
                </div>
                <div class="rounded-lg border border-border bg-surface-raised p-2.5">
                  <p class="text-[10px] text-muted uppercase tracking-wide">Lean Body Mass</p>
                  <p class="font-semibold text-fg mt-0.5 tabular-nums">
                    {#if calc.methodology.leanMassKg !== null}
                      {unitSystem === 'imperial'
                        ? `${kgToLbs(calc.methodology.leanMassKg)} lbs (${calc.methodology.leanMassKg} kg)`
                        : `${calc.methodology.leanMassKg} kg`}
                    {:else}
                      Enter Body Fat % to compute
                    {/if}
                  </p>
                </div>
              </div>

              <div class="space-y-1">
                <p class="text-[11px] font-semibold text-fg flex items-center gap-1.5">
                  <ShieldCheck class="h-3.5 w-3.5 text-success" /> Evidence-Based Reference Standards
                </p>
                <ul class="list-disc pl-5 space-y-0.5 text-[11px] text-muted">
                  {#each calc.methodology.citations as cite}
                    <li>{cite}</li>
                  {/each}
                </ul>
              </div>
            </div>
          {/if}
        </div>

        <!-- Optional Custom Doctor / Dietitian Target Override (Adult only) -->
        {#if !isPediatric}
          <div class="rounded-xl border border-border bg-surface-raised p-3.5 space-y-3 text-xs">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <Switch
                checked={useCustomOverride}
                disabled={!canEditProfile}
                label="Custom Doctor / Dietitian Target Override"
                description="Lock specific calorie & macro targets prescribed by a clinician instead of formula-computed values."
                onchange={toggleCustomOverride}
              />
              {#if useCustomOverride}
                <Button type="button" size="sm" variant="ghost" onclick={resetToFormula}>
                  <RotateCcw class="h-3 w-3" /> Reset to Formula
                </Button>
              {/if}
            </div>

            {#if useCustomOverride}
              <div class="grid grid-cols-2 sm:grid-cols-5 gap-2.5 pt-2 border-t border-border items-end">
                <label class="flex flex-col gap-1">
                  <span class="text-[11px] text-muted">Daily Calories (kcal)</span>
                  <input
                    type="number"
                    min="1200"
                    max="10000"
                    step="25"
                    bind:value={customCalories}
                    disabled={!canEditProfile}
                    class="h-9 w-full rounded-lg border border-input bg-surface px-2.5 text-fg tabular-nums"
                  />
                </label>
                <label class="flex flex-col gap-1">
                  <span class="text-[11px] text-muted">Protein (g)</span>
                  <input
                    type="number"
                    min="20"
                    max="600"
                    bind:value={customProteinG}
                    disabled={!canEditProfile}
                    class="h-9 w-full rounded-lg border border-input bg-surface px-2.5 text-fg tabular-nums"
                  />
                </label>
                <label class="flex flex-col gap-1">
                  <span class="text-[11px] text-muted">Carbs (g)</span>
                  <input
                    type="number"
                    min="20"
                    max="1200"
                    bind:value={customCarbsG}
                    disabled={!canEditProfile}
                    class="h-9 w-full rounded-lg border border-input bg-surface px-2.5 text-fg tabular-nums"
                  />
                </label>
                <label class="flex flex-col gap-1">
                  <span class="text-[11px] text-muted">Fat (g)</span>
                  <input
                    type="number"
                    min="20"
                    max="400"
                    bind:value={customFatG}
                    disabled={!canEditProfile}
                    class="h-9 w-full rounded-lg border border-input bg-surface px-2.5 text-fg tabular-nums"
                  />
                </label>
                <label class="flex flex-col gap-1">
                  <span class="text-[11px] text-muted">Fiber (g)</span>
                  <input
                    type="number"
                    min="10"
                    max="150"
                    bind:value={customFiberG}
                    disabled={!canEditProfile}
                    class="h-9 w-full rounded-lg border border-input bg-surface px-2.5 text-fg tabular-nums"
                  />
                </label>
              </div>
            {/if}
          </div>
        {/if}

        <!-- Retro 8-Bit Companion SFX Toggle (Muted by Default) -->
        <div class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface-raised px-3.5 py-3">
          <div>
            <p class="text-xs font-bold text-fg">Retro 8-Bit Companion SFX</p>
            <p class="text-[11px] text-muted">Subtle opt-in chiptune chimes when petting your Nomkin, hitting PRs, or completing quests.</p>
          </div>
          <Switch checked={sfxEnabled} onchange={handleSfxToggle} ariaLabel="Toggle 8-bit sound effects" />
        </div>

        <!-- Bottom Save CTA Bar -->
        <div class="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
          <div class="flex items-center gap-2 text-xs text-muted">
            <SlidersHorizontal class="h-3.5 w-3.5 text-primary shrink-0" />
            <span>
              Saving updates your Dashboard rings, Food Log goals, Meal Planner portions, and account theme/unit settings.
            </span>
          </div>
          <Button
            type="button"
            size="md"
            variant="primary"
            disabled={!canEditProfile || savingProfile}
            onclick={saveProfileAndTargets}
          >
            {#if savingProfile}
              <Loader2 class="h-4 w-4 animate-spin" /> Saving Profile...
            {:else}
              <Save class="h-4 w-4" /> Save My Profile &amp; Targets
            {/if}
          </Button>
        </div>
      </div>
    </Card>

    <!-- ======================================================================
         CARD 4: DIABETES & BLOOD SUGAR PROFILE
         ====================================================================== -->
    {@const myDiabetesNorm = normalizeDiabetesProfile(myMember.diabetesProfileJson)}
    {@const myDiabetesActive = hasDiabetesManagement(myMember)}
    <Card
      title="Diabetes & Blood Sugar Profile"
      subtitle="Configure glucose target ranges, carb budgets, and care-team tracking preferences. Nomkin tracks only and never calculates insulin doses."
    >
      {#snippet actions()}
        <div class="flex flex-wrap items-center gap-1.5">
          <a
            href="/glucose"
            class="inline-flex h-8 items-center gap-1 rounded-lg border border-primary/30 bg-sidebar-accent/50 px-2.5 text-xs font-semibold text-sidebar-accent-fg hover:brightness-95 transition"
          >
            <Droplets class="h-3.5 w-3.5 text-primary" /> Glucose Dashboard
          </a>
          <a
            href="/settings/family"
            class="inline-flex h-8 items-center gap-1 rounded-lg border border-border bg-surface-raised px-2.5 text-xs font-semibold text-fg hover:bg-hover transition"
          >
            <Users class="h-3.5 w-3.5 text-muted" /> Family Settings
          </a>
          {#if canEditProfile}
            <Button
              type="button"
              size="sm"
              variant="primary"
              disabled={savingDiabetes}
              onclick={saveDiabetesProfile}
            >
              {#if savingDiabetes}
                <Loader2 class="h-3.5 w-3.5 animate-spin" /> Saving...
              {:else}
                <Save class="h-3.5 w-3.5" /> Save Diabetes Profile
              {/if}
            </Button>
          {/if}
        </div>
      {/snippet}

      {#if canEditProfile}
        <DiabetesProfileEditor bind:draft={diabetesDraft} />
      {:else}
        <div class="space-y-3 text-xs">
          <div class="flex flex-wrap items-center gap-2">
            <Badge tone={myDiabetesActive ? 'warning' : 'neutral'}>
              <Droplets class="h-3 w-3" /> {DIABETES_TYPE_LABELS[myDiabetesNorm.diabetesType]}
            </Badge>
            {#if myDiabetesNorm.diabetesType !== 'none'}
              <Badge tone="primary">
                Target: {formatGlucoseValue(myDiabetesNorm.targetLowMgDl, myDiabetesNorm.glucoseUnit)}–{formatGlucoseValue(myDiabetesNorm.targetHighMgDl, myDiabetesNorm.glucoseUnit)} {myDiabetesNorm.glucoseUnit}
              </Badge>
              {#if myDiabetesNorm.perMealCarbTargetG != null}
                <Badge tone="neutral">≤{myDiabetesNorm.perMealCarbTargetG}g carbs/meal</Badge>
              {/if}
              {#if myDiabetesNorm.snackCarbTargetG != null}
                <Badge tone="neutral">≤{myDiabetesNorm.snackCarbTargetG}g carbs/snack</Badge>
              {/if}
            {/if}
          </div>

          {#if myDiabetesNorm.diabetesType !== 'none'}
            <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div class="rounded-lg border border-border bg-surface-raised p-2.5">
                <p class="text-[10px] text-muted uppercase">Thresholds ({myDiabetesNorm.glucoseUnit})</p>
                <p class="font-semibold text-fg mt-0.5 tabular-nums">
                  Low &lt;{formatGlucoseValue(myDiabetesNorm.urgentLowMgDl, myDiabetesNorm.glucoseUnit)} · Pre-meal ≤{formatGlucoseValue(myDiabetesNorm.preMealTargetHighMgDl, myDiabetesNorm.glucoseUnit)} · High &gt;{formatGlucoseValue(myDiabetesNorm.veryHighMgDl, myDiabetesNorm.glucoseUnit)}
                </p>
              </div>
              <div class="rounded-lg border border-border bg-surface-raised p-2.5">
                <p class="text-[10px] text-muted uppercase">Carb Counting</p>
                <p class="font-semibold text-fg mt-0.5 tabular-nums">
                  {myDiabetesNorm.carbChoiceGrams}g / choice · {myDiabetesNorm.showNetCarbs ? 'Net carbs shown' : 'Total carbs only'}
                  {#if myDiabetesNorm.maxAddedSugarG != null}
                    · Max {myDiabetesNorm.maxAddedSugarG}g added sugar
                  {/if}
                </p>
              </div>
              <div class="rounded-lg border border-border bg-surface-raised p-2.5">
                <p class="text-[10px] text-muted uppercase">Delivery &amp; Insulin (Tracking)</p>
                <p class="font-semibold text-fg mt-0.5">
                  {myDiabetesNorm.deliveryMethod ? DELIVERY_LABELS[myDiabetesNorm.deliveryMethod] ?? myDiabetesNorm.deliveryMethod : 'Not specified'}
                  {#if myDiabetesNorm.rapidInsulinName} · Rapid: {myDiabetesNorm.rapidInsulinName}{/if}
                  {#if myDiabetesNorm.basalInsulinName} · Basal: {myDiabetesNorm.basalInsulinName}{/if}
                </p>
              </div>
            </div>

            {#if myDiabetesNorm.careTeamRefNotes}
              <div class="rounded-lg border border-border bg-surface-raised p-2.5">
                <p class="text-[10px] text-muted uppercase">Care-Team Reference Notes (Tracking Only)</p>
                <p class="text-fg mt-0.5 whitespace-pre-line">{myDiabetesNorm.careTeamRefNotes}</p>
              </div>
            {/if}

            {#if myDiabetesNorm.emergencyNotes}
              <div class="rounded-lg border border-warning/30 bg-warning/5 p-2.5">
                <p class="text-[10px] text-warning font-semibold uppercase">Emergency / Glucagon Notes</p>
                <p class="text-fg mt-0.5">{myDiabetesNorm.emergencyNotes}</p>
              </div>
            {/if}
          {:else}
            <p class="text-muted">No diabetes or blood glucose profile is configured on your member record.</p>
          {/if}

          <p class="text-[11px] text-muted">
            Ask a household admin to update clinical profile settings in <a href="/settings/family" class="text-primary font-semibold hover:underline">Family Settings</a>.
          </p>
        </div>
      {/if}
    </Card>

    <!-- ======================================================================
         CARD 5: DIETARY INSTRUCTIONS (AI-SAFE SUMMARY)
         ====================================================================== -->
    <Card
      title="Dietary Instructions (AI-Safe Summary)"
      subtitle="Condition-free exclusions, nutrient limits, and preferences shared with Meal Planner, Recipe Search, and Kitchen Chat."
    >
      {#snippet actions()}
        <Badge tone="success">
          <ShieldCheck class="h-3 w-3" /> Privacy-Filtered
        </Badge>
      {/snippet}

      <DietaryInstructionsEditor
        bind:draft={dietaryDraft}
        readonly={!canEditProfile}
        saving={savingDietary}
        regenerating={regeneratingDietary}
        onSave={canEditProfile ? saveDietaryInstructions : undefined}
        onRegenerate={canEditProfile ? regenerateDietaryInstructions : undefined}
      />
    </Card>
  {/if}
</div>
