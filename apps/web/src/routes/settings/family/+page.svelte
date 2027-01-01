<script lang="ts">
  import { onDestroy } from 'svelte'
  import {
    COUNTRY_OPTIONS,
    DIABETES_TYPE_LABELS,
    calculateDailyTargets,
    extractConditionTermsFromAllergies,
    formatGlucoseValue,
    getCountryOption,
    hasDiabetesManagement,
    inchesToCm,
    inferCountryFromTimeZone,
    listTimeZoneOptions,
    normalizeDiabetesProfile,
    resolveEffectiveDietaryInstructions,
    resolveHouseholdPantryLocations,
    slugifyPantryLocationId,
    type DinnerwareProfile,
    type PantryLocationConfig,
    type PantryLocationKind,
  } from '@meal-plan/domain'
  import {
    Badge,
    Button,
    Card,
    Select,
    Switch,
    type SelectOption,
  } from '@meal-plan/ui'
  import {
    Activity,
    AlertTriangle,
    Check,
    ChevronDown,
    ChevronRight,
    Copy,
    Droplets,
    Home,
    Link2,
    Loader2,
    MapPin,
    Navigation,
    Package,
    Plus,
    RotateCcw,
    Ruler,
    Save,
    ShieldCheck,
    Sprout,
    Trash2,
    UserPlus,
    Utensils,
    Wrench,
    X,
  } from '@lucide/svelte'
  import { api, type HouseholdDTO, type HouseholdMemberDTO, type LocationSuggestionDTO } from '$lib/client/api'
  import { clearDraft, loadDraft, saveDraft, toDraftNumericString } from '$lib/client/draft-storage'
  import { appState, isMemberChild } from '$lib/client/state.svelte'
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

  const EQUIPMENT_LIST = [
    { id: 'oven', label: 'Oven' },
    { id: 'stovetop', label: 'Stovetop' },
    { id: 'microwave', label: 'Microwave' },
    { id: 'air_fryer', label: 'Air Fryer' },
    { id: 'instant_pot', label: 'Instant Pot' },
    { id: 'slow_cooker', label: 'Slow Cooker' },
    { id: 'grill', label: 'Outdoor Grill' },
    { id: 'blender', label: 'High-Speed Blender' },
    { id: 'food_processor', label: 'Food Processor' },
    { id: 'kitchen_scale', label: 'Digital Food Scale' },
    { id: 'sous_vide', label: 'Sous Vide' },
    { id: 'cast_iron', label: 'Cast Iron Skillet' },
  ]

  const SEX_OPTIONS: SelectOption[] = [
    { value: 'male', label: 'Male' },
    { value: 'female', label: 'Female' },
    { value: 'unspecified', label: 'Unspecified' },
  ]

  const ACTIVITY_OPTIONS: SelectOption[] = [
    { value: 'sedentary', label: 'Sedentary' },
    { value: 'light', label: 'Lightly Active' },
    { value: 'moderate', label: 'Moderately Active' },
    { value: 'active', label: 'Active' },
    { value: 'very_active', label: 'Very Active' },
  ]

  const GOAL_OPTIONS: SelectOption[] = [
    { value: 'lose_slow', label: 'Gentle Fat Loss (-300 kcal)' },
    { value: 'lose_moderate', label: 'Moderate Fat Loss (-500 kcal)' },
    { value: 'maintain', label: 'Maintain & Recomp' },
    { value: 'lean_gain', label: 'Lean Gain (+250 kcal)' },
  ]

  const DINNERWARE_KIND_OPTIONS: SelectOption[] = [
    { value: 'dinner_plate', label: 'Dinner Plate' },
    { value: 'salad_plate', label: 'Salad Plate' },
    { value: 'bowl', label: 'Bowl' },
    { value: 'mug', label: 'Mug' },
    { value: 'glass', label: 'Glass' },
    { value: 'container', label: 'Container' },
  ]

  const UNIT_OPTIONS: SelectOption[] = [
    { value: 'in', label: 'Inches (in)' },
    { value: 'cm', label: 'Centimeters (cm)' },
  ]

  const PANTRY_LOCATION_KIND_OPTIONS: SelectOption[] = [
    { value: 'fridge', label: 'Fridge' },
    { value: 'freezer', label: 'Freezer' },
    { value: 'pantry', label: 'Pantry / Dry' },
    { value: 'counter', label: 'Counter' },
    { value: 'other', label: 'Other' },
  ]

  let household = $state<HouseholdDTO | null>(null)
  let members = $state<HouseholdMemberDTO[]>([])
  let loading = $state(true)
  let savingHousehold = $state(false)

  // Household editable fields
  let hhName = $state('')
  let hhCountry = $state('')
  let hhZip = $state('')
  let hhTimezone = $state('America/New_York')
  let hhBudgetDollars = $state('220')

  // State for the Kitchen Home Base address search and GPS lookup.
  let homeLocationQuery = $state('')
  let homeLocationResults = $state<LocationSuggestionDTO[]>([])
  let homeLocationSearching = $state(false)
  let homeLocationDropdownOpen = $state(false)
  let homeLocationTimer: ReturnType<typeof setTimeout> | null = null
  let savingHomeBase = $state(false)
  let locatingHomeGps = $state(false)

  onDestroy(() => {
    if (homeLocationTimer) clearTimeout(homeLocationTimer)
  })

  function handleHomeLocationInput(val: string) {
    homeLocationQuery = val
    if (homeLocationTimer) clearTimeout(homeLocationTimer)
    const trimmed = val.trim()
    if (trimmed.length < 2) {
      homeLocationResults = []
      homeLocationDropdownOpen = false
      return
    }
    homeLocationDropdownOpen = true
    homeLocationTimer = setTimeout(async () => {
      homeLocationSearching = true
      try {
        homeLocationResults = await api.searchLocations(trimmed)
      } catch {
        homeLocationResults = []
      } finally {
        homeLocationSearching = false
      }
    }, 240)
  }

  async function saveHomeBaseCoords(params: {
    lat: number
    lng: number
    zipCode?: string | null
    countryCode?: string | null
    homeAddress: string | null
  }) {
    if (!canEdit) return
    savingHomeBase = true
    try {
      const nextZip = params.zipCode?.trim() || null
      const nextCountry = params.countryCode?.trim() || null
      const nextAddress = params.homeAddress?.trim().slice(0, 240) || null
      const res = await api.updateHousehold({
        latitude: params.lat,
        longitude: params.lng,
        homeAddress: nextAddress,
        ...(nextZip ? { zipCode: nextZip } : {}),
        ...(nextCountry ? { countryCode: nextCountry } : {}),
      })
      if (res.household) {
        household = res.household
        if (nextZip) hhZip = nextZip
        if (nextCountry) hhCountry = nextCountry
        // Sync baseline snapshot for zip/country without discarding other unsaved edits
        if (hhServerSnapshotJson) {
          try {
            const parsed = JSON.parse(hhServerSnapshotJson) as HouseholdFormDraft
            hhServerSnapshotJson = JSON.stringify({
              ...parsed,
              ...(nextZip ? { hhZip: nextZip } : {}),
              ...(nextCountry ? { hhCountry: nextCountry } : {}),
            })
          } catch {
            // ignore
          }
        }
      }
      homeLocationQuery = params.homeAddress ?? ''
      homeLocationDropdownOpen = false
      await appState.refreshSession()
      appState.pushToast('Updated kitchen Home Base location', 'success')
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not update Home Base', 'danger')
    } finally {
      savingHomeBase = false
    }
  }

  async function pickHomeLocation(loc: LocationSuggestionDTO) {
    await saveHomeBaseCoords({
      lat: loc.lat,
      lng: loc.lng,
      zipCode: loc.zipCode,
      countryCode: loc.countryCode,
      homeAddress: loc.label,
    })
  }

  function handleUseMyHomeGps() {
    if (!canEdit) return
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      appState.pushToast('Browser geolocation is unavailable', 'warning')
      return
    }
    locatingHomeGps = true
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        locatingHomeGps = false
        await saveHomeBaseCoords({
          lat: Number(pos.coords.latitude.toFixed(6)),
          lng: Number(pos.coords.longitude.toFixed(6)),
          homeAddress: null,
        })
      },
      () => {
        locatingHomeGps = false
        appState.pushToast('Could not read browser location — search an address/postal code or use Drop Home Pin on the map', 'warning')
      },
      { timeout: 8000 },
    )
  }

  const browserTimeZone =
    typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone || null : null

  const COUNTRY_SELECT_OPTIONS: SelectOption[] = [
    { value: '', label: 'Auto / Global' },
    ...COUNTRY_OPTIONS.map((c) => ({ value: c.code, label: c.label })),
  ]

  const timezoneOptions = $derived<SelectOption[]>(
    listTimeZoneOptions([hhTimezone, browserTimeZone]),
  )

  const postalPlaceholder = $derived(
    getCountryOption(hhCountry)?.postalExample ?? '44100 / 78701',
  )

  interface MemoryRow {
    id: string
    category: string
    fact: string
  }
  let aiMemories = $state<MemoryRow[]>([])
  let newMemoryFact = $state('')
  let newMemoryCat = $state<'preference' | 'allergy_note' | 'schedule' | 'equipment' | 'goal_context' | 'favorite_food'>('preference')
  let savingMemory = $state(false)

  async function loadAiMemories() {
    try {
      const res = await fetch('/api/memories')
      if (res.ok) {
        const d = await res.json()
        aiMemories = d.memories ?? []
      }
    } catch {
      // non-fatal
    }
  }

  async function addAiMemory(e: Event) {
    e.preventDefault()
    if (!newMemoryFact.trim()) return
    savingMemory = true
    try {
      const res = await fetch('/api/memories', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ memberId: null, category: newMemoryCat, fact: newMemoryFact.trim() }),
      })
      if (res.ok) {
        newMemoryFact = ''
        await loadAiMemories()
      }
    } finally {
      savingMemory = false
    }
  }

  async function deleteAiMemory(id: string) {
    const res = await fetch(`/api/memories/${encodeURIComponent(id)}`, { method: 'DELETE' })
    if (res.ok) {
      aiMemories = aiMemories.filter((m) => m.id !== id)
    }
  }
  let hhRadius = $state(15)
  let hhPantryEnabled = $state(false)
  let savingPantryToggle = $state(false)
  let hhPantryLocations = $state<PantryLocationConfig[]>(resolveHouseholdPantryLocations())
  let newPantryLocationLabel = $state('')
  let newPantryLocationKind = $state<PantryLocationKind>('fridge')
  let savingPantryLocations = $state(false)
  let hhEquipment = $state<string[]>([])
  let hhDinnerware = $state<DinnerwareProfile[]>([])
  let hhServerSnapshotJson = $state('')
  let hhRestoredFromDraft = $state(false)
  let memberEditRestoredFromDraft = $state(false)
  let memberEditBaselineJson = $state('')

  interface HouseholdFormDraft {
    hhName: string
    hhCountry: string
    hhZip: string
    hhTimezone: string
    hhBudgetDollars: string
    hhEquipment: string[]
    hhDinnerware: DinnerwareProfile[]
  }

  interface StoredHouseholdFormDraft {
    baseSnapshotJson: string
    draft: HouseholdFormDraft
  }

  function syncHouseholdFormFromServer(hh: HouseholdDTO) {
    hhName = hh.name
    hhCountry = hh.countryCode ?? ''
    hhZip = hh.zipCode ?? ''
    hhTimezone =
      hh.timezone ??
      (typeof Intl !== 'undefined'
        ? Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/New_York'
        : 'America/New_York')
    hhBudgetDollars = hh.weeklyGroceryBudgetCents
      ? String(Math.round(hh.weeklyGroceryBudgetCents / 100))
      : ''
    hhRadius = hh.maxTravelMiles ?? 15
    hhPantryEnabled = Boolean(hh.pantryEnabled)
    hhPantryLocations = resolveHouseholdPantryLocations(hh.pantryLocations)
    hhEquipment = [...(hh.kitchenEquipment ?? [])]
    hhDinnerware = [...(hh.dinnerwareProfiles ?? [])]
  }

  function buildHouseholdDraft(): HouseholdFormDraft {
    return {
      hhName,
      hhCountry,
      hhZip,
      hhTimezone,
      hhBudgetDollars: toDraftNumericString(hhBudgetDollars) ?? '',
      hhEquipment: [...hhEquipment],
      hhDinnerware: [...hhDinnerware],
    }
  }

  function serializeMemberDraftForCompare(draft: typeof memberDraft): string {
    const { diabetesOpen: _diabetesOpen, dietaryOpen: _dietaryOpen, ...comparable } = draft
    return JSON.stringify({
      ...comparable,
      customCalories: draft.useCustomOverride ? draft.customCalories : null,
      customProteinG: draft.useCustomOverride ? draft.customProteinG : null,
      customCarbsG: draft.useCustomOverride ? draft.customCarbsG : null,
      customFatG: draft.useCustomOverride ? draft.customFatG : null,
      customFiberG: draft.useCustomOverride ? draft.customFiberG : null,
      diabetes: rehydrateDiabetesDraft(draft.diabetes),
      dietary: normalizeDietaryDraftForCompare(draft.dietary),
    })
  }

  const hhDraftKey = $derived(
    appState.user && household ? `family-household:${appState.user.id}:${household.id}` : null,
  )
  const memberEditDraftKey = $derived(
    appState.user && household ? `family-member-edit:${appState.user.id}:${household.id}` : null,
  )
  const newMemberDraftKey = $derived(
    appState.user && household ? `family-new-member:${appState.user.id}:${household.id}` : null,
  )
  const currentHhDraft = $derived<HouseholdFormDraft>(buildHouseholdDraft())
  const currentHhDraftJson = $derived(JSON.stringify(currentHhDraft))
  const hasUnsavedHouseholdChanges = $derived(
    Boolean(hhDraftKey && hhServerSnapshotJson && currentHhDraftJson !== hhServerSnapshotJson),
  )

  // Add Family Member form (Adult or Child; email optional)
  let newMemberRole = $state<'adult' | 'child'>('adult')
  let newMemberName = $state('')
  let newMemberEmail = $state('')
  let newMemberBirthYear = $state(new Date().getFullYear() - 7)
  let newMemberWeightLbs = $state(52)
  let newMemberHeightIn = $state(48)
  let newMemberActivity = $state<NonNullable<HouseholdMemberDTO['activityLevel']>>('active')
  let newMemberDiabetesOpen = $state(false)
  let newMemberDiabetes = $state<DiabetesProfileDraft>(createDiabetesDraft())
  let newMemberCustomMacros = $state(false)
  let newMemberCustomCalories = $state('2000')
  let newMemberCustomProteinG = $state('140')
  let newMemberCustomCarbsG = $state('180')
  let newMemberCustomFatG = $state('65')
  let newMemberCustomFiberG = $state('30')
  let addingMember = $state(false)

  // Invite Link Generator
  let inviteEmail = $state('')
  let generatingInvite = $state(false)
  let generatedInviteUrl = $state<string | null>(null)

  // Member Biometrics Editor
  let editingMemberId = $state<string | null>(null)
  let memberDraft = $state<{
    displayName: string
    pendingEmail: string
    birthYear: number
    sex: 'male' | 'female' | 'unspecified'
    heightCm: number
    weightKg: number
    activityLevel: NonNullable<HouseholdMemberDTO['activityLevel']>
    goalKind: NonNullable<HouseholdMemberDTO['goalKind']>
    allergiesText: string
    dislikesText: string
    medicalNotesText: string
    dietaryPrefsText: string
    useCustomOverride: boolean
    customCalories: number
    customProteinG: number
    customCarbsG: number
    customFatG: number
    customFiberG: number
    diabetesOpen: boolean
    diabetes: DiabetesProfileDraft
    dietaryOpen: boolean
    dietaryDirty: boolean
    dietary: DietaryInstructionsDraft
  }>({
    displayName: '',
    pendingEmail: '',
    birthYear: 1990,
    sex: 'unspecified',
    heightCm: 175,
    weightKg: 80,
    activityLevel: 'moderate',
    goalKind: 'maintain',
    allergiesText: '',
    dislikesText: '',
    medicalNotesText: '',
    dietaryPrefsText: '',
    useCustomOverride: false,
    customCalories: 2000,
    customProteinG: 140,
    customCarbsG: 200,
    customFatG: 65,
    customFiberG: 30,
    diabetesOpen: false,
    diabetes: createDiabetesDraft(),
    dietaryOpen: false,
    dietaryDirty: false,
    dietary: createDietaryInstructionsDraft(),
  })
  let savingMember = $state(false)
  let regeneratingMemberDietary = $state(false)

  // New Dinnerware Profile form
  let plateName = $state('')
  let plateKind = $state<DinnerwareProfile['kind']>('dinner_plate')
  let plateUnit = $state<'in' | 'cm'>('in')
  let plateDiameter = $state(10.5)
  let plateDepth = $state<string>('')

  const canEdit = $derived(appState.isHouseholdAdmin)
  const memberDietaryRuleCount = $derived(
    memberDraft.dietary.exclusions.length +
      memberDraft.dietary.limits.length +
      memberDraft.dietary.preferences.length,
  )

  function splitCsv(s: string): string[] {
    return s
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean)
  }

  const allergyConditionHints = $derived(
    extractConditionTermsFromAllergies(splitCsv(memberDraft.allergiesText)),
  )

  const previewTargets = $derived.by(() => {
    const ageYears = Math.max(2, new Date().getFullYear() - (memberDraft.birthYear || 1990))
    const editingMember = members.find((m) => m.id === editingMemberId)
    return calculateDailyTargets({
      ageYears,
      sex: memberDraft.sex,
      heightCm: memberDraft.heightCm || 170,
      weightKg: memberDraft.weightKg || 70,
      activityLevel: memberDraft.activityLevel,
      goal: editingMember?.role === 'child' ? 'child_growth' : memberDraft.goalKind,
      isChild: editingMember?.role === 'child',
    })
  })

  const effectiveDraftTargets = $derived.by(() => {
    const editingMember = members.find((m) => m.id === editingMemberId)
    const isKid = editingMember ? isMemberChild(editingMember) : false
    if (!isKid && memberDraft.useCustomOverride) {
      return {
        dailyCalories: Math.max(1200, Math.min(10000, Math.round(Number(memberDraft.customCalories) || previewTargets.dailyCalories))),
        proteinG: Math.max(20, Math.min(600, Math.round(Number(memberDraft.customProteinG) || previewTargets.proteinG))),
        carbsG: Math.max(20, Math.min(1200, Math.round(Number(memberDraft.customCarbsG) || previewTargets.carbsG))),
        fatG: Math.max(20, Math.min(400, Math.round(Number(memberDraft.customFatG) || previewTargets.fatG))),
        fiberG: Math.max(10, Math.min(150, Math.round(Number(memberDraft.customFiberG) || previewTargets.fiberG))),
      }
    }
    return {
      dailyCalories: previewTargets.dailyCalories,
      proteinG: previewTargets.proteinG,
      carbsG: previewTargets.carbsG,
      fatG: previewTargets.fatG,
      fiberG: previewTargets.fiberG,
    }
  })

  function formatMemberDiabetesBadge(member: HouseholdMemberDTO): string {
    const dp = normalizeDiabetesProfile(member.diabetesProfileJson)
    if (dp.diabetesType === 'none') return 'Diabetes Care'
    const shortLabel =
      dp.diabetesType === 'type1'
        ? 'Type 1'
        : dp.diabetesType === 'type2'
          ? 'Type 2'
          : DIABETES_TYPE_LABELS[dp.diabetesType]
    const low = formatGlucoseValue(dp.targetLowMgDl, dp.glucoseUnit)
    const high = formatGlucoseValue(dp.targetHighMgDl, dp.glucoseUnit)
    const parts = [shortLabel, `${low}–${high} ${dp.glucoseUnit}`]
    if (dp.perMealCarbTargetG != null) {
      parts.push(`≤${dp.perMealCarbTargetG}g carbs/meal`)
    }
    return parts.join(' · ')
  }

  let loadedUserId: string | null = null

  async function loadFamily() {
    if (!appState.user) {
      loading = false
      return
    }
    loading = true
    try {
      const res = await api.getHousehold()
      household = res.household
      members = res.members
      if (res.household) {
        syncHouseholdFormFromServer(res.household)

        const serverSnap = JSON.stringify(buildHouseholdDraft())
        hhServerSnapshotJson = serverSnap
        hhRestoredFromDraft = false
        const uid = appState.user?.id
        if (canEdit && uid) {
          const hhKey = `family-household:${uid}:${res.household.id}`
          const savedHh = loadDraft<StoredHouseholdFormDraft>(hhKey, { userId: uid })
          if (savedHh?.data?.draft && savedHh.data.baseSnapshotJson === serverSnap) {
            const d = savedHh.data.draft
            if (typeof d.hhName === 'string') hhName = d.hhName
            if (typeof d.hhCountry === 'string') hhCountry = d.hhCountry
            if (typeof d.hhZip === 'string') hhZip = d.hhZip
            if (typeof d.hhTimezone === 'string') hhTimezone = d.hhTimezone
            const normBudget = toDraftNumericString(d.hhBudgetDollars)
            if (normBudget !== null) hhBudgetDollars = normBudget
            if (Array.isArray(d.hhEquipment)) hhEquipment = d.hhEquipment
            if (Array.isArray(d.hhDinnerware)) hhDinnerware = d.hhDinnerware
            if (JSON.stringify(buildHouseholdDraft()) !== serverSnap) {
              hhRestoredFromDraft = true
            } else {
              clearDraft(hhKey)
            }
          } else if (savedHh) {
            clearDraft(hhKey)
          }

          // Restore in-progress member edit across reloads
          if (!editingMemberId) {
            const editKey = `family-member-edit:${uid}:${res.household.id}`
            const savedEdit = loadDraft<{
              memberId: string
              baseSnapshotJson?: string
              draft: typeof memberDraft
            }>(editKey, {
              userId: uid,
            })
            if (savedEdit?.data?.memberId && savedEdit.data.draft) {
              const target = res.members.find((m) => m.id === savedEdit.data.memberId)
              if (target) {
                const baseline = buildMemberDraftForMember(target)
                const baselineJson = serializeMemberDraftForCompare(baseline)
                if (savedEdit.data.baseSnapshotJson === baselineJson) {
                  const merged: typeof memberDraft = {
                    ...baseline,
                    ...savedEdit.data.draft,
                    diabetes: savedEdit.data.draft.diabetes
                      ? rehydrateDiabetesDraft(savedEdit.data.draft.diabetes)
                      : baseline.diabetes,
                    dietary: savedEdit.data.draft.dietary
                      ? rehydrateDietaryInstructionsDraft(savedEdit.data.draft.dietary)
                      : baseline.dietary,
                  }
                  if (serializeMemberDraftForCompare(merged) !== baselineJson) {
                    editingMemberId = target.id
                    memberDraft = merged
                    memberEditBaselineJson = baselineJson
                    memberEditRestoredFromDraft = true
                  } else {
                    clearDraft(editKey)
                  }
                } else {
                  clearDraft(editKey)
                }
              } else {
                clearDraft(editKey)
              }
            }
          }

          // Restore in-progress Add Family Member form across reloads
          const newKey = `family-new-member:${uid}:${res.household.id}`
          const savedNew = loadDraft<{
            role: 'adult' | 'child'
            name: string
            email: string
            birthYear: number
            weightLbs: number
            heightIn: number
            activity: NonNullable<HouseholdMemberDTO['activityLevel']>
            diabetesOpen: boolean
            diabetes: DiabetesProfileDraft
            customMacros: boolean
            customCalories: string | number | null
            customProteinG: string | number | null
            customCarbsG: string | number | null
            customFatG: string | number | null
            customFiberG: string | number | null
          }>(newKey, { userId: uid })
          if (savedNew?.data && (savedNew.data.name?.trim() || savedNew.data.email?.trim())) {
            const n = savedNew.data
            if (n.role === 'adult' || n.role === 'child') newMemberRole = n.role
            if (typeof n.name === 'string') newMemberName = n.name
            if (typeof n.email === 'string') newMemberEmail = n.email
            if (typeof n.birthYear === 'number') newMemberBirthYear = n.birthYear
            if (typeof n.weightLbs === 'number') newMemberWeightLbs = n.weightLbs
            if (typeof n.heightIn === 'number') newMemberHeightIn = n.heightIn
            if (n.activity) newMemberActivity = n.activity
            if (typeof n.diabetesOpen === 'boolean') newMemberDiabetesOpen = n.diabetesOpen
            if (n.diabetes) newMemberDiabetes = rehydrateDiabetesDraft(n.diabetes)
            if (typeof n.customMacros === 'boolean') newMemberCustomMacros = n.customMacros
            const cCal = toDraftNumericString(n.customCalories)
            if (cCal !== null) newMemberCustomCalories = cCal
            const cPro = toDraftNumericString(n.customProteinG)
            if (cPro !== null) newMemberCustomProteinG = cPro
            const cCarb = toDraftNumericString(n.customCarbsG)
            if (cCarb !== null) newMemberCustomCarbsG = cCarb
            const cFat = toDraftNumericString(n.customFatG)
            if (cFat !== null) newMemberCustomFatG = cFat
            const cFib = toDraftNumericString(n.customFiberG)
            if (cFib !== null) newMemberCustomFiberG = cFib
          }
        }
      }
      void loadAiMemories()
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Failed to load family settings', 'danger')
    } finally {
      loading = false
    }
  }

  $effect(() => {
    const uid = appState.user?.id ?? null
    if (uid && uid !== loadedUserId) {
      loadedUserId = uid
      void loadFamily()
    } else if (!uid) {
      loadedUserId = null
      household = null
      members = []
      editingMemberId = null
      generatedInviteUrl = null
      loading = false
    }
  })

  $effect(() => {
    const key = hhDraftKey
    const uid = appState.user?.id
    if (!key || !hhServerSnapshotJson || !uid || !canEdit) return
    const draft = currentHhDraft
    const json = currentHhDraftJson
    if (json !== hhServerSnapshotJson) {
      saveDraft<StoredHouseholdFormDraft>(
        key,
        { baseSnapshotJson: hhServerSnapshotJson, draft },
        { userId: uid },
      )
    } else {
      clearDraft(key)
      if (hhRestoredFromDraft) hhRestoredFromDraft = false
    }
  })

  $effect(() => {
    const key = memberEditDraftKey
    const uid = appState.user?.id
    if (!key || !editingMemberId || !memberEditBaselineJson || !uid || !canEdit) return
    const currentCompareJson = serializeMemberDraftForCompare(memberDraft)
    if (currentCompareJson !== memberEditBaselineJson) {
      saveDraft(
        key,
        {
          memberId: editingMemberId,
          baseSnapshotJson: memberEditBaselineJson,
          draft: {
            ...JSON.parse(JSON.stringify(memberDraft)),
            diabetes: rehydrateDiabetesDraft(memberDraft.diabetes),
          },
        },
        { userId: uid },
      )
    } else {
      clearDraft(key)
      if (memberEditRestoredFromDraft) memberEditRestoredFromDraft = false
    }
  })

  $effect(() => {
    const key = newMemberDraftKey
    const uid = appState.user?.id
    if (!key || !uid || !canEdit) return
    if (newMemberName.trim() || newMemberEmail.trim()) {
      saveDraft(
        key,
        {
          role: newMemberRole,
          name: newMemberName,
          email: newMemberEmail,
          birthYear: newMemberBirthYear,
          weightLbs: newMemberWeightLbs,
          heightIn: newMemberHeightIn,
          activity: newMemberActivity,
          diabetesOpen: newMemberDiabetesOpen,
          diabetes: rehydrateDiabetesDraft(newMemberDiabetes),
          customMacros: newMemberCustomMacros,
          customCalories: toDraftNumericString(newMemberCustomCalories) ?? '',
          customProteinG: toDraftNumericString(newMemberCustomProteinG) ?? '',
          customCarbsG: toDraftNumericString(newMemberCustomCarbsG) ?? '',
          customFatG: toDraftNumericString(newMemberCustomFatG) ?? '',
          customFiberG: toDraftNumericString(newMemberCustomFiberG) ?? '',
        },
        { userId: uid },
      )
    } else {
      clearDraft(key)
    }
  })

  function cancelEditMember() {
    editingMemberId = null
    memberEditBaselineJson = ''
    memberEditRestoredFromDraft = false
    if (memberEditDraftKey) clearDraft(memberEditDraftKey)
  }

  async function saveHouseholdSettings() {
    if (!canEdit) return
    savingHousehold = true
    try {
      const res = await api.updateHousehold({
        name: hhName.trim() || 'My Family Kitchen',
        countryCode: hhCountry || null,
        zipCode: hhZip.trim() || null,
        timezone: hhTimezone || null,
        weeklyGroceryBudgetCents: hhBudgetDollars ? Math.round(Number(hhBudgetDollars) * 100) : null,
        pantryEnabled: hhPantryEnabled,
        kitchenEquipment: hhEquipment,
        dinnerwareProfiles: hhDinnerware,
      })
      if (res.household) {
        household = res.household
        syncHouseholdFormFromServer(res.household)
      }
      hhServerSnapshotJson = JSON.stringify(buildHouseholdDraft())
      hhRestoredFromDraft = false
      if (hhDraftKey) clearDraft(hhDraftKey)
      await appState.refreshSession()
      appState.pushToast('Saved household, equipment & dinnerware calibration!', 'success')
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not save household', 'danger')
    } finally {
      savingHousehold = false
    }
  }

  function parseOverrideInt(
    raw: string | number | null | undefined,
    min: number,
    max: number,
  ): number | undefined {
    const trimmed = (toDraftNumericString(raw) ?? '').trim()
    if (!trimmed) return undefined
    const n = Math.round(Number(trimmed))
    if (!Number.isFinite(n)) return undefined
    return Math.max(min, Math.min(max, n))
  }

  async function handleAddMember(e: SubmitEvent) {
    e.preventDefault()
    if (!canEdit || !newMemberName.trim()) return
    addingMember = true
    try {
      if (newMemberRole === 'child') {
        const weightKg = Math.round(newMemberWeightLbs * 0.453592 * 10) / 10
        const heightCm = Math.round(newMemberHeightIn * 2.54 * 10) / 10
        await api.addMember({
          displayName: newMemberName.trim(),
          role: 'child',
          isManagedProfile: true,
          birthYear: newMemberBirthYear,
          weightKg,
          heightCm,
          activityLevel: newMemberActivity,
          goalKind: 'child_growth',
          ...(newMemberDiabetes.diabetesType !== 'none'
            ? { diabetesProfileJson: buildDiabetesProfilePayload(newMemberDiabetes) }
            : {}),
        })
        appState.pushToast('Added child profile with growth-positive guardrails!', 'success')
      } else {
        const trimmedEmail = newMemberEmail.trim().toLowerCase()
        const customTargetOverrides = newMemberCustomMacros
          ? {
              dailyCalorieTarget: parseOverrideInt(newMemberCustomCalories, 1200, 10000),
              dailyProteinTargetG: parseOverrideInt(newMemberCustomProteinG, 20, 600),
              dailyCarbsTargetG: parseOverrideInt(newMemberCustomCarbsG, 20, 1200),
              dailyFatTargetG: parseOverrideInt(newMemberCustomFatG, 20, 400),
              dailyFiberTargetG: parseOverrideInt(newMemberCustomFiberG, 10, 150),
            }
          : undefined

        await api.addMember({
          displayName: newMemberName.trim(),
          pendingEmail: trimmedEmail || null,
          role: 'adult',
          isManagedProfile: false,
          goalKind: 'maintain',
          ...(customTargetOverrides ? { customTargetOverrides } : {}),
          ...(newMemberDiabetes.diabetesType !== 'none'
            ? { diabetesProfileJson: buildDiabetesProfilePayload(newMemberDiabetes) }
            : {}),
        })
        appState.pushToast(
          trimmedEmail
            ? 'Added family member — new single-household sign-ins auto-join; users who already have a household (or another pending request) must accept the request in the app.'
            : 'Added adult family profile (no login required).',
          'success',
        )
      }

      newMemberName = ''
      newMemberEmail = ''
      newMemberDiabetes = createDiabetesDraft()
      newMemberDiabetesOpen = false
      newMemberCustomMacros = false
      if (newMemberDraftKey) clearDraft(newMemberDraftKey)
      await loadFamily()
      await appState.refreshSession()
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Failed to add family member', 'danger')
    } finally {
      addingMember = false
    }
  }

  async function handleCreateInvite(e: SubmitEvent) {
    e.preventDefault()
    if (!canEdit) return
    generatingInvite = true
    try {
      const res = await api.createInvite({ email: inviteEmail.trim() || undefined })
      const tok = res.invite?.token ?? res.token
      const rawUrl = res.invite?.url ?? res.url
      generatedInviteUrl =
        rawUrl || (tok && typeof window !== 'undefined' ? `${window.location.origin}/invite/${tok}` : null)
      inviteEmail = ''
      appState.pushToast('Generated expiring household invite link!', 'success')
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Invite creation failed', 'danger')
    } finally {
      generatingInvite = false
    }
  }

  async function copyInvite() {
    if (!generatedInviteUrl) return
    await navigator.clipboard.writeText(generatedInviteUrl)
    appState.pushToast('Copied invite link to clipboard', 'success', 2000)
  }

  function buildMemberDraftForMember(m: HouseholdMemberDTO): typeof memberDraft {
    const kid = isMemberChild(m)
    const birthYear = m.birthYear ?? (kid ? new Date().getFullYear() - 8 : 1990)
    const sex = m.sex ?? 'unspecified'
    const heightCm = m.heightCm ?? 172
    const weightKg = m.weightKg ?? 75
    const activityLevel = m.activityLevel ?? 'moderate'
    const goalKind = kid ? 'child_growth' : (m.goalKind ?? 'maintain')

    const ageYears = Math.max(2, new Date().getFullYear() - birthYear)
    const formula = calculateDailyTargets({
      ageYears,
      sex,
      heightCm,
      weightKg,
      activityLevel,
      goal: goalKind,
      isChild: kid,
    })

    const savedCal = m.dailyCalorieTarget ?? formula.dailyCalories
    const savedPro = m.dailyProteinTargetG ?? formula.proteinG
    const savedCarb = m.dailyCarbsTargetG ?? formula.carbsG
    const savedFat = m.dailyFatTargetG ?? formula.fatG
    const savedFib = m.dailyFiberTargetG ?? formula.fiberG

    const diverges =
      !kid &&
      ((m.dailyCalorieTarget != null && Math.abs(savedCal - formula.dailyCalories) > 25) ||
        (m.dailyProteinTargetG != null && Math.abs(savedPro - formula.proteinG) > 8) ||
        (m.dailyCarbsTargetG != null && Math.abs(savedCarb - formula.carbsG) > 10) ||
        (m.dailyFatTargetG != null && Math.abs(savedFat - formula.fatG) > 6) ||
        (m.dailyFiberTargetG != null && Math.abs(savedFib - formula.fiberG) > 4))

    return {
      displayName: m.displayName,
      pendingEmail: m.pendingEmail ?? '',
      birthYear,
      sex,
      heightCm,
      weightKg,
      activityLevel,
      goalKind,
      allergiesText: (m.allergies ?? []).join(', '),
      dislikesText: (m.dislikes ?? []).join(', '),
      medicalNotesText: (m.medicalNotes ?? []).join(', '),
      dietaryPrefsText: (m.dietaryPreferences ?? []).join(', '),
      useCustomOverride: diverges,
      customCalories: savedCal,
      customProteinG: savedPro,
      customCarbsG: savedCarb,
      customFatG: savedFat,
      customFiberG: savedFib,
      diabetesOpen: hasDiabetesManagement(m),
      diabetes: createDiabetesDraft(m.diabetesProfileJson),
      dietaryOpen: false,
      dietaryDirty: false,
      dietary: createDietaryInstructionsDraft(resolveEffectiveDietaryInstructions(m)),
    }
  }

  function startEditMember(m: HouseholdMemberDTO) {
    const initial = buildMemberDraftForMember(m)
    editingMemberId = m.id
    memberEditRestoredFromDraft = false
    memberDraft = initial
    memberEditBaselineJson = serializeMemberDraftForCompare(initial)
  }

  async function regenerateMemberDietary(id: string) {
    if (!canEdit || regeneratingMemberDietary) return
    regeneratingMemberDietary = true
    try {
      const res = await api.updateMember(id, {
        regenerateDietaryInstructions: true,
      })
      if (res.member) {
        const nextDietary = createDietaryInstructionsDraft(
          resolveEffectiveDietaryInstructions(res.member),
        )
        memberDraft.dietary = nextDietary
        memberDraft.dietaryDirty = false
        if (editingMemberId === id && memberEditBaselineJson) {
          try {
            const parsed = JSON.parse(memberEditBaselineJson) as typeof memberDraft
            memberEditBaselineJson = serializeMemberDraftForCompare({
              ...parsed,
              dietary: nextDietary,
              dietaryDirty: false,
            })
          } catch {
            // ignore
          }
        }
        members = members.map((m) => (m.id === id ? res.member : m))
      }
      await appState.refreshSession()
      appState.pushToast('Regenerated AI-safe dietary instructions from profile', 'success')
    } catch (err) {
      appState.pushToast(
        err instanceof Error ? err.message : 'Failed to regenerate dietary instructions',
        'danger',
      )
    } finally {
      regeneratingMemberDietary = false
    }
  }

  function toggleMemberCustomOverride(enabled: boolean) {
    memberDraft.useCustomOverride = enabled
    if (enabled) {
      memberDraft.customCalories = previewTargets.dailyCalories
      memberDraft.customProteinG = previewTargets.proteinG
      memberDraft.customCarbsG = previewTargets.carbsG
      memberDraft.customFatG = previewTargets.fatG
      memberDraft.customFiberG = previewTargets.fiberG
    }
  }

  function resetMemberToFormula() {
    memberDraft.useCustomOverride = false
    memberDraft.customCalories = previewTargets.dailyCalories
    memberDraft.customProteinG = previewTargets.proteinG
    memberDraft.customCarbsG = previewTargets.carbsG
    memberDraft.customFatG = previewTargets.fatG
    memberDraft.customFiberG = previewTargets.fiberG
  }

  async function saveMemberEdit(id: string) {
    if (!canEdit) return
    const targetMember = members.find((m) => m.id === id)
    const kid = targetMember ? isMemberChild(targetMember) : false
    savingMember = true
    try {
      const targetPatch =
        !kid && memberDraft.useCustomOverride
          ? {
              recalculateTargets: false,
              customTargetOverrides: {
                dailyCalorieTarget: effectiveDraftTargets.dailyCalories,
                dailyProteinTargetG: effectiveDraftTargets.proteinG,
                dailyCarbsTargetG: effectiveDraftTargets.carbsG,
                dailyFatTargetG: effectiveDraftTargets.fatG,
                dailyFiberTargetG: effectiveDraftTargets.fiberG,
              },
            }
          : {
              recalculateTargets: true,
              customTargetOverrides: null,
            }

      await api.updateMember(id, {
        displayName: memberDraft.displayName.trim(),
        ...(!kid && !targetMember?.userId
          ? { pendingEmail: memberDraft.pendingEmail.trim().toLowerCase() || null }
          : {}),
        birthYear: memberDraft.birthYear,
        sex: memberDraft.sex,
        heightCm: memberDraft.heightCm,
        weightKg: memberDraft.weightKg,
        activityLevel: memberDraft.activityLevel,
        goalKind: kid ? 'child_growth' : memberDraft.goalKind,
        ...targetPatch,
        allergies: splitCsv(memberDraft.allergiesText),
        dislikes: splitCsv(memberDraft.dislikesText),
        medicalNotes: splitCsv(memberDraft.medicalNotesText),
        dietaryPreferences: splitCsv(memberDraft.dietaryPrefsText),
        diabetesProfileJson: buildDiabetesProfilePayload(memberDraft.diabetes),
        ...(memberDraft.dietaryDirty
          ? { dietaryInstructionsJson: buildDietaryInstructionsPayload(memberDraft.dietary) }
          : {}),
      })
      editingMemberId = null
      memberEditBaselineJson = ''
      memberEditRestoredFromDraft = false
      if (memberEditDraftKey) clearDraft(memberEditDraftKey)
      if (appState.user?.id) clearDraft(`profile:${appState.user.id}:${id}`)
      appState.pushToast('Updated family profile, targets & diabetes settings', 'success')
      await loadFamily()
      await appState.refreshSession()
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Update failed', 'danger')
    } finally {
      savingMember = false
    }
  }

  async function removeMember(m: HouseholdMemberDTO) {
    if (!canEdit) return
    try {
      await api.deleteMember(m.id)
      if (editingMemberId === m.id) cancelEditMember()
      members = members.filter((x) => x.id !== m.id)
      await appState.refreshSession()
      appState.pushToast(`Removed ${m.displayName}`, 'info')
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Delete failed', 'danger')
    }
  }

  async function togglePantryEnabled(enabled: boolean) {
    if (!canEdit || savingPantryToggle) return
    const prev = hhPantryEnabled
    hhPantryEnabled = enabled
    savingPantryToggle = true
    try {
      await api.updateHousehold({ pantryEnabled: enabled })
      await appState.refreshSession()
      appState.pushToast(
        enabled
          ? 'Digital Pantry enabled — now available in your Kitchen navigation.'
          : 'Digital Pantry disabled — hidden from Kitchen navigation (saved items are kept).',
        'success',
      )
    } catch (err) {
      hhPantryEnabled = prev
      appState.pushToast(err instanceof Error ? err.message : 'Could not update Digital Pantry setting', 'danger')
    } finally {
      savingPantryToggle = false
    }
  }

  async function savePantryLocations(next: PantryLocationConfig[], successMessage: string) {
    if (!canEdit || savingPantryLocations) return
    const prev = hhPantryLocations
    hhPantryLocations = next
    savingPantryLocations = true
    try {
      await api.updateHousehold({ pantryLocations: next })
      await appState.refreshSession()
      appState.pushToast(successMessage, 'success')
    } catch (err) {
      hhPantryLocations = prev
      appState.pushToast(
        err instanceof Error ? err.message : 'Could not update pantry storage locations',
        'danger',
      )
    } finally {
      savingPantryLocations = false
    }
  }

  async function addPantryLocation(e: Event) {
    e.preventDefault()
    const label = newPantryLocationLabel.trim()
    if (!label || !canEdit || savingPantryLocations) return
    if (hhPantryLocations.length >= 20) {
      appState.pushToast('Maximum of 20 storage locations per kitchen', 'warning')
      return
    }
    const id = slugifyPantryLocationId(
      label,
      hhPantryLocations.map((l) => l.id),
    )
    const next: PantryLocationConfig[] = [
      ...hhPantryLocations,
      { id, label, kind: newPantryLocationKind },
    ]
    newPantryLocationLabel = ''
    await savePantryLocations(next, `Added "${label}" storage location`)
  }

  async function removePantryLocation(id: string) {
    if (!canEdit || savingPantryLocations || hhPantryLocations.length <= 1) return
    const target = hhPantryLocations.find((l) => l.id === id)
    const next = hhPantryLocations.filter((l) => l.id !== id)
    await savePantryLocations(next, `Removed "${target?.label ?? id}" storage location`)
  }

  function pantryLocationKindLabel(kind?: PantryLocationKind): string {
    return PANTRY_LOCATION_KIND_OPTIONS.find((o) => o.value === kind)?.label ?? 'Other'
  }

  function setEquipment(id: string, enabled: boolean) {
    if (!canEdit) return
    if (enabled) {
      if (!hhEquipment.includes(id)) hhEquipment = [...hhEquipment, id]
    } else {
      hhEquipment = hhEquipment.filter((e) => e !== id)
    }
  }

  function addDinnerwareProfile(e: SubmitEvent) {
    e.preventDefault()
    if (!canEdit || !plateName.trim() || plateDiameter <= 0) return
    const diameterCm = plateUnit === 'in' ? inchesToCm(plateDiameter) : Math.round(plateDiameter * 10) / 10
    const parsedDepth = Number(plateDepth)
    const depthCm =
      plateDepth !== '' && plateDepth !== null && Number.isFinite(parsedDepth) && parsedDepth > 0
        ? plateUnit === 'in'
          ? inchesToCm(parsedDepth)
          : parsedDepth
        : undefined
    hhDinnerware = [
      ...hhDinnerware,
      {
        id: `plate-${Date.now()}`,
        name: plateName.trim(),
        kind: plateKind,
        diameterCm,
        depthCm,
      },
    ]
    plateName = ''
    plateDepth = ''
    void saveHouseholdSettings()
  }

  function removeDinnerware(id: string) {
    if (!canEdit) return
    hhDinnerware = hhDinnerware.filter((p) => p.id !== id)
    void saveHouseholdSettings()
  }
</script>

<div class="space-y-5">
  <!-- Household Settings -->
  <Card
    title="Household Profile & Budget"
    subtitle="Shared across all linked family accounts, meal plans, and local store hauls."
  >
    {#snippet actions()}
      <div class="flex items-center gap-2">
        {#if hasUnsavedHouseholdChanges}
          <Badge tone="warning">{hhRestoredFromDraft ? 'Restored draft' : 'Unsaved changes'}</Badge>
        {/if}
        <Button
          size="sm"
          variant="primary"
          disabled={savingHousehold || loading || !canEdit}
          onclick={saveHouseholdSettings}
        >
          {#if savingHousehold}<Loader2 class="h-3.5 w-3.5 animate-spin" />{:else}<Save class="h-3.5 w-3.5" />{/if}
          Save Household
        </Button>
      </div>
    {/snippet}

    <div class="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs items-end">
      <label class="sm:col-span-2 flex flex-col gap-1">
        <span class="text-muted flex items-center gap-1"><Home class="h-3.5 w-3.5" /> Household Name</span>
        <input
          type="text"
          bind:value={hhName}
          disabled={!canEdit}
          placeholder="The Reck Family Kitchen"
          class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg disabled:opacity-60"
        />
      </label>
      <label class="flex flex-col gap-1">
        <span class="text-muted">Postal / ZIP Code</span>
        <input
          type="text"
          bind:value={hhZip}
          disabled={!canEdit}
          placeholder={postalPlaceholder}
          class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg disabled:opacity-60"
        />
      </label>
      <label class="flex flex-col gap-1">
        <span class="text-muted">Weekly Grocery Budget (USD)</span>
        <input
          type="number"
          bind:value={hhBudgetDollars}
          disabled={!canEdit}
          placeholder="220"
          class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg disabled:opacity-60"
        />
      </label>
      <div class="sm:col-span-2 flex flex-col gap-1">
        <span class="text-muted block">Country / Region (for postal codes &amp; local stores)</span>
        <Select
          ariaLabel="Household country or region"
          items={COUNTRY_SELECT_OPTIONS}
          value={hhCountry}
          disabled={!canEdit}
          onchange={(v) => (hhCountry = v)}
        />
      </div>
      <div class="sm:col-span-2 flex flex-col gap-1">
        <span class="text-muted block">Household Timezone (dates &amp; streaks)</span>
        <Select
          ariaLabel="Household IANA timezone"
          items={timezoneOptions}
          value={hhTimezone}
          disabled={!canEdit}
          onchange={(v) => {
            hhTimezone = v
            if (!hhCountry) {
              const inferred = inferCountryFromTimeZone(v)
              if (inferred) hhCountry = inferred
            }
          }}
        />
      </div>

      <!-- Kitchen Home Base Location (Shared across all accounts in this kitchen) -->
      <div class="sm:col-span-4 border-t border-border pt-3 space-y-1.5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="text-muted flex items-center gap-1 font-medium">
            <MapPin class="h-3.5 w-3.5 text-primary" /> Kitchen Home Base (Shared Pin for Local Stores)
          </span>
          {#if household?.homeAddress}
            <span class="text-[11px] text-muted">
              {household.homeAddress}
              · <a href="/stores" class="text-primary hover:underline">Fine-tune on Map →</a>
            </span>
          {:else if typeof household?.latitude === 'number' && typeof household?.longitude === 'number'}
            <span class="text-[11px] text-muted tabular-nums">
              Pinned at {household.latitude.toFixed(5)}, {household.longitude.toFixed(5)}
              · <a href="/stores" class="text-primary hover:underline">Fine-tune on Map →</a>
            </span>
          {:else}
            <span class="text-[11px] text-warning">No home pin set yet</span>
          {/if}
        </div>
        <div class="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
          <div class="relative flex-1 min-w-0">
            <div class="relative flex items-center">
              <MapPin class="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-primary" />
              <input
                type="text"
                value={homeLocationQuery}
                disabled={!canEdit || savingHomeBase}
                oninput={(e) => handleHomeLocationInput((e.currentTarget as HTMLInputElement).value)}
                onfocus={() => {
                  if (homeLocationResults.length > 0) homeLocationDropdownOpen = true
                }}
                placeholder="Search home address, city, or postal code to move the kitchen Home Pin..."
                aria-label="Kitchen Home Base search"
                class="h-9 w-full rounded-lg border border-input bg-surface-raised pl-8 pr-8 text-fg disabled:opacity-60 focus:border-primary focus:outline-none"
              />
              {#if homeLocationSearching || savingHomeBase}
                <Loader2 class="absolute right-2.5 h-3.5 w-3.5 animate-spin text-muted" />
              {:else if homeLocationQuery}
                <button
                  type="button"
                  onclick={() => {
                    homeLocationQuery = ''
                    homeLocationResults = []
                    homeLocationDropdownOpen = false
                  }}
                  class="absolute right-2 text-muted hover:text-fg cursor-pointer"
                  aria-label="Clear Home Base search"
                >
                  <X class="h-3.5 w-3.5" />
                </button>
              {/if}
            </div>
          </div>

          <Button
            type="button"
            size="sm"
            variant="secondary"
            class="h-9 shrink-0"
            disabled={!canEdit || locatingHomeGps || savingHomeBase}
            onclick={handleUseMyHomeGps}
          >
            {#if locatingHomeGps}<Loader2 class="h-3.5 w-3.5 animate-spin" />{:else}<Navigation class="h-3.5 w-3.5 text-primary" />{/if}
            Use My GPS
          </Button>
        </div>

        {#if homeLocationDropdownOpen && homeLocationResults.length > 0}
          <div class="mt-1.5 max-h-60 overflow-y-auto rounded-xl border border-border bg-surface shadow-lg divide-y divide-border">
            {#each homeLocationResults as loc (`${loc.lat},${loc.lng},${loc.label}`)}
              <button
                type="button"
                onclick={() => pickHomeLocation(loc)}
                class="flex w-full items-center gap-2 px-3 py-2 text-left text-xs hover:bg-hover cursor-pointer"
              >
                <MapPin class="h-3.5 w-3.5 text-primary shrink-0" />
                <span class="min-w-0 flex-1 truncate font-medium text-fg">{loc.label}</span>
                {#if loc.zipCode}
                  <Badge tone="neutral">{loc.zipCode}</Badge>
                {/if}
              </button>
            {/each}
          </div>
        {/if}
      </div>
    </div>
  </Card>

  <!-- Family Onboarding Row: Add Family Member + Copyable Invite Link -->
  <div class="grid grid-cols-1 lg:grid-cols-3 gap-4 items-start">
    <!-- Add Family Member (Adult or Child; email optional) -->
    <Card
      class="lg:col-span-2"
      title="Add Family Member"
      subtitle="Add an adult or child profile for meal planning and tracking. Email is optional — only needed if they’ll sign in."
    >
      <form onsubmit={handleAddMember} class="space-y-3 text-xs">
        <div class="inline-flex rounded-lg border border-border bg-surface-raised p-0.5" role="group" aria-label="Member type">
          <button
            type="button"
            disabled={!canEdit}
            aria-pressed={newMemberRole === 'adult'}
            onclick={() => (newMemberRole = 'adult')}
            class={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-semibold transition cursor-pointer disabled:opacity-60 ${
              newMemberRole === 'adult'
                ? 'bg-primary text-primary-fg shadow-2xs'
                : 'text-muted hover:text-fg'
            }`}
          >
            <UserPlus class="h-3.5 w-3.5" /> Adult
          </button>
          <button
            type="button"
            disabled={!canEdit}
            aria-pressed={newMemberRole === 'child'}
            onclick={() => (newMemberRole = 'child')}
            class={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-semibold transition cursor-pointer disabled:opacity-60 ${
              newMemberRole === 'child'
                ? 'bg-success text-white shadow-2xs'
                : 'text-muted hover:text-fg'
            }`}
          >
            <Sprout class="h-3.5 w-3.5" /> Child
          </button>
        </div>

        {#if newMemberRole === 'adult'}
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5 items-end">
            <label class="flex flex-col gap-1">
              <span class="text-muted">Display Name</span>
              <input
                required
                type="text"
                bind:value={newMemberName}
                disabled={!canEdit}
                placeholder="e.g. Mom, Bill, Sarah"
                class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg disabled:opacity-60"
              />
            </label>
            <label class="flex flex-col gap-1">
              <span class="text-muted">Email (optional — only if they’ll sign in)</span>
              <input
                type="email"
                bind:value={newMemberEmail}
                disabled={!canEdit}
                placeholder="Leave blank for profile-only"
                class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg disabled:opacity-60"
              />
            </label>
          </div>

          <!-- Collapsible Custom Daily Macro Overrides (Adult) -->
          <div class="rounded-lg border border-border bg-surface-raised/60 p-2.5 space-y-2">
            <Switch
              checked={newMemberCustomMacros}
              disabled={!canEdit}
              label="Custom Daily Macro Overrides"
              onchange={(checked) => (newMemberCustomMacros = checked)}
            />
            {#if newMemberCustomMacros}
              <div class="grid grid-cols-2 sm:grid-cols-5 gap-2 pt-1.5 border-t border-border items-end">
                <label class="flex flex-col gap-1">
                  <span class="text-[10px] text-muted">Calories</span>
                  <input type="number" min="1200" max="10000" bind:value={newMemberCustomCalories} disabled={!canEdit} class="h-8 w-full rounded border border-input bg-surface px-2 text-fg tabular-nums" />
                </label>
                <label class="flex flex-col gap-1">
                  <span class="text-[10px] text-muted">Protein (g)</span>
                  <input type="number" min="20" max="600" bind:value={newMemberCustomProteinG} disabled={!canEdit} class="h-8 w-full rounded border border-input bg-surface px-2 text-fg tabular-nums" />
                </label>
                <label class="flex flex-col gap-1">
                  <span class="text-[10px] text-muted">Carbs (g)</span>
                  <input type="number" min="20" max="1200" bind:value={newMemberCustomCarbsG} disabled={!canEdit} class="h-8 w-full rounded border border-input bg-surface px-2 text-fg tabular-nums" />
                </label>
                <label class="flex flex-col gap-1">
                  <span class="text-[10px] text-muted">Fat (g)</span>
                  <input type="number" min="20" max="400" bind:value={newMemberCustomFatG} disabled={!canEdit} class="h-8 w-full rounded border border-input bg-surface px-2 text-fg tabular-nums" />
                </label>
                <label class="flex flex-col gap-1">
                  <span class="text-[10px] text-muted">Fiber (g)</span>
                  <input type="number" min="10" max="150" bind:value={newMemberCustomFiberG} disabled={!canEdit} class="h-8 w-full rounded border border-input bg-surface px-2 text-fg tabular-nums" />
                </label>
              </div>
            {/if}
          </div>
        {:else}
          <div class="grid grid-cols-1 sm:grid-cols-4 gap-2.5 items-end">
            <label class="sm:col-span-1 flex flex-col gap-1">
              <span class="text-muted">Child’s Name</span>
              <input
                required
                type="text"
                bind:value={newMemberName}
                disabled={!canEdit}
                placeholder="e.g. Leo"
                class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg disabled:opacity-60"
              />
            </label>
            <label class="flex flex-col gap-1 min-w-0">
              <span class="text-muted">Birth Year</span>
              <input
                type="number"
                bind:value={newMemberBirthYear}
                disabled={!canEdit}
                class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2 text-fg disabled:opacity-60"
              />
            </label>
            <label class="flex flex-col gap-1 min-w-0">
              <span class="text-muted">Weight (lbs)</span>
              <input
                type="number"
                bind:value={newMemberWeightLbs}
                disabled={!canEdit}
                class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2 text-fg disabled:opacity-60"
              />
            </label>
            <label class="flex flex-col gap-1 min-w-0">
              <span class="text-muted">Height (in)</span>
              <input
                type="number"
                bind:value={newMemberHeightIn}
                disabled={!canEdit}
                class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2 text-fg disabled:opacity-60"
              />
            </label>
          </div>
          <p class="text-[11px] text-muted">
            Uses pediatric growth-positive baselines — no login required, and calorie-deficit goals stay disabled.
          </p>
        {/if}

        <!-- Collapsible Diabetes & Blood Sugar Profile -->
        <div class="rounded-lg border border-border bg-surface-raised/60 overflow-hidden">
          <button
            type="button"
            onclick={() => (newMemberDiabetesOpen = !newMemberDiabetesOpen)}
            class="flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left font-semibold text-fg hover:bg-hover cursor-pointer"
          >
            <span class="flex items-center gap-1.5">
              <Droplets class="h-3.5 w-3.5 text-primary" />
              Diabetes &amp; Blood Sugar Profile
              {#if newMemberDiabetes.diabetesType !== 'none'}
                <Badge tone="primary">{DIABETES_TYPE_LABELS[newMemberDiabetes.diabetesType]}</Badge>
              {/if}
            </span>
            {#if newMemberDiabetesOpen}
              <ChevronDown class="h-3.5 w-3.5 text-muted" />
            {:else}
              <ChevronRight class="h-3.5 w-3.5 text-muted" />
            {/if}
          </button>
          {#if newMemberDiabetesOpen}
            <div class="border-t border-border p-2.5">
              <DiabetesProfileEditor bind:draft={newMemberDiabetes} disabled={!canEdit} compact={true} />
            </div>
          {/if}
        </div>

        <Button
          type="submit"
          size="sm"
          variant={newMemberRole === 'child' ? 'secondary' : 'primary'}
          class="w-full sm:w-auto"
          disabled={addingMember || !canEdit}
        >
          {#if newMemberRole === 'child'}
            <Sprout class="h-3.5 w-3.5 text-success" /> Add Child Profile
          {:else}
            <UserPlus class="h-3.5 w-3.5" /> Add Adult Profile
          {/if}
        </Button>
      </form>
    </Card>

    <!-- Copyable Invite Link Generator -->
    <Card
      title="Copyable Invite Link"
      subtitle="Generate a signed expiring URL to text or email to any adult who will sign in."
    >
      <form onsubmit={handleCreateInvite} class="space-y-2.5 text-xs">
        <label class="flex flex-col gap-1">
          <span class="text-muted">Target Email (optional)</span>
          <input
            type="email"
            bind:value={inviteEmail}
            disabled={!canEdit}
            placeholder="Optional target email..."
            class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg disabled:opacity-60"
          />
        </label>
        <Button type="submit" size="sm" variant="secondary" class="w-full" disabled={generatingInvite || !canEdit}>
          <Link2 class="h-3.5 w-3.5 text-primary" /> Generate Invite Link
        </Button>
      </form>

      {#if generatedInviteUrl}
        <div class="mt-3 flex min-w-0 items-center gap-1.5 rounded-lg border border-primary/30 bg-sidebar-accent/50 p-2 text-[11px]">
          <span class="min-w-0 flex-1 truncate font-mono text-sidebar-accent-fg">{generatedInviteUrl}</span>
          <Button type="button" size="sm" variant="primary" onclick={copyInvite} class="shrink-0">
            <Copy class="h-3 w-3" /> Copy
          </Button>
        </div>
      {/if}
    </Card>
  </div>

  <!-- Family Members & Biometrics Editor -->
  <Card
    title="Family Members, Targets & Clinical Preferences ({members.length})"
    subtitle="Edit biometrics, allergies, dislikes, and medical notes — targets calculate via @meal-plan/domain."
  >
    <div class="space-y-3">
      {#each members as member (member.id)}
        {@const kid = isMemberChild(member)}
        {@const diabetesActive = hasDiabetesManagement(member)}
        <div class="rounded-xl border border-border bg-surface-raised p-4 space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-2.5 min-w-0">
              <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-sidebar-accent text-sidebar-accent-fg font-bold text-sm">
                {member.displayName.slice(0, 1).toUpperCase()}
              </div>
              <div class="min-w-0">
                <div class="flex flex-wrap items-center gap-1.5">
                  <h4 class="text-sm font-bold text-fg">{member.displayName}</h4>
                  <Badge tone={kid ? 'success' : 'primary'} class="capitalize">
                    {kid ? 'Child · Growth Mode' : member.role}
                  </Badge>
                  {#if diabetesActive}
                    <Badge tone="warning">
                      <Droplets class="h-3 w-3" /> {formatMemberDiabetesBadge(member)}
                    </Badge>
                  {/if}
                  {#if member.pendingEmail && !member.userId}
                    <Badge tone="warning">Pending Link: {member.pendingEmail}</Badge>
                  {:else if !member.userId && !kid}
                    <Badge tone="neutral">Profile Only · No Login</Badge>
                  {/if}
                </div>
                <p class="text-xs text-muted tabular-nums">
                  {#if !kid}
                    {member.dailyCalorieTarget ?? 2000} kcal ·
                  {/if}
                  {member.dailyProteinTargetG ?? 120}g P · {member.dailyCarbsTargetG ?? 180}g C ·
                  {member.dailyFatTargetG ?? 60}g F · {member.dailyFiberTargetG ?? 28}g Fib
                </p>
              </div>
            </div>

            <div class="flex flex-wrap items-center gap-1.5">
              {#if diabetesActive}
                <a
                  href="/glucose"
                  class="inline-flex h-8 items-center gap-1 rounded-lg border border-primary/30 bg-sidebar-accent/50 px-2.5 text-xs font-semibold text-sidebar-accent-fg hover:brightness-95 transition"
                >
                  <Activity class="h-3.5 w-3.5 text-primary" /> Glucose Log
                </a>
              {/if}
              {#if canEdit}
                <Button
                  size="sm"
                  variant="secondary"
                  onclick={() => (editingMemberId === member.id ? cancelEditMember() : startEditMember(member))}
                >
                  <UserPlus class="h-3.5 w-3.5" /> {editingMemberId === member.id ? 'Close' : 'Edit Profile'}
                </Button>
              {/if}
              {#if canEdit && member.role !== 'owner'}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  aria-label={`Remove ${member.displayName}`}
                  onclick={() => removeMember(member)}
                >
                  <Trash2 class="h-3.5 w-3.5 text-danger" />
                </Button>
              {/if}
            </div>
          </div>

          {#if member.allergies.length > 0 || member.dislikes.length > 0 || member.medicalNotes.length > 0}
            <div class="flex flex-wrap gap-1.5 text-[11px]">
              {#each member.allergies as a}<Badge tone="danger">Allergy: {a}</Badge>{/each}
              {#each member.dislikes as d}<Badge tone="warning">Dislike: {d}</Badge>{/each}
              {#each member.medicalNotes as n}<Badge tone="primary">Note: {n}</Badge>{/each}
            </div>
          {/if}

          {#if editingMemberId === member.id && canEdit}
            <div class="border-t border-border pt-3 space-y-3 text-xs">
              <div class="grid grid-cols-1 sm:grid-cols-6 gap-2.5 items-end">
                <label class="sm:col-span-2 flex flex-col gap-1">
                  <span class="text-muted">Display Name</span>
                  <input
                    type="text"
                    bind:value={memberDraft.displayName}
                    class="h-9 w-full rounded-lg border border-input bg-surface px-2.5 text-fg"
                  />
                </label>
                <label class="flex flex-col gap-1">
                  <span class="text-muted">Birth Year</span>
                  <input
                    type="number"
                    bind:value={memberDraft.birthYear}
                    class="h-9 w-full rounded-lg border border-input bg-surface px-2.5 text-fg"
                  />
                </label>
                <div class="flex flex-col gap-1">
                  <span class="text-muted block">Sex</span>
                  <Select
                    ariaLabel="Sex"
                    items={SEX_OPTIONS}
                    value={memberDraft.sex}
                    onchange={(v) => (memberDraft.sex = v as typeof memberDraft.sex)}
                  />
                </div>
                <label class="flex flex-col gap-1">
                  <span class="text-muted">Height (cm)</span>
                  <input
                    type="number"
                    bind:value={memberDraft.heightCm}
                    class="h-9 w-full rounded-lg border border-input bg-surface px-2.5 text-fg"
                  />
                </label>
                <label class="flex flex-col gap-1">
                  <span class="text-muted">Weight (kg)</span>
                  <input
                    type="number"
                    step="any"
                    bind:value={memberDraft.weightKg}
                    class="h-9 w-full rounded-lg border border-input bg-surface px-2.5 text-fg"
                  />
                </label>
                {#if !kid && !member.userId}
                  <label class="sm:col-span-6 flex flex-col gap-1">
                    <span class="text-muted">Pending Link Email (optional — leave blank if this person won’t sign in)</span>
                    <input
                      type="email"
                      bind:value={memberDraft.pendingEmail}
                      placeholder="Leave blank for profile-only"
                      class="h-9 w-full rounded-lg border border-input bg-surface px-2.5 text-fg"
                    />
                  </label>
                {/if}
                <div class="sm:col-span-3 flex flex-col gap-1">
                  <span class="text-muted block">Activity Level</span>
                  <Select
                    ariaLabel="Activity level"
                    items={ACTIVITY_OPTIONS}
                    value={memberDraft.activityLevel}
                    onchange={(v) => (memberDraft.activityLevel = v as typeof memberDraft.activityLevel)}
                  />
                </div>
                <div class="sm:col-span-3 flex flex-col gap-1">
                  <span class="text-muted block">Goal</span>
                  {#if kid}
                    <div class="flex h-9 items-center rounded-lg border border-success/35 bg-success/10 px-2.5 font-semibold text-success">
                      Pediatric Growth-Positive (Locked Safe)
                    </div>
                  {:else}
                    <Select
                      ariaLabel="Goal"
                      items={GOAL_OPTIONS}
                      value={memberDraft.goalKind}
                      onchange={(v) => (memberDraft.goalKind = v as typeof memberDraft.goalKind)}
                    />
                  {/if}
                </div>
                <label class="sm:col-span-3 flex flex-col gap-1">
                  <span class="text-muted">Allergies (comma-separated)</span>
                  <input
                    type="text"
                    bind:value={memberDraft.allergiesText}
                    placeholder="peanuts, shellfish"
                    class="h-9 w-full rounded-lg border border-input bg-surface px-2.5 text-fg"
                  />
                </label>
                <label class="sm:col-span-3 flex flex-col gap-1">
                  <span class="text-muted">Dislikes (comma-separated)</span>
                  <input
                    type="text"
                    bind:value={memberDraft.dislikesText}
                    placeholder="olives, mushrooms"
                    class="h-9 w-full rounded-lg border border-input bg-surface px-2.5 text-fg"
                  />
                </label>
                {#if allergyConditionHints.length > 0}
                  <p
                    role="note"
                    class="sm:col-span-6 flex items-start gap-1.5 rounded-lg border border-warning/35 bg-warning/10 px-2.5 py-1.5 text-[11px] leading-snug text-warning"
                  >
                    <AlertTriangle class="h-3.5 w-3.5 shrink-0 mt-0.5" />
                    <span>
                      Tip: {allergyConditionHints.join(', ')}
                      {allergyConditionHints.length === 1
                        ? ' looks like a medical condition'
                        : ' look like medical conditions'} — consider putting conditions in
                      <strong class="font-semibold">Medical / Clinical Notes</strong> instead. We&apos;ll still
                      translate {allergyConditionHints.length === 1 ? 'it' : 'them'} into safe dietary restrictions if you save here.
                    </span>
                  </p>
                {/if}
                <label class="sm:col-span-3 flex flex-col gap-1">
                  <span class="text-muted">Medical / Clinical Notes</span>
                  <input
                    type="text"
                    bind:value={memberDraft.medicalNotesText}
                    placeholder="low sodium, high fiber, pre-diabetic"
                    class="h-9 w-full rounded-lg border border-input bg-surface px-2.5 text-fg"
                  />
                </label>
                <label class="sm:col-span-3 flex flex-col gap-1">
                  <span class="text-muted">Dietary Preferences</span>
                  <input
                    type="text"
                    bind:value={memberDraft.dietaryPrefsText}
                    placeholder="high protein, minimal seed oils"
                    class="h-9 w-full rounded-lg border border-input bg-surface px-2.5 text-fg"
                  />
                </label>
              </div>

              <!-- Collapsible Diabetes & Blood Sugar Profile -->
              <div class="rounded-xl border border-border bg-surface overflow-hidden">
                <button
                  type="button"
                  onclick={() => (memberDraft.diabetesOpen = !memberDraft.diabetesOpen)}
                  class="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left font-semibold text-fg hover:bg-hover transition cursor-pointer"
                >
                  <span class="flex flex-wrap items-center gap-2">
                    <Droplets class="h-3.5 w-3.5 text-primary" />
                    Diabetes &amp; Blood Sugar Profile
                    {#if memberDraft.diabetes.diabetesType !== 'none'}
                      <Badge tone="warning">{DIABETES_TYPE_LABELS[memberDraft.diabetes.diabetesType]}</Badge>
                    {:else}
                      <Badge tone="neutral">None</Badge>
                    {/if}
                  </span>
                  {#if memberDraft.diabetesOpen}
                    <ChevronDown class="h-4 w-4 text-muted" />
                  {:else}
                    <ChevronRight class="h-4 w-4 text-muted" />
                  {/if}
                </button>
                {#if memberDraft.diabetesOpen}
                  <div class="border-t border-border bg-surface-raised/40 p-3">
                    <DiabetesProfileEditor bind:draft={memberDraft.diabetes} />
                  </div>
                {/if}
              </div>

              <!-- Collapsible Dietary Instructions (AI-Safe Summary) -->
              <div class="rounded-xl border border-border bg-surface overflow-hidden">
                <button
                  type="button"
                  onclick={() => (memberDraft.dietaryOpen = !memberDraft.dietaryOpen)}
                  class="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left font-semibold text-fg hover:bg-hover transition cursor-pointer"
                >
                  <span class="flex flex-wrap items-center gap-2">
                    <ShieldCheck class="h-3.5 w-3.5 text-success" />
                    Dietary Instructions (AI-Safe Summary)
                    <Badge tone={memberDietaryRuleCount > 0 ? 'success' : 'neutral'}>
                      {memberDietaryRuleCount > 0
                        ? `${memberDietaryRuleCount} rule${memberDietaryRuleCount === 1 ? '' : 's'}`
                        : 'Auto'}
                    </Badge>
                    {#if memberDraft.dietaryDirty}
                      <Badge tone="warning">Edited</Badge>
                    {/if}
                  </span>
                  {#if memberDraft.dietaryOpen}
                    <ChevronDown class="h-4 w-4 text-muted" />
                  {:else}
                    <ChevronRight class="h-4 w-4 text-muted" />
                  {/if}
                </button>
                {#if memberDraft.dietaryOpen}
                  <div class="border-t border-border bg-surface-raised/40 p-3">
                    <DietaryInstructionsEditor
                      bind:draft={memberDraft.dietary}
                      compact={true}
                      regenerating={regeneratingMemberDietary}
                      onchange={() => (memberDraft.dietaryDirty = true)}
                      onRegenerate={() => regenerateMemberDietary(member.id)}
                    />
                  </div>
                {/if}
              </div>

              <!-- Optional Custom Daily Macro Overrides (Adult only) -->
              {#if !kid}
                <div class="rounded-xl border border-border bg-surface p-3 space-y-2.5">
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <Switch
                      checked={memberDraft.useCustomOverride}
                      label="Custom Daily Macro Overrides"
                      description="Override formula targets (e.g. set a custom daily carb budget like 135g/day for diabetes management)."
                      onchange={toggleMemberCustomOverride}
                    />
                    {#if memberDraft.useCustomOverride}
                      <Button type="button" size="sm" variant="ghost" onclick={resetMemberToFormula}>
                        <RotateCcw class="h-3 w-3" /> Reset to Formula
                      </Button>
                    {/if}
                  </div>

                  {#if memberDraft.useCustomOverride}
                    <div class="grid grid-cols-2 sm:grid-cols-5 gap-2 pt-2 border-t border-border items-end">
                      <label class="flex flex-col gap-1">
                        <span class="text-[11px] text-muted">Daily Calories (kcal)</span>
                        <input
                          type="number"
                          min="1200"
                          max="10000"
                          step="25"
                          bind:value={memberDraft.customCalories}
                          class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg tabular-nums"
                        />
                      </label>
                      <label class="flex flex-col gap-1">
                        <span class="text-[11px] text-muted">Protein (g)</span>
                        <input
                          type="number"
                          min="20"
                          max="600"
                          bind:value={memberDraft.customProteinG}
                          class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg tabular-nums"
                        />
                      </label>
                      <label class="flex flex-col gap-1">
                        <span class="text-[11px] text-muted">Carbs (g)</span>
                        <input
                          type="number"
                          min="20"
                          max="1200"
                          bind:value={memberDraft.customCarbsG}
                          class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg tabular-nums"
                        />
                      </label>
                      <label class="flex flex-col gap-1">
                        <span class="text-[11px] text-muted">Fat (g)</span>
                        <input
                          type="number"
                          min="20"
                          max="400"
                          bind:value={memberDraft.customFatG}
                          class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg tabular-nums"
                        />
                      </label>
                      <label class="flex flex-col gap-1">
                        <span class="text-[11px] text-muted">Fiber (g)</span>
                        <input
                          type="number"
                          min="10"
                          max="150"
                          bind:value={memberDraft.customFiberG}
                          class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg tabular-nums"
                        />
                      </label>
                    </div>
                  {/if}
                </div>
              {/if}

              <!-- Live Target Calculation Preview -->
              <div class="rounded-xl border border-primary/25 bg-sidebar-accent/40 p-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div class="flex items-center gap-1.5">
                    <p class="font-semibold text-sidebar-accent-fg">
                      {!kid && memberDraft.useCustomOverride ? 'Active Custom Daily Targets' : 'Calculated Daily Targets Preview'}
                    </p>
                    {#if !kid && memberDraft.useCustomOverride}
                      <Badge tone="warning">Custom Override</Badge>
                    {/if}
                  </div>
                  <p class="text-[11px] text-muted">
                    {!kid && memberDraft.useCustomOverride
                      ? `Formula baseline: ${previewTargets.dailyCalories} kcal · ${previewTargets.proteinG}g P · ${previewTargets.carbsG}g C · ${previewTargets.fatG}g F`
                      : previewTargets.note}
                  </p>
                </div>
                <div class="flex flex-wrap gap-2 tabular-nums font-bold text-fg">
                  {#if previewTargets.mode === 'adult'}
                    <span>{effectiveDraftTargets.dailyCalories} kcal</span>
                  {/if}
                  <span class="text-macro-protein">{effectiveDraftTargets.proteinG}g P</span>
                  <span class="text-macro-carbs">{effectiveDraftTargets.carbsG}g C</span>
                  <span class="text-macro-fat">{effectiveDraftTargets.fatG}g F</span>
                  <span class="text-macro-fiber">{effectiveDraftTargets.fiberG}g Fib</span>
                </div>
              </div>

              <div class="flex items-center justify-end gap-2">
                {#if memberEditRestoredFromDraft}
                  <Badge tone="warning">Restored unsaved edits</Badge>
                {/if}
                <Button size="sm" variant="ghost" onclick={cancelEditMember}>Cancel</Button>
                <Button size="sm" variant="primary" disabled={savingMember} onclick={() => saveMemberEdit(member.id)}>
                  {#if savingMember}<Loader2 class="h-3.5 w-3.5 animate-spin" />{:else}<Check class="h-3.5 w-3.5" />{/if}
                  Save Profile &amp; Targets
                </Button>
              </div>
            </div>
          {/if}
        </div>
      {/each}
    </div>
  </Card>

  <!-- Kitchen Features -->
  <Card
    title="Kitchen Features"
    subtitle="Optional tools you can turn on or off for your household kitchen."
  >
    <div class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface-raised px-3.5 py-3">
      <div class="flex items-start gap-2.5 min-w-0 flex-1">
        <span class="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-sidebar-accent text-primary">
          <Package class="h-4 w-4" />
        </span>
        <div class="min-w-0">
          <div class="flex items-center gap-2">
            <p class="text-xs font-semibold text-fg">Digital Pantry</p>
            <Badge tone={hhPantryEnabled ? 'success' : 'neutral'}>
              {hhPantryEnabled ? 'Enabled' : 'Off'}
            </Badge>
          </div>
          <p class="text-[11px] text-muted mt-0.5">
            Track fridge, freezer &amp; pantry inventory, expiry dates, pantry-ready recipe filters, Cook Mode stock updates, and Crew AI pantry lookup.
          </p>
        </div>
      </div>
      <div class="flex items-center gap-2 shrink-0">
        {#if savingPantryToggle}
          <Loader2 class="h-3.5 w-3.5 animate-spin text-muted" />
        {/if}
        <Switch
          checked={hhPantryEnabled}
          label="Enable Digital Pantry"
          disabled={!canEdit || savingPantryToggle}
          onchange={(checked) => void togglePantryEnabled(checked)}
        />
      </div>
    </div>

    {#if hhPantryEnabled}
      <div class="mt-3 rounded-xl border border-border bg-surface-raised p-3.5 space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p class="text-xs font-semibold text-fg">Kitchen Storage Locations</p>
            <p class="text-[11px] text-muted">
              Customize where your household stores food (e.g. Outdoor Fridge, Garage Freezer, Spice Rack).
            </p>
          </div>
          {#if savingPantryLocations}
            <Loader2 class="h-3.5 w-3.5 animate-spin text-muted" />
          {/if}
        </div>

        <div class="flex flex-wrap gap-2">
          {#each hhPantryLocations as loc (loc.id)}
            <div class="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs">
              <span class="font-medium text-fg">{loc.label}</span>
              <span class="rounded bg-surface-raised px-1.5 py-0.5 text-[10px] text-muted">
                {pantryLocationKindLabel(loc.kind)}
              </span>
              {#if canEdit && hhPantryLocations.length > 1}
                <button
                  type="button"
                  onclick={() => void removePantryLocation(loc.id)}
                  disabled={savingPantryLocations}
                  aria-label={`Remove ${loc.label}`}
                  class="ml-0.5 text-muted hover:text-danger disabled:opacity-40 cursor-pointer"
                >
                  <X class="h-3.5 w-3.5" />
                </button>
              {/if}
            </div>
          {/each}
        </div>

        {#if canEdit}
          <form onsubmit={addPantryLocation} class="grid grid-cols-1 sm:grid-cols-[1fr_160px_auto] gap-2 items-end">
            <label class="space-y-1">
              <span class="text-[11px] text-muted">Add storage location</span>
              <input
                type="text"
                bind:value={newPantryLocationLabel}
                maxlength="60"
                placeholder="e.g. Outdoor Fridge, Garage Freezer"
                class="h-9 w-full rounded-lg border border-input bg-surface px-2.5 text-xs text-fg"
              />
            </label>
            <div class="space-y-1">
              <span class="text-[11px] text-muted block">Type</span>
              <Select
                ariaLabel="Storage location type"
                items={PANTRY_LOCATION_KIND_OPTIONS}
                value={newPantryLocationKind}
                onchange={(v) => (newPantryLocationKind = v as PantryLocationKind)}
              />
            </div>
            <Button
              type="submit"
              size="sm"
              variant="secondary"
              class="h-9"
              disabled={!newPantryLocationLabel.trim() || savingPantryLocations}
            >
              <Plus class="h-3.5 w-3.5" /> Add Location
            </Button>
          </form>
        {/if}
      </div>
    {/if}
  </Card>

  <!-- Kitchen Equipment & Dinnerware Calibration -->
  <div class="grid grid-cols-1 lg:grid-cols-2 gap-5">
    <!-- Kitchen Equipment Checklist -->
    <Card
      title="Kitchen Equipment Checklist"
      subtitle="Meal Planner adapts weeknight recipes to the appliances you actually own."
    >
      {#snippet actions()}
        <Button size="sm" variant="secondary" disabled={savingHousehold || !canEdit} onclick={saveHouseholdSettings}>
          <Wrench class="h-3.5 w-3.5" /> Save Equipment
        </Button>
      {/snippet}

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        {#each EQUIPMENT_LIST as eq (eq.id)}
          <div class="rounded-xl border border-border bg-surface-raised px-3 py-2">
            <Switch
              checked={hhEquipment.includes(eq.id)}
              label={eq.label}
              disabled={!canEdit}
              onchange={(checked) => setEquipment(eq.id, checked)}
            />
          </div>
        {/each}
      </div>
    </Card>

    <!-- Household Dinnerware Calibration Profiles -->
    <Card
      title="Household Dinnerware Calibration Profiles"
      subtitle="Measure your plates & bowls once (in or cm) so calibrated Vision AI estimates meal grams accurately."
    >
      <div class="space-y-3">
        <div class="space-y-2">
          {#each hhDinnerware as plate (plate.id)}
            <div class="flex items-center justify-between gap-2 rounded-xl border border-border bg-surface-raised px-3 py-2 text-xs">
              <div class="flex items-center gap-2 min-w-0">
                <Utensils class="h-4 w-4 text-primary shrink-0" />
                <div class="min-w-0">
                  <p class="font-semibold text-fg truncate">{plate.name}</p>
                  <p class="text-[11px] text-muted tabular-nums">
                    {plate.diameterCm} cm ({(plate.diameterCm / 2.54).toFixed(1)} in)
                    {#if plate.depthCm} · depth {plate.depthCm} cm{/if}
                  </p>
                </div>
              </div>
              {#if canEdit}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onclick={() => removeDinnerware(plate.id)}
                  aria-label={`Remove ${plate.name}`}
                  title="Remove dinnerware"
                >
                  <Trash2 class="h-3.5 w-3.5 text-danger" />
                </Button>
              {/if}
            </div>
          {/each}
        </div>

        <form onsubmit={addDinnerwareProfile} class="rounded-xl border border-border bg-surface-raised p-3 space-y-2.5 text-xs">
          <p class="font-semibold text-fg flex items-center gap-1.5">
            <Ruler class="h-3.5 w-3.5 text-primary" /> Add Plate, Bowl or Container
          </p>
          <div class="grid grid-cols-1 sm:grid-cols-4 gap-2 items-end">
            <input
              required
              type="text"
              bind:value={plateName}
              disabled={!canEdit}
              placeholder="e.g. Corelle White Dinner Plate"
              class="sm:col-span-2 h-9 w-full rounded-lg border border-input bg-surface px-2.5 text-fg disabled:opacity-60"
            />
            <Select
              ariaLabel="Dinnerware kind"
              items={DINNERWARE_KIND_OPTIONS}
              disabled={!canEdit}
              value={plateKind}
              onchange={(v) => (plateKind = v as DinnerwareProfile['kind'])}
            />
            <Select
              ariaLabel="Measurement unit"
              items={UNIT_OPTIONS}
              disabled={!canEdit}
              value={plateUnit}
              onchange={(v) => (plateUnit = v as 'in' | 'cm')}
            />
            <input
              type="number"
              step="any"
              min="1"
              bind:value={plateDiameter}
              disabled={!canEdit}
              placeholder={`Diameter (${plateUnit})`}
              class="h-9 w-full rounded-lg border border-input bg-surface px-2.5 text-fg disabled:opacity-60"
            />
            <input
              type="number"
              step="any"
              bind:value={plateDepth}
              disabled={!canEdit}
              placeholder={`Depth (${plateUnit}, opt)`}
              class="h-9 w-full rounded-lg border border-input bg-surface px-2.5 text-fg disabled:opacity-60"
            />
            <Button type="submit" size="sm" variant="primary" class="sm:col-span-2 h-9" disabled={!canEdit}>
              <Plus class="h-3.5 w-3.5" /> Add Calibration Profile
            </Button>
          </div>
        </form>
      </div>
    </Card>
  </div>

  <!-- Household AI Memories (Remembered automatically by Pip, Bolt, Tally & Miso) -->
  <Card title="Crew AI Memories" subtitle="Facts saved here are always remembered by Pip, Miso, Bolt, and Tally across chats">
    <div class="space-y-3">
      <form onsubmit={addAiMemory} class="flex flex-wrap gap-2">
        <select
          bind:value={newMemoryCat}
          aria-label="Memory category"
          class="h-9 rounded-lg border border-input bg-surface-raised px-2.5 text-xs text-fg"
        >
          <option value="preference">Preference</option>
          <option value="favorite_food">Favorite Food</option>
          <option value="schedule">Schedule</option>
          <option value="equipment">Equipment</option>
          <option value="allergy_note">Allergy / Dislike</option>
          <option value="goal_context">Goal Context</option>
        </select>
        <input
          type="text"
          bind:value={newMemoryFact}
          disabled={!canEdit}
          placeholder="e.g. We prefer air-fryer chicken on soccer nights, or Morning workout 7am"
          class="h-9 flex-1 min-w-[14rem] rounded-lg border border-input bg-surface-raised px-3 text-xs text-fg"
        />
        <Button type="submit" size="sm" variant="primary" disabled={!canEdit || savingMemory}>
          <Plus class="h-3.5 w-3.5" /> Remember
        </Button>
      </form>

      {#if aiMemories.length === 0}
        <p class="text-xs text-muted">No memories saved yet — add any standing preferences or family schedule habits above.</p>
      {:else}
        <div class="flex flex-wrap gap-2">
          {#each aiMemories as mem (mem.id)}
            <span class="inline-flex items-center gap-1.5 rounded-xl border border-border bg-surface-raised px-2.5 py-1 text-xs text-fg">
              <Badge tone="neutral">{mem.category}</Badge>
              <span>{mem.fact}</span>
              {#if canEdit}
                <button
                  type="button"
                  onclick={() => void deleteAiMemory(mem.id)}
                  aria-label="Delete memory"
                  class="text-muted hover:text-danger cursor-pointer"
                >
                  <Trash2 class="h-3 w-3" />
                </button>
              {/if}
            </span>
          {/each}
        </div>
      {/if}
    </div>
  </Card>
</div>
