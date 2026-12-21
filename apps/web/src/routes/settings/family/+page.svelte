<script lang="ts">
  import {
    COUNTRY_OPTIONS,
    calculateDailyTargets,
    getCountryOption,
    inchesToCm,
    inferCountryFromTimeZone,
    listTimeZoneOptions,
    type DinnerwareProfile,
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
    Check,
    Copy,
    Home,
    Link2,
    Loader2,
    MailPlus,
    Plus,
    Ruler,
    Save,
    Sprout,
    Trash2,
    UserPlus,
    Utensils,
    Wrench,
  } from '@lucide/svelte'
  import { api, type HouseholdDTO, type HouseholdMemberDTO } from '$lib/client/api'
  import { appState, isMemberChild } from '$lib/client/state.svelte'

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
  let hhEquipment = $state<string[]>([])
  let hhDinnerware = $state<DinnerwareProfile[]>([])

  // Pre-Add Spouse Email form
  let spouseName = $state('')
  let spouseEmail = $state('')
  let addingSpouse = $state(false)

  // Add Managed Kid Profile form
  let kidName = $state('')
  let kidBirthYear = $state(new Date().getFullYear() - 7)
  let kidWeightLbs = $state(52)
  let kidHeightIn = $state(48)
  let kidActivity = $state<NonNullable<HouseholdMemberDTO['activityLevel']>>('active')
  let addingKid = $state(false)

  // Invite Link Generator
  let inviteEmail = $state('')
  let generatingInvite = $state(false)
  let generatedInviteUrl = $state<string | null>(null)

  // Member Biometrics Editor
  let editingMemberId = $state<string | null>(null)
  let memberDraft = $state<{
    displayName: string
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
  }>({
    displayName: '',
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
  })
  let savingMember = $state(false)

  // New Dinnerware Profile form
  let plateName = $state('')
  let plateKind = $state<DinnerwareProfile['kind']>('dinner_plate')
  let plateUnit = $state<'in' | 'cm'>('in')
  let plateDiameter = $state(10.5)
  let plateDepth = $state<string>('')

  const canEdit = $derived(appState.isHouseholdAdmin)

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
        hhName = res.household.name
        hhCountry = res.household.countryCode ?? ''
        hhZip = res.household.zipCode ?? ''
        hhTimezone =
          res.household.timezone ??
          (typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/New_York' : 'America/New_York')
        hhBudgetDollars = res.household.weeklyGroceryBudgetCents
          ? String(Math.round(res.household.weeklyGroceryBudgetCents / 100))
          : ''
        hhRadius = res.household.maxTravelMiles ?? 15
        hhEquipment = [...(res.household.kitchenEquipment ?? [])]
        hhDinnerware = [...(res.household.dinnerwareProfiles ?? [])]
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

  async function saveHouseholdSettings() {
    if (!canEdit) return
    savingHousehold = true
    try {
      await api.updateHousehold({
        name: hhName.trim() || 'My Family Kitchen',
        countryCode: hhCountry || null,
        zipCode: hhZip.trim() || null,
        timezone: hhTimezone || null,
        maxTravelMiles: hhRadius,
        weeklyGroceryBudgetCents: hhBudgetDollars ? Math.round(Number(hhBudgetDollars) * 100) : null,
        kitchenEquipment: hhEquipment,
        dinnerwareProfiles: hhDinnerware,
      })
      await appState.refreshSession()
      appState.pushToast('Saved household, equipment & dinnerware calibration!', 'success')
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not save household', 'danger')
    } finally {
      savingHousehold = false
    }
  }

  async function handlePreAddSpouse(e: SubmitEvent) {
    e.preventDefault()
    if (!canEdit || !spouseName.trim() || !spouseEmail.trim()) return
    addingSpouse = true
    try {
      await api.addMember({
        displayName: spouseName.trim(),
        pendingEmail: spouseEmail.trim().toLowerCase(),
        role: 'adult',
        isManagedProfile: false,
        goalKind: 'maintain',
      })
      spouseName = ''
      spouseEmail = ''
      appState.pushToast('Pre-added spouse email — they will auto-join on sign-in!', 'success')
      await loadFamily()
      await appState.refreshSession()
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Failed to add member', 'danger')
    } finally {
      addingSpouse = false
    }
  }

  async function handleAddKid(e: SubmitEvent) {
    e.preventDefault()
    if (!canEdit || !kidName.trim()) return
    addingKid = true
    try {
      const weightKg = Math.round(kidWeightLbs * 0.453592 * 10) / 10
      const heightCm = Math.round(kidHeightIn * 2.54 * 10) / 10
      await api.addMember({
        displayName: kidName.trim(),
        role: 'child',
        isManagedProfile: true,
        birthYear: kidBirthYear,
        weightKg,
        heightCm,
        activityLevel: kidActivity,
        goalKind: 'child_growth',
      })
      kidName = ''
      appState.pushToast('Added managed kid profile with growth-positive guardrails!', 'success')
      await loadFamily()
      await appState.refreshSession()
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Failed to add child profile', 'danger')
    } finally {
      addingKid = false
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

  function startEditMember(m: HouseholdMemberDTO) {
    editingMemberId = m.id
    memberDraft = {
      displayName: m.displayName,
      birthYear: m.birthYear ?? (m.role === 'child' ? new Date().getFullYear() - 8 : 1990),
      sex: m.sex ?? 'unspecified',
      heightCm: m.heightCm ?? 172,
      weightKg: m.weightKg ?? 75,
      activityLevel: m.activityLevel ?? 'moderate',
      goalKind: m.role === 'child' ? 'child_growth' : (m.goalKind ?? 'maintain'),
      allergiesText: (m.allergies ?? []).join(', '),
      dislikesText: (m.dislikes ?? []).join(', '),
      medicalNotesText: (m.medicalNotes ?? []).join(', '),
      dietaryPrefsText: (m.dietaryPreferences ?? []).join(', '),
    }
  }

  async function saveMemberEdit(id: string) {
    if (!canEdit) return
    savingMember = true
    const splitCsv = (s: string) =>
      s
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean)
    try {
      await api.updateMember(id, {
        displayName: memberDraft.displayName.trim(),
        birthYear: memberDraft.birthYear,
        sex: memberDraft.sex,
        heightCm: memberDraft.heightCm,
        weightKg: memberDraft.weightKg,
        activityLevel: memberDraft.activityLevel,
        goalKind: memberDraft.goalKind,
        dailyCalorieTarget: previewTargets.dailyCalories,
        dailyProteinTargetG: previewTargets.proteinG,
        dailyCarbsTargetG: previewTargets.carbsG,
        dailyFatTargetG: previewTargets.fatG,
        dailyFiberTargetG: previewTargets.fiberG,
        allergies: splitCsv(memberDraft.allergiesText),
        dislikes: splitCsv(memberDraft.dislikesText),
        medicalNotes: splitCsv(memberDraft.medicalNotesText),
        dietaryPreferences: splitCsv(memberDraft.dietaryPrefsText),
      })
      editingMemberId = null
      appState.pushToast('Updated family profile & daily targets', 'success')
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
      members = members.filter((x) => x.id !== m.id)
      await appState.refreshSession()
      appState.pushToast(`Removed ${m.displayName}`, 'info')
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Delete failed', 'danger')
    }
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
      <Button
        size="sm"
        variant="primary"
        disabled={savingHousehold || loading || !canEdit}
        onclick={saveHouseholdSettings}
      >
        {#if savingHousehold}<Loader2 class="h-3.5 w-3.5 animate-spin" />{:else}<Save class="h-3.5 w-3.5" />{/if}
        Save Household
      </Button>
    {/snippet}

    <div class="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs">
      <label class="sm:col-span-2 space-y-1">
        <span class="text-muted flex items-center gap-1"><Home class="h-3.5 w-3.5" /> Household Name</span>
        <input
          type="text"
          bind:value={hhName}
          disabled={!canEdit}
          placeholder="The Reck Family Kitchen"
          class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg disabled:opacity-60"
        />
      </label>
      <label class="space-y-1">
        <span class="text-muted">Postal / ZIP Code</span>
        <input
          type="text"
          bind:value={hhZip}
          disabled={!canEdit}
          placeholder={postalPlaceholder}
          class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg disabled:opacity-60"
        />
      </label>
      <label class="space-y-1">
        <span class="text-muted">Weekly Grocery Budget</span>
        <input
          type="number"
          bind:value={hhBudgetDollars}
          disabled={!canEdit}
          placeholder="220"
          class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg disabled:opacity-60"
        />
      </label>
      <div class="sm:col-span-2 space-y-1">
        <span class="text-muted block">Country / Region (for postal codes &amp; local stores)</span>
        <Select
          ariaLabel="Household country or region"
          items={COUNTRY_SELECT_OPTIONS}
          value={hhCountry}
          disabled={!canEdit}
          onchange={(v) => (hhCountry = v)}
        />
      </div>
      <div class="sm:col-span-2 space-y-1">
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
    </div>
  </Card>

  <!-- Family Onboarding Row: Pre-Add Spouse + Managed Kid + Copyable Invite Link -->
  <div class="grid grid-cols-1 lg:grid-cols-3 gap-4">
    <!-- Pre-Add Spouse Email -->
    <Card
      title="Pre-Add Spouse Email (Auto-Join)"
      subtitle="Add your partner’s email now — the moment they sign in or register with that email, they’re automatically linked!"
    >
      <form onsubmit={handlePreAddSpouse} class="space-y-2.5 text-xs">
        <input
          required
          type="text"
          bind:value={spouseName}
          disabled={!canEdit}
          placeholder="Display name (e.g. Sarah)"
          class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg disabled:opacity-60"
        />
        <input
          required
          type="email"
          bind:value={spouseEmail}
          disabled={!canEdit}
          placeholder="spouse@example.com"
          class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg disabled:opacity-60"
        />
        <Button type="submit" size="sm" variant="primary" class="w-full" disabled={addingSpouse || !canEdit}>
          <MailPlus class="h-3.5 w-3.5" /> Pre-Add Auto-Join Member
        </Button>
      </form>
    </Card>

    <!-- Add Managed Kid Profile -->
    <Card
      title="Add Managed Kid Profile"
      subtitle="Growth-positive pediatric baseline — calorie-deficit UI is automatically disabled."
    >
      <form onsubmit={handleAddKid} class="space-y-2.5 text-xs">
        <input
          required
          type="text"
          bind:value={kidName}
          disabled={!canEdit}
          placeholder="Child’s name (e.g. Leo)"
          class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg disabled:opacity-60"
        />
        <div class="grid grid-cols-3 gap-2">
          <label class="space-y-0.5 min-w-0">
            <span class="text-[10px] text-muted">Birth Year</span>
            <input
              type="number"
              bind:value={kidBirthYear}
              disabled={!canEdit}
              class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2 text-fg disabled:opacity-60"
            />
          </label>
          <label class="space-y-0.5 min-w-0">
            <span class="text-[10px] text-muted">Weight (lbs)</span>
            <input
              type="number"
              bind:value={kidWeightLbs}
              disabled={!canEdit}
              class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2 text-fg disabled:opacity-60"
            />
          </label>
          <label class="space-y-0.5 min-w-0">
            <span class="text-[10px] text-muted">Height (in)</span>
            <input
              type="number"
              bind:value={kidHeightIn}
              disabled={!canEdit}
              class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2 text-fg disabled:opacity-60"
            />
          </label>
        </div>
        <Button type="submit" size="sm" variant="secondary" class="w-full" disabled={addingKid || !canEdit}>
          <Sprout class="h-3.5 w-3.5 text-success" /> Add Growth-Positive Kid Profile
        </Button>
      </form>
    </Card>

    <!-- Copyable Invite Link Generator -->
    <Card
      title="Copyable Invite Link"
      subtitle="Generate a signed expiring URL to text or email to any adult family member."
    >
      <form onsubmit={handleCreateInvite} class="space-y-2.5 text-xs">
        <input
          type="email"
          bind:value={inviteEmail}
          disabled={!canEdit}
          placeholder="Optional target email..."
          class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg disabled:opacity-60"
        />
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
                    {kid ? 'Managed Kid · Growth Mode' : member.role}
                  </Badge>
                  {#if member.pendingEmail && !member.userId}
                    <Badge tone="warning">Pending Auto-Join: {member.pendingEmail}</Badge>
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

            <div class="flex items-center gap-1.5">
              {#if canEdit}
                <Button
                  size="sm"
                  variant="secondary"
                  onclick={() => (editingMemberId === member.id ? (editingMemberId = null) : startEditMember(member))}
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
              <div class="grid grid-cols-1 sm:grid-cols-6 gap-2.5">
                <label class="sm:col-span-2 space-y-1">
                  <span class="text-muted">Display Name</span>
                  <input
                    type="text"
                    bind:value={memberDraft.displayName}
                    class="h-9 w-full rounded-lg border border-input bg-surface px-2.5 text-fg"
                  />
                </label>
                <label class="space-y-1">
                  <span class="text-muted">Birth Year</span>
                  <input
                    type="number"
                    bind:value={memberDraft.birthYear}
                    class="h-9 w-full rounded-lg border border-input bg-surface px-2.5 text-fg"
                  />
                </label>
                <div class="space-y-1">
                  <span class="text-muted block">Sex</span>
                  <Select
                    ariaLabel="Sex"
                    items={SEX_OPTIONS}
                    value={memberDraft.sex}
                    onchange={(v) => (memberDraft.sex = v as typeof memberDraft.sex)}
                  />
                </div>
                <label class="space-y-1">
                  <span class="text-muted">Height (cm)</span>
                  <input
                    type="number"
                    bind:value={memberDraft.heightCm}
                    class="h-9 w-full rounded-lg border border-input bg-surface px-2.5 text-fg"
                  />
                </label>
                <label class="space-y-1">
                  <span class="text-muted">Weight (kg)</span>
                  <input
                    type="number"
                    step="any"
                    bind:value={memberDraft.weightKg}
                    class="h-9 w-full rounded-lg border border-input bg-surface px-2.5 text-fg"
                  />
                </label>
                <div class="sm:col-span-3 space-y-1">
                  <span class="text-muted block">Activity Level</span>
                  <Select
                    ariaLabel="Activity level"
                    items={ACTIVITY_OPTIONS}
                    value={memberDraft.activityLevel}
                    onchange={(v) => (memberDraft.activityLevel = v as typeof memberDraft.activityLevel)}
                  />
                </div>
                <div class="sm:col-span-3 space-y-1">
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
                <label class="sm:col-span-3 space-y-1">
                  <span class="text-muted">Allergies (comma-separated)</span>
                  <input
                    type="text"
                    bind:value={memberDraft.allergiesText}
                    placeholder="peanuts, shellfish"
                    class="h-9 w-full rounded-lg border border-input bg-surface px-2.5 text-fg"
                  />
                </label>
                <label class="sm:col-span-3 space-y-1">
                  <span class="text-muted">Dislikes (comma-separated)</span>
                  <input
                    type="text"
                    bind:value={memberDraft.dislikesText}
                    placeholder="olives, mushrooms"
                    class="h-9 w-full rounded-lg border border-input bg-surface px-2.5 text-fg"
                  />
                </label>
                <label class="sm:col-span-3 space-y-1">
                  <span class="text-muted">Medical / Clinical Notes</span>
                  <input
                    type="text"
                    bind:value={memberDraft.medicalNotesText}
                    placeholder="low sodium, high fiber, pre-diabetic"
                    class="h-9 w-full rounded-lg border border-input bg-surface px-2.5 text-fg"
                  />
                </label>
                <label class="sm:col-span-3 space-y-1">
                  <span class="text-muted">Dietary Preferences</span>
                  <input
                    type="text"
                    bind:value={memberDraft.dietaryPrefsText}
                    placeholder="high protein, minimal seed oils"
                    class="h-9 w-full rounded-lg border border-input bg-surface px-2.5 text-fg"
                  />
                </label>
              </div>

              <!-- Live Target Calculation Preview -->
              <div class="rounded-xl border border-primary/25 bg-sidebar-accent/40 p-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p class="font-semibold text-sidebar-accent-fg">Calculated Daily Targets Preview</p>
                  <p class="text-[11px] text-muted">{previewTargets.note}</p>
                </div>
                <div class="flex flex-wrap gap-2 tabular-nums font-bold text-fg">
                  {#if previewTargets.mode === 'adult'}
                    <span>{previewTargets.dailyCalories} kcal</span>
                  {/if}
                  <span class="text-macro-protein">{previewTargets.proteinG}g P</span>
                  <span class="text-macro-carbs">{previewTargets.carbsG}g C</span>
                  <span class="text-macro-fat">{previewTargets.fatG}g F</span>
                  <span class="text-macro-fiber">{previewTargets.fiberG}g Fib</span>
                </div>
              </div>

              <div class="flex justify-end gap-2">
                <Button size="sm" variant="ghost" onclick={() => (editingMemberId = null)}>Cancel</Button>
                <Button size="sm" variant="primary" disabled={savingMember} onclick={() => saveMemberEdit(member.id)}>
                  {#if savingMember}<Loader2 class="h-3.5 w-3.5 animate-spin" />{:else}<Check class="h-3.5 w-3.5" />{/if}
                  Save Profile & Targets
                </Button>
              </div>
            </div>
          {/if}
        </div>
      {/each}
    </div>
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
          <div class="grid grid-cols-1 sm:grid-cols-4 gap-2">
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
