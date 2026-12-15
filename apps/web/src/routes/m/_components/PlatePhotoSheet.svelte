<script lang="ts">
  import { untrack } from 'svelte'
  import {
    Camera,
    Check,
    CreditCard,
    Layers,
    List,
    Loader2,
    Minus,
    Plus,
    Ruler,
    Scale,
    Sparkles,
    Utensils,
  } from '@lucide/svelte'
  import { Badge, Button, Select, Sheet, VoiceInput, type SelectOption } from '@meal-plan/ui'
  import {
    analyzePlatePhotoBreakdown,
    createMealOrProductLog,
  } from '$lib/client/meal-breakdown-api'
  import { createFoodLog, MEAL_SLOTS } from '../_lib/api'
  import { useMobileShell } from '../_lib/context.svelte'
  import type {
    DinnerwareProfile,
    FoodLogItem,
    MealSlot,
    ScaleReferenceKind,
    VisionDetectedItem,
  } from '../_lib/types'

  interface Props {
    open: boolean
    dinnerwareProfiles: DinnerwareProfile[]
    logDate: string
    memberId: string | null
    sttReady?: boolean
    mealSlot: MealSlot
    onclose: () => void
    onlogged: (items: FoodLogItem[]) => void
  }

  const shell = useMobileShell()

  let {
    open,
    dinnerwareProfiles,
    logDate,
    memberId,
    sttReady,
    mealSlot = $bindable(),
    onclose,
    onlogged,
  }: Props = $props()

  const effectiveSttReady = $derived(sttReady ?? shell?.sttReady ?? false)

  let fileInputEl = $state<HTMLInputElement | null>(null)
  let previewDataUrl = $state<string | null>(null)
  let imageBase64 = $state<string | null>(null)
  let imageMime = $state('image/jpeg')

  let selectedScale = $state<ScaleReferenceKind>('dinnerware')
  let selectedDinnerwareId = $state<string>('')
  let notes = $state('')

  let analyzing = $state(false)
  let saving = $state(false)
  let errorMsg = $state<string | null>(null)
  let analysisSummary = $state<string | null>(null)
  let mealTitle = $state('')
  let groupingMode = $state<'meal' | 'separate'>('meal')
  let detectedItems = $state<VisionDetectedItem[]>([])
  let analyzeSeq = 0
  let saveSeq = 0
  let fileReadSeq = 0

  const dinnerwareOptions = $derived<SelectOption[]>(
    dinnerwareProfiles.map((dish) => ({
      value: dish.id,
      label: `${dish.name} (${dish.diameterCm}cm)`,
    })),
  )

  $effect(() => {
    if (dinnerwareProfiles.length > 0 && !dinnerwareProfiles.some((d) => d.id === selectedDinnerwareId)) {
      selectedDinnerwareId = dinnerwareProfiles[0]!.id
    }
  })

  $effect(() => {
    if (!open) {
      untrack(() => resetState())
    }
  })

  const SCALE_OPTIONS: ReadonlyArray<{ id: ScaleReferenceKind; label: string; hint: string }> = [
    { id: 'dinnerware', label: 'My Plate', hint: 'Saved size' },
    { id: 'standard_fork', label: 'Fork', hint: '19 cm' },
    { id: 'ruler_cm', label: 'Ruler (cm)', hint: 'Exact scale' },
    { id: 'ruler_in', label: 'Ruler (in)', hint: 'Inches' },
    { id: 'credit_card', label: 'Card', hint: '8.56 cm' },
    { id: 'kitchen_scale_readout', label: 'Scale LCD', hint: 'Reads grams' },
    { id: 'none', label: 'No Ref', hint: 'Visual est.' },
  ]

  function resetState() {
    analyzeSeq++
    saveSeq++
    fileReadSeq++
    previewDataUrl = null
    imageBase64 = null
    errorMsg = null
    analysisSummary = null
    mealTitle = ''
    groupingMode = 'meal'
    detectedItems = []
    notes = ''
    analyzing = false
    saving = false
  }

  function handleClose() {
    resetState()
    onclose()
  }

  function compressAndReadImage(file: File): Promise<{ dataUrl: string; base64: string; mimeType: string }> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onerror = () => reject(new Error('Could not read photo'))
      reader.onload = () => {
        const result = String(reader.result ?? '')
        const img = new Image()
        img.onerror = () => {
          const comma = result.indexOf(',')
          resolve({
            dataUrl: result,
            base64: comma >= 0 ? result.slice(comma + 1) : result,
            mimeType: file.type || 'image/jpeg',
          })
        }
        img.onload = () => {
          const maxDim = 1280
          const scale = Math.min(1, maxDim / Math.max(img.width, img.height))
          const canvas = document.createElement('canvas')
          canvas.width = Math.max(1, Math.round(img.width * scale))
          canvas.height = Math.max(1, Math.round(img.height * scale))
          const ctx = canvas.getContext('2d')
          if (!ctx) {
            const comma = result.indexOf(',')
            resolve({
              dataUrl: result,
              base64: comma >= 0 ? result.slice(comma + 1) : result,
              mimeType: file.type || 'image/jpeg',
            })
            return
          }
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
          const compressed = canvas.toDataURL('image/jpeg', 0.84)
          const comma = compressed.indexOf(',')
          resolve({
            dataUrl: compressed,
            base64: comma >= 0 ? compressed.slice(comma + 1) : compressed,
            mimeType: 'image/jpeg',
          })
        }
        img.src = result
      }
      reader.readAsDataURL(file)
    })
  }

  async function handleFileChange(e: Event) {
    const target = e.currentTarget as HTMLInputElement
    const file = target.files?.[0]
    target.value = ''
    if (!file) return
    const myFileSeq = ++fileReadSeq
    analyzeSeq++
    saveSeq++
    analyzing = false
    saving = false
    previewDataUrl = null
    imageBase64 = null
    errorMsg = null
    detectedItems = []
    analysisSummary = null
    try {
      const img = await compressAndReadImage(file)
      if (!open || myFileSeq !== fileReadSeq) return
      previewDataUrl = img.dataUrl
      imageBase64 = img.base64
      imageMime = img.mimeType
    } catch (err) {
      if (!open || myFileSeq !== fileReadSeq) return
      errorMsg = err instanceof Error ? err.message : 'Failed to load photo'
    }
  }

  async function runCalibrationAnalysis() {
    if (!imageBase64 || analyzing || saving) return
    const myAnalyzeSeq = ++analyzeSeq
    analyzing = true
    errorMsg = null
    detectedItems = []
    analysisSummary = null
    mealTitle = ''
    try {
      const res = await analyzePlatePhotoBreakdown({
        imageBase64,
        mimeType: imageMime,
        dinnerwareId: selectedScale === 'dinnerware' ? selectedDinnerwareId || undefined : undefined,
        scaleReference: selectedScale,
        notes: notes.trim() || undefined,
        memberId: memberId ?? undefined,
      })
      if (!open || myAnalyzeSeq !== analyzeSeq) return
      if (!res.ok && res.components.length === 0) {
        errorMsg =
          res.error ??
          'Could not analyze this photo right now. Check Settings › Family AI Providers, or save it as a quick meal log below.'
        return
      }
      analysisSummary = res.calibrationSummary ?? res.summary ?? null
      mealTitle = res.mealTitle
      groupingMode = res.components.length > 1 ? res.recommendedGrouping : 'separate'
      detectedItems = res.components.map((comp, idx) => {
        const g = Math.max(1, comp.grams || 100)
        return {
          id: `vision-${idx}-${comp.name}`,
          name: comp.name,
          canonicalKey: comp.canonicalKey,
          rawText: comp.rawText,
          quantity: comp.quantity,
          unit: comp.unit,
          estimatedGrams: Math.round(g),
          calories: Math.round(comp.calories),
          proteinG: comp.proteinG,
          carbsG: comp.carbsG,
          fatG: comp.fatG,
          fiberG: comp.fiberG,
          sugarG: comp.sugarG,
          addedSugarG: comp.addedSugarG,
          saturatedFatG: comp.saturatedFatG,
          sodiumMg: comp.sodiumMg,
          cholesterolMg: comp.cholesterolMg,
          confidence: comp.confidence ?? 'medium',
          matchConfidence: comp.matchConfidence,
          isAmbiguous: comp.isAmbiguous,
          isStandaloneSideOrDrink: comp.isStandaloneSideOrDrink,
          productId: comp.productId,
          notes: comp.notes ?? undefined,
          selected: true,
          calPerG: comp.calories / g,
          proteinPerG: comp.proteinG / g,
          carbsPerG: comp.carbsG / g,
          fatPerG: comp.fatG / g,
          fiberPerG: comp.fiberG / g,
        }
      })
      if (detectedItems.length === 0) {
        errorMsg =
          'No foods detected in this photo. Try adding brief notes or saving it for background nutrition lookup.'
      }
    } catch (err) {
      if (!open || myAnalyzeSeq !== analyzeSeq) return
      errorMsg =
        err instanceof Error
          ? err.message
          : 'Could not analyze this photo right now. Check Settings › Family AI Providers, or save it as a quick meal log below.'
    } finally {
      if (myAnalyzeSeq === analyzeSeq) {
        analyzing = false
      }
    }
  }

  function adjustItemGrams(itemId: string, nextGrams: number) {
    const safe = Math.max(5, Math.min(2000, Math.round(nextGrams)))
    detectedItems = detectedItems.map((item) => {
      if (item.id !== itemId) return item
      return {
        ...item,
        estimatedGrams: safe,
        calories: Math.round(item.calPerG * safe),
        proteinG: Math.round(item.proteinPerG * safe * 10) / 10,
        carbsG: Math.round(item.carbsPerG * safe * 10) / 10,
        fatG: Math.round(item.fatPerG * safe * 10) / 10,
        fiberG: Math.round(item.fiberPerG * safe * 10) / 10,
      }
    })
  }

  function toggleItem(itemId: string) {
    detectedItems = detectedItems.map((item) =>
      item.id === itemId ? { ...item, selected: !item.selected } : item,
    )
  }

  const selectedDetected = $derived(detectedItems.filter((i) => i.selected))
  const totalPreviewCal = $derived(selectedDetected.reduce((sum, i) => sum + i.calories, 0))

  async function logDetectedItems() {
    if (saving || analyzing || !selectedDetected.length) return
    const mySaveSeq = ++saveSeq
    saving = true
    errorMsg = null
    const logged: FoodLogItem[] = []
    try {
      const logAsSingleMeal = groupingMode === 'meal' && selectedDetected.length > 1

      if (logAsSingleMeal) {
        const finalTitle =
          mealTitle.trim() || selectedDetected.map((i) => i.name).slice(0, 2).join(' & ')
        const res = await createMealOrProductLog({
          memberId: memberId ?? undefined,
          logDate,
          mealSlot,
          entryKind: 'meal',
          title: finalTitle,
          rawInputText:
            notes.trim() || `Plate photo: ${selectedDetected.map((i) => i.name).join(', ')}`,
          captureMethod: 'photo',
          servings: 1,
          items: selectedDetected.map((item) => ({
            productId: item.productId ?? null,
            name: item.name,
            canonicalKey: item.canonicalKey ?? null,
            rawText: item.rawText ?? `${item.estimatedGrams}g ${item.name}`,
            quantity: item.quantity ?? 1,
            unit: item.unit ?? 'serving',
            servings: 1,
            grams: item.estimatedGrams,
            calories: item.calories,
            proteinG: item.proteinG,
            carbsG: item.carbsG,
            fatG: item.fatG,
            fiberG: item.fiberG,
            sugarG: item.sugarG ?? 0,
            addedSugarG: item.addedSugarG ?? 0,
            saturatedFatG: item.saturatedFatG ?? 0,
            sodiumMg: item.sodiumMg ?? 0,
            cholesterolMg: item.cholesterolMg ?? 0,
            enrichmentStatus: item.productId ? 'verified' : 'estimated',
            matchConfidence: item.matchConfidence ?? (item.productId ? 'high' : 'medium'),
            isAmbiguous: Boolean(item.isAmbiguous),
            notes: item.notes ?? null,
          })),
        })
        if (res.log) logged.push(res.log)
      } else {
        const captureGroupId = selectedDetected.length > 1 ? crypto.randomUUID() : null
        for (let idx = 0; idx < selectedDetected.length; idx++) {
          const item = selectedDetected[idx]!
          if (!open || mySaveSeq !== saveSeq) return
          const res = await createMealOrProductLog({
            memberId: memberId ?? undefined,
            logDate,
            mealSlot,
            productId: item.productId ?? null,
            captureGroupId,
            captureGroupIndex: captureGroupId ? idx : null,
            entryKind: item.productId ? 'product' : 'quick_manual',
            title: item.name,
            rawInputText: notes.trim() || `${item.name} (${item.estimatedGrams}g from plate photo)`,
            captureMethod: 'photo',
            enqueueSolidify: false,
            servings: 1,
            grams: item.estimatedGrams,
            calories: item.calories,
            proteinG: item.proteinG,
            carbsG: item.carbsG,
            fatG: item.fatG,
            fiberG: item.fiberG,
            sugarG: item.sugarG ?? 0,
            addedSugarG: item.addedSugarG ?? 0,
            saturatedFatG: item.saturatedFatG ?? 0,
            sodiumMg: item.sodiumMg ?? 0,
            cholesterolMg: item.cholesterolMg ?? 0,
          })
          if (res.log) logged.push(res.log)
        }
      }
      if (!open || mySaveSeq !== saveSeq) return
      if (logged.length > 0) {
        onlogged(logged)
        resetState()
        onclose()
      } else {
        errorMsg = 'Could not save plate items. Please make sure you are signed in.'
      }
    } catch (err) {
      if (!open || mySaveSeq !== saveSeq) return
      errorMsg = err instanceof Error ? err.message : 'Could not save plate items.'
    } finally {
      if (mySaveSeq === saveSeq) {
        saving = false
      }
    }
  }

  async function queuePhotoAsSolidify() {
    if (saving || analyzing) return
    const mySaveSeq = ++saveSeq
    saving = true
    errorMsg = null
    const desc = notes.trim() || 'Meal photo capture'
    try {
      const res = await createFoodLog({
        memberId: memberId ?? undefined,
        logDate,
        mealSlot,
        title: desc,
        rawInputText: `${desc} [scale: ${selectedScale}]`,
        captureMethod: 'photo',
        enqueueSolidify: true,
        servings: 1,
      })
      if (!open || mySaveSeq !== saveSeq) return
      if (res.log) {
        onlogged([res.log])
        resetState()
        onclose()
      } else {
        errorMsg = res.error ?? 'Failed to save photo log.'
      }
    } catch (err) {
      if (!open || mySaveSeq !== saveSeq) return
      errorMsg = err instanceof Error ? err.message : 'Failed to save photo log.'
    } finally {
      if (mySaveSeq === saveSeq) {
        saving = false
      }
    }
  }
</script>

<Sheet
  {open}
  title="Snap Plate Photo"
  description="Scale-calibrated portion sizing"
  onclose={handleClose}
  bodyClass="space-y-4"
>
  <!-- Meal Slot Selector -->
  <div class="flex flex-wrap items-center gap-1.5">
    {#each MEAL_SLOTS as slot (slot.id)}
      <button
        type="button"
        aria-pressed={mealSlot === slot.id}
        onclick={() => (mealSlot = slot.id)}
        class={`min-h-10 rounded-full px-3.5 text-xs font-medium border transition cursor-pointer ${
          mealSlot === slot.id
            ? 'bg-primary text-primary-fg border-primary'
            : 'bg-surface-raised text-muted border-border hover:text-fg'
        }`}
      >
        {slot.label}
      </button>
    {/each}
  </div>

  <!-- Camera Input -->
  <input
    bind:this={fileInputEl}
    type="file"
    accept="image/*"
    capture="environment"
    onchange={handleFileChange}
    class="hidden"
  />

  {#if previewDataUrl}
    <div class="relative overflow-hidden rounded-2xl border border-border bg-surface-raised">
      <img src={previewDataUrl} alt="Captured meal plate" class="max-h-56 w-full object-cover" />
      <div class="absolute top-2 right-2 flex gap-1.5">
        <Button size="sm" variant="secondary" disabled={saving} onclick={() => fileInputEl?.click()}>
          <Camera class="h-3.5 w-3.5" /> Retake
        </Button>
      </div>
    </div>
  {:else}
    <button
      type="button"
      onclick={() => fileInputEl?.click()}
      class="w-full rounded-2xl border-2 border-dashed border-input bg-surface-raised py-10 px-4 flex flex-col items-center justify-center gap-2 text-center hover:border-primary hover:bg-hover transition cursor-pointer"
    >
      <span class="inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/15 text-primary">
        <Camera class="h-7 w-7" />
      </span>
      <span class="text-sm font-semibold text-fg">Tap to Open Camera</span>
      <span class="text-xs text-muted">Place plate, fork, or ruler in frame for gram accuracy</span>
    </button>
  {/if}

  <!-- 1-Tap Scale Reference Picker -->
  <div class="space-y-2">
    <div class="flex items-center justify-between gap-2">
      <span class="text-xs font-semibold text-fg flex items-center gap-1.5">
        <Ruler class="h-3.5 w-3.5 text-primary" /> Scale Reference
      </span>
      <span class="text-[11px] text-muted">1-tap calibration</span>
    </div>
    <div class="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
      {#each SCALE_OPTIONS as opt (opt.id)}
        <button
          type="button"
          aria-pressed={selectedScale === opt.id}
          onclick={() => (selectedScale = opt.id)}
          class={`rounded-xl border px-2.5 py-2 text-left transition cursor-pointer min-w-0 ${
            selectedScale === opt.id
              ? 'border-primary bg-sidebar-accent text-sidebar-accent-fg'
              : 'border-border bg-surface-raised text-fg hover:bg-hover'
          }`}
        >
          <div class="flex items-center gap-1 text-xs font-semibold leading-tight">
            {#if opt.id === 'dinnerware'}
              <Utensils class="h-3 w-3 shrink-0" />
            {:else if opt.id === 'credit_card'}
              <CreditCard class="h-3 w-3 shrink-0" />
            {:else if opt.id === 'kitchen_scale_readout'}
              <Scale class="h-3 w-3 shrink-0" />
            {:else}
              <Ruler class="h-3 w-3 shrink-0" />
            {/if}
            <span class="truncate">{opt.label}</span>
          </div>
          <p class="mt-0.5 text-[10px] opacity-80 truncate">{opt.hint}</p>
        </button>
      {/each}
    </div>

    {#if selectedScale === 'dinnerware' && dinnerwareOptions.length > 0}
      <div class="pt-1 space-y-1">
        <span class="text-[11px] font-medium text-muted">Dinnerware profile</span>
        <Select
          bind:value={selectedDinnerwareId}
          items={dinnerwareOptions}
          ariaLabel="Dinnerware profile"
        />
      </div>
    {/if}
  </div>

  <!-- Optional Voice Notes -->
  <div class="space-y-1.5">
    <label class="text-xs font-semibold text-fg" for="mobile-photo-notes">Optional Context (oil, sauces, brand)</label>
    <VoiceInput
      id="mobile-photo-notes"
      bind:value={notes}
      sttReady={effectiveSttReady}
      disabledReason="Dictation requires an enabled, verified speech-to-text provider in Settings › Family AI Providers"
      placeholder="e.g. air-fried chicken thighs, 1 tbsp butter, jasmine rice..."
    />
  </div>

  {#if errorMsg}
    <div class="rounded-xl border border-warning/40 bg-warning/10 p-3 text-xs text-fg space-y-2 break-words">
      <p>{errorMsg}</p>
      {#if previewDataUrl}
        <Button size="sm" variant="secondary" onclick={queuePhotoAsSolidify} disabled={saving || analyzing}>
          <Sparkles class="h-3.5 w-3.5" /> Save & Look Up Nutrition Later
        </Button>
      {/if}
    </div>
  {/if}

  {#if detectedItems.length > 0}
    <div class="space-y-2.5">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="text-xs font-semibold text-fg">Detected Items ({selectedDetected.length})</span>
        {#if !shell.isPediatric}
          <Badge tone="primary" class="tabular-nums">{totalPreviewCal} kcal total</Badge>
        {/if}
      </div>
      {#if analysisSummary}
        <p class="text-xs text-muted break-words">{analysisSummary}</p>
      {/if}

      {#if selectedDetected.length > 1}
        <div class="rounded-xl border border-primary/30 bg-sidebar-accent/35 p-2.5 space-y-2">
          <div class="grid grid-cols-2 gap-1.5" role="radiogroup" aria-label="Plate grouping">
            <button
              type="button"
              role="radio"
              aria-checked={groupingMode === 'meal'}
              onclick={() => (groupingMode = 'meal')}
              class={`inline-flex min-h-10 items-center justify-center gap-1 rounded-lg border px-2 text-[11px] font-semibold transition cursor-pointer ${
                groupingMode === 'meal'
                  ? 'border-primary bg-primary text-primary-fg shadow-xs'
                  : 'border-border bg-surface text-muted hover:text-fg'
              }`}
            >
              <Layers class="h-3.5 w-3.5 shrink-0" />
              1 Meal ({selectedDetected.length})
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={groupingMode === 'separate'}
              onclick={() => (groupingMode = 'separate')}
              class={`inline-flex min-h-10 items-center justify-center gap-1 rounded-lg border px-2 text-[11px] font-semibold transition cursor-pointer ${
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
            <input
              type="text"
              aria-label="Meal title"
              bind:value={mealTitle}
              placeholder="Meal name (e.g. Grilled Chicken Plate)"
              class="h-10 w-full rounded-lg border border-input bg-surface px-2.5 text-xs font-medium text-fg focus:border-primary focus:outline-none"
            />
          {/if}
        </div>
      {/if}

      <div class="space-y-2">
        {#each detectedItems as item (item.id)}
          <div class={`rounded-xl border p-3 transition ${item.selected ? 'border-primary/50 bg-surface-raised' : 'border-border bg-bg opacity-60'}`}>
            <div class="flex items-start justify-between gap-2">
              <button
                type="button"
                aria-pressed={item.selected}
                onclick={() => toggleItem(item.id)}
                class="flex items-start gap-2.5 text-left min-w-0 flex-1 cursor-pointer"
              >
                <span
                  class={`mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md border ${
                    item.selected ? 'bg-primary border-primary text-primary-fg' : 'border-input bg-surface'
                  }`}
                >
                  {#if item.selected}<Check class="h-3.5 w-3.5" />{/if}
                </span>
                <div class="min-w-0 flex-1">
                  <p class="text-sm font-semibold text-fg leading-snug break-words">{item.name}</p>
                  <p class="text-[11px] text-muted tabular-nums">
                    {item.calories} kcal · P {item.proteinG}g · C {item.carbsG}g · F {item.fatG}g
                  </p>
                </div>
              </button>
              {#if item.confidence}
                <Badge tone={item.confidence === 'high' ? 'success' : item.confidence === 'medium' ? 'warning' : 'neutral'} class="shrink-0">
                  {item.confidence}
                </Badge>
              {/if}
            </div>

            <!-- Gram stepper & slider -->
            <div class="mt-2.5 flex items-center gap-2">
              <button
                type="button"
                onclick={() => adjustItemGrams(item.id, item.estimatedGrams - 15)}
                class="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-border bg-surface text-fg hover:bg-hover cursor-pointer"
                aria-label="Decrease grams"
              >
                <Minus class="h-3.5 w-3.5" />
              </button>
              <input
                type="range"
                min="10"
                max="600"
                step="5"
                value={item.estimatedGrams}
                oninput={(e) => adjustItemGrams(item.id, Number((e.currentTarget as HTMLInputElement).value))}
                class="min-w-0 flex-1 accent-primary cursor-pointer"
              />
              <button
                type="button"
                onclick={() => adjustItemGrams(item.id, item.estimatedGrams + 15)}
                class="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-border bg-surface text-fg hover:bg-hover cursor-pointer"
                aria-label="Increase grams"
              >
                <Plus class="h-3.5 w-3.5" />
              </button>
              <span class="w-12 shrink-0 text-right text-xs font-bold text-fg tabular-nums">{item.estimatedGrams}g</span>
            </div>
          </div>
        {/each}
      </div>
    </div>
  {/if}

  {#snippet footer()}
    {#if detectedItems.length === 0}
      <Button
        class="w-full h-12 text-sm"
        variant="primary"
        disabled={!imageBase64 || analyzing || saving}
        onclick={runCalibrationAnalysis}
      >
        {#if analyzing}
          <Loader2 class="h-4 w-4 animate-spin" /> Calibrating Plate...
        {:else}
          <Sparkles class="h-4 w-4" /> Analyze Plate Portions
        {/if}
      </Button>
    {:else}
      <div class="flex w-full gap-2">
        <Button variant="secondary" class="h-12" disabled={saving} onclick={() => (detectedItems = [])}>
          Re-scan
        </Button>
        <Button
          variant="primary"
          class="flex-1 h-12 text-sm"
          disabled={saving || selectedDetected.length === 0}
          onclick={logDetectedItems}
        >
          {#if saving}
            <Loader2 class="h-4 w-4 animate-spin" /> Logging...
          {:else if groupingMode === 'meal' && selectedDetected.length > 1}
            <Check class="h-4 w-4" /> Log 1 Meal ({selectedDetected.length}){!shell.isPediatric ? ` · ${totalPreviewCal} kcal` : ''}
          {:else}
            <Check class="h-4 w-4" /> Log {selectedDetected.length} Item{selectedDetected.length === 1 ? '' : 's'}{!shell.isPediatric ? ` (${totalPreviewCal} kcal)` : ''}
          {/if}
        </Button>
      </div>
    {/if}
  {/snippet}
</Sheet>
