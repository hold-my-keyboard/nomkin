<script lang="ts">
  import { onMount, tick } from 'svelte'
  import type { AgentEffort, AgentSessionOverrides, AgentTraceEntry } from '@meal-plan/ai'
  import { formatCents } from '@meal-plan/domain'
  import { Badge, Button, Popover, ProductCard, VoiceInput } from '@meal-plan/ui'
  import {
    ArrowUp,
    AudioWaveform,
    BookMarked,
    CalendarDays,
    Check,
    CheckCircle2,
    ChefHat,
    ChevronDown,
    Clock,
    Download,
    ExternalLink,
    ImagePlus,
    Loader2,
    MessageSquarePlus,
    PackageCheck,
    PanelLeft,
    Sparkles,
    Store,
    Trash2,
    UtensilsCrossed,
    X,
  } from '@lucide/svelte'
  import {
    api,
    toProductCardData,
    type AgentConfigDTO,
    type AgentConversationDTO,
    type AgentMessageDTO,
    type ProductDTO,
    type ProviderRecordDTO,
  } from '$lib/client/api'
  import {
    NOMKIN_STAFF,
    friendlyToolSpeech,
    staffForAgentId,
    staffForToolName,
    type NomkinMood,
    type NomkinStaffMember,
  } from '$lib/client/nomkin-staff'
  import { appState, startOfWeekIso, todayIso } from '$lib/client/state.svelte'
  import AgentSessionHeader from '$lib/components/AgentSessionHeader.svelte'
  import MarkdownView from '$lib/components/MarkdownView.svelte'
  import NomkinActor from '$lib/components/nomkin/NomkinActor.svelte'
  import TurnTracePanel from '$lib/components/TurnTracePanel.svelte'

  /** Human-facing Kitchen AI assistants only — background workers never appear here. */
  const ASSISTANTS = [
    {
      id: 'kitchen-chat',
      name: 'Buddy Nomkin',
      blurb: 'Smart kitchen coach — chat naturally, attach label photos, log meals & prevent duplicates.',
      staffId: 'chat' as const,
      icon: ChefHat,
      starters: [
        'Around 10 am I had tuna with 2 eggs and 1 tbsp mayo on 2 slices of 100 cal bread',
        'What have I logged so far today and how much protein do I have left?',
        'Suggest a high-protein meal I can build from verified products',
        'Find a lower-calorie alternative for my coffee creamer',
      ],
    },
    {
      id: 'meal-planner',
      name: 'Chef Nomkin',
      blurb: 'Weekly family meal plans built from your cookbooks, deals and goals.',
      staffId: 'chef' as const,
      icon: CalendarDays,
      starters: [
        'Plan 5 quick weeknight meals my whole family will eat',
        'Build a high-protein meal prep plan for this week',
        'Build a balanced 7-day meal plan around our calorie targets',
        'Find kid-friendly meal ideas with extra protein and veggies',
      ],
    },
    {
      id: 'store-scout',
      name: 'Cart Nomkin',
      blurb: 'Local stores, weekly deals and smarter shopping trips.',
      staffId: 'shopper' as const,
      icon: Store,
      starters: [
        'What are the best deals at my approved stores this week?',
        'Which store near me is cheapest for my shopping list?',
        'Find a farmers market close to me this weekend',
        'Split my list across stores to save the most money',
      ],
    },
  ] as const

  type Assistant = (typeof ASSISTANTS)[number]
  type LoggedItem = NonNullable<AgentMessageDTO['loggedItems']>[number] & {
    logDate?: string
    mealSlot?: string
    itemCount?: number
  }

  interface HuntedRecipeCardView {
    id: string
    url: string
    title: string
    sourceName?: string
    imageUrl?: string | null
    totalMinutes?: number | null
    servings?: number
    caloriesPerServing?: number
    proteinPerServingG?: number
    carbsPerServingG?: number
    fatPerServingG?: number
    pantryMatchCount?: number
    dedupBadge?: {
      status?: 'new' | 'already_in_family' | 'already_in_global' | 'similar_in_cookbook'
      matchedRecipeId?: string
      matchedRecipeTitle?: string
    }
  }

  interface RecipeStoreMatchView {
    recipeId: string
    recipeTitle?: string
    step1MatchedCount?: number
    unmatchedCount?: number
    handedOffToBackground?: boolean
    remainingResearchCount?: number
    estimatedLocalCostPerServingCents?: number | null
    costCoverage?: { pricedCount?: number; totalNonStapleCount?: number; isPartial?: boolean }
    outOfPocketToShopCents?: number | null
    pantryCoverage?: { inPantryCount?: number; totalCount?: number; coveragePct?: number }
  }

  interface PendingPhotoAttachment {
    id: string
    filename: string
    mimeType: string
    dataUrl: string
    base64: string
  }

  type RichChatMessage = AgentMessageDTO & {
    loggedItems?: LoggedItem[]
    huntedRecipes?: HuntedRecipeCardView[]
    recipeMatches?: RecipeStoreMatchView[]
    imagePreviews?: Array<{ filename: string; dataUrl: string }>
  }

  function assistantFor(agentId: string | null | undefined): Assistant {
    return ASSISTANTS.find((a) => a.id === agentId) ?? ASSISTANTS[0]
  }

  let conversations = $state<AgentConversationDTO[]>([])
  let activeConversationId = $state<string | null>(null)
  let messages = $state<RichChatMessage[]>([])
  let selectedAgentId = $state<string>('kitchen-chat')

  let providers = $state<ProviderRecordDTO[]>([])
  let agentConfigs = $state<AgentConfigDTO[]>([])
  let sessionOverrides = $state<AgentSessionOverrides>({})

  let composer = $state('')
  let pendingPhotos = $state<PendingPhotoAttachment[]>([])
  let sending = $state(false)
  let liveActor = $state<NomkinStaffMember>(NOMKIN_STAFF.chat)
  let liveMood = $state<NomkinMood>('dance')
  let liveSpeech = $state('Listening carefully…')
  let liveStreamedText = $state('')
  let openTraceByMsgId = $state<Record<string, boolean>>({})
  let photoInputEl = $state<HTMLInputElement | null>(null)
  let loadingThread = $state(false)
  let loadingList = $state(true)
  let assistantMenuOpen = $state(false)
  let mobileHistoryOpen = $state(false)
  let streamEl = $state<HTMLDivElement | null>(null)
  let busyCards = $state<Record<string, 'log' | 'list' | 'done-log' | 'done-list'>>({})
  let importingRecipes = $state<Record<string, 'importing' | { id: string }>>({})
  let loadedAdminAgents = false
  let loadedUserId: string | null = null

  const assistant = $derived(assistantFor(selectedAgentId))
  const currentAgentConfig = $derived(agentConfigs.find((a) => a.agentId === selectedAgentId) ?? null)

  const groupedConversations = $derived.by(() => {
    const startOfToday = new Date()
    startOfToday.setHours(0, 0, 0, 0)
    const weekAgo = startOfToday.getTime() - 6 * 86_400_000
    const groups: Array<{ label: string; items: AgentConversationDTO[] }> = [
      { label: 'Today', items: [] },
      { label: 'This week', items: [] },
      { label: 'Earlier', items: [] },
    ]
    for (const c of conversations) {
      const t = new Date(c.updatedAt).getTime()
      if (t >= startOfToday.getTime()) groups[0]!.items.push(c)
      else if (t >= weekAgo) groups[1]!.items.push(c)
      else groups[2]!.items.push(c)
    }
    return groups.filter((g) => g.items.length > 0)
  })

  /** Recover inline Product Cards, logged meals, hunted recipes & store matches from persisted tool traces. */
  function hydrateFromTrace(msg: RichChatMessage): RichChatMessage {
    if (msg.role !== 'assistant' || !Array.isArray(msg.traceJson)) return msg
    const hasCards = Boolean(msg.productCards?.length)
    const hasLogged = Boolean(msg.loggedItems?.length)
    const hasHunted = Boolean(msg.huntedRecipes?.length)
    const hasMatches = Boolean(msg.recipeMatches?.length)
    if (hasCards && hasLogged && hasHunted && hasMatches) return msg

    const cards: ProductDTO[] = [...(msg.productCards ?? [])]
    const logged: LoggedItem[] = [...(msg.loggedItems ?? [])]
    const hunted: HuntedRecipeCardView[] = [...(msg.huntedRecipes ?? [])]
    const matches: RecipeStoreMatchView[] = [...(msg.recipeMatches ?? [])]

    const seenLoggedIds = new Set(logged.map((l) => l.id).filter(Boolean))
    const seenCardIds = new Set(cards.map((c) => c.id))
    const seenHuntedUrls = new Set(hunted.map((h) => h.url))
    const seenMatchIds = new Set(matches.map((m) => m.recipeId))

    const pushLogged = (item: LoggedItem | undefined, itemCount?: number) => {
      if (!item?.title) return
      if (item.id && seenLoggedIds.has(item.id)) return
      if (item.id) seenLoggedIds.add(item.id)
      logged.push(itemCount && itemCount > 1 ? { ...item, itemCount } : item)
    }

    for (const entry of msg.traceJson as AgentTraceEntry[]) {
      if (entry.kind !== 'tool' || entry.error) continue
      const out = (entry as { output?: string }).output
      if (!out) continue
      try {
        const parsed = JSON.parse(out) as {
          product?: ProductDTO
          loggedItem?: LoggedItem
          primaryLog?: LoggedItem
          siblingLogs?: LoggedItem[]
          items?: unknown[]
          cards?: HuntedRecipeCardView[]
          recipeId?: string
          recipeTitle?: string
          step1MatchedCount?: number
          unmatchedCount?: number
          handedOffToBackground?: boolean
          remainingResearchCount?: number
          estimatedLocalCostPerServingCents?: number | null
          costCoverage?: RecipeStoreMatchView['costCoverage']
          outOfPocketToShopCents?: number | null
          pantryCoverage?: RecipeStoreMatchView['pantryCoverage']
        }
        if (entry.name === 'save_product_card' && parsed.product?.id && !seenCardIds.has(parsed.product.id)) {
          seenCardIds.add(parsed.product.id)
          cards.push(parsed.product)
        }
        if (entry.name === 'log_food' || entry.name === 'log_meal_capture') {
          if (parsed.primaryLog?.title) {
            pushLogged(parsed.primaryLog, Array.isArray(parsed.items) ? parsed.items.length : undefined)
            for (const sib of parsed.siblingLogs ?? []) {
              pushLogged(sib)
            }
          } else if (parsed.loggedItem?.title) {
            pushLogged(parsed.loggedItem)
          }
        }
        if (entry.name === 'hunt_recipes' && Array.isArray(parsed.cards)) {
          for (const card of parsed.cards) {
            if (card?.url && card?.title && !seenHuntedUrls.has(card.url)) {
              seenHuntedUrls.add(card.url)
              hunted.push(card)
            }
          }
        }
        if (entry.name === 'match_recipe_to_stores' && parsed.recipeId && !seenMatchIds.has(parsed.recipeId)) {
          seenMatchIds.add(parsed.recipeId)
          matches.push({
            recipeId: parsed.recipeId,
            recipeTitle: parsed.recipeTitle,
            step1MatchedCount: parsed.step1MatchedCount,
            unmatchedCount: parsed.unmatchedCount,
            handedOffToBackground: parsed.handedOffToBackground,
            remainingResearchCount: parsed.remainingResearchCount,
            estimatedLocalCostPerServingCents: parsed.estimatedLocalCostPerServingCents,
            costCoverage: parsed.costCoverage,
            outOfPocketToShopCents: parsed.outOfPocketToShopCents,
            pantryCoverage: parsed.pantryCoverage,
          })
        }
      } catch {
        // truncated or non-JSON tool output
      }
    }
    if (!cards.length && !logged.length && !hunted.length && !matches.length) return msg
    return {
      ...msg,
      productCards: cards.length ? cards : msg.productCards,
      loggedItems: logged.length ? logged : msg.loggedItems,
      huntedRecipes: hunted.length ? hunted : msg.huntedRecipes,
      recipeMatches: matches.length ? matches : msg.recipeMatches,
    }
  }

  async function scrollToBottom() {
    await tick()
    streamEl?.scrollTo({ top: streamEl.scrollHeight, behavior: 'smooth' })
  }

  async function refreshConversations() {
    try {
      conversations = await api.listConversations()
    } catch {
      // keep existing list
    }
  }

  async function loadBootstrap() {
    if (!appState.user) return
    const isAdmin = appState.isAdmin === true
    loadedUserId = appState.user.id
    if (isAdmin) loadedAdminAgents = true
    loadingList = true

    const [convRes, provRes, agRes] = await Promise.allSettled([
      api.listConversations(),
      api.listHouseholdProviders(),
      isAdmin ? api.listAgents() : Promise.resolve<AgentConfigDTO[]>([]),
    ])

    if (convRes.status === 'fulfilled') conversations = convRes.value
    loadingList = false
    if (provRes.status === 'fulfilled') {
      providers = provRes.value.providers
      if (provRes.value.capabilities) appState.capabilities = provRes.value.capabilities
    } else {
      providers = []
    }
    if (agRes.status === 'fulfilled') agentConfigs = agRes.value
  }

  onMount(() => {
    void loadBootstrap()
  })

  $effect(() => {
    const uid = appState.user?.id ?? null
    const isAdmin = appState.isAdmin === true
    if (uid && uid !== loadedUserId) {
      void loadBootstrap()
    } else if (uid && isAdmin && !loadedAdminAgents) {
      loadedAdminAgents = true
      void api
        .listAgents()
        .then((list) => (agentConfigs = list))
        .catch(() => {})
    } else if (!uid) {
      loadedUserId = null
      loadedAdminAgents = false
      providers = []
      conversations = []
      agentConfigs = []
      activeConversationId = null
      messages = []
      sessionOverrides = {}
    }
  })

  async function selectConversation(conv: AgentConversationDTO) {
    mobileHistoryOpen = false
    if (conv.id === activeConversationId) return
    activeConversationId = conv.id
    selectedAgentId = assistantFor(conv.agentId).id
    sessionOverrides = conv.sessionOverrides ?? {}
    loadingThread = true
    try {
      const res = await api.getConversation(conv.id)
      messages = (res.messages ?? []).map(hydrateFromTrace)
      void scrollToBottom()
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not load conversation', 'danger')
    } finally {
      loadingThread = false
    }
  }

  function startNewChat(agentId: string = selectedAgentId) {
    selectedAgentId = assistantFor(agentId).id
    activeConversationId = null
    messages = []
    sessionOverrides = {}
    assistantMenuOpen = false
    mobileHistoryOpen = false
  }

  async function deleteConversation(conv: AgentConversationDTO) {
    if (typeof window !== 'undefined' && !window.confirm(`Delete “${conv.title}”?`)) return
    try {
      const res = await fetch(`/api/ai/conversations/${encodeURIComponent(conv.id)}`, {
        method: 'DELETE',
        credentials: 'include',
      })
      if (!res.ok) throw new Error('Could not delete conversation')
      conversations = conversations.filter((c) => c.id !== conv.id)
      if (activeConversationId === conv.id) startNewChat()
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Delete failed', 'danger')
    }
  }

  function handleVoiceClick() {
    if (!appState.voiceReady) {
      appState.pushToast('Connect a voice provider in Family AI Providers to use Hands-Free Voice Mode.', 'info')
      return
    }
    appState.openVoiceMode(selectedAgentId)
  }

  function handlePhotoFiles(files: FileList | File[] | null | undefined) {
    if (!files) return
    const list = Array.from(files).filter((f) => f.type.startsWith('image/'))
    for (const file of list) {
      if (pendingPhotos.length >= 4) {
        appState.pushToast('Up to 4 photos per message', 'info')
        break
      }
      const reader = new FileReader()
      reader.onload = () => {
        const dataUrl = String(reader.result ?? '')
        const comma = dataUrl.indexOf(',')
        const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl
        pendingPhotos = [
          ...pendingPhotos,
          {
            id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            filename: file.name || 'photo.jpg',
            mimeType: file.type || 'image/jpeg',
            dataUrl,
            base64,
          },
        ]
      }
      reader.readAsDataURL(file)
    }
  }

  function removePendingPhoto(id: string) {
    pendingPhotos = pendingPhotos.filter((p) => p.id !== id)
  }

  function handleComposerPaste(e: ClipboardEvent) {
    const items = e.clipboardData?.items
    if (!items) return
    const imageFiles: File[] = []
    for (const item of Array.from(items)) {
      if (item.type.startsWith('image/')) {
        const f = item.getAsFile()
        if (f) imageFiles.push(f)
      }
    }
    if (imageFiles.length > 0) {
      e.preventDefault()
      handlePhotoFiles(imageFiles)
    }
  }

  function helpersFromTrace(trace: AgentTraceEntry[] | null | undefined): NomkinStaffMember[] {
    if (!trace?.length) return []
    const seen = new Set<string>()
    const out: NomkinStaffMember[] = []
    for (const ev of trace) {
      if (ev.kind === 'tool' && ev.name) {
        const st = staffForToolName(ev.name)
        if (!seen.has(st.id)) {
          seen.add(st.id)
          out.push(st)
        }
      }
    }
    return out
  }

  async function sendMessage(text = composer) {
    const trimmed = text.trim() || (pendingPhotos.length > 0 ? 'Check this photo for me!' : '')
    if (!trimmed || sending) return
    const attachedNow = [...pendingPhotos]
    composer = ''
    pendingPhotos = []
    sending = true
    liveStreamedText = ''

    const baseStaff = staffForAgentId(selectedAgentId)
    if (attachedNow.length > 0) {
      liveActor = NOMKIN_STAFF.vision
      liveMood = 'wiggle'
      liveSpeech = 'Zooming in on your attached photo…'
    } else {
      liveActor = baseStaff
      liveMood = 'dance'
      liveSpeech = baseStaff.quips[0] ?? 'On it!'
    }

    messages = [
      ...messages,
      {
        id: `local-user-${Date.now()}`,
        conversationId: activeConversationId ?? 'pending',
        role: 'user',
        content: trimmed,
        imagePreviews: attachedNow.map((p) => ({ filename: p.filename, dataUrl: p.dataUrl })),
        createdAt: new Date().toISOString(),
      },
    ]
    void scrollToBottom()

    try {
      const payload = {
        agentId: selectedAgentId,
        conversationId: activeConversationId,
        memberId: appState.activeMemberId,
        message: trimmed,
        attachments: attachedNow.length
          ? attachedNow.map((p) => ({
              type: 'image' as const,
              mimeType: p.mimeType,
              data: p.base64,
              filename: p.filename,
            }))
          : undefined,
        sessionOverrides: Object.keys(sessionOverrides).length > 0 ? sessionOverrides : undefined,
      }

      const res = await fetch('/api/ai/chat/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        credentials: 'include',
        body: JSON.stringify(payload),
      })

      if (!res.ok || !res.body) {
        const errJson = (await res.json().catch(() => null)) as { error?: string } | null
        throw new Error(errJson?.error ?? `Chat request failed (HTTP ${res.status})`)
      }

      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let finalTurn: Record<string, unknown> | null = null
      let streamError: string | null = null

      const processBlock = (block: string) => {
        const lines = block.split('\n')
        let eventType = 'message'
        const dataLines: string[] = []
        for (const line of lines) {
          if (line.startsWith('event:')) eventType = line.slice(6).trim()
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
        }
        if (dataLines.length === 0) return
        let data: Record<string, unknown>
        try {
          data = JSON.parse(dataLines.join('\n')) as Record<string, unknown>
        } catch {
          return
        }

        if (eventType === 'conversation' && typeof data.conversationId === 'string') {
          if (data.conversationId !== activeConversationId) activeConversationId = data.conversationId
        } else if (eventType === 'tool_start' || eventType === 'tool_call') {
          const tName = typeof data.toolName === 'string' ? data.toolName : typeof data.name === 'string' ? data.name : ''
          const st = staffForToolName(tName)
          liveActor = st
          liveMood = st.defaultMood
          const argHint =
            data.args && typeof data.args === 'object'
              ? String((data.args as Record<string, unknown>).query ?? (data.args as Record<string, unknown>).title ?? '')
              : ''
          liveSpeech = friendlyToolSpeech(tName, argHint)
          void scrollToBottom()
        } else if (eventType === 'tool_end' || eventType === 'tool_result') {
          const tName = typeof data.toolName === 'string' ? data.toolName : typeof data.name === 'string' ? data.name : ''
          if (tName === 'get_day_food_logs') {
            liveActor = NOMKIN_STAFF.chat
            liveMood = 'think'
            liveSpeech = 'Reviewed your timeline — checking details now…'
          } else if (tName === 'log_meal_capture' || tName === 'log_food' || tName === 'update_food_log') {
            liveActor = NOMKIN_STAFF.chef
            liveMood = 'celebrate'
            liveSpeech = 'Timeline checked! Wrapping up my reply…'
          } else {
            liveMood = 'dance'
          }
        } else if (eventType === 'thinking' || eventType === 'reasoning') {
          liveMood = 'think'
        } else if (eventType === 'token' || eventType === 'text_delta') {
          const delta = typeof data.delta === 'string' ? data.delta : typeof data.text === 'string' ? data.text : ''
          if (delta) {
            liveStreamedText += delta
            liveActor = baseStaff
            liveMood = 'dance'
            liveSpeech = 'Writing back…'
          }
        } else if (eventType === 'done') {
          finalTurn = data
        } else if (eventType === 'error') {
          streamError = typeof data.message === 'string' ? data.message : 'Chat stream failed'
        }
      }

      while (true) {
        const { done, value } = await reader.read()
        if (value) {
          buffer += decoder.decode(value, { stream: true })
          let sep = buffer.indexOf('\n\n')
          while (sep !== -1) {
            const block = buffer.slice(0, sep)
            buffer = buffer.slice(sep + 2)
            if (block.trim()) processBlock(block)
            sep = buffer.indexOf('\n\n')
          }
        }
        if (done) break
        if (finalTurn || streamError) {
          try {
            await reader.cancel()
          } catch {
            // ignore
          }
          break
        }
      }

      if (streamError) throw new Error(streamError)
      if (!finalTurn) throw new Error('No response returned from Kitchen AI.')

      const turn = finalTurn as {
        ok?: boolean
        error?: string
        conversationId?: string
        response?: string
        provider?: string
        model?: string
        effort?: AgentEffort | null
        reasoning?: string
        trace?: AgentTraceEntry[]
        productCards?: ProductDTO[]
        loggedItems?: LoggedItem[]
        huntedRecipes?: HuntedRecipeCardView[]
        recipeMatches?: RecipeStoreMatchView[]
        contextTokens?: number
        contextWindow?: number
      }

      if (turn.conversationId && turn.conversationId !== activeConversationId) {
        activeConversationId = turn.conversationId
      }
      void refreshConversations()

      const nextAssistantMsg = hydrateFromTrace({
        id: `local-asst-${Date.now()}`,
        conversationId: activeConversationId ?? 'pending',
        role: 'assistant',
        content: turn.response || liveStreamedText || turn.error || 'No response returned.',
        providerId: turn.provider ?? null,
        modelId: turn.model ?? null,
        effort: turn.effort ?? null,
        reasoning: turn.reasoning ?? null,
        traceJson: turn.trace ?? [],
        productCards: turn.productCards,
        loggedItems: turn.loggedItems,
        huntedRecipes: Array.isArray(turn.huntedRecipes) ? turn.huntedRecipes : undefined,
        recipeMatches: Array.isArray(turn.recipeMatches) ? turn.recipeMatches : undefined,
        contextTokens: turn.contextTokens,
        contextWindow: turn.contextWindow,
        createdAt: new Date().toISOString(),
      })

      messages = [...messages, nextAssistantMsg]
      if (nextAssistantMsg.loggedItems?.length) {
        appState.pushToast(
          `Logged ${nextAssistantMsg.loggedItems.length} item${nextAssistantMsg.loggedItems.length === 1 ? '' : 's'} to your timeline`,
          'success',
        )
      }
      if (turn.ok === false && turn.error) appState.pushToast(turn.error, 'warning')
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Request failed'
      messages = [
        ...messages,
        {
          id: `local-err-${Date.now()}`,
          conversationId: activeConversationId ?? 'pending',
          role: 'assistant',
          content: `**I couldn’t answer that just now.** ${errMsg}\n\nIf this keeps happening, check your connection in **Family Settings › Family AI Providers** (\`/settings/providers\`) or pick another model from the **Model & Tools** menu above.`,
          createdAt: new Date().toISOString(),
        },
      ]
    } finally {
      sending = false
      liveStreamedText = ''
      void scrollToBottom()
    }
  }

  async function logCard(prod: ProductDTO) {
    busyCards = { ...busyCards, [prod.id]: 'log' }
    try {
      await api.createLog({
        memberId: appState.activeMemberId,
        logDate: todayIso(),
        mealSlot: 'snack',
        productId: prod.id,
        title: prod.brand ? `${prod.brand} ${prod.name}` : prod.name,
        captureMethod: 'db_search',
        servings: 1,
        grams: prod.servingWeightGrams,
        calories: prod.calories,
        proteinG: prod.proteinG,
        carbsG: prod.carbsG,
        fatG: prod.fatG,
        fiberG: prod.fiberG,
        addedSugarG: prod.addedSugarG,
        sodiumMg: prod.sodiumMg,
      })
      busyCards = { ...busyCards, [prod.id]: 'done-log' }
      appState.pushToast(`Logged ${prod.name} to today’s log`, 'success')
    } catch (err) {
      const { [prod.id]: _omit, ...rest } = busyCards
      busyCards = rest
      appState.pushToast(err instanceof Error ? err.message : 'Log failed', 'danger')
    }
  }

  async function addCardToList(prod: ProductDTO) {
    busyCards = { ...busyCards, [prod.id]: 'list' }
    try {
      const lists = await api.listShoppingLists()
      let listId = (lists.find((l) => l.status === 'active') ?? lists[0])?.id
      if (!listId) {
        const created = await api.createShoppingList({ title: 'Weekly Family Haul', weekStartDate: startOfWeekIso(todayIso()) })
        listId = created.list.id
      }
      await api.addShoppingListItem(listId, {
        name: prod.brand ? `${prod.brand} ${prod.name}` : prod.name,
        quantity: 1,
        productId: prod.id,
      })
      busyCards = { ...busyCards, [prod.id]: 'done-list' }
      appState.pushToast(`Added ${prod.name} to your shopping list`, 'success')
    } catch (err) {
      const { [prod.id]: _omit, ...rest } = busyCards
      busyCards = rest
      appState.pushToast(err instanceof Error ? err.message : 'Failed to add to list', 'danger')
    }
  }

  async function importHuntedRecipe(card: HuntedRecipeCardView) {
    if (!card.url || importingRecipes[card.url]) return
    importingRecipes = { ...importingRecipes, [card.url]: 'importing' }
    try {
      const res = await api.importRecipeUrl(card.url)
      if (!res.ok || !res.recipe?.id) {
        throw new Error(res.error ?? 'Could not import recipe')
      }
      importingRecipes = { ...importingRecipes, [card.url]: { id: res.recipe.id } }
      appState.pushToast(`Imported “${res.recipe.title}” to your Cookbook`, 'success')
    } catch (err) {
      const { [card.url]: _omit, ...rest } = importingRecipes
      importingRecipes = rest
      appState.pushToast(err instanceof Error ? err.message : 'Recipe import failed', 'danger')
    }
  }

  function timeLabel(iso: string): string {
    const d = new Date(iso)
    const today = new Date()
    if (d.toDateString() === today.toDateString()) return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    return d.toLocaleDateString([], { month: 'short', day: 'numeric' })
  }
</script>

{#snippet historyList()}
  <div class="flex-1 overflow-y-auto px-2 pb-3 space-y-3">
    {#if loadingList}
      <div class="flex items-center justify-center gap-2 py-8 text-xs text-muted">
        <Loader2 class="h-3.5 w-3.5 animate-spin text-primary" /> Loading chats…
      </div>
    {:else if conversations.length === 0}
      <p class="px-3 py-8 text-center text-xs text-muted">Your chats will appear here.</p>
    {:else}
      {#each groupedConversations as group (group.label)}
        <div class="space-y-0.5">
          <p class="px-2.5 pt-1 pb-1 text-[10px] font-semibold uppercase tracking-wider text-muted">{group.label}</p>
          {#each group.items as conv (conv.id)}
            {@const a = assistantFor(conv.agentId)}
            {@const Icon = a.icon}
            <div
              class={`group flex items-center gap-1 rounded-xl transition ${
                activeConversationId === conv.id ? 'bg-sidebar-accent text-sidebar-accent-fg' : 'text-fg hover:bg-hover'
              }`}
            >
              <button
                type="button"
                onclick={() => selectConversation(conv)}
                class="flex min-w-0 flex-1 items-start gap-2 px-2.5 py-2 text-left cursor-pointer"
              >
                <Icon class="mt-0.5 h-3.5 w-3.5 shrink-0 opacity-70" />
                <span class="min-w-0 flex-1">
                  <span class={`block truncate text-xs ${activeConversationId === conv.id ? 'font-semibold' : ''}`}>{conv.title}</span>
                  <span class="block text-[10px] opacity-65">{a.name} · {timeLabel(conv.updatedAt)}</span>
                </span>
              </button>
              <button
                type="button"
                aria-label={`Delete chat ${conv.title}`}
                title="Delete chat"
                onclick={() => deleteConversation(conv)}
                class="mr-1 shrink-0 rounded-md p-1.5 text-muted opacity-0 transition hover:bg-hover hover:text-danger group-hover:opacity-100 focus-visible:opacity-100 cursor-pointer"
              >
                <Trash2 class="h-3 w-3" />
              </button>
            </div>
          {/each}
        </div>
      {/each}
    {/if}
  </div>
{/snippet}

<div class="grid grid-cols-1 gap-4 lg:h-[calc(100dvh-7.5rem)] lg:min-h-[580px] lg:grid-cols-[17rem_minmax(0,1fr)]">
  <!-- Chat history (desktop) -->
  <aside class="hidden lg:flex flex-col overflow-hidden rounded-2xl border border-border bg-surface">
    <div class="flex items-center justify-between gap-2 px-3 pt-3 pb-2">
      <div class="flex items-center gap-2">
        <div class="flex h-7 w-7 items-center justify-center rounded-lg bg-primary text-primary-fg">
          <Sparkles class="h-3.5 w-3.5" />
        </div>
        <span class="text-sm font-bold text-fg">Kitchen AI</span>
      </div>
      <Button size="sm" variant="secondary" onclick={() => startNewChat()} title="Start a new chat">
        <MessageSquarePlus class="h-3.5 w-3.5" /> New
      </Button>
    </div>
    {@render historyList()}
  </aside>

  <!-- Main conversation -->
  <section class="flex min-h-[calc(100dvh-8rem)] lg:min-h-0 flex-col overflow-hidden rounded-2xl border border-border bg-surface">
    <!-- Clean header: assistant · model & tools · voice -->
    <header class="flex items-center gap-2 border-b border-border px-3 py-2.5">
      <button
        type="button"
        class="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border bg-surface-raised text-muted hover:bg-hover lg:hidden cursor-pointer"
        aria-label="Show chat history"
        onclick={() => (mobileHistoryOpen = !mobileHistoryOpen)}
      >
        <PanelLeft class="h-4 w-4" />
      </button>

      <Popover bind:open={assistantMenuOpen} align="start" class="w-[min(92vw,19rem)] p-1.5">
        {#snippet triggerChild({ props })}
          {@const staff = NOMKIN_STAFF[assistant.staffId]}
          <button
            {...props}
            type="button"
            class="inline-flex min-w-0 items-center gap-2 rounded-xl px-2 py-1 text-left hover:bg-hover transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
          >
            <img src={staff.sprite} alt={staff.name} class="h-7 w-7 shrink-0 pixel-art" />
            <span class="truncate text-sm font-bold text-fg">{assistant.name}</span>
            <ChevronDown class="h-3.5 w-3.5 shrink-0 text-muted" />
          </button>
        {/snippet}

        <p class="px-2 pt-1 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted">Choose your Nomkin</p>
        {#each ASSISTANTS as a (a.id)}
          {@const staff = NOMKIN_STAFF[a.staffId]}
          <button
            type="button"
            onclick={() => startNewChat(a.id)}
            class={`flex w-full items-start gap-2.5 rounded-xl px-2 py-2 text-left transition cursor-pointer ${
              a.id === selectedAgentId ? 'bg-sidebar-accent' : 'hover:bg-hover'
            }`}
          >
            <img src={staff.sprite} alt={staff.name} class="h-8 w-8 shrink-0 pixel-art" />
            <span class="min-w-0 flex-1">
              <span class="block text-xs font-bold text-fg">{a.name}</span>
              <span class="block text-[11px] leading-snug text-muted">{a.blurb}</span>
            </span>
            {#if a.id === selectedAgentId}<Check class="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />{/if}
          </button>
        {/each}
      </Popover>

      <div class="ml-auto flex items-center gap-1.5">
        <div class="hidden sm:block">
          <AgentSessionHeader
            agentId={selectedAgentId}
            agentConfig={currentAgentConfig}
            {providers}
            overrides={sessionOverrides}
            onchange={(next) => (sessionOverrides = next)}
          />
        </div>
        <Button
          size="sm"
          variant={appState.voiceReady ? 'primary' : 'outline'}
          class="shrink-0 rounded-full"
          aria-disabled={!appState.voiceReady}
          title={appState.voiceReady
            ? 'Start Hands-Free Voice Mode'
            : 'Voice Mode needs a connected voice provider (Family Settings › Family AI Providers)'}
          onclick={handleVoiceClick}
        >
          <AudioWaveform class="h-3.5 w-3.5" />
          <span class="hidden md:inline">Voice</span>
        </Button>
        <Button size="sm" variant="ghost" class="lg:hidden" onclick={() => startNewChat()} aria-label="New chat">
          <MessageSquarePlus class="h-4 w-4" />
        </Button>
      </div>
    </header>

    <!-- Mobile model pill row -->
    <div class="flex items-center justify-end border-b border-border px-3 py-1.5 sm:hidden">
      <AgentSessionHeader
        agentId={selectedAgentId}
        agentConfig={currentAgentConfig}
        {providers}
        overrides={sessionOverrides}
        onchange={(next) => (sessionOverrides = next)}
      />
    </div>

    {#if mobileHistoryOpen}
      <div class="flex max-h-[50dvh] flex-col border-b border-border bg-surface-raised lg:hidden">
        <div class="flex items-center justify-between px-3 py-2">
          <span class="text-xs font-semibold text-fg">Your chats</span>
          <Button size="sm" variant="secondary" onclick={() => startNewChat()}>
            <MessageSquarePlus class="h-3.5 w-3.5" /> New chat
          </Button>
        </div>
        {@render historyList()}
      </div>
    {/if}

    <!-- Message stream -->
    <div bind:this={streamEl} class="flex-1 overflow-y-auto">
      <div class="mx-auto w-full max-w-3xl space-y-5 px-3 py-5 sm:px-5">
        {#if loadingThread}
          <div class="flex items-center justify-center gap-2 py-16 text-xs text-muted">
            <Loader2 class="h-4 w-4 animate-spin text-primary" /> Loading conversation…
          </div>
        {:else if messages.length === 0}
          <div class="flex flex-col items-center py-6 sm:py-12 text-center">
            <NomkinActor
              staff={assistant.staffId}
              mood="dance"
              size="lg"
              class="mb-3"
            />
            <h2 class="text-lg font-extrabold tracking-tight text-fg">
              Hi{appState.activeMember?.displayName ? `, ${appState.activeMember.displayName}` : ''}! I’m {assistant.name}.
            </h2>
            <p class="mt-1 max-w-md text-sm text-muted">{assistant.blurb}</p>
            <p class="mt-1.5 text-[11px] text-muted">
              Tip: Attach bread bags or nutrition labels with the camera button, or tell me what you ate and when!
            </p>
            {#if !appState.chatReady && appState.user && !appState.loadingCapabilities}
              <a
                href="/settings/providers"
                class="mt-3 inline-flex items-center gap-1.5 rounded-full border border-warning/40 bg-warning/10 px-3 py-1 text-xs font-medium text-warning"
              >
                Connect an AI provider to start chatting →
              </a>
            {/if}
            <div class="mt-6 flex max-w-2xl flex-wrap justify-center gap-2">
              {#each assistant.starters as prompt (prompt)}
                <button
                  type="button"
                  onclick={() => sendMessage(prompt)}
                  class="rounded-full border border-border bg-surface-raised px-3.5 py-2 text-xs text-fg transition hover:border-primary/60 hover:bg-hover cursor-pointer"
                >
                  {prompt}
                </button>
              {/each}
            </div>
          </div>
        {:else}
          {#each messages as msg (msg.id)}
            {#if msg.role === 'user'}
              <div class="flex justify-end">
                <div class="max-w-[85%] space-y-2 rounded-2xl rounded-br-md bg-primary px-4 py-2.5 text-sm text-primary-fg shadow-xs">
                  {#if msg.imagePreviews && msg.imagePreviews.length > 0}
                    <div class="flex flex-wrap gap-1.5">
                      {#each msg.imagePreviews as img, i (i)}
                        <img
                          src={img.dataUrl}
                          alt={img.filename}
                          class="h-24 w-24 rounded-xl object-cover border border-white/25"
                        />
                      {/each}
                    </div>
                  {/if}
                  <div class="whitespace-pre-wrap break-words">{msg.content}</div>
                </div>
              </div>
            {:else}
              {@const staff = NOMKIN_STAFF[assistant.staffId]}
              {@const crew = helpersFromTrace(msg.traceJson)}
              <div class="flex gap-3">
                <img src={staff.sprite} alt={staff.name} class="mt-0.5 h-8 w-8 shrink-0 pixel-art" />
                <div class="min-w-0 flex-1 space-y-3">
                  <div class="text-sm text-fg">
                    <MarkdownView content={msg.content} />
                  </div>

                  {#if msg.loggedItems && msg.loggedItems.length > 0}
                    <div class="overflow-hidden rounded-xl border border-success/35 bg-success/5">
                      <div class="flex items-center justify-between gap-2 border-b border-success/25 px-3 py-2">
                        <span class="flex items-center gap-1.5 text-xs font-semibold text-success">
                          <CheckCircle2 class="h-3.5 w-3.5" /> On your food timeline
                        </span>
                        <a href="/log" class="text-[11px] font-medium text-primary hover:underline">Open timeline →</a>
                      </div>
                      <ul class="divide-y divide-border/60">
                        {#each msg.loggedItems as item, i (item.id ?? `${item.title}-${i}`)}
                          {@const focusUrl = item.id
                            ? `/log?date=${encodeURIComponent(item.logDate ?? todayIso())}&focus=${encodeURIComponent(item.id)}`
                            : '/log'}
                          <li>
                            <a
                              href={focusUrl}
                              class="flex items-center justify-between gap-3 px-3 py-2 text-xs hover:bg-hover/60 transition"
                            >
                              <span class="flex min-w-0 items-center gap-2 text-fg">
                                <UtensilsCrossed class="h-3.5 w-3.5 shrink-0 text-primary" />
                                <span class="truncate font-semibold">{item.title}</span>
                                {#if item.itemCount && item.itemCount > 1}
                                  <Badge tone="primary" class="px-1.5 py-0 text-[10px] shrink-0">
                                    {item.itemCount} items
                                  </Badge>
                                {/if}
                              </span>
                              <span class="shrink-0 tabular-nums text-muted">
                                {#if !appState.isKidProfile}
                                  <span class="font-semibold text-fg">{Math.round(item.calories)}</span> kcal ·
                                {/if}
                                {Math.round(item.proteinG)}g P →
                              </span>
                            </a>
                          </li>
                        {/each}
                      </ul>
                    </div>
                  {/if}

                  {#if msg.huntedRecipes && msg.huntedRecipes.length > 0}
                    <div class="space-y-2">
                      <div class="flex items-center justify-between gap-2">
                        <span class="flex items-center gap-1.5 text-xs font-semibold text-fg">
                          <BookMarked class="h-3.5 w-3.5 text-primary" /> Discovered Recipes ({msg.huntedRecipes.length})
                        </span>
                        <a href="/meals" class="text-[11px] font-medium text-primary hover:underline">Open Cookbooks →</a>
                      </div>
                      <div class="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                        {#each msg.huntedRecipes as card, idx (card.id || card.url || idx)}
                          {@const impState = importingRecipes[card.url]}
                          {@const savedId =
                            impState && impState !== 'importing'
                              ? impState.id
                              : card.dedupBadge?.status === 'already_in_family' || card.dedupBadge?.status === 'already_in_global'
                                ? card.dedupBadge.matchedRecipeId
                                : undefined}
                          <div class="flex flex-col justify-between gap-2.5 rounded-xl border border-border bg-surface-raised p-3 text-xs">
                            <div class="space-y-1.5">
                              <div class="flex items-start justify-between gap-2">
                                <p class="font-semibold text-fg leading-snug line-clamp-2">{card.title}</p>
                                {#if card.dedupBadge?.status === 'already_in_family'}
                                  <Badge tone="success" class="shrink-0 text-[10px]">In Family</Badge>
                                {:else if card.dedupBadge?.status === 'already_in_global'}
                                  <Badge tone="primary" class="shrink-0 text-[10px]">In Global</Badge>
                                {:else if card.dedupBadge?.status === 'similar_in_cookbook'}
                                  <Badge tone="warning" class="shrink-0 text-[10px]">Similar</Badge>
                                {:else}
                                  <Badge tone="neutral" class="shrink-0 text-[10px]">New</Badge>
                                {/if}
                              </div>

                              <div class="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-muted tabular-nums">
                                {#if card.sourceName}
                                  <span class="truncate max-w-[10rem]">{card.sourceName}</span>
                                {/if}
                                {#if card.totalMinutes}
                                  <span class="inline-flex items-center gap-0.5">
                                    <Clock class="h-3 w-3" /> {card.totalMinutes}m
                                  </span>
                                {/if}
                                {#if !appState.isKidProfile && card.caloriesPerServing}
                                  <span class="font-semibold text-fg">{Math.round(card.caloriesPerServing)} kcal</span>
                                {/if}
                                {#if card.proteinPerServingG}
                                  <span class="text-macro-protein font-medium">{Math.round(card.proteinPerServingG)}g P</span>
                                {/if}
                                {#if card.pantryMatchCount && card.pantryMatchCount > 0}
                                  <span class="inline-flex items-center gap-0.5 text-success font-medium">
                                    <PackageCheck class="h-3 w-3" /> {card.pantryMatchCount} in pantry
                                  </span>
                                {/if}
                              </div>
                            </div>

                            <div class="flex items-center justify-between gap-2 pt-1 border-t border-border/60">
                              <a
                                href={card.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                class="inline-flex items-center gap-1 text-[11px] text-muted hover:text-fg"
                              >
                                Source <ExternalLink class="h-3 w-3" />
                              </a>
                              {#if savedId}
                                <a
                                  href={`/meals/recipes/${encodeURIComponent(savedId)}`}
                                  class="inline-flex h-7 items-center gap-1 rounded-lg border border-primary/40 bg-sidebar-accent px-2.5 text-[11px] font-semibold text-sidebar-accent-fg hover:brightness-110 transition"
                                >
                                  Open Recipe <ExternalLink class="h-3 w-3" />
                                </a>
                              {:else}
                                <Button
                                  size="sm"
                                  variant="primary"
                                  disabled={impState === 'importing'}
                                  onclick={() => importHuntedRecipe(card)}
                                >
                                  {#if impState === 'importing'}
                                    <Loader2 class="h-3 w-3 animate-spin" /> Importing…
                                  {:else}
                                    <Download class="h-3 w-3" /> Save to Cookbook
                                  {/if}
                                </Button>
                              {/if}
                            </div>
                          </div>
                        {/each}
                      </div>
                    </div>
                  {/if}

                  {#if msg.recipeMatches && msg.recipeMatches.length > 0}
                    <div class="space-y-2">
                      {#each msg.recipeMatches as match (match.recipeId)}
                        <div class="rounded-xl border border-primary/30 bg-sidebar-accent/40 p-3 text-xs space-y-1.5">
                          <div class="flex flex-wrap items-center justify-between gap-2">
                            <span class="flex items-center gap-1.5 font-semibold text-fg">
                              <Store class="h-3.5 w-3.5 text-primary" />
                              {match.recipeTitle ?? 'Local Store Match'}
                            </span>
                            <a
                              href={`/meals/recipes/${encodeURIComponent(match.recipeId)}`}
                              class="inline-flex items-center gap-1 text-[11px] font-semibold text-primary hover:underline"
                            >
                              View bindings <ExternalLink class="h-3 w-3" />
                            </a>
                          </div>
                          <div class="flex flex-wrap items-center gap-2 text-[11px] tabular-nums text-muted">
                            {#if typeof match.step1MatchedCount === 'number'}
                              <Badge tone="success">{match.step1MatchedCount} matched locally</Badge>
                            {/if}
                            {#if match.pantryCoverage?.totalCount}
                              <Badge tone="neutral">
                                <PackageCheck class="h-3 w-3 text-success" />
                                {match.pantryCoverage.inPantryCount ?? 0}/{match.pantryCoverage.totalCount} in pantry
                              </Badge>
                            {/if}
                            {#if typeof match.estimatedLocalCostPerServingCents === 'number'}
                              <span class="font-semibold text-fg">
                                {match.costCoverage?.isPartial ? '~' : ''}{formatCents(match.estimatedLocalCostPerServingCents)}/serv{match.costCoverage?.isPartial ? '*' : ''}
                              </span>
                            {/if}
                            {#if match.handedOffToBackground}
                              <Badge tone="primary">
                                <Loader2 class="h-3 w-3 animate-spin" /> Researching {match.remainingResearchCount ?? match.unmatchedCount ?? 1} more in background
                              </Badge>
                            {/if}
                          </div>
                        </div>
                      {/each}
                    </div>
                  {/if}

                  {#if msg.productCards && msg.productCards.length > 0}
                    <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
                      {#each msg.productCards as card (card.id)}
                        {@const cardState = busyCards[card.id]}
                        <div class="space-y-1.5">
                          <ProductCard
                            product={toProductCardData(card)}
                            onlog={() => logCard(card)}
                            onaddlist={() => addCardToList(card)}
                          />
                          {#if cardState}
                            <p class="flex items-center gap-1 px-1 text-[11px] text-muted">
                              {#if cardState === 'log' || cardState === 'list'}
                                <Loader2 class="h-3 w-3 animate-spin text-primary" /> {cardState === 'log' ? 'Logging…' : 'Adding to list…'}
                              {:else}
                                <CheckCircle2 class="h-3 w-3 text-success" /> {cardState === 'done-log' ? 'Logged for today' : 'On your shopping list'}
                              {/if}
                            </p>
                          {/if}
                        </div>
                      {/each}
                    </div>
                  {/if}

                  {#if crew.length > 0 || (msg.traceJson && msg.traceJson.length > 0) || msg.reasoning}
                    <div class="space-y-1.5">
                      <div class="flex flex-wrap items-center gap-2 text-[11px] text-muted">
                        {#if crew.length > 0}
                          <span class="inline-flex items-center gap-1 rounded-full border border-border bg-surface-raised px-2 py-0.5">
                            <span class="flex -space-x-1">
                              {#each crew as c (c.id)}
                                <img src={c.sprite} alt={c.name} class="h-4 w-4 pixel-art" />
                              {/each}
                            </span>
                            <span>{crew.map((c) => c.name.replace(' Nomkin', '')).join(' · ')} helped</span>
                          </span>
                        {/if}
                        <button
                          type="button"
                          onclick={() => (openTraceByMsgId = { ...openTraceByMsgId, [msg.id]: !openTraceByMsgId[msg.id] })}
                          class="text-[10px] text-muted hover:text-fg underline cursor-pointer"
                        >
                          {openTraceByMsgId[msg.id] ? 'Hide details' : 'Details'}
                        </button>
                      </div>
                      {#if openTraceByMsgId[msg.id]}
                        <TurnTracePanel
                          reasoning={msg.reasoning}
                          trace={msg.traceJson}
                          provider={msg.providerId}
                          model={msg.modelId}
                          effort={msg.effort}
                          contextTokens={msg.contextTokens}
                          contextWindow={msg.contextWindow}
                        />
                      {/if}
                    </div>
                  {/if}
                </div>
              </div>
            {/if}
          {/each}

          {#if sending}
            <div class="space-y-2.5 py-1" aria-live="polite">
              <NomkinActor
                staff={liveActor}
                mood={liveMood}
                thinking={true}
                showRole={true}
                size="md"
                speech={liveSpeech}
              />
              {#if liveStreamedText}
                <div class="ml-16 rounded-2xl border border-border bg-surface-raised/60 px-3.5 py-2.5 text-sm text-fg">
                  <MarkdownView content={liveStreamedText} />
                </div>
              {/if}
            </div>
          {/if}
        {/if}
      </div>
    </div>

    <!-- Composer with photo attachments + voice dictation -->
    <div class="border-t border-border bg-surface px-3 py-3 sm:px-5" onpaste={handleComposerPaste}>
      {#if pendingPhotos.length > 0}
        <div class="mx-auto mb-2 flex w-full max-w-3xl flex-wrap items-center gap-2">
          {#each pendingPhotos as photo (photo.id)}
            <div class="relative group">
              <img
                src={photo.dataUrl}
                alt={photo.filename}
                class="h-14 w-14 rounded-xl border border-primary/40 object-cover shadow-xs"
              />
              <button
                type="button"
                onclick={() => removePendingPhoto(photo.id)}
                aria-label={`Remove ${photo.filename}`}
                class="absolute -right-1.5 -top-1.5 inline-flex h-5 w-5 items-center justify-center rounded-full bg-danger text-white shadow-sm cursor-pointer"
              >
                <X class="h-3 w-3" />
              </button>
            </div>
          {/each}
        </div>
      {/if}

      <div class="mx-auto flex w-full max-w-3xl items-end gap-2 rounded-2xl border border-border bg-surface-raised p-1.5 shadow-xs focus-within:border-primary/60">
        <input
          bind:this={photoInputEl}
          type="file"
          accept="image/*"
          multiple
          class="hidden"
          onchange={(e) => {
            const input = e.currentTarget as HTMLInputElement
            handlePhotoFiles(input.files)
            input.value = ''
          }}
        />
        <button
          type="button"
          disabled={sending || pendingPhotos.length >= 4}
          onclick={() => photoInputEl?.click()}
          title="Attach food or nutrition label photo"
          aria-label="Attach photo"
          class="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-border bg-surface text-muted hover:border-primary hover:text-primary transition cursor-pointer disabled:opacity-40"
        >
          <ImagePlus class="h-4 w-4" />
        </button>

        <div class="min-w-0 flex-1">
          <VoiceInput
            bind:value={composer}
            multiline
            rows={1}
            sttReady={appState.sttReady}
            ariaLabel={`Message ${assistant.name}`}
            disabled={sending}
            placeholder={`Tell ${assistant.name} what you ate, attach a label photo, or ask anything…`}
            onsubmit={(val) => sendMessage(val)}
          />
        </div>
        <Button
          variant="primary"
          size="md"
          class="h-9 w-9 shrink-0 rounded-xl !px-0"
          disabled={(!composer.trim() && pendingPhotos.length === 0) || sending}
          onclick={() => sendMessage()}
          aria-label="Send message"
        >
          {#if sending}<Loader2 class="h-4 w-4 animate-spin" />{:else}<ArrowUp class="h-4 w-4" />{/if}
        </Button>
      </div>
      <p class="mx-auto mt-1.5 max-w-3xl px-1 text-center text-[10px] text-muted">
        Attach bread bags, nutrition labels, or plate photos — paste directly or tap the photo button.
      </p>
    </div>
  </section>
</div>
