<script lang="ts">
  import {
    Badge,
    Button,
    Card,
    Dialog,
    Select,
    Switch,
    Tabs,
    VoiceInput,
    type SelectOption,
    type TabItem,
  } from '@meal-plan/ui'
  import {
    AlertTriangle,
    BookmarkPlus,
    CalendarPlus,
    CheckCircle2,
    ChefHat,
    Clock,
    Loader2,
    Minus,
    Package,
    Plus,
    Refrigerator,
    RefreshCw,
    Settings,
    ShoppingCart,
    Snowflake,
    Sparkles,
    Trash2,
  } from '@lucide/svelte'
  import {
    getPantryLocationLabel,
    isFrozenPantryLocation,
    type PantryLocationConfig,
  } from '@meal-plan/domain'
  import { api, type PantryItemDTO, type RecipeDTO, type ShoppingListDTO } from '$lib/client/api'
  import { appState, startOfWeekIso, todayIso } from '$lib/client/state.svelte'
  import MarkdownView from '$lib/components/MarkdownView.svelte'

  const ROLES: Array<{ id: PantryItemDTO['stockRole'] | 'all'; label: string; hint: string }> = [
    { id: 'all', label: 'All Stock Roles', hint: '' },
    { id: 'anchor', label: 'High-Satiety Anchor', hint: 'Lean proteins, yogurt, berries' },
    { id: 'flavor_multiplier', label: 'Flavor Multiplier', hint: 'Low-cal sauces, spices, citrus, salsas' },
    { id: 'smart_snack', label: 'Smart Snack Defense', hint: 'Popcorn, jerky, cottage cheese, fruit' },
    { id: 'staple', label: 'Staple', hint: 'Oats, rice, beans, oils, basics' },
  ]

  const MEAL_SLOT_OPTIONS: SelectOption[] = [
    { value: 'breakfast', label: 'Breakfast' },
    { value: 'lunch', label: 'Lunch' },
    { value: 'dinner', label: 'Dinner' },
    { value: 'snack', label: 'Snack' },
  ]

  const LOW_STOCK_PCT = 25
  const ALL_LOCATIONS_FILTER = '__all__'

  const ADD_ROLES: SelectOption[] = ROLES.filter((r) => r.id !== 'all').map((r) => ({
    value: r.id,
    label: r.label,
    description: r.hint,
  }))
  const ROLE_FILTER_OPTIONS: SelectOption[] = ROLES.map((r) => ({ value: r.id, label: r.label }))

  let items = $state<PantryItemDTO[]>([])
  let loading = $state(true)
  let enablingPantry = $state(false)
  let locationFilter = $state<string>(ALL_LOCATIONS_FILTER)
  let roleFilter = $state<PantryItemDTO['stockRole'] | 'all'>('all')

  const configuredLocations = $derived<PantryLocationConfig[]>(appState.pantryLocations)
  const displayLocations = $derived.by<PantryLocationConfig[]>(() => {
    const out: PantryLocationConfig[] = [...configuredLocations]
    const seen = new Set(out.map((l) => l.id))
    for (const item of items) {
      if (item.location && !seen.has(item.location)) {
        seen.add(item.location)
        out.push({
          id: item.location,
          label: getPantryLocationLabel(item.location, configuredLocations),
        })
      }
    }
    return out
  })
  const locationTabs = $derived<TabItem[]>([
    { value: ALL_LOCATIONS_FILTER, label: 'All Locations' },
    ...displayLocations.map((l) => ({ value: l.id, label: l.label })),
  ])
  const addLocations = $derived<SelectOption[]>(
    configuredLocations.map((l) => ({ value: l.id, label: l.label })),
  )

  // Quick add form
  let newName = $state('')
  let newLocation = $state<string>('fridge')

  $effect(() => {
    if (
      configuredLocations.length > 0 &&
      !configuredLocations.some((l) => l.id === newLocation)
    ) {
      newLocation = configuredLocations[0]!.id
    }
  })
  let newRole = $state<PantryItemDTO['stockRole']>('anchor')
  let newQty = $state('1')
  let newExpires = $state('')
  let newAutoRestock = $state(true)
  let adding = $state(false)

  // Low stock -> shopping list
  let sendingLowStock = $state(false)

  // AI: What Can I Cook?
  interface CookIdea {
    title: string
    summary: string
    prepMinutes: number | null
    cookMinutes: number | null
    servings: number
    caloriesPerServing: number | null
    proteinPerServingG: number | null
    carbsPerServingG: number | null
    fatPerServingG: number | null
    fiberPerServingG: number | null
    usesPantryItems: string[]
    missingIngredients: string[]
    ingredients: Array<{ name: string; amount: string }>
    steps: string[]
    kidFriendlyNote: string
  }
  interface IdeaState {
    savedRecipeId: string | null
    saving: boolean
    planning: boolean
    planned: boolean
    expanded: boolean
  }
  let cookOpen = $state(false)
  let cookLoading = $state(false)
  let cookError = $state<string | null>(null)
  let cookNotes = $state('')
  let cookIdeas = $state<CookIdea[]>([])
  let cookIdeaState = $state<IdeaState[]>([])
  let cookRawResponse = $state<string | null>(null)
  let cookProvider = $state<string | null>(null)
  let cookElapsed = $state(0)
  let cookConversationId = $state<string | null>(null)
  let planDate = $state(todayIso())
  let planSlot = $state<'breakfast' | 'lunch' | 'dinner' | 'snack'>('dinner')

  async function loadPantry() {
    if (!appState.pantryEnabled) {
      items = []
      loading = false
      return
    }
    loading = true
    try {
      items = await api.listPantry()
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Failed to load pantry', 'danger')
    } finally {
      loading = false
    }
  }

  async function enablePantryFromPage() {
    if (!appState.isHouseholdAdmin || enablingPantry) return
    enablingPantry = true
    try {
      await api.updateHousehold({ pantryEnabled: true })
      await appState.refreshSession()
      appState.pushToast('Digital Pantry enabled for your household!', 'success')
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not enable Digital Pantry', 'danger')
    } finally {
      enablingPantry = false
    }
  }

  let lastLoadedKey = ''
  $effect(() => {
    const key = `${appState.household?.id ?? ''}:${appState.pantryEnabled ? '1' : '0'}`
    if (appState.loadingSession) return
    if (key === lastLoadedKey) return
    lastLoadedKey = key
    if (appState.pantryEnabled) {
      void loadPantry()
    } else {
      items = []
      loading = false
    }
  })

  function daysUntilExpiry(iso: string | null): number | null {
    if (!iso) return null
    const diff = new Date(iso).getTime() - Date.now()
    return Math.ceil(diff / (1000 * 60 * 60 * 24))
  }

  const filteredItems = $derived(
    items.filter((item) => {
      if (locationFilter !== ALL_LOCATIONS_FILTER && item.location !== locationFilter) return false
      if (roleFilter !== 'all' && item.stockRole !== roleFilter) return false
      return true
    }),
  )

  const expiringSoonCount = $derived(
    items.filter((i) => {
      const d = daysUntilExpiry(i.expiresAt)
      return d !== null && d <= 5
    }).length,
  )

  const lowStockItems = $derived(items.filter((i) => i.percentRemaining <= LOW_STOCK_PCT))
  const lowStockCount = $derived(lowStockItems.length)

  async function addItem(name = newName) {
    const trimmed = name.trim()
    if (!trimmed) return
    adding = true
    try {
      await api.createPantryItem({
        name: trimmed,
        location: newLocation,
        stockRole: newRole,
        quantityText: newQty.trim() || '1',
        percentRemaining: 100,
        expiresAt: newExpires ? new Date(newExpires).toISOString() : null,
        autoRestock: newAutoRestock,
      })
      newName = ''
      newExpires = ''
      appState.pushToast(`Added "${trimmed}" to ${newLocation}`, 'success')
      await loadPantry()
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Failed to add pantry item', 'danger')
    } finally {
      adding = false
    }
  }

  async function updatePercent(item: PantryItemDTO, pct: number) {
    const next = Math.max(0, Math.min(100, Math.round(pct)))
    const prev = item.percentRemaining
    if (next === prev) return
    item.percentRemaining = next
    try {
      await api.updatePantryItem(item.id, { percentRemaining: next })
    } catch (err) {
      item.percentRemaining = prev
      appState.pushToast(err instanceof Error ? err.message : 'Could not update stock level', 'danger')
    }
  }

  /** Splits "2 tubs" into { count: 2, unit: "tubs" }; null when the text has no leading number. */
  function parseQuantity(text: string): { count: number; unit: string } | null {
    const m = /^\s*(\d+(?:\.\d+)?)\s*(.*)$/.exec(text ?? '')
    if (!m) return null
    return { count: Number(m[1]), unit: (m[2] ?? '').trim() }
  }

  async function adjustQuantity(item: PantryItemDTO, delta: number) {
    const parsed = parseQuantity(item.quantityText)
    if (!parsed) {
      // No numeric quantity — fall back to nudging the stock level.
      await updatePercent(item, item.percentRemaining + delta * 10)
      return
    }
    const nextCount = Math.max(0, Math.round((parsed.count + delta) * 100) / 100)
    if (nextCount === parsed.count) return
    const nextText = `${nextCount}${parsed.unit ? ` ${parsed.unit}` : ''}`
    const patch: Partial<PantryItemDTO> = { quantityText: nextText }
    if (nextCount === 0) patch.percentRemaining = 0
    else if (parsed.count === 0 || item.percentRemaining === 0) patch.percentRemaining = 100

    const prevText = item.quantityText
    const prevPct = item.percentRemaining
    item.quantityText = nextText
    if (patch.percentRemaining !== undefined) item.percentRemaining = patch.percentRemaining
    try {
      await api.updatePantryItem(item.id, patch)
    } catch (err) {
      item.quantityText = prevText
      item.percentRemaining = prevPct
      appState.pushToast(err instanceof Error ? err.message : 'Could not update quantity', 'danger')
    }
  }

  async function setAutoRestock(item: PantryItemDTO, next: boolean) {
    const prev = item.autoRestock
    item.autoRestock = next
    try {
      await api.updatePantryItem(item.id, { autoRestock: next })
      appState.pushToast(next ? `Auto-restock enabled for ${item.name}` : `Auto-restock disabled`, 'info', 2200)
    } catch (err) {
      item.autoRestock = prev
      appState.pushToast(err instanceof Error ? err.message : 'Update failed', 'danger')
    }
  }

  async function getOrCreateActiveList(): Promise<ShoppingListDTO> {
    const lists = await api.listShoppingLists()
    const existing = lists.find((l) => l.status === 'active') ?? lists[0]
    if (existing) return existing
    const created = await api.createShoppingList({ title: 'Weekly Family Haul', weekStartDate: startOfWeekIso(todayIso()) })
    return { ...created.list, items: created.list.items ?? [] }
  }

  async function addItemsToList(
    listId: string,
    payload: Array<{ name: string; quantity?: number; productId?: string | null; assignedStoreId?: string | null; notes?: string | null }>,
  ): Promise<number> {
    let added = 0
    for (let i = 0; i < payload.length; i += 100) {
      const chunk = payload.slice(i, i + 100)
      const res = await fetch(`/api/shopping-lists/${encodeURIComponent(listId)}/items`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: chunk.map((c) => ({ quantity: 1, ...c })) }),
      })
      const data = (await res.json().catch(() => ({}))) as { items?: unknown[]; error?: string }
      if (!res.ok) throw new Error(data.error ?? `Could not add items (${res.status})`)
      added += Array.isArray(data.items) ? data.items.length : chunk.length
    }
    return added
  }

  async function sendToShoppingList(item: PantryItemDTO) {
    try {
      const list = await getOrCreateActiveList()
      await api.addShoppingListItem(list.id, {
        name: item.name,
        quantity: 1,
        productId: item.productId,
        assignedStoreId: item.preferredStoreId,
      })
      appState.pushToast(`Added "${item.name}" to ${list.title}`, 'success')
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not add to list', 'danger')
    }
  }

  async function sendLowStockToList() {
    if (lowStockItems.length === 0) return
    sendingLowStock = true
    try {
      const list = await getOrCreateActiveList()
      const onList = new Set((list.items ?? []).filter((i) => !i.checked).map((i) => i.name.trim().toLowerCase()))
      const toAdd = lowStockItems.filter((i) => !onList.has(i.name.trim().toLowerCase()))
      const skipped = lowStockItems.length - toAdd.length
      if (toAdd.length === 0) {
        appState.pushToast(`All ${skipped} low-stock item${skipped === 1 ? ' is' : 's are'} already on "${list.title}"`, 'info')
        return
      }
      const added = await addItemsToList(
        list.id,
        toAdd.map((i) => ({
          name: i.name,
          quantity: 1,
          productId: i.productId,
          assignedStoreId: i.preferredStoreId,
          notes: `Pantry restock (${i.percentRemaining}% left)`,
        })),
      )
      appState.pushToast(
        `Added ${added} low-stock item${added === 1 ? '' : 's'} to "${list.title}"${skipped ? ` · ${skipped} already listed` : ''}`,
        'success',
      )
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not send low stock items', 'danger')
    } finally {
      sendingLowStock = false
    }
  }

  async function removeItem(id: string) {
    try {
      await api.deletePantryItem(id)
      items = items.filter((i) => i.id !== id)
      appState.pushToast('Removed pantry item', 'info')
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Delete failed', 'danger')
    }
  }

  function roleLabel(role: PantryItemDTO['stockRole']): string {
    return ROLES.find((r) => r.id === role)?.label ?? role
  }

  function roleTone(role: PantryItemDTO['stockRole']): 'success' | 'primary' | 'warning' | 'neutral' {
    if (role === 'anchor') return 'success'
    if (role === 'flavor_multiplier') return 'primary'
    if (role === 'smart_snack') return 'warning'
    return 'neutral'
  }

  /* ------------------------------------------------------------------------
   * AI: What Can I Cook?  (Kitchen Chat agent via POST /api/ai/chat)
   * ---------------------------------------------------------------------- */

  function buildCookPrompt(): string {
    const usable = items.filter((i) => i.percentRemaining > 0)
    const lines = usable.map((i) => {
      const d = daysUntilExpiry(i.expiresAt)
      const exp = d === null ? '' : d <= 0 ? ', EXPIRED/use today' : `, expires in ${d}d`
      return `- ${i.name} (${i.location}, qty ${i.quantityText}, ${i.percentRemaining}% left${exp})`
    })
    const kids = appState.members.some((m) => m.role === 'child')
    return [
      'WHAT CAN I COOK? Using ONLY the current household pantry inventory below (plus common basics like salt, pepper, oil, water), suggest 3-4 realistic meal ideas.',
      'Prioritize items that expire soonest. Keep it weeknight-friendly. Do NOT call log_food or save anything — just suggest.',
      kids ? 'The household includes kids: include a short kid-friendly plating note per idea.' : '',
      cookNotes.trim() ? `Extra request from the user: ${cookNotes.trim()}` : '',
      '',
      'Pantry inventory:',
      ...lines,
      '',
      'Respond with a single fenced ```json code block and nothing else, shaped exactly like:',
      '{"ideas":[{"title":"","summary":"","prepMinutes":10,"cookMinutes":20,"servings":4,"caloriesPerServing":0,"proteinPerServingG":0,"carbsPerServingG":0,"fatPerServingG":0,"fiberPerServingG":0,"usesPantryItems":[""],"missingIngredients":[""],"ingredients":[{"name":"","amount":""}],"steps":[""],"kidFriendlyNote":""}]}',
      'Use your best nutrition estimates per serving; use null when you truly cannot estimate.',
    ]
      .filter((l) => l !== '')
      .join('\n')
  }

  function num(v: unknown): number | null {
    const n = typeof v === 'string' ? Number(v) : v
    return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null
  }

  function str(v: unknown): string {
    return typeof v === 'string' ? v.trim() : ''
  }

  function strList(v: unknown): string[] {
    return Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean) : []
  }

  function parseCookIdeas(text: string): CookIdea[] {
    const candidates: string[] = []
    const fence = /```(?:json)?\s*([\s\S]*?)```/gi
    let m: RegExpExecArray | null
    while ((m = fence.exec(text))) if (m[1]) candidates.push(m[1])
    const first = text.indexOf('{')
    const last = text.lastIndexOf('}')
    if (first >= 0 && last > first) candidates.push(text.slice(first, last + 1))

    for (const c of candidates) {
      try {
        const parsed = JSON.parse(c.trim()) as unknown
        const rawIdeas = Array.isArray(parsed)
          ? parsed
          : parsed && typeof parsed === 'object' && Array.isArray((parsed as { ideas?: unknown }).ideas)
            ? ((parsed as { ideas: unknown[] }).ideas)
            : null
        if (!rawIdeas) continue
        const ideas = rawIdeas
          .filter((r): r is Record<string, unknown> => !!r && typeof r === 'object')
          .map((r) => ({
            title: str(r.title),
            summary: str(r.summary),
            prepMinutes: num(r.prepMinutes),
            cookMinutes: num(r.cookMinutes),
            servings: num(r.servings) || 4,
            caloriesPerServing: num(r.caloriesPerServing),
            proteinPerServingG: num(r.proteinPerServingG),
            carbsPerServingG: num(r.carbsPerServingG),
            fatPerServingG: num(r.fatPerServingG),
            fiberPerServingG: num(r.fiberPerServingG),
            usesPantryItems: strList(r.usesPantryItems),
            missingIngredients: strList(r.missingIngredients),
            ingredients: Array.isArray(r.ingredients)
              ? r.ingredients
                  .map((ing) =>
                    typeof ing === 'string'
                      ? { name: ing.trim(), amount: '' }
                      : ing && typeof ing === 'object'
                        ? { name: str((ing as Record<string, unknown>).name), amount: str((ing as Record<string, unknown>).amount) }
                        : { name: '', amount: '' },
                  )
                  .filter((ing) => ing.name)
              : [],
            steps: strList(r.steps),
            kidFriendlyNote: str(r.kidFriendlyNote),
          }))
          .filter((i) => i.title)
        if (ideas.length > 0) return ideas
      } catch {
        // try next candidate
      }
    }
    return []
  }

  async function askWhatCanICook() {
    cookOpen = true
    if (items.length === 0) {
      cookError = 'Your pantry is empty. Add a few items first so Kitchen AI has something to work with.'
      return
    }
    cookLoading = true
    cookError = null
    cookIdeas = []
    cookIdeaState = []
    cookRawResponse = null
    cookProvider = null
    cookElapsed = 0
    const started = Date.now()
    const timer = setInterval(() => (cookElapsed = Math.round((Date.now() - started) / 1000)), 1000)
    try {
      const res = await api.sendChatTurn({
        agentId: 'kitchen-chat',
        conversationId: cookConversationId,
        memberId: appState.activeMemberId,
        message: buildCookPrompt(),
      })
      if (!res.ok && res.error) throw new Error(res.error)
      cookConversationId = res.conversationId ?? cookConversationId
      cookProvider = [res.provider, res.model].filter(Boolean).join(' · ') || null
      const ideas = parseCookIdeas(res.response ?? '')
      cookIdeas = ideas
      cookIdeaState = ideas.map(() => ({ savedRecipeId: null, saving: false, planning: false, planned: false, expanded: false }))
      if (ideas.length === 0) {
        cookRawResponse = res.response?.trim() || null
        if (!cookRawResponse) cookError = 'Kitchen AI returned an empty response. Try again.'
      }
    } catch (err) {
      cookError = err instanceof Error ? err.message : 'Kitchen AI is unavailable right now.'
    } finally {
      clearInterval(timer)
      cookLoading = false
    }
  }

  function effortFor(idea: CookIdea): RecipeDTO['effortLevel'] {
    const total = (idea.prepMinutes ?? 0) + (idea.cookMinutes ?? 0)
    if (total > 0 && total <= 15) return 'quick_15'
    if (total <= 30) return 'weeknight_30'
    if (total <= 60) return 'batch_prep'
    return 'weekend'
  }

  async function saveIdeaAsRecipe(index: number): Promise<string | null> {
    const idea = cookIdeas[index]
    const st = cookIdeaState[index]
    if (!idea || !st) return null
    if (st.savedRecipeId) return st.savedRecipeId
    st.saving = true
    try {
      const tweaks: Record<string, string> = {}
      if (idea.kidFriendlyNote) tweaks.kid = idea.kidFriendlyNote
      const res = await api.createRecipe({
        title: idea.title,
        servings: idea.servings,
        prepMinutes: idea.prepMinutes !== null ? Math.round(idea.prepMinutes) : null,
        cookMinutes: idea.cookMinutes !== null ? Math.round(idea.cookMinutes) : null,
        effortLevel: effortFor(idea),
        ingredientsJson: idea.ingredients.map((i) => ({ name: i.name, amount: i.amount || '1' })),
        stepsJson: idea.steps,
        memberTweaksJson: tweaks,
        caloriesPerServing: idea.caloriesPerServing ?? 0,
        proteinPerServingG: idea.proteinPerServingG ?? 0,
        carbsPerServingG: idea.carbsPerServingG ?? 0,
        fatPerServingG: idea.fatPerServingG ?? 0,
        fiberPerServingG: idea.fiberPerServingG ?? 0,
      })
      st.savedRecipeId = res.recipe?.id ?? null
      appState.pushToast(`Saved "${idea.title}" to Cookbook`, 'success')
      return st.savedRecipeId
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not save recipe', 'danger')
      return null
    } finally {
      st.saving = false
    }
  }

  async function addIdeaToPlan(index: number) {
    const idea = cookIdeas[index]
    const st = cookIdeaState[index]
    if (!idea || !st) return
    st.planning = true
    try {
      const recipeId = st.savedRecipeId ?? (await saveIdeaAsRecipe(index))
      const memberPortionsJson: Record<string, number> = {}
      for (const m of appState.members) {
        memberPortionsJson[m.id] = m.role === 'child' ? 0.6 : m.role === 'owner' ? 1.2 : 1.0
      }
      await api.createMealPlanEntry({
        planDate,
        mealSlot: planSlot,
        title: idea.title,
        recipeId,
        notes: idea.usesPantryItems.length ? `Uses pantry: ${idea.usesPantryItems.join(', ')}` : null,
        memberPortionsJson,
      })
      st.planned = true
      appState.pushToast(`Planned "${idea.title}" for ${planSlot} on ${planDate}`, 'success')
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not add to meal plan', 'danger')
    } finally {
      st.planning = false
    }
  }

  async function addMissingToList(idea: CookIdea) {
    if (idea.missingIngredients.length === 0) return
    try {
      const list = await getOrCreateActiveList()
      const onList = new Set((list.items ?? []).filter((i) => !i.checked).map((i) => i.name.trim().toLowerCase()))
      const toAdd = idea.missingIngredients.filter((n) => !onList.has(n.toLowerCase()))
      if (toAdd.length === 0) {
        appState.pushToast('Missing ingredients are already on your list', 'info')
        return
      }
      const added = await addItemsToList(
        list.id,
        toAdd.map((name) => ({ name, notes: `For: ${idea.title}` })),
      )
      appState.pushToast(`Added ${added} ingredient${added === 1 ? '' : 's'} to "${list.title}"`, 'success')
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not add to list', 'danger')
    }
  }
</script>

{#if !appState.loadingSession && !appState.pantryEnabled}
  <Card>
    <div class="py-10 px-4 text-center max-w-md mx-auto space-y-3">
      <div class="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-sidebar-accent text-primary">
        <Package class="h-6 w-6" />
      </div>
      <div class="space-y-1">
        <h2 class="text-base font-bold text-fg">Digital Pantry is Off</h2>
        <p class="text-xs text-muted">
          Digital Pantry is an optional kitchen feature that starts disabled by default. Turn it on in
          <strong>Family &amp; Kitchen Settings</strong> to track fridge, freezer &amp; pantry inventory, expiry dates,
          pantry-ready recipes, and Cook Mode stock updates.
        </p>
      </div>
      <div class="flex flex-wrap items-center justify-center gap-2 pt-1">
        {#if appState.isHouseholdAdmin}
          <Button size="sm" variant="primary" disabled={enablingPantry} onclick={enablePantryFromPage}>
            {#if enablingPantry}
              <Loader2 class="h-3.5 w-3.5 animate-spin" /> Enabling...
            {:else}
              <Package class="h-3.5 w-3.5" /> Enable Digital Pantry
            {/if}
          </Button>
        {/if}
        <a
          href="/settings/family"
          class="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-surface-raised px-3 text-xs font-medium text-fg hover:bg-hover transition"
        >
          <Settings class="h-3.5 w-3.5" /> Kitchen Settings
        </a>
      </div>
    </div>
  </Card>
{:else}
<div class="space-y-5">
  <!-- Summary Metrics -->
  <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
    <Card>
      <p class="text-[11px] text-muted uppercase font-semibold">Total Stocked</p>
      <p class="mt-1 text-2xl font-bold text-fg tabular-nums">{items.length}</p>
    </Card>
    <Card>
      <p class="text-[11px] text-muted uppercase font-semibold">Expiring ≤ 5 Days</p>
      <p class={`mt-1 text-2xl font-bold tabular-nums ${expiringSoonCount > 0 ? 'text-warning' : 'text-success'}`}>
        {expiringSoonCount}
      </p>
    </Card>
    <Card>
      <p class="text-[11px] text-muted uppercase font-semibold">Running Low (≤ {LOW_STOCK_PCT}%)</p>
      <p class={`mt-1 text-2xl font-bold tabular-nums ${lowStockCount > 0 ? 'text-danger' : 'text-fg'}`}>
        {lowStockCount}
      </p>
    </Card>
    <Card>
      <p class="text-[11px] text-muted uppercase font-semibold">Auto-Restock Active</p>
      <p class="mt-1 text-2xl font-bold text-primary tabular-nums">
        {items.filter((i) => i.autoRestock).length}
      </p>
    </Card>
  </div>

  <!-- AI + bulk actions -->
  <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-primary/25 bg-sidebar-accent/40 px-4 py-3">
    <div class="min-w-0">
      <p class="text-sm font-semibold text-fg flex items-center gap-1.5">
        <Sparkles class="h-4 w-4 text-primary" /> Kitchen AI
      </p>
      <p class="text-xs text-muted">Get meal ideas from what you already have, prioritized by what expires first.</p>
    </div>
    <div class="flex flex-wrap items-center gap-2 shrink-0">
      <Button
        size="sm"
        variant="secondary"
        disabled={sendingLowStock || lowStockCount === 0}
        onclick={sendLowStockToList}
        title={lowStockCount === 0 ? 'Nothing is running low' : `Send ${lowStockCount} low-stock items to your shopping list`}
      >
        {#if sendingLowStock}
          <Loader2 class="h-3.5 w-3.5 animate-spin" /> Sending...
        {:else}
          <ShoppingCart class="h-3.5 w-3.5" /> Send Low Stock to List{lowStockCount ? ` (${lowStockCount})` : ''}
        {/if}
      </Button>
      <Button size="sm" variant="primary" disabled={cookLoading || loading} onclick={askWhatCanICook}>
        {#if cookLoading}
          <Loader2 class="h-3.5 w-3.5 animate-spin" /> Thinking...
        {:else}
          <ChefHat class="h-3.5 w-3.5" /> AI: What Can I Cook?
        {/if}
      </Button>
    </div>
  </div>

  <!-- Quick Add with VoiceInput -->
  <Card
    title="Stock Your Default Kitchen"
    subtitle="Design your environment for effortless adherence: High-Satiety Anchors, Flavor Multipliers, and Smart Snack Defenses."
  >
    <div class="space-y-3">
      <div class="flex flex-col md:flex-row gap-2.5">
        <div class="flex-1 min-w-0">
          <VoiceInput
            bind:value={newName}
            sttReady={appState.sttReady}
            ariaLabel="Add pantry item"
            placeholder="Dictate or type an item name..."
            onsubmit={(val) => addItem(val)}
          />
        </div>
        <Button variant="primary" class="h-10 shrink-0" disabled={!newName.trim() || adding} onclick={() => addItem()}>
          <Plus class="h-4 w-4" /> Add Item
        </Button>
      </div>

      <div class="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-xs items-end">
        <div class="space-y-1">
          <span class="text-[11px] text-muted block">Location</span>
          <Select
            ariaLabel="Storage location"
            items={addLocations}
            value={newLocation}
            onchange={(v) => (newLocation = v)}
          />
        </div>

        <div class="space-y-1">
          <span class="text-[11px] text-muted block">Stocking Role</span>
          <Select
            ariaLabel="Stocking role"
            items={ADD_ROLES}
            value={newRole}
            onchange={(v) => (newRole = v as PantryItemDTO['stockRole'])}
          />
        </div>

        <label class="space-y-1 min-w-0">
          <span class="text-[11px] text-muted">Quantity</span>
          <input type="text" bind:value={newQty} placeholder="e.g. 2 packs" class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg" />
        </label>

        <label class="space-y-1 min-w-0">
          <span class="text-[11px] text-muted">Expires On (optional)</span>
          <input type="date" bind:value={newExpires} class="h-9 min-w-0 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg" />
        </label>

        <div class="col-span-2 sm:col-span-1 flex h-9 items-center rounded-lg border border-border bg-surface-raised px-3">
          <Switch bind:checked={newAutoRestock} label="Auto-Restock" />
        </div>
      </div>
    </div>
  </Card>

  <!-- Filter Bar -->
  <div class="flex flex-wrap items-center justify-between gap-3">
    <div class="flex flex-wrap items-center gap-2">
      <Tabs
        items={locationTabs}
        value={locationFilter}
        onchange={(v) => (locationFilter = v)}
      />
      <a
        href="/settings/family"
        class="inline-flex items-center gap-1 rounded-lg border border-border bg-surface-raised px-2.5 py-1.5 text-[11px] font-medium text-muted hover:text-fg hover:bg-hover transition-colors"
        title="Configure kitchen storage locations"
      >
        <Settings class="h-3 w-3" /> Locations
      </a>
    </div>

    <div class="w-full sm:w-56">
      <Select
        ariaLabel="Filter by stocking role"
        items={ROLE_FILTER_OPTIONS}
        value={roleFilter}
        onchange={(v) => (roleFilter = v as typeof roleFilter)}
      />
    </div>
  </div>

  <!-- Pantry Grid -->
  {#if loading}
    <p class="py-10 text-center text-xs text-muted">Loading pantry inventory...</p>
  {:else if filteredItems.length === 0}
    <Card>
      <div class="py-10 text-center space-y-2">
        <Refrigerator class="h-8 w-8 text-muted mx-auto" />
        <p class="text-sm font-semibold text-fg">No pantry items in this view</p>
        <p class="text-xs text-muted">Dictate or add your fridge, freezer, and pantry staples above so Meal Planner prioritizes expiring ingredients!</p>
      </div>
    </Card>
  {:else}
    <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
      {#each filteredItems as item (item.id)}
        {@const expDays = daysUntilExpiry(item.expiresAt)}
        {@const expiring = expDays !== null && expDays <= 5}
        {@const low = item.percentRemaining <= LOW_STOCK_PCT}
        {@const qty = parseQuantity(item.quantityText)}
        <Card
          title={item.name}
          subtitle={getPantryLocationLabel(item.location, configuredLocations)}
          class={`flex flex-col justify-between ${low ? 'border-danger/40' : ''}`}
          bodyClass="flex-1 space-y-2"
        >
          {#snippet actions()}
            <Badge tone={roleTone(item.stockRole)}>{roleLabel(item.stockRole)}</Badge>
          {/snippet}

          <div class="space-y-3">
            <!-- Status badges -->
            <div class="flex flex-wrap items-center gap-1.5">
              {#if low}
                <Badge tone="danger"><AlertTriangle class="h-3 w-3" /> {item.percentRemaining === 0 ? 'Out of stock' : 'Low stock'}</Badge>
              {/if}
              {#if expDays !== null}
                <Badge tone={expDays <= 0 ? 'danger' : expiring ? 'warning' : 'neutral'}>
                  <Clock class="h-3 w-3" />
                  {expDays <= 0 ? 'Expired' : expDays === 1 ? 'Expires tomorrow' : `Expires in ${expDays} days`}
                </Badge>
              {/if}
              {#if isFrozenPantryLocation(item.location, configuredLocations)}
                <Badge tone="primary"><Snowflake class="h-3 w-3" /> Frozen</Badge>
              {/if}
            </div>

            <!-- Quantity stepper -->
            <div class="flex items-center justify-between gap-2 rounded-lg border border-border bg-surface-raised px-2.5 py-1.5">
              <span class="text-[11px] text-muted">Quantity</span>
              <div class="flex items-center gap-1.5">
                <button
                  type="button"
                  onclick={() => adjustQuantity(item, -1)}
                  disabled={qty ? qty.count <= 0 : item.percentRemaining <= 0}
                  aria-label={`Decrease ${item.name}`}
                  class="inline-flex h-7 w-7 items-center justify-center rounded-md border border-border bg-surface text-fg hover:bg-hover disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                >
                  <Minus class="h-3.5 w-3.5" />
                </button>
                <span class="min-w-16 text-center text-xs font-semibold text-fg tabular-nums">{item.quantityText}</span>
                <button
                  type="button"
                  onclick={() => adjustQuantity(item, 1)}
                  disabled={!qty && item.percentRemaining >= 100}
                  aria-label={`Increase ${item.name}`}
                  class="inline-flex h-7 w-7 items-center justify-center rounded-md border border-border bg-surface text-fg hover:bg-hover disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                >
                  <Plus class="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <!-- Stock level -->
            <div class="space-y-1">
              <div class="flex items-center justify-between text-[11px]">
                <span class="text-muted">Stock level</span>
                <span class={`font-bold tabular-nums ${low ? 'text-danger' : 'text-fg'}`}>{item.percentRemaining}%</span>
              </div>
              <div class="h-1.5 w-full overflow-hidden rounded-full bg-surface-raised border border-border">
                <div
                  class={`h-full rounded-full transition-all ${low ? 'bg-danger' : item.percentRemaining <= 50 ? 'bg-warning' : 'bg-success'}`}
                  style={`width: ${item.percentRemaining}%`}
                ></div>
              </div>
              <input
                type="range"
                min="0"
                max="100"
                step="5"
                value={item.percentRemaining}
                aria-label={`${item.name} stock level`}
                onchange={(e) => updatePercent(item, Number(e.currentTarget.value))}
                class="w-full accent-primary cursor-pointer"
              />
            </div>
          </div>

          {#snippet footer()}
            <div class="flex flex-wrap items-center justify-between gap-2 w-full">
              <Switch
                checked={item.autoRestock}
                label="Auto-Restock"
                onchange={(next) => setAutoRestock(item, next)}
              />

              <div class="flex items-center gap-1.5">
                <Button size="sm" variant="secondary" onclick={() => sendToShoppingList(item)}>
                  <ShoppingCart class="h-3.5 w-3.5" /> List
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onclick={() => removeItem(item.id)}
                  title="Remove item"
                  aria-label={`Remove ${item.name}`}
                >
                  <Trash2 class="h-3.5 w-3.5 text-danger" />
                </Button>
              </div>
            </div>
          {/snippet}
        </Card>
      {/each}
    </div>
  {/if}
</div>

<!-- AI: What Can I Cook? -->
<Dialog
  open={cookOpen}
  onclose={() => (cookOpen = false)}
  size="xl"
  title="What Can I Cook?"
  description={`Kitchen AI ideas from your ${items.length} pantry item${items.length === 1 ? '' : 's'}${cookProvider ? ` · ${cookProvider}` : ''}`}
>
  <div class="space-y-4">
    <div class="flex flex-col sm:flex-row gap-2">
      <input
        type="text"
        bind:value={cookNotes}
        placeholder="Optional: cravings or constraints (e.g. high protein, no oven, 20 minutes)"
        onkeydown={(e) => {
          if (e.key === 'Enter' && !cookLoading) void askWhatCanICook()
        }}
        class="h-9 flex-1 min-w-0 rounded-lg border border-input bg-surface-raised px-2.5 text-xs text-fg focus:border-primary focus:outline-none"
      />
      <Button size="sm" variant="secondary" class="h-9" disabled={cookLoading} onclick={askWhatCanICook}>
        <RefreshCw class={`h-3.5 w-3.5 ${cookLoading ? 'animate-spin' : ''}`} /> {cookIdeas.length || cookRawResponse ? 'Regenerate' : 'Ask'}
      </Button>
    </div>

    {#if cookIdeas.length > 0}
      <div class="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface-raised px-3 py-2 text-xs">
        <span class="text-muted">Add to meal plan on</span>
        <input type="date" bind:value={planDate} class="h-8 rounded-md border border-input bg-surface px-2 text-fg" />
        <div class="w-32">
          <Select ariaLabel="Meal slot" items={MEAL_SLOT_OPTIONS} value={planSlot} onchange={(v) => (planSlot = v as typeof planSlot)} />
        </div>
      </div>
    {/if}

    {#if cookLoading}
      <div class="py-10 text-center space-y-2">
        <Loader2 class="h-7 w-7 animate-spin text-primary mx-auto" />
        <p class="text-sm font-semibold text-fg">Kitchen AI is reviewing your pantry…</p>
        <p class="text-xs text-muted tabular-nums">
          {cookElapsed < 4 ? 'Sending inventory' : cookElapsed < 15 ? 'Matching ingredients to recipes' : 'Estimating nutrition & steps'} · {cookElapsed}s
        </p>
      </div>
    {:else if cookError}
      <div class="rounded-xl border border-danger/30 bg-danger/10 p-4 text-xs text-danger space-y-1">
        <p class="font-semibold flex items-center gap-1.5"><AlertTriangle class="h-3.5 w-3.5" /> Couldn't get ideas</p>
        <p class="text-fg">{cookError}</p>
      </div>
    {:else if cookIdeas.length > 0}
      <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
        {#each cookIdeas as idea, i (i)}
          {@const st = cookIdeaState[i]}
          <div class="flex flex-col rounded-xl border border-border bg-surface p-3.5 space-y-2.5">
            <div class="space-y-1">
              <p class="text-sm font-semibold text-fg leading-snug">{idea.title}</p>
              {#if idea.summary}<p class="text-xs text-muted">{idea.summary}</p>{/if}
            </div>

            <div class="flex flex-wrap items-center gap-2 text-[11px] text-muted">
              {#if idea.prepMinutes !== null || idea.cookMinutes !== null}
                <span class="inline-flex items-center gap-1"><Clock class="h-3 w-3" /> {(idea.prepMinutes ?? 0) + (idea.cookMinutes ?? 0)} min</span>
              {/if}
              <span>· {idea.servings} srv</span>
            </div>

            {#if idea.caloriesPerServing !== null || idea.proteinPerServingG !== null}
              <div class="grid grid-cols-4 gap-1 rounded-lg border border-border bg-surface-raised p-1.5 text-center text-[11px] tabular-nums">
                <div><p class="text-[10px] text-muted">Kcal</p><p class="font-bold text-fg">{idea.caloriesPerServing !== null ? Math.round(idea.caloriesPerServing) : '—'}</p></div>
                <div><p class="text-[10px] text-muted">Protein</p><p class="font-bold text-macro-protein">{idea.proteinPerServingG ?? '—'}g</p></div>
                <div><p class="text-[10px] text-muted">Carbs</p><p class="font-bold text-macro-carbs">{idea.carbsPerServingG ?? '—'}g</p></div>
                <div><p class="text-[10px] text-muted">Fat</p><p class="font-bold text-macro-fat">{idea.fatPerServingG ?? '—'}g</p></div>
              </div>
            {/if}

            {#if idea.usesPantryItems.length > 0}
              <div class="flex flex-wrap gap-1">
                {#each idea.usesPantryItems as used, k (k)}
                  <Badge tone="success">{used}</Badge>
                {/each}
              </div>
            {/if}
            {#if idea.missingIngredients.length > 0}
              <div class="flex flex-wrap items-center gap-1 text-[11px]">
                <span class="text-muted">Need:</span>
                {#each idea.missingIngredients as miss, k (k)}
                  <Badge tone="warning">{miss}</Badge>
                {/each}
                <button type="button" class="text-primary underline cursor-pointer ml-1" onclick={() => addMissingToList(idea)}>Add to list</button>
              </div>
            {/if}

            {#if st && (idea.ingredients.length > 0 || idea.steps.length > 0)}
              <button
                type="button"
                class="self-start text-[11px] text-primary underline cursor-pointer"
                onclick={() => (st.expanded = !st.expanded)}
              >
                {st.expanded ? 'Hide details' : 'Show ingredients & steps'}
              </button>
              {#if st.expanded}
                <div class="space-y-2 text-xs text-fg">
                  {#if idea.ingredients.length > 0}
                    <ul class="list-disc pl-4 space-y-0.5">
                      {#each idea.ingredients as ing, j (j)}
                        <li>{ing.amount ? `${ing.amount} ` : ''}{ing.name}</li>
                      {/each}
                    </ul>
                  {/if}
                  {#if idea.steps.length > 0}
                    <ol class="list-decimal pl-4 space-y-1">
                      {#each idea.steps as step, j (j)}
                        <li>{step}</li>
                      {/each}
                    </ol>
                  {/if}
                  {#if idea.kidFriendlyNote}
                    <p class="text-muted"><strong class="text-fg">Kids:</strong> {idea.kidFriendlyNote}</p>
                  {/if}
                </div>
              {/if}
            {/if}

            {#if st}
              <div class="mt-auto flex items-center gap-2 pt-1">
                <Button
                  size="sm"
                  variant="secondary"
                  class="flex-1"
                  disabled={st.saving || !!st.savedRecipeId}
                  onclick={() => saveIdeaAsRecipe(i)}
                >
                  {#if st.savedRecipeId}
                    <CheckCircle2 class="h-3.5 w-3.5 text-success" /> Saved
                  {:else if st.saving}
                    <Loader2 class="h-3.5 w-3.5 animate-spin" /> Saving
                  {:else}
                    <BookmarkPlus class="h-3.5 w-3.5" /> Save Recipe
                  {/if}
                </Button>
                <Button size="sm" variant="primary" class="flex-1" disabled={st.planning || st.planned} onclick={() => addIdeaToPlan(i)}>
                  {#if st.planned}
                    <CheckCircle2 class="h-3.5 w-3.5" /> Planned
                  {:else if st.planning}
                    <Loader2 class="h-3.5 w-3.5 animate-spin" /> Adding
                  {:else}
                    <CalendarPlus class="h-3.5 w-3.5" /> Add to Meal Plan
                  {/if}
                </Button>
              </div>
            {/if}
          </div>
        {/each}
      </div>
    {:else if cookRawResponse}
      <div class="space-y-2">
        <p class="text-[11px] text-muted">Kitchen AI replied in free-form text, so 1-click save isn't available for these ideas.</p>
        <div class="rounded-xl border border-border bg-surface-raised p-3">
          <MarkdownView content={cookRawResponse} />
        </div>
      </div>
    {/if}
  </div>

  {#snippet footer()}
    <Button type="button" size="sm" variant="secondary" onclick={() => (cookOpen = false)}>Close</Button>
  {/snippet}
</Dialog>
{/if}
