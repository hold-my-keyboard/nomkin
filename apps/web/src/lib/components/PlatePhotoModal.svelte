<script lang="ts">
  import { untrack } from 'svelte'
  import type { ScaleReferenceKind } from '@meal-plan/domain'
  import {
    Badge,
    Button,
    Dialog,
    Select,
    Switch,
    Tabs,
    TabsList,
    TabsTrigger,
    VoiceInput,
    type SelectOption,
  } from '@meal-plan/ui'
  import {
    AlertCircle,
    Check,
    Layers,
    List,
    Loader2,
    Ruler,
    Sparkles,
    Upload,
    Utensils,
  } from '@lucide/svelte'
  import type { MealSlot } from '$lib/client/api'
  import {
    analyzePlatePhotoBreakdown,
    createMealOrProductLog,
    type VisionMealComponentDTO,
  } from '$lib/client/meal-breakdown-api'
  import { appState, todayIso } from '$lib/client/state.svelte'

  interface Props {
    open: boolean
    logDate?: string
    defaultSlot?: MealSlot
    onclose: () => void
    onlogged?: () => void
  }

  interface EditableDetectedItem extends VisionMealComponentDTO {
    selected: boolean
    baseGrams: number
    currentGrams: number
  }

  const MEAL_SLOT_OPTIONS: SelectOption[] = [
    { value: 'breakfast', label: 'Breakfast' },
    { value: 'lunch', label: 'Lunch' },
    { value: 'dinner', label: 'Dinner' },
    { value: 'snack', label: 'Snack' },
    { value: 'drink', label: 'Drink' },
  ]

  let { open, logDate = todayIso(), defaultSlot = 'lunch', onclose, onlogged }: Props = $props()

  let fileDataUrl = $state<string | null>(null)
  let imageBase64 = $state<string | null>(null)
  let mimeType = $state('image/jpeg')

  let calibrationMode = $state<'dinnerware' | 'scale'>('dinnerware')
  let selectedDinnerwareId = $state('default-dinner')
  let selectedScale = $state<ScaleReferenceKind>('standard_fork')
  let notes = $state('')
  let mealSlot = $state<MealSlot>('lunch')

  let analyzing = $state(false)
  let logging = $state(false)
  let errorMsg = $state<string | null>(null)
  let calibrationSummary = $state<string | null>(null)
  let mealTitle = $state('')
  let groupingMode = $state<'meal' | 'separate'>('meal')
  let detectedItems = $state<EditableDetectedItem[]>([])
  let analyzeSeq = 0
  let logSeq = 0
  let fileReadSeq = 0

  function resetTransientFields() {
    analyzeSeq++
    logSeq++
    fileReadSeq++
    fileDataUrl = null
    imageBase64 = null
    detectedItems = []
    mealTitle = ''
    groupingMode = 'meal'
    notes = ''
    errorMsg = null
    calibrationSummary = null
    analyzing = false
    logging = false
  }

  $effect(() => {
    if (open) {
      mealSlot = defaultSlot
    } else {
      untrack(() => resetTransientFields())
    }
  })

  const dinnerwareList = $derived(
    appState.household?.dinnerwareProfiles?.length
      ? appState.household.dinnerwareProfiles
      : [
          { id: 'default-dinner', name: 'Standard Dinner Plate (10.5 in)', kind: 'dinner_plate' as const, diameterCm: 26.7 },
          { id: 'default-bowl', name: 'Everyday Bowl (6 in)', kind: 'bowl' as const, diameterCm: 15.2, depthCm: 6.5 },
        ],
  )

  $effect(() => {
    if (dinnerwareList.length > 0 && !dinnerwareList.some((p) => p.id === selectedDinnerwareId)) {
      selectedDinnerwareId = dinnerwareList[0]!.id
    }
  })

  const SCALE_OPTIONS: Array<{ id: ScaleReferenceKind; label: string; hint: string }> = [
    { id: 'standard_fork', label: 'Standard Fork', hint: '19.0 cm' },
    { id: 'credit_card', label: 'Credit Card', hint: '8.56 cm' },
    { id: 'us_quarter', label: 'US Quarter', hint: '2.43 cm' },
    { id: 'ruler_in', label: 'Ruler (in)', hint: 'Inch marks' },
    { id: 'ruler_cm', label: 'Ruler (cm)', hint: 'Centimeter marks' },
    { id: 'kitchen_scale_readout', label: 'Kitchen Scale', hint: 'Reads LCD grams' },
    { id: 'none', label: 'No Reference', hint: 'Visual estimate' },
  ]

  function handleFileSelected(file: File | null | undefined) {
    if (!file) return
    const myFileSeq = ++fileReadSeq
    analyzeSeq++
    logSeq++
    analyzing = false
    logging = false
    errorMsg = null
    const reader = new FileReader()
    reader.onerror = () => {
      if (!open || myFileSeq !== fileReadSeq) return
      errorMsg = 'Could not read photo'
    }
    reader.onload = () => {
      if (!open || myFileSeq !== fileReadSeq) return
      mimeType = file.type || 'image/jpeg'
      const result = String(reader.result ?? '')
      fileDataUrl = result
      const comma = result.indexOf(',')
      imageBase64 = comma >= 0 ? result.slice(comma + 1) : result
      detectedItems = []
      calibrationSummary = null
    }
    reader.readAsDataURL(file)
  }

  function scaledValue(baseVal: number, item: EditableDetectedItem): number {
    if (item.baseGrams <= 0) return baseVal
    return Math.round((baseVal * (item.currentGrams / item.baseGrams)) * 10) / 10
  }

  async function runVisionAnalysis() {
    if (!imageBase64 || !appState.chatReady || analyzing || logging) return
    const myAnalyzeSeq = ++analyzeSeq
    analyzing = true
    errorMsg = null
    try {
      const res = await analyzePlatePhotoBreakdown({
        imageBase64,
        mimeType,
        householdId: appState.household?.id ?? null,
        dinnerwareId: calibrationMode === 'dinnerware' ? selectedDinnerwareId : null,
        scaleReference: calibrationMode === 'dinnerware' ? 'dinnerware' : selectedScale,
        notes: notes.trim() || undefined,
      })

      if (!open || myAnalyzeSeq !== analyzeSeq) return

      if (!res.ok && res.components.length === 0) {
        throw new Error(res.error ?? 'Photo analysis did not return items')
      }

      calibrationSummary =
        res.calibrationSummary ??
        (res.provider
          ? `Analyzed via ${res.provider}${res.model ? `/${res.model}` : ''}`
          : 'Calibrated meal estimate')
      mealTitle = res.mealTitle
      groupingMode = res.components.length > 1 ? res.recommendedGrouping : 'separate'
      detectedItems = res.components.map((item) => ({
        ...item,
        selected: true,
        baseGrams: Math.max(1, item.grams || 100),
        currentGrams: Math.max(1, item.grams || 100),
      }))

      if (detectedItems.length === 0) {
        errorMsg = 'No food items detected. Try adding notes or choosing a clearer plate angle.'
      }
    } catch (err) {
      if (!open || myAnalyzeSeq !== analyzeSeq) return
      errorMsg = err instanceof Error ? err.message : 'Calibrated photo analysis failed'
    } finally {
      if (myAnalyzeSeq === analyzeSeq) {
        analyzing = false
      }
    }
  }

  async function logSelectedItems() {
    const selected = detectedItems.filter((i) => i.selected)
    if (logging || analyzing || !selected.length) return
    const myLogSeq = ++logSeq
    logging = true
    errorMsg = null
    try {
      const logAsSingleMeal = groupingMode === 'meal' && selected.length > 1

      if (logAsSingleMeal) {
        const finalTitle = mealTitle.trim() || selected.map((s) => s.name).slice(0, 2).join(' & ')
        await createMealOrProductLog({
          memberId: appState.activeMemberId,
          logDate,
          mealSlot,
          entryKind: 'meal',
          title: finalTitle,
          rawInputText: notes.trim() || `Calibrated plate photo: ${selected.map((s) => s.name).join(', ')}`,
          captureMethod: 'photo',
          servings: 1,
          calibrationJson: {
            mode: calibrationMode,
            dinnerwareId: calibrationMode === 'dinnerware' ? selectedDinnerwareId : null,
            scaleReference: calibrationMode === 'dinnerware' ? 'dinnerware' : selectedScale,
            groupedAsMeal: true,
          },
          items: selected.map((item) => {
            const factor = item.baseGrams > 0 ? item.currentGrams / item.baseGrams : 1
            return {
              productId: item.productId ?? null,
              name: item.name,
              canonicalKey: item.canonicalKey ?? null,
              rawText: item.rawText ?? `${Math.round(item.currentGrams)}g ${item.name}`,
              quantity: Math.max(0.01, Math.round(item.quantity * factor * 100) / 100),
              unit: item.unit || 'serving',
              servings: Math.max(0.01, Math.round(item.servings * factor * 100) / 100),
              grams: Math.round(item.currentGrams),
              calories: Math.round(item.calories * factor),
              proteinG: scaledValue(item.proteinG, item),
              carbsG: scaledValue(item.carbsG, item),
              fatG: scaledValue(item.fatG, item),
              fiberG: scaledValue(item.fiberG ?? 0, item),
              sugarG: scaledValue(item.sugarG ?? 0, item),
              addedSugarG: scaledValue(item.addedSugarG ?? 0, item),
              saturatedFatG: scaledValue(item.saturatedFatG ?? 0, item),
              sodiumMg: Math.round((item.sodiumMg ?? 0) * factor),
              cholesterolMg: Math.round((item.cholesterolMg ?? 0) * factor),
              enrichmentStatus: item.productId ? 'verified' : 'estimated',
              matchConfidence: item.matchConfidence ?? (item.productId ? 'high' : 'medium'),
              isAmbiguous: Boolean(item.isAmbiguous),
              notes: item.notes ?? null,
            }
          }),
        })
        if (!open || myLogSeq !== logSeq) return
        appState.pushToast(`Logged "${finalTitle}" (${selected.length} items)`, 'success')
      } else {
        const captureGroupId = selected.length > 1 ? crypto.randomUUID() : null
        for (let idx = 0; idx < selected.length; idx++) {
          const item = selected[idx]!
          if (!open || myLogSeq !== logSeq) return
          const factor = item.baseGrams > 0 ? item.currentGrams / item.baseGrams : 1
          await createMealOrProductLog({
            memberId: appState.activeMemberId,
            logDate,
            mealSlot,
            productId: item.productId ?? null,
            captureGroupId,
            captureGroupIndex: captureGroupId ? idx : null,
            entryKind: item.productId ? 'product' : 'quick_manual',
            title: item.name,
            rawInputText: notes.trim() || `Calibrated plate photo (${Math.round(item.currentGrams)}g)`,
            captureMethod: 'photo',
            servings: Math.max(0.05, Math.round(factor * 100) / 100),
            grams: Math.round(item.currentGrams),
            calories: Math.round(item.calories * factor),
            proteinG: scaledValue(item.proteinG, item),
            carbsG: scaledValue(item.carbsG, item),
            fatG: scaledValue(item.fatG, item),
            fiberG: scaledValue(item.fiberG ?? 0, item),
            sugarG: scaledValue(item.sugarG ?? 0, item),
            addedSugarG: scaledValue(item.addedSugarG ?? 0, item),
            saturatedFatG: scaledValue(item.saturatedFatG ?? 0, item),
            sodiumMg: Math.round((item.sodiumMg ?? 0) * factor),
            cholesterolMg: Math.round((item.cholesterolMg ?? 0) * factor),
            calibrationJson: {
              mode: calibrationMode,
              dinnerwareId: calibrationMode === 'dinnerware' ? selectedDinnerwareId : null,
              scaleReference: calibrationMode === 'dinnerware' ? 'dinnerware' : selectedScale,
              originalEstimatedGrams: item.baseGrams,
              userAdjustedGrams: item.currentGrams,
            },
          })
        }
        if (!open || myLogSeq !== logSeq) return
        appState.pushToast(`Logged ${selected.length} calibrated item${selected.length === 1 ? '' : 's'}`, 'success')
      }
      onlogged?.()
      resetAndClose()
    } catch (err) {
      if (!open || myLogSeq !== logSeq) return
      errorMsg = err instanceof Error ? err.message : 'Failed to save food logs'
    } finally {
      if (myLogSeq === logSeq) {
        logging = false
      }
    }
  }

  function resetAndClose() {
    resetTransientFields()
    onclose()
  }

  const selectedTotals = $derived.by(() => {
    let calories = 0
    let proteinG = 0
    let carbsG = 0
    let fatG = 0
    for (const item of detectedItems) {
      if (!item.selected) continue
      const f = item.baseGrams > 0 ? item.currentGrams / item.baseGrams : 1
      calories += item.calories * f
      proteinG += item.proteinG * f
      carbsG += item.carbsG * f
      fatG += item.fatG * f
    }
    return {
      calories: Math.round(calories),
      proteinG: Math.round(proteinG * 10) / 10,
      carbsG: Math.round(carbsG * 10) / 10,
      fatG: Math.round(fatG * 10) / 10,
    }
  })

  const selectedCount = $derived(detectedItems.filter((i) => i.selected).length)
</script>

<Dialog
  {open}
  size="lg"
  title="Meal & Label Photo Logger"
  description="Upload a plate or nutrition label photo to estimate portions and macros"
  onclose={resetAndClose}
>
  <div class="space-y-5">
    {#if !appState.chatReady}
      <div class="rounded-xl border border-warning/40 bg-warning/10 p-3.5 text-xs text-fg space-y-2">
        <div class="flex items-start gap-2">
          <AlertCircle class="h-4 w-4 shrink-0 text-warning mt-0.5" />
          <div class="min-w-0 space-y-1">
            <p class="font-semibold">Photo analysis needs a configured family AI provider</p>
            <p class="text-muted leading-relaxed">
              Enable and configure a chat/vision provider in Settings › Family AI Providers to analyze meal photos.
            </p>
          </div>
        </div>
        {#if appState.isHouseholdAdmin}
          <div>
            <a
              href="/settings/providers"
              onclick={resetAndClose}
              class="inline-flex h-8 items-center rounded-lg bg-primary px-3 text-xs font-semibold text-primary-fg hover:brightness-110 transition"
            >
              Open Family AI Settings
            </a>
          </div>
        {/if}
      </div>
    {/if}

    <!-- Upload & Preview -->
    <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
      <div>
        <p class="block text-xs font-semibold text-fg mb-2">1. Meal or Nutrition Label Photo</p>
        <label
          class="flex min-h-48 flex-col items-center justify-center rounded-xl border-2 border-dashed border-border bg-surface-raised p-4 text-center hover:border-primary transition cursor-pointer overflow-hidden"
        >
          {#if fileDataUrl}
            <img src={fileDataUrl} alt="Uploaded meal preview" class="max-h-52 w-full rounded-lg object-cover" />
            <span class="mt-2 text-[11px] text-primary font-medium">Click to replace photo</span>
          {:else}
            <Upload class="h-8 w-8 text-primary mb-2" />
            <p class="text-xs font-semibold text-fg">Click to upload or capture plate photo</p>
            <p class="mt-1 text-[11px] text-muted">JPG, PNG, WEBP — place next to your known plate, fork, or scale</p>
          {/if}
          <input
            type="file"
            accept="image/*"
            capture="environment"
            class="sr-only"
            onchange={(e) => {
              const input = e.currentTarget
              handleFileSelected(input.files?.[0])
              input.value = ''
            }}
          />
        </label>
      </div>

      <!-- Calibration Controls -->
      <div class="space-y-3 min-w-0">
        <div>
          <p class="block text-xs font-semibold text-fg mb-2">2. Physical Scale Calibration</p>
          <Tabs bind:value={calibrationMode} class="w-full">
            <TabsList class="grid w-full grid-cols-2">
              <TabsTrigger value="dinnerware" class="justify-center">
                <Utensils class="h-3.5 w-3.5 shrink-0" /> Household Dinnerware
              </TabsTrigger>
              <TabsTrigger value="scale" class="justify-center">
                <Ruler class="h-3.5 w-3.5 shrink-0" /> Scale Reference
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </div>

        {#if calibrationMode === 'dinnerware'}
          <div class="space-y-1.5">
            {#each dinnerwareList as plate (plate.id)}
              <button
                type="button"
                aria-pressed={selectedDinnerwareId === plate.id}
                onclick={() => (selectedDinnerwareId = plate.id)}
                class={`flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-xs transition cursor-pointer ${
                  selectedDinnerwareId === plate.id
                    ? 'border-primary bg-sidebar-accent text-sidebar-accent-fg font-semibold'
                    : 'border-border bg-surface-raised text-fg hover:bg-hover'
                }`}
              >
                <span class="min-w-0 flex-1 truncate">{plate.name}</span>
                <span class="shrink-0 text-[11px] opacity-80 tabular-nums">{plate.diameterCm} cm</span>
              </button>
            {/each}
          </div>
        {:else}
          <div class="grid grid-cols-2 gap-1.5">
            {#each SCALE_OPTIONS as opt (opt.id)}
              <button
                type="button"
                aria-pressed={selectedScale === opt.id}
                onclick={() => (selectedScale = opt.id)}
                class={`rounded-lg border px-2.5 py-2 text-left text-xs transition cursor-pointer min-w-0 ${
                  selectedScale === opt.id
                    ? 'border-primary bg-sidebar-accent text-sidebar-accent-fg font-semibold'
                    : 'border-border bg-surface-raised text-fg hover:bg-hover'
                }`}
              >
                <p class="truncate">{opt.label}</p>
                <p class="text-[10px] opacity-75 truncate">{opt.hint}</p>
              </button>
            {/each}
          </div>
        {/if}

        <div>
          <span class="block text-xs font-semibold text-fg mb-1.5">3. Optional Voice / Text Notes</span>
          <VoiceInput
            bind:value={notes}
            sttReady={appState.sttReady}
            disabledReason="Dictation requires an enabled, verified speech-to-text provider in Settings › Family AI Providers"
            placeholder="e.g. Air-fried chicken breast, 1 tsp olive oil, light BBQ sauce..."
            multiline
            rows={2}
          />
        </div>
      </div>
    </div>

    <div class="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
      <div class="flex flex-wrap items-center gap-2 text-xs">
        <span class="text-muted">Meal Slot:</span>
        <Select
          ariaLabel="Meal slot"
          value={mealSlot}
          items={MEAL_SLOT_OPTIONS}
          onchange={(v) => (mealSlot = v as MealSlot)}
          class="h-8 w-36 text-xs"
        />
        <Badge tone="neutral">{logDate}</Badge>
      </div>

      <Button
        variant="primary"
        disabled={!imageBase64 || analyzing || logging || !appState.chatReady}
        onclick={runVisionAnalysis}
      >
        {#if analyzing}
          <Loader2 class="h-4 w-4 animate-spin" /> Analyzing Photo...
        {:else}
          <Sparkles class="h-4 w-4" /> Analyze Calibrated Photo
        {/if}
      </Button>
    </div>

    {#if errorMsg}
      <div class="rounded-xl border border-danger/35 bg-danger/10 p-3 text-xs text-danger break-words">
        {errorMsg}
      </div>
    {/if}

    <!-- Detected Items with Gram Sliders -->
    {#if detectedItems.length > 0}
      <div class="space-y-3 border-t border-border pt-4">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="min-w-0">
            <h3 class="text-sm font-semibold text-fg">Detected Plate Breakdown</h3>
            {#if calibrationSummary}
              <p class="text-xs text-muted break-words">{calibrationSummary}</p>
            {/if}
          </div>
          <div class="flex flex-wrap items-center gap-2 text-xs font-semibold tabular-nums">
            {#if !appState.isKidProfile}
              <Badge tone="primary">{selectedTotals.calories} kcal</Badge>
            {/if}
            <span class="text-macro-protein">{selectedTotals.proteinG}g P</span>
            <span class="text-macro-carbs">{selectedTotals.carbsG}g C</span>
            <span class="text-macro-fat">{selectedTotals.fatG}g F</span>
          </div>
        </div>

        {#if selectedCount > 1}
          <div class="rounded-xl border border-primary/30 bg-sidebar-accent/35 p-3 space-y-2.5">
            <div class="grid grid-cols-2 gap-1.5" role="radiogroup" aria-label="How to log plate items">
              <button
                type="button"
                role="radio"
                aria-checked={groupingMode === 'meal'}
                onclick={() => (groupingMode = 'meal')}
                class={`inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold transition cursor-pointer ${
                  groupingMode === 'meal'
                    ? 'border-primary bg-primary text-primary-fg shadow-xs'
                    : 'border-border bg-surface text-muted hover:text-fg'
                }`}
              >
                <Layers class="h-3.5 w-3.5 shrink-0" />
                Log as 1 Meal ({selectedCount} items)
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={groupingMode === 'separate'}
                onclick={() => (groupingMode = 'separate')}
                class={`inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold transition cursor-pointer ${
                  groupingMode === 'separate'
                    ? 'border-primary bg-primary text-primary-fg shadow-xs'
                    : 'border-border bg-surface text-muted hover:text-fg'
                }`}
              >
                <List class="h-3.5 w-3.5 shrink-0" />
                Log Separately
              </button>
            </div>

            {#if groupingMode === 'meal'}
              <div class="flex items-center gap-2">
                <label for="plate-meal-title" class="text-[11px] font-semibold text-muted shrink-0">Meal Name</label>
                <input
                  id="plate-meal-title"
                  type="text"
                  bind:value={mealTitle}
                  placeholder="e.g. Grilled Chicken & Rice Plate"
                  class="h-8 min-w-0 flex-1 rounded-lg border border-input bg-surface px-2.5 text-xs font-medium text-fg focus:border-primary focus:outline-none"
                />
              </div>
            {/if}
          </div>
        {/if}

        <div class="space-y-2.5">
          {#each detectedItems as item, idx (item.name + idx)}
            <div class="rounded-xl border border-border bg-surface-raised p-3.5 space-y-2.5">
              <div class="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                <div class="min-w-0 flex-1">
                  <Switch
                    bind:checked={item.selected}
                    label={item.name}
                    description={item.notes || undefined}
                    class="w-full"
                  />
                </div>
                <div class="text-left sm:text-right tabular-nums shrink-0 pl-14 sm:pl-0">
                  <p class="text-sm font-bold text-fg">{Math.round(scaledValue(item.calories, item))} kcal</p>
                  <p class="text-[11px] text-muted">
                    <span class="text-macro-protein font-medium">{scaledValue(item.proteinG, item)}g P</span> ·
                    <span class="text-macro-carbs">{scaledValue(item.carbsG, item)}g C</span> ·
                    <span class="text-macro-fat">{scaledValue(item.fatG, item)}g F</span>
                  </p>
                </div>
              </div>

              <div class="flex items-center gap-3">
                <span class="w-16 shrink-0 text-xs font-medium text-fg tabular-nums">{Math.round(item.currentGrams)} g</span>
                <input
                  type="range"
                  min={Math.max(5, Math.round(item.baseGrams * 0.2))}
                  max={Math.max(100, Math.round(item.baseGrams * 2.5))}
                  step="5"
                  bind:value={item.currentGrams}
                  class="min-w-0 flex-1 accent-primary cursor-pointer"
                />
                <span class="shrink-0 text-[11px] text-muted tabular-nums">est. {Math.round(item.baseGrams)}g</span>
              </div>
            </div>
          {/each}
        </div>
      </div>
    {/if}
  </div>

  {#snippet footer()}
    <div class="flex w-full items-center justify-between gap-2">
      <Button variant="ghost" size="sm" onclick={resetAndClose}>
        {detectedItems.length > 0 ? 'Cancel' : 'Close'}
      </Button>
      {#if detectedItems.length > 0}
        <Button
          variant="primary"
          disabled={logging || analyzing || selectedCount === 0}
          onclick={logSelectedItems}
        >
          {#if logging}
            <Loader2 class="h-4 w-4 animate-spin" /> Logging...
          {:else if groupingMode === 'meal' && selectedCount > 1}
            <Check class="h-4 w-4" /> Log as 1 Meal ({selectedCount} items)
          {:else}
            <Check class="h-4 w-4" /> Log {selectedCount} Selected Item{selectedCount === 1 ? '' : 's'}
          {/if}
        </Button>
      {/if}
    </div>
  {/snippet}
</Dialog>
