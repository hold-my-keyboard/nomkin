<script lang="ts">
  import { onDestroy, untrack } from 'svelte'
  import { Camera, Check, Loader2, Search, StopCircle } from '@lucide/svelte'
  import { Badge, Button, ProductCard, Sheet } from '@meal-plan/ui'
  import { createFoodLog, MEAL_SLOTS } from '../_lib/api'
  import { lookupMobileBarcode } from './product-api'
  import type { FoodLogItem, MealSlot, ProductCardData } from '../_lib/types'
  import {
    computeTotalsFromPerServing,
    formatTotalBanner,
    normalizeServings,
    type ServingMacros,
  } from '$lib/client/log-math'
  import ProductThumb, { productImageUrl, productServingGrams } from './ProductThumb.svelte'
  import ServingsPicker from './ServingsPicker.svelte'

  interface Props {
    open: boolean
    logDate: string
    memberId: string | null
    mealSlot: MealSlot
    onclose: () => void
    onlogged: (log: FoodLogItem) => void
  }

  let { open, logDate, memberId, mealSlot = $bindable(), onclose, onlogged }: Props = $props()

  let upcInput = $state('')
  let loading = $state(false)
  let saving = $state(false)
  let errorMsg = $state<string | null>(null)
  let foundProduct = $state<ProductCardData | null>(null)
  let sourceLabel = $state<string | null>(null)
  let servings = $state(1)

  let scanningCamera = $state(false)
  let cameraNotice = $state<string | null>(null)
  let videoEl = $state<HTMLVideoElement | null>(null)
  let mediaStream: MediaStream | null = null
  let scanFrameId = 0
  let lookupSeq = 0
  let saveSeq = 0
  let cameraSeq = 0

  function perServingOf(prod: ProductCardData): ServingMacros {
    return computeTotalsFromPerServing(
      {
        calories: prod.calories,
        proteinG: prod.proteinG,
        carbsG: prod.carbsG,
        fatG: prod.fatG,
        fiberG: prod.fiberG,
        addedSugarG: prod.addedSugarG,
        sodiumMg: prod.sodiumMg,
        grams: productServingGrams(prod),
      },
      1,
    )
  }

  const foundTotals = $derived(
    foundProduct ? computeTotalsFromPerServing(perServingOf(foundProduct), servings) : null,
  )
  const foundBanner = $derived(
    foundProduct && foundTotals
      ? formatTotalBanner(foundProduct.calories, normalizeServings(servings), foundTotals)
      : '',
  )

  function stopCamera() {
    if (scanFrameId) {
      cancelAnimationFrame(scanFrameId)
      scanFrameId = 0
    }
    if (mediaStream) {
      mediaStream.getTracks().forEach((t) => t.stop())
      mediaStream = null
    }
    if (videoEl) {
      videoEl.srcObject = null
    }
    scanningCamera = false
  }

  function resetState() {
    lookupSeq++
    saveSeq++
    cameraSeq++
    stopCamera()
    upcInput = ''
    loading = false
    saving = false
    errorMsg = null
    foundProduct = null
    sourceLabel = null
    cameraNotice = null
    servings = 1
  }

  function handleClose() {
    resetState()
    onclose()
  }

  onDestroy(() => {
    stopCamera()
  })

  $effect(() => {
    if (!open) {
      untrack(() => resetState())
    }
  })

  async function startCameraScanner() {
    const myCameraSeq = ++cameraSeq
    cameraNotice = null
    errorMsg = null
    const BarcodeDetectorCtor = (
      window as unknown as {
        BarcodeDetector?: new (opts?: { formats?: string[] }) => {
          detect: (source: HTMLVideoElement) => Promise<Array<{ rawValue?: string }>>
        }
      }
    ).BarcodeDetector

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      cameraNotice = 'Camera unavailable in this browser context. Enter the UPC digits below.'
      return
    }
    if (!BarcodeDetectorCtor) {
      cameraNotice = 'Live camera barcode scanning is not supported in this browser — type or paste the UPC digits below.'
      return
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
        audio: false,
      })
      if (!open || myCameraSeq !== cameraSeq) {
        stream.getTracks().forEach((t) => t.stop())
        stopCamera()
        return
      }
      mediaStream = stream
      scanningCamera = true
      await new Promise((r) => setTimeout(r, 60))
      if (!open || myCameraSeq !== cameraSeq) {
        stopCamera()
        return
      }
      if (videoEl) {
        videoEl.srcObject = stream
        await videoEl.play()
        if (!open || myCameraSeq !== cameraSeq) {
          stopCamera()
          return
        }
      }
      const detector = new BarcodeDetectorCtor({
        formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128'],
      })

      const loop = async () => {
        if (!open || myCameraSeq !== cameraSeq || !scanningCamera || !videoEl) return
        try {
          const codes = await detector.detect(videoEl)
          if (!open || myCameraSeq !== cameraSeq) return
          const raw = codes[0]?.rawValue?.trim()
          if (raw) {
            upcInput = raw
            stopCamera()
            await handleLookup(raw)
            return
          }
        } catch {
          // frame not ready yet
        }
        if (open && myCameraSeq === cameraSeq && scanningCamera) {
          scanFrameId = requestAnimationFrame(() => {
            void loop()
          })
        }
      }
      void loop()
    } catch {
      stopCamera()
      if (!open || myCameraSeq !== cameraSeq) return
      cameraNotice = 'Could not access rear camera. Enter UPC digits manually below.'
    }
  }

  async function handleLookup(codeOverride?: string) {
    const code = (codeOverride ?? upcInput).trim()
    if (!code) return
    const myLookupSeq = ++lookupSeq
    loading = true
    errorMsg = null
    foundProduct = null
    sourceLabel = null
    try {
      const res = await lookupMobileBarcode(code)
      if (!open || myLookupSeq !== lookupSeq) return
      if (!res.product) {
        errorMsg = res.error ?? `No match for UPC ${code}`
        return
      }
      foundProduct = res.product
      sourceLabel = res.source ?? null
      servings = 1
    } catch (err) {
      if (!open || myLookupSeq !== lookupSeq) return
      errorMsg = err instanceof Error ? err.message : `No match for UPC ${code}`
    } finally {
      if (myLookupSeq === lookupSeq) {
        loading = false
      }
    }
  }

  async function logFoundProduct(prod: ProductCardData) {
    const mySaveSeq = ++saveSeq
    saving = true
    errorMsg = null
    const srv = normalizeServings(servings)
    // Rows store TOTALS: per-serving product values × servings.
    const totals = computeTotalsFromPerServing(perServingOf(prod), srv)
    try {
      const res = await createFoodLog({
        memberId: memberId ?? undefined,
        logDate,
        mealSlot,
        productId: prod.id,
        title: prod.brand ? `${prod.brand} ${prod.name}` : prod.name,
        rawInputText: `UPC ${prod.upc ?? upcInput}`,
        captureMethod: 'barcode',
        enqueueSolidify: false,
        servings: srv,
        grams: totals.grams,
        calories: totals.calories,
        proteinG: totals.proteinG,
        carbsG: totals.carbsG,
        fatG: totals.fatG,
        fiberG: totals.fiberG,
        addedSugarG: totals.addedSugarG,
        sodiumMg: totals.sodiumMg,
      })
      if (!open || mySaveSeq !== saveSeq) return
      if (res.log) {
        onlogged(res.log)
        handleClose()
      } else {
        errorMsg = res.error ?? 'Failed to log product.'
      }
    } catch (err) {
      if (!open || mySaveSeq !== saveSeq) return
      errorMsg = err instanceof Error ? err.message : 'Failed to log product.'
    } finally {
      if (mySaveSeq === saveSeq) {
        saving = false
      }
    }
  }
</script>

<Sheet
  {open}
  title="Barcode / UPC Lookup"
  description="Checks your catalog and product database"
  onclose={handleClose}
  bodyClass="space-y-4"
>
  <!-- Slot Chips -->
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

  {#if scanningCamera}
    <div class="relative overflow-hidden rounded-2xl border border-primary bg-bg">
      <video bind:this={videoEl} playsinline muted class="h-52 w-full object-cover"></video>
      <div class="pointer-events-none absolute inset-x-8 top-1/2 -translate-y-1/2 h-14 rounded-xl border-2 border-primary"></div>
      <div class="absolute bottom-2 inset-x-2 flex justify-center">
        <Button size="sm" variant="danger" class="h-10" onclick={stopCamera}>
          <StopCircle class="h-3.5 w-3.5" /> Stop Camera
        </Button>
      </div>
    </div>
  {:else}
    <Button variant="secondary" class="w-full h-11" onclick={startCameraScanner}>
      <Camera class="h-4 w-4 text-primary" /> Scan Barcode with Camera
    </Button>
  {/if}

  {#if cameraNotice}
    <p class="text-xs text-muted rounded-xl border border-border bg-surface-raised px-3 py-2 break-words">{cameraNotice}</p>
  {/if}

  <!-- Manual UPC Form -->
  <form
    class="flex gap-2"
    onsubmit={(e) => {
      e.preventDefault()
      void handleLookup()
    }}
  >
    <input
      type="text"
      inputmode="numeric"
      bind:value={upcInput}
      placeholder="Enter UPC / EAN (e.g. 0811620021456)"
      class="min-w-0 flex-1 h-11 rounded-xl border border-input bg-surface-raised px-3 text-sm text-fg placeholder:text-muted focus:border-primary focus:outline-none tabular-nums"
    />
    <Button type="submit" variant="primary" class="h-11 px-4 shrink-0" disabled={loading || !upcInput.trim()}>
      {#if loading}
        <Loader2 class="h-4 w-4 animate-spin" />
      {:else}
        <Search class="h-4 w-4" /> Find
      {/if}
    </Button>
  </form>

  {#if errorMsg}
    <div class="rounded-xl border border-danger/30 bg-danger/10 p-3 text-xs text-danger break-words">
      {errorMsg}
    </div>
  {/if}

  {#if foundProduct}
    <div class="space-y-3">
      {#if sourceLabel}
        <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span class="text-muted">Matched product</span>
          <Badge tone="success">{sourceLabel}</Badge>
        </div>
      {/if}

      <div class="flex items-center gap-3 min-w-0">
        <ProductThumb src={productImageUrl(foundProduct)} alt={foundProduct.name} size="lg" />
        <div class="min-w-0 flex-1">
          {#if foundProduct.brand}
            <p class="text-[10px] font-semibold uppercase tracking-wide text-muted truncate">{foundProduct.brand}</p>
          {/if}
          <p class="text-sm font-semibold text-fg break-words">{foundProduct.name}</p>
          <p class="text-[11px] text-muted tabular-nums break-words">
            {foundProduct.servingSizeText} · {Math.round(foundProduct.calories)} kcal / serving
          </p>
        </div>
      </div>

      <ProductCard product={foundProduct} />

      <ServingsPicker bind:servings id="m-barcode-servings" label="Servings" />
      {#if foundBanner}
        <div class="rounded-xl border border-primary/40 bg-primary/10 p-3 text-xs font-semibold text-fg tabular-nums break-words" aria-live="polite">
          {foundBanner}
        </div>
      {/if}
    </div>
  {/if}

  {#snippet footer()}
    {#if foundProduct}
      <div class="w-full">
        <Button
          variant="primary"
          class="w-full h-12 text-sm"
          disabled={saving}
          onclick={() => foundProduct && logFoundProduct(foundProduct)}
        >
          {#if saving}
            <Loader2 class="h-4 w-4 animate-spin" /> Saving...
          {:else}
            <Check class="h-4 w-4" /> Log {foundTotals?.calories ?? Math.round(foundProduct.calories)} kcal ({servings}×) to {MEAL_SLOTS.find((s) => s.id === mealSlot)?.label}
          {/if}
        </Button>
      </div>
    {/if}
  {/snippet}
</Sheet>
