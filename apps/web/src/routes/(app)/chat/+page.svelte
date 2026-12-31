<script lang="ts">
  import { onDestroy, onMount, tick } from 'svelte'
  import { page } from '$app/state'
  import { sanitizeHref } from '$lib/client/markdown'
  import type { AgentEffort, AgentSessionOverrides, AgentTraceEntry } from '@meal-plan/ai'
  import { formatCents } from '@meal-plan/domain'
  import { Badge, Button, ProductCard, Sheet, VoiceInput } from '@meal-plan/ui'
  import {
    ArrowUp,
    ArrowUpRight,
    AudioWaveform,
    BookMarked,
    Brain,
    Bug,
    CalendarDays,
    Camera,
    CheckCircle2,
    CheckSquare,
    Clock,
    Download,
    Dumbbell,
    ExternalLink,
    Eye,
    Flame,
    ImageOff,
    ImagePlus,
    Loader2,
    Lock,
    Mail,
    MapPin,
    MessageSquarePlus,
    PanelLeft,
    PanelLeftClose,
    Plus,
    ShoppingBag,
    Sprout,
    Store,
    Tag,
    Trash2,
    Users,
    UtensilsCrossed,
    Wrench,
    X,
  } from '@lucide/svelte'
  import {
    api,
    toProductCardData,
    type AgentConfigDTO,
    type AgentConversationDTO,
    type AgentMessageDTO,
    type ConversationVisibility,
    type LogsDayResponse,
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
  import AgentSessionHeader, {
    buildSessionModelOverrides,
    resolveSessionModelState,
  } from '$lib/components/AgentSessionHeader.svelte'
  import MarkdownView from '$lib/components/MarkdownView.svelte'
  import NomkinActor from '$lib/components/nomkin/NomkinActor.svelte'
  import NomkinPixelSprite from '$lib/components/nomkin/NomkinPixelSprite.svelte'
  import TurnTracePanel from '$lib/components/TurnTracePanel.svelte'

  interface StarterActionCard {
    title: string
    preview: string
    prompt: string
    icon: typeof Flame
    iconTone: string
  }

  interface AssistantDef {
    id: 'kitchen-chat' | 'meal-planner' | 'store-scout' | 'fitness-coach' | 'quest-keeper' | 'bug-reporter'
    name: string
    role: string
    staffId: 'chat' | 'chef' | 'shopper' | 'coach' | 'keeper' | 'bugReporter'
    cards: readonly StarterActionCard[]
  }

  /** Human-facing squad leads only — background workers never appear here. */
  const ASSISTANTS: readonly AssistantDef[] = [
    {
      id: 'kitchen-chat',
      name: 'Pip',
      role: 'Kitchen Buddy',
      staffId: 'chat',
      cards: [
        {
          title: 'Today’s Totals',
          preview: 'How am I doing on calories and protein so far?',
          prompt: 'How am I doing on calories and protein so far today?',
          icon: Flame,
          iconTone: 'bg-streak/12 text-streak',
        },
        {
          title: 'Log a Meal or Photo',
          preview: 'Log what I ate or inspect a photo',
          prompt: 'I want to log a meal — check what I have logged today so far, and I will tell you what I ate or drop a photo.',
          icon: Camera,
          iconTone: 'bg-xp/12 text-xp',
        },
        {
          title: 'Weekly Meal Plan',
          preview: 'What’s on our meal plan this week?',
          prompt: 'What’s on our meal plan this week?',
          icon: CalendarDays,
          iconTone: 'bg-primary/12 text-primary',
        },
        {
          title: 'Family Messages',
          preview: 'Check my family inbox or send a note',
          prompt: 'Check my family inbox for any new messages.',
          icon: Mail,
          iconTone: 'bg-level/12 text-level',
        },
      ],
    },
    {
      id: 'meal-planner',
      name: 'Miso',
      role: 'Meal Chef',
      staffId: 'chef',
      cards: [
        {
          title: 'Quick Weeknight Plan',
          preview: 'Plan 5 fast meals my whole family will eat',
          prompt: 'Plan 5 quick weeknight meals my whole family will eat',
          icon: CalendarDays,
          iconTone: 'bg-primary/12 text-primary',
        },
        {
          title: 'High-Protein Prep',
          preview: 'Build a high-protein meal prep plan for this week',
          prompt: 'Build a high-protein meal prep plan for this week',
          icon: Flame,
          iconTone: 'bg-streak/12 text-streak',
        },
        {
          title: 'Balanced 7-Day Week',
          preview: 'Build a balanced week around our calorie targets',
          prompt: 'Build a balanced 7-day meal plan around our calorie targets',
          icon: UtensilsCrossed,
          iconTone: 'bg-xp/12 text-xp',
        },
        {
          title: 'Kid-Friendly Ideas',
          preview: 'Meals with extra protein and veggies kids enjoy',
          prompt: 'Find kid-friendly meal ideas with extra protein and veggies',
          icon: Sprout,
          iconTone: 'bg-success/12 text-success',
        },
      ],
    },
    {
      id: 'store-scout',
      name: 'Dash',
      role: 'Store Runner',
      staffId: 'shopper',
      cards: [
        {
          title: 'This Week’s Deals',
          preview: 'Best deals at my approved local stores',
          prompt: 'What are the best deals at my approved stores this week?',
          icon: Tag,
          iconTone: 'bg-streak/12 text-streak',
        },
        {
          title: 'Cheapest Grocery Run',
          preview: 'Which store near me is cheapest for my list?',
          prompt: 'Which store near me is cheapest for my shopping list?',
          icon: ShoppingBag,
          iconTone: 'bg-primary/12 text-primary',
        },
        {
          title: 'Local Farmers Markets',
          preview: 'Find fresh markets close to me this weekend',
          prompt: 'Find a farmers market close to me this weekend',
          icon: MapPin,
          iconTone: 'bg-success/12 text-success',
        },
        {
          title: 'Multi-Store Split',
          preview: 'Split my shopping list across stores to save',
          prompt: 'Split my list across stores to save the most money',
          icon: Store,
          iconTone: 'bg-xp/12 text-xp',
        },
      ],
    },
    {
      id: 'fitness-coach',
      name: 'Bolt',
      role: 'Movement Coach',
      staffId: 'coach',
      cards: [
        {
          title: 'Suggest a 20m Session',
          preview: 'Give me a fun workout matching my equipment today',
          prompt: 'Suggest a 20-minute workout I can do today based on my recent sessions.',
          icon: Dumbbell,
          iconTone: 'bg-streak/12 text-streak',
        },
        {
          title: 'Log Today’s Movement',
          preview: 'Record strength sets, a walk, run, or sports play',
          prompt: 'I want to log a workout or active movement session for today.',
          icon: Flame,
          iconTone: 'bg-primary/12 text-primary',
        },
        {
          title: 'Weekly Movement Pulse',
          preview: 'How have my sessions, hydration & PRs looked?',
          prompt: 'Check my workouts and hydration from the past 7 days.',
          icon: CheckCircle2,
          iconTone: 'bg-xp/12 text-xp',
        },
        {
          title: 'Recovery & Mobility',
          preview: 'Easy stretch or recovery routine after sitting/training',
          prompt: 'Give me a 10-minute gentle mobility reset and check my recovery.',
          icon: Sprout,
          iconTone: 'bg-success/12 text-success',
        },
      ],
    },
    {
      id: 'quest-keeper',
      name: 'Tally',
      role: 'Quest Keeper',
      staffId: 'keeper',
      cards: [
        {
          title: 'Today’s Habits & Streaks',
          preview: 'See what habits are left today and check them off',
          prompt: 'Check my habits today and tell me which ones are left.',
          icon: CheckSquare,
          iconTone: 'bg-level/12 text-level',
        },
        {
          title: 'Build a Routine Board',
          preview: 'Create a morning, evening, or Sunday meal prep checklist',
          prompt: 'Help me build a practical 5-step morning or Sunday meal prep routine checklist.',
          icon: CalendarDays,
          iconTone: 'bg-primary/12 text-primary',
        },
        {
          title: 'Prep From This Week’s Meals',
          preview: 'Turn our weekly meal plan into a Sunday prep checklist',
          prompt: 'Look at our meal plan for this week and create a prep checklist for it.',
          icon: UtensilsCrossed,
          iconTone: 'bg-xp/12 text-xp',
        },
        {
          title: 'Family Chore Board',
          preview: 'Make a cheerful daily checklist the household can share',
          prompt: 'Create a fun shared household checklist for evening reset.',
          icon: Sprout,
          iconTone: 'bg-success/12 text-success',
        },
      ],
    },
    {
      id: 'bug-reporter',
      name: 'Dev',
      role: 'Report bugs & UX issues',
      staffId: 'bugReporter',
      cards: [
        {
          title: 'Report a Broken Feature',
          preview: 'Something crashed, errored, or did not save properly',
          prompt: 'I found a bug in the app and want to report it with repro steps.',
          icon: Bug,
          iconTone: 'bg-danger/12 text-danger',
        },
        {
          title: 'Layout or Mobile Glitch',
          preview: 'Overlapping text, cut-off buttons, or theme contrast issue',
          prompt: 'I noticed a UI or layout issue on a page and want to file a report.',
          icon: Wrench,
          iconTone: 'bg-warning/12 text-warning',
        },
        {
          title: 'AI Chat or Tool Issue',
          preview: 'An assistant gave wrong data or a tool call failed',
          prompt: 'An AI assistant did something unexpected and I want to file a bug report.',
          icon: Brain,
          iconTone: 'bg-primary/12 text-primary',
        },
        {
          title: 'Check Open Reports',
          preview: 'See recent bug reports already logged by our household',
          prompt: 'List our recent bug reports so I can see if this issue is already logged.',
          icon: CheckSquare,
          iconTone: 'bg-level/12 text-level',
        },
      ],
    },
  ]

  type LoggedItem = NonNullable<AgentMessageDTO['loggedItems']>[number] & {
    logDate?: string
    mealSlot?: string
    itemCount?: number
  }

  interface SentFamilyMessageView {
    id?: string
    toMemberId?: string | null
    toMemberName?: string | null
    category?: string
    body?: string
    linkedHref?: string | null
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
    familyMessages?: SentFamilyMessageView[]
    huntedRecipes?: HuntedRecipeCardView[]
    recipeMatches?: RecipeStoreMatchView[]
    imagePreviews?: Array<{ filename: string; dataUrl: string }>
  }

  const MAX_ATTACHED_PHOTOS = 4
  const MAX_IMAGE_BYTES = 4 * 1024 * 1024
  const COMPRESS_THRESHOLD_BYTES = 1.5 * 1024 * 1024

  function assistantFor(agentId: string | null | undefined): AssistantDef {
    return ASSISTANTS.find((a) => a.id === agentId) ?? ASSISTANTS[0]!
  }

  let conversations = $state<AgentConversationDTO[]>([])
  let activeConversationId = $state<string | null>(null)
  let draftVisibility = $state<ConversationVisibility>('private')
  let updatingVisibility = $state(false)
  let messages = $state<RichChatMessage[]>([])
  let selectedAgentId = $state<AssistantDef['id']>('kitchen-chat')

  let providers = $state<ProviderRecordDTO[]>([])
  let providersLoaded = $state(false)
  let agentConfigs = $state<AgentConfigDTO[]>([])
  let sessionOverrides = $state<AgentSessionOverrides>({})

  // Live Personal Day HUD + Family Inbox count for the left rail
  let dayHud = $state<LogsDayResponse | null>(null)
  let loadingHud = $state(false)
  let familyUnreadCount = $state(0)
  let lastHudKey: string | null = null

  let composer = $state('')
  let pendingPhotos = $state<PendingPhotoAttachment[]>([])
  let queuedPhotosForVisionSwitch = $state<File[]>([])
  let visionNoticeOpen = $state(false)
  let dragDepth = $state(0)
  let sending = $state(false)
  let liveActor = $state<NomkinStaffMember>(NOMKIN_STAFF.chat)
  let liveMood = $state<NomkinMood>('dance')
  let liveSpeech = $state('Listening carefully…')
  let activeToolStaff = $state<NomkinStaffMember | null>(null)
  let activeToolLabel = $state('')
  let liveStreamedText = $state('')
  let activeStreamAbort: AbortController | null = null
  let pendingStreamBuffer = ''
  let lastStreamStep = 0
  let needsParagraphBreak = false
  let streamFlushTimer: ReturnType<typeof setTimeout> | null = null

  function flushStreamBuffer() {
    if (streamFlushTimer) {
      clearTimeout(streamFlushTimer)
      streamFlushTimer = null
    }
    if (pendingStreamBuffer !== liveStreamedText) {
      liveStreamedText = pendingStreamBuffer
    }
  }

  function scheduleStreamFlush() {
    if (streamFlushTimer) return
    streamFlushTimer = setTimeout(() => {
      streamFlushTimer = null
      liveStreamedText = pendingStreamBuffer
    }, 55)
  }

  onDestroy(() => {
    activeStreamAbort?.abort()
    activeStreamAbort = null
    if (streamFlushTimer) {
      clearTimeout(streamFlushTimer)
      streamFlushTimer = null
    }
  })
  let openTraceByMsgId = $state<Record<string, boolean>>({})
  let photoInputEl = $state<HTMLInputElement | null>(null)
  let loadingThread = $state(false)
  let threadLoadError = $state<string | null>(null)
  let threadLoadSeq = 0
  let localMsgSeq = 0
  let loadingList = $state(true)
  let sidebarOpen = $state(true)
  let mobileHistoryOpen = $state(false)
  let streamEl = $state<HTMLDivElement | null>(null)
  let busyCards = $state<Record<string, 'log' | 'list' | 'done-log' | 'done-list'>>({})
  let importingRecipes = $state<Record<string, 'importing' | { id: string }>>({})
  let loadedAdminAgents = false
  let loadedUserId: string | null = null

  const assistant = $derived(assistantFor(selectedAgentId))
  const activeConversation = $derived(
    activeConversationId ? (conversations.find((c) => c.id === activeConversationId) ?? null) : null,
  )
  const activeVisibility = $derived<ConversationVisibility>(
    activeConversation?.visibility ?? draftVisibility,
  )
  function canManageConversation(conv: AgentConversationDTO): boolean {
    if (conv.visibility !== 'household') return true
    if (!appState.user) return false
    if (conv.userId === appState.user.id) return true
    return appState.householdRole === 'owner'
  }
  const canChangeVisibility = $derived.by(() => {
    if (!activeConversation) return true
    return canManageConversation(activeConversation)
  })
  const currentAgentConfig = $derived(agentConfigs.find((a) => a.agentId === selectedAgentId) ?? null)
  const modelState = $derived(
    resolveSessionModelState({
      agentId: selectedAgentId,
      agentConfig: currentAgentConfig,
      providers,
      overrides: sessionOverrides,
    }),
  )
  const canAttachImages = $derived(modelState.canAttachImages)
  const hasAnyChatProvider = $derived(modelState.chatProviders.length > 0)
  const bestVisionFallback = $derived(modelState.bestVisionFallback)
  const activeModelLabel = $derived(
    modelState.currentModelLabel || modelState.currentModelId || 'This model',
  )
  const isDraggingFiles = $derived(dragDepth > 0)

  const userFirstName = $derived.by(() => {
    const raw = (
      appState.currentUserMember?.displayName ??
      appState.user?.name ??
      appState.activeMember?.displayName ??
      ''
    ).trim()
    return raw ? (raw.split(/\s+/)[0] ?? raw) : ''
  })

  // Live Day HUD derived math
  const dayTargetCal = $derived(
    dayHud?.target?.calories ?? appState.activeMember?.dailyCalorieTarget ?? 2000,
  )
  const dayCalories = $derived(Math.round(dayHud?.totals.calories ?? 0))
  const dayProtein = $derived(Math.round(dayHud?.totals.proteinG ?? 0))
  const dayCarbs = $derived(Math.round(dayHud?.totals.carbsG ?? 0))
  const dayFat = $derived(Math.round(dayHud?.totals.fatG ?? 0))
  const dayFiber = $derived(Math.round(dayHud?.totals.fiberG ?? 0))
  const dayCalPct = $derived(
    dayTargetCal > 0 ? Math.min(100, Math.round((dayCalories / dayTargetCal) * 100)) : 0,
  )
  const dayRemainingCal = $derived(Math.max(0, Math.round(dayTargetCal - dayCalories)))

  const emptyStateSubtitle = $derived.by(() => {
    const scopeText = activeVisibility === 'household' ? 'Shared with your household' : 'Private to you'
    if (appState.isKidProfile) {
      return `Growth-positive mode · ${scopeText}`
    }
    if (dayHud && dayTargetCal > 0) {
      if (dayCalories < dayTargetCal) {
        return `${dayRemainingCal.toLocaleString()} kcal remaining today · ${scopeText}`
      }
      return `${dayCalories.toLocaleString()} / ${Math.round(dayTargetCal).toLocaleString()} kcal today · ${scopeText}`
    }
    return `${scopeText} · Ask anything or drop a photo`
  })

  // Full 5-Buddy Squad Lineup: matches the top header pills 1-to-1 so there's zero mascot confusion
  const partyLineup = ASSISTANTS

  // Household AI Memories Popover
  let memoriesOpen = $state(false)
  let chatMemories = $state<Array<{ id: string; category: string; fact: string }>>([])
  let chatMemoryDraft = $state('')

  async function loadChatMemories() {
    const mid = appState.activeMemberId
    const qs = mid ? `?memberId=${encodeURIComponent(mid)}` : ''
    try {
      const res = await fetch(`/api/memories${qs}`)
      if (res.ok) {
        const d = await res.json()
        chatMemories = d.memories ?? []
      }
    } catch {
      // non-fatal
    }
  }

  async function addChatMemory(e: Event) {
    e.preventDefault()
    if (!chatMemoryDraft.trim()) return
    const res = await fetch('/api/memories', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ memberId: appState.activeMemberId ?? null, category: 'preference', fact: chatMemoryDraft.trim() }),
    })
    if (res.ok) {
      chatMemoryDraft = ''
      await loadChatMemories()
    }
  }

  async function deleteChatMemory(id: string) {
    const res = await fetch(`/api/memories/${encodeURIComponent(id)}`, { method: 'DELETE' })
    if (res.ok) {
      chatMemories = chatMemories.filter((m) => m.id !== id)
    }
  }

  const showVisionNotice = $derived(
    providersLoaded &&
      !canAttachImages &&
      (visionNoticeOpen || pendingPhotos.length > 0 || queuedPhotosForVisionSwitch.length > 0),
  )

  const familyConversations = $derived(
    conversations.filter((c) => c.visibility === 'household'),
  )

  const groupedPrivateConversations = $derived.by(() => {
    const startOfToday = new Date()
    startOfToday.setHours(0, 0, 0, 0)
    const weekAgo = startOfToday.getTime() - 6 * 86_400_000
    const groups: Array<{ label: string; items: AgentConversationDTO[] }> = [
      { label: 'Today', items: [] },
      { label: 'This week', items: [] },
      { label: 'Earlier', items: [] },
    ]
    for (const c of conversations) {
      if (c.visibility === 'household') continue
      const t = new Date(c.updatedAt).getTime()
      if (t >= startOfToday.getTime()) groups[0]!.items.push(c)
      else if (t >= weekAgo) groups[1]!.items.push(c)
      else groups[2]!.items.push(c)
    }
    return groups.filter((g) => g.items.length > 0)
  })

  function parseFamilyMessageFromPayload(
    raw: Record<string, unknown>,
    inputRaw?: string,
  ): SentFamilyMessageView | null {
    const candidate =
      (raw.message && typeof raw.message === 'object' ? (raw.message as Record<string, unknown>) : null) ??
      (raw.familyMessage && typeof raw.familyMessage === 'object'
        ? (raw.familyMessage as Record<string, unknown>)
        : null) ??
      raw

    let inputParsed: Record<string, unknown> = {}
    if (inputRaw) {
      try {
        const parsed = JSON.parse(inputRaw)
        if (parsed && typeof parsed === 'object') inputParsed = parsed as Record<string, unknown>
      } catch {
        // ignore non-JSON input
      }
    }

    const toMemberId =
      typeof candidate.toMemberId === 'string'
        ? candidate.toMemberId
        : typeof inputParsed.toMemberId === 'string'
          ? inputParsed.toMemberId
          : null

    let toMemberName =
      typeof candidate.toMemberName === 'string'
        ? candidate.toMemberName
        : typeof candidate.recipientName === 'string'
          ? candidate.recipientName
          : typeof candidate.recipient === 'string'
            ? candidate.recipient
            : typeof inputParsed.toMemberName === 'string'
              ? inputParsed.toMemberName
              : typeof inputParsed.recipient === 'string'
                ? inputParsed.recipient
                : null

    if (!toMemberName && toMemberId) {
      toMemberName = appState.members.find((m) => m.id === toMemberId)?.displayName ?? null
    }

    const body =
      typeof candidate.body === 'string'
        ? candidate.body
        : typeof inputParsed.body === 'string'
          ? inputParsed.body
          : typeof inputParsed.message === 'string'
            ? inputParsed.message
            : undefined

    const id = typeof candidate.id === 'string' ? candidate.id : undefined
    const category =
      typeof candidate.category === 'string'
        ? candidate.category
        : typeof inputParsed.category === 'string'
          ? inputParsed.category
          : undefined
    const linkedHref =
      typeof candidate.linkedHref === 'string'
        ? candidate.linkedHref
        : typeof inputParsed.linkedHref === 'string'
          ? inputParsed.linkedHref
          : null

    if (!id && !body && !toMemberName && raw.ok !== true && raw.sent !== true) return null
    return { id, toMemberId, toMemberName, category, body, linkedHref }
  }

  /** Recover & deduplicate inline Product Cards, logged meals, family messages, hunted recipes & store matches. */
  function hydrateFromTrace(msg: RichChatMessage): RichChatMessage {
    if (msg.role !== 'assistant') return msg

    const cards: ProductDTO[] = []
    const cardIdxById = new Map<string, number>()
    const upsertCard = (card: ProductDTO | undefined) => {
      if (!card?.id) return
      const existing = cardIdxById.get(card.id)
      if (existing !== undefined) cards[existing] = card
      else {
        cardIdxById.set(card.id, cards.length)
        cards.push(card)
      }
    }

    const logged: LoggedItem[] = []
    const loggedIdxById = new Map<string, number>()
    const upsertLogged = (item: LoggedItem | undefined, itemCount?: number) => {
      if (!item?.title) return
      const normalized = itemCount && itemCount > 1 ? { ...item, itemCount } : item
      if (normalized.id) {
        const existing = loggedIdxById.get(normalized.id)
        if (existing !== undefined) {
          logged[existing] = { ...logged[existing], ...normalized }
          return
        }
        loggedIdxById.set(normalized.id, logged.length)
      }
      logged.push(normalized)
    }

    const famMsgs: SentFamilyMessageView[] = []
    const seenFamKeys = new Set<string>()
    const pushFam = (fm: SentFamilyMessageView | undefined) => {
      if (!fm) return
      const key = fm.id || `${fm.toMemberName ?? 'all'}:${fm.body ?? ''}`
      if (seenFamKeys.has(key)) return
      seenFamKeys.add(key)
      famMsgs.push(fm)
    }

    const hunted: HuntedRecipeCardView[] = []
    const seenHuntedKeys = new Set<string>()
    const pushHunted = (card: HuntedRecipeCardView | undefined) => {
      if (!card?.url || !card?.title) return
      const key = card.id || card.url
      if (seenHuntedKeys.has(key) || seenHuntedKeys.has(card.url)) return
      seenHuntedKeys.add(key)
      seenHuntedKeys.add(card.url)
      hunted.push(card)
    }

    const matches: RecipeStoreMatchView[] = []
    const matchIdxById = new Map<string, number>()
    const upsertMatch = (match: RecipeStoreMatchView | undefined) => {
      if (!match?.recipeId) return
      const existing = matchIdxById.get(match.recipeId)
      if (existing !== undefined) matches[existing] = match
      else {
        matchIdxById.set(match.recipeId, matches.length)
        matches.push(match)
      }
    }

    for (const c of msg.productCards ?? []) upsertCard(c)
    for (const l of msg.loggedItems ?? []) upsertLogged(l)
    for (const f of msg.familyMessages ?? []) pushFam(f)
    for (const h of msg.huntedRecipes ?? []) pushHunted(h)
    for (const m of msg.recipeMatches ?? []) upsertMatch(m)

    if (Array.isArray(msg.traceJson)) {
      for (const entry of msg.traceJson as AgentTraceEntry[]) {
        if (entry.kind !== 'tool' || entry.error) continue
        const out = (entry as { output?: string }).output
        if (!out) continue
        try {
          const parsed = JSON.parse(out) as Record<string, unknown> & {
            product?: ProductDTO
            loggedItem?: LoggedItem
            updatedLog?: LoggedItem
            log?: LoggedItem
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
          }
          if (entry.name === 'save_product_card' && parsed.product?.id) {
            upsertCard(parsed.product)
          }
          if (
            entry.name === 'log_food' ||
            entry.name === 'log_meal_capture' ||
            entry.name === 'update_food_log' ||
            entry.name === 'solidify_meal_log'
          ) {
            if (parsed.primaryLog?.title) {
              upsertLogged(parsed.primaryLog, Array.isArray(parsed.items) ? parsed.items.length : undefined)
              for (const sib of parsed.siblingLogs ?? []) {
                upsertLogged(sib)
              }
            } else if (parsed.loggedItem?.title) {
              upsertLogged(parsed.loggedItem)
            } else if (parsed.updatedLog?.title) {
              upsertLogged(parsed.updatedLog)
            } else if (parsed.log?.title) {
              upsertLogged(parsed.log)
            }
          }
          if (entry.name === 'send_family_message') {
            const fm = parseFamilyMessageFromPayload(parsed, entry.input)
            if (fm) pushFam(fm)
          }
          if (entry.name === 'hunt_recipes' && Array.isArray(parsed.cards)) {
            for (const card of parsed.cards) pushHunted(card)
          }
          if (entry.name === 'match_recipe_to_stores' && parsed.recipeId) {
            upsertMatch({
              recipeId: parsed.recipeId,
              recipeTitle: parsed.recipeTitle,
              step1MatchedCount: parsed.step1MatchedCount,
              unmatchedCount: parsed.unmatchedCount,
              handedOffToBackground: parsed.handedOffToBackground,
              remainingResearchCount: parsed.remainingResearchCount,
              estimatedLocalCostPerServingCents: parsed.estimatedLocalCostPerServingCents,
              costCoverage: parsed.costCoverage,
              outOfPocketToShopCents: parsed.outOfPocketToShopCents,
            })
          }
        } catch {
          // truncated or non-JSON tool output
        }
      }
    }

    return {
      ...msg,
      productCards: cards.length ? cards : undefined,
      loggedItems: logged.length ? logged : undefined,
      familyMessages: famMsgs.length ? famMsgs : undefined,
      huntedRecipes: hunted.length ? hunted : undefined,
      recipeMatches: matches.length ? matches : undefined,
    }
  }

  async function scrollToBottom(smooth = true) {
    await tick()
    if (!streamEl) return
    streamEl.scrollTo({ top: streamEl.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
  }

  function isNearBottom(): boolean {
    if (!streamEl) return true
    return streamEl.scrollHeight - streamEl.scrollTop - streamEl.clientHeight < 140
  }

  async function refreshConversations() {
    try {
      conversations = await api.listConversations()
    } catch {
      // keep existing list
    }
  }

  async function refreshDayHud(memberId = appState.activeMemberId) {
    if (!appState.user) return
    loadingHud = true
    try {
      dayHud = await api.getLogs(todayIso(), memberId)
    } catch {
      // keep existing summary on transient error
    } finally {
      loadingHud = false
    }
  }

  async function refreshFamilyUnreadCount() {
    if (!appState.user) return
    try {
      const res = await api.listFamilyMessages()
      familyUnreadCount = res.unreadCount
    } catch {
      // ignore
    }
  }

  async function loadBootstrap() {
    if (!appState.user) return
    const isAdmin = appState.isAdmin === true
    loadedUserId = appState.user.id
    if (isAdmin) loadedAdminAgents = true
    loadingList = true

    const [convRes, provRes, agRes, famRes] = await Promise.allSettled([
      api.listConversations(),
      api.listHouseholdProviders(),
      isAdmin ? api.listAgents() : Promise.resolve<AgentConfigDTO[]>([]),
      api.listFamilyMessages(),
    ])

    if (convRes.status === 'fulfilled') conversations = convRes.value
    loadingList = false
    if (provRes.status === 'fulfilled') {
      providers = provRes.value.providers
      if (provRes.value.capabilities) appState.capabilities = provRes.value.capabilities
    } else {
      providers = []
    }
    providersLoaded = true
    if (agRes.status === 'fulfilled') agentConfigs = agRes.value
    if (famRes.status === 'fulfilled') familyUnreadCount = famRes.value.unreadCount
  }

  onMount(() => {
    const agentParam = page.url.searchParams.get('agent')
    if (agentParam) {
      selectedAgentId = assistantFor(agentParam).id
    }
    void loadBootstrap()
    void loadChatMemories()
    const resetDrag = () => {
      dragDepth = 0
    }
    const handleInboxCount = (ev: Event) => {
      const detail = (ev as CustomEvent<{ unreadCount?: number }>).detail
      if (typeof detail?.unreadCount === 'number') {
        familyUnreadCount = detail.unreadCount
      }
    }
    const handleFamilyMessageSent = () => {
      void refreshFamilyUnreadCount()
    }
    window.addEventListener('dragend', resetDrag)
    window.addEventListener('drop', resetDrag)
    window.addEventListener('mealplan:family-inbox-count', handleInboxCount)
    window.addEventListener('mealplan:family-message-sent', handleFamilyMessageSent)
    window.dispatchEvent(new CustomEvent('mealplan:request-family-inbox-count'))
    return () => {
      window.removeEventListener('dragend', resetDrag)
      window.removeEventListener('drop', resetDrag)
      window.removeEventListener('mealplan:family-inbox-count', handleInboxCount)
      window.removeEventListener('mealplan:family-message-sent', handleFamilyMessageSent)
    }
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
      lastHudKey = null
      dayHud = null
      familyUnreadCount = 0
      providers = []
      providersLoaded = false
      conversations = []
      agentConfigs = []
      activeConversationId = null
      draftVisibility = 'private'
      messages = []
      sessionOverrides = {}
      pendingPhotos = []
      queuedPhotosForVisionSwitch = []
      visionNoticeOpen = false
    }
  })

  // Keep Live Personal Day HUD synchronized with active member
  $effect(() => {
    const uid = appState.user?.id ?? null
    const mid = appState.activeMemberId ?? null
    if (!uid) return
    const key = `${uid}:${mid ?? 'default'}`
    if (key !== lastHudKey) {
      lastHudKey = key
      void refreshDayHud(mid)
    }
  })

  // If the user switches to a vision-capable model while photos were queued, attach them automatically
  $effect(() => {
    if (canAttachImages && queuedPhotosForVisionSwitch.length > 0) {
      const files = [...queuedPhotosForVisionSwitch]
      queuedPhotosForVisionSwitch = []
      visionNoticeOpen = false
      void attachPhotoFiles(files)
    } else if (canAttachImages && visionNoticeOpen) {
      visionNoticeOpen = false
    }
  })

  let pendingSseRefresh = false
  let turnGeneration = 0

  function abortActiveTurn() {
    turnGeneration++
    pendingSseRefresh = false
    if (activeStreamAbort) {
      activeStreamAbort.abort()
      activeStreamAbort = null
    }
    if (streamFlushTimer) {
      clearTimeout(streamFlushTimer)
      streamFlushTimer = null
    }
    pendingStreamBuffer = ''
    liveStreamedText = ''
    sending = false
  }

  function mergePreservedImagePreviews(
    prevMessages: RichChatMessage[],
    nextMessages: RichChatMessage[],
  ): RichChatMessage[] {
    const previewsById = new Map<string, NonNullable<RichChatMessage['imagePreviews']>>()
    const fetchedIds = new Set(nextMessages.map((m) => m.id))
    const unmatchedLocal: Array<{
      content: string
      senderUserId: string | null
      imagePreviews: NonNullable<RichChatMessage['imagePreviews']>
    }> = []

    for (const prev of prevMessages) {
      if (prev.role !== 'user' || !prev.imagePreviews?.length) continue
      if (fetchedIds.has(prev.id)) {
        previewsById.set(prev.id, prev.imagePreviews)
      } else {
        unmatchedLocal.push({
          content: prev.content,
          senderUserId: prev.senderUserId ?? null,
          imagePreviews: prev.imagePreviews,
        })
      }
    }

    const merged = nextMessages.map((msg) => {
      if (msg.role === 'user' && !msg.imagePreviews?.length) {
        const byId = previewsById.get(msg.id)
        if (byId) return { ...msg, imagePreviews: byId }
      }
      return msg
    })

    if (unmatchedLocal.length > 0) {
      for (let i = merged.length - 1; i >= 0 && unmatchedLocal.length > 0; i--) {
        const msg = merged[i]!
        if (msg.role !== 'user' || msg.imagePreviews?.length) continue
        let matchIdx = -1
        for (let j = unmatchedLocal.length - 1; j >= 0; j--) {
          const cand = unmatchedLocal[j]!
          if (
            cand.content === msg.content &&
            (!cand.senderUserId || !msg.senderUserId || cand.senderUserId === msg.senderUserId)
          ) {
            matchIdx = j
            break
          }
        }
        if (matchIdx >= 0) {
          const [matched] = unmatchedLocal.splice(matchIdx, 1)
          merged[i] = { ...msg, imagePreviews: matched!.imagePreviews }
        }
      }
    }

    return merged
  }

  // Live SSE updates while an existing Family Chat is open
  async function silentRefreshActiveThread(convId: string) {
    if (sending || activeConversationId !== convId) return
    try {
      const wasNearBottom = isNearBottom()
      const res = await api.getConversation(convId)
      if (activeConversationId !== convId || sending) return
      if (res.conversation) {
        conversations = conversations.map((c) =>
          c.id === res.conversation.id ? { ...c, ...res.conversation } : c,
        )
      }
      const hydrated = (res.messages ?? []).map(hydrateFromTrace)
      messages = mergePreservedImagePreviews(messages, hydrated)
      if (wasNearBottom) void scrollToBottom(false)
    } catch (err) {
      const status = (err as { status?: number } | null)?.status
      if (status === 403 || status === 404) {
        startNewChat(undefined, 'private')
        void refreshConversations()
      }
    }
  }

  $effect(() => {
    if (typeof window === 'undefined' || typeof EventSource === 'undefined') return
    const convId = activeConversationId
    const vis = activeVisibility
    if (!convId || vis !== 'household') return

    const es = new EventSource(`/api/ai/conversations/${encodeURIComponent(convId)}/events`)
    let hasOpened = false
    const onThreadUpdate = () => {
      if (sending) {
        pendingSseRefresh = true
        return
      }
      void silentRefreshActiveThread(convId)
      void refreshConversations()
    }
    const onOpen = () => {
      if (!hasOpened) {
        hasOpened = true
        return
      }
      onThreadUpdate()
    }
    const onError = () => {
      if (es.readyState !== EventSource.CLOSED) return
      onThreadUpdate()
    }
    const onDeleted = () => {
      es.close()
      abortActiveTurn()
      startNewChat(undefined, 'private')
      conversations = conversations.filter((c) => c.id !== convId)
      void refreshConversations()
    }
    const onVisibilityChanged = (ev: MessageEvent) => {
      try {
        const payload = JSON.parse(String(ev.data ?? '{}')) as {
          visibility?: ConversationVisibility
          userId?: string | null
        }
        if (payload.visibility === 'private') {
          es.close()
          const ownerId = payload.userId !== undefined ? payload.userId : (activeConversation?.userId ?? null)
          if (ownerId !== appState.user?.id) {
            abortActiveTurn()
            startNewChat(undefined, 'private')
          } else {
            draftVisibility = 'private'
            conversations = conversations.map((c) =>
              c.id === convId ? { ...c, visibility: 'private', userId: ownerId } : c,
            )
          }
          void refreshConversations()
          return
        }
      } catch {
        // ignore malformed payload
      }
      void refreshConversations()
      if (!sending) void silentRefreshActiveThread(convId)
    }

    es.addEventListener('open', onOpen)
    es.addEventListener('error', onError)
    es.addEventListener('message_created', onThreadUpdate)
    es.addEventListener('turn_done', onThreadUpdate)
    es.addEventListener('visibility_changed', onVisibilityChanged)
    es.addEventListener('deleted', onDeleted)

    return () => {
      es.removeEventListener('open', onOpen)
      es.removeEventListener('error', onError)
      es.removeEventListener('message_created', onThreadUpdate)
      es.removeEventListener('turn_done', onThreadUpdate)
      es.removeEventListener('visibility_changed', onVisibilityChanged)
      es.removeEventListener('deleted', onDeleted)
      es.close()
    }
  })

  async function selectConversation(conv: AgentConversationDTO, forceReload = false) {
    mobileHistoryOpen = false
    if (!forceReload && conv.id === activeConversationId && messages.length > 0 && !threadLoadError) return
    const seq = ++threadLoadSeq
    activeConversationId = conv.id
    draftVisibility = conv.visibility ?? 'private'
    selectedAgentId = assistantFor(conv.agentId).id
    sessionOverrides = conv.sessionOverrides ?? {}
    threadLoadError = null
    loadingThread = true
    try {
      const res = await api.getConversation(conv.id)
      if (seq !== threadLoadSeq) return
      if (res.conversation) {
        draftVisibility = res.conversation.visibility ?? draftVisibility
        conversations = conversations.map((c) =>
          c.id === res.conversation.id ? { ...c, ...res.conversation } : c,
        )
      }
      messages = (res.messages ?? []).map(hydrateFromTrace)
      void scrollToBottom(false)
    } catch (err) {
      if (seq !== threadLoadSeq) return
      const msg = err instanceof Error ? err.message : 'Could not load conversation'
      threadLoadError = msg
      messages = []
      appState.pushToast(msg, 'danger')
    } finally {
      if (seq === threadLoadSeq) loadingThread = false
    }
  }

  function startNewChat(
    agentId: AssistantDef['id'] = selectedAgentId,
    visibility: ConversationVisibility = 'private',
  ) {
    threadLoadSeq++
    selectedAgentId = assistantFor(agentId).id
    activeConversationId = null
    draftVisibility = visibility
    messages = []
    threadLoadError = null
    loadingThread = false
    sessionOverrides = {}
    pendingPhotos = []
    queuedPhotosForVisionSwitch = []
    visionNoticeOpen = false
    mobileHistoryOpen = false
  }

  async function setVisibility(next: ConversationVisibility) {
    if (updatingVisibility || next === activeVisibility) return
    if (!activeConversationId) {
      draftVisibility = next
      return
    }
    if (!canChangeVisibility) {
      appState.pushToast('Only the thread creator or household owner can change visibility.', 'info')
      return
    }
    if (activeVisibility === 'private' && next === 'household') {
      if (
        typeof window !== 'undefined' &&
        !window.confirm(
          'Share this thread with everyone in your household? They can read all earlier messages and the data that the assistant looked up.',
        )
      ) {
        return
      }
    }
    const targetId = activeConversationId
    const targetOwnerId = activeConversation?.userId ?? null
    updatingVisibility = true
    try {
      const res = await api.updateConversation(targetId, { visibility: next })
      const updated = res.conversation
      const nextVis = updated?.visibility ?? next
      const ownerId = updated?.userId ?? targetOwnerId
      if (nextVis === 'private' && ownerId !== null && ownerId !== appState.user?.id) {
        conversations = conversations.filter((c) => c.id !== targetId)
        if (activeConversationId === targetId) {
          startNewChat(undefined, 'private')
        }
        appState.pushToast('Thread made private and closed.', 'info', 2800)
        return
      }
      if (activeConversationId === targetId) {
        draftVisibility = nextVis
      }
      conversations = conversations.map((c) =>
        c.id === targetId ? { ...c, ...updated, visibility: nextVis } : c,
      )
      appState.pushToast(
        nextVis === 'household' ? 'Shared with your household' : 'Switched back to Private',
        'success',
        2800,
      )
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not update visibility', 'danger')
    } finally {
      updatingVisibility = false
    }
  }

  function isOwnMessage(msg: AgentMessageDTO): boolean {
    if (!appState.user) return true
    if (msg.senderUserId) return msg.senderUserId === appState.user.id
    if (msg.senderMemberId) {
      return Boolean(appState.currentUserMember?.id && msg.senderMemberId === appState.currentUserMember.id)
    }
    if (activeVisibility !== 'household') return true
    return Boolean(activeConversation?.userId && activeConversation.userId === appState.user?.id)
  }

  function senderLabel(msg: AgentMessageDTO): string {
    if (isOwnMessage(msg)) return msg.senderDisplayName || 'You'
    return msg.senderDisplayName || 'Family member'
  }

  function selectSquadBuddy(agentId: AssistantDef['id']) {
    if (agentId === selectedAgentId) return
    if (messages.length === 0 && !activeConversationId) {
      selectedAgentId = agentId
      return
    }
    startNewChat(agentId)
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

  function openFamilyInbox(tab: 'inbox' | 'sent' = 'inbox') {
    mobileHistoryOpen = false
    if (typeof window === 'undefined') return
    window.dispatchEvent(new CustomEvent('mealplan:open-family-inbox', { detail: { tab } }))
  }

  function readFileAsDataUrl(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result ?? ''))
      reader.onerror = () => reject(new Error(`Could not read ${file.name}`))
      reader.readAsDataURL(file)
    })
  }

  function estimateBase64Bytes(base64: string): number {
    return Math.ceil((base64.length * 3) / 4)
  }

  async function preparePhotoAttachment(file: File): Promise<PendingPhotoAttachment | null> {
    let dataUrl = await readFileAsDataUrl(file)
    let mimeType = file.type || 'image/jpeg'

    if (file.size > COMPRESS_THRESHOLD_BYTES && typeof document !== 'undefined') {
      try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image()
          el.onload = () => resolve(el)
          el.onerror = () => reject(new Error('Invalid image'))
          el.src = dataUrl
        })
        const maxDim = 1600
        const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1))
        const w = Math.max(1, Math.round((img.naturalWidth || 1) * scale))
        const h = Math.max(1, Math.round((img.naturalHeight || 1) * scale))
        const canvas = document.createElement('canvas')
        canvas.width = w
        canvas.height = h
        const ctx = canvas.getContext('2d')
        if (ctx) {
          ctx.drawImage(img, 0, 0, w, h)
          mimeType = 'image/jpeg'
          let encoded = canvas.toDataURL('image/jpeg', 0.85)
          const base64First = encoded.slice(encoded.indexOf(',') + 1)
          if (estimateBase64Bytes(base64First) > MAX_IMAGE_BYTES) {
            encoded = canvas.toDataURL('image/jpeg', 0.72)
          }
          dataUrl = encoded
        }
      } catch {
        // fall back to original dataUrl
      }
    }

    const comma = dataUrl.indexOf(',')
    const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl
    if (estimateBase64Bytes(base64) > MAX_IMAGE_BYTES) {
      appState.pushToast(`“${file.name}” is larger than 4 MB even after resizing.`, 'warning')
      return null
    }

    return {
      id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      filename: file.name || 'photo.jpg',
      mimeType,
      dataUrl,
      base64,
    }
  }

  async function attachPhotoFiles(files: File[]) {
    const remainingSlots = MAX_ATTACHED_PHOTOS - pendingPhotos.length
    if (remainingSlots <= 0) {
      appState.pushToast(`Up to ${MAX_ATTACHED_PHOTOS} photos per message`, 'info')
      return
    }
    const batch = files.slice(0, remainingSlots)
    if (files.length > remainingSlots) {
      appState.pushToast(`Attached first ${remainingSlots} photo${remainingSlots === 1 ? '' : 's'} (max ${MAX_ATTACHED_PHOTOS})`, 'info')
    }
    const prepared = await Promise.all(batch.map((f) => preparePhotoAttachment(f).catch(() => null)))
    const valid = prepared.filter((p): p is PendingPhotoAttachment => p !== null)
    if (valid.length > 0) {
      pendingPhotos = [...pendingPhotos, ...valid].slice(0, MAX_ATTACHED_PHOTOS)
    }
  }

  function handleIncomingPhotoFiles(files: FileList | File[] | null | undefined) {
    if (!files) return
    const imageFiles = Array.from(files).filter((f) => f.type.startsWith('image/'))
    if (imageFiles.length === 0) {
      appState.pushToast('Only image files can be attached here.', 'info')
      return
    }
    if (!canAttachImages) {
      queuedPhotosForVisionSwitch = [...queuedPhotosForVisionSwitch, ...imageFiles].slice(0, MAX_ATTACHED_PHOTOS)
      visionNoticeOpen = true
      return
    }
    void attachPhotoFiles(imageFiles)
  }

  function handleAttachButtonClick() {
    if (sending) return
    if (!canAttachImages) {
      visionNoticeOpen = true
      return
    }
    photoInputEl?.click()
  }

  function switchToVisionFallback() {
    if (!bestVisionFallback) return
    const queued = [...queuedPhotosForVisionSwitch]
    queuedPhotosForVisionSwitch = []
    visionNoticeOpen = false
    sessionOverrides = buildSessionModelOverrides(modelState, sessionOverrides, {
      provider: bestVisionFallback.providerId,
      model: bestVisionFallback.modelId,
      effort: bestVisionFallback.effort,
      speed: bestVisionFallback.speed,
    })
    if (queued.length > 0) {
      void attachPhotoFiles(queued)
      appState.pushToast(`Switched to ${bestVisionFallback.modelLabel} & attached your photo`, 'success', 3000)
    } else {
      appState.pushToast(`Switched to ${bestVisionFallback.modelLabel} — ready for photos!`, 'success', 2800)
    }
  }

  function dismissVisionNotice() {
    visionNoticeOpen = false
    queuedPhotosForVisionSwitch = []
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
      handleIncomingPhotoFiles(imageFiles)
    }
  }

  function hasDraggedFiles(e: DragEvent): boolean {
    return Array.from(e.dataTransfer?.types ?? []).includes('Files')
  }

  function handleDragEnter(e: DragEvent) {
    if (!hasDraggedFiles(e)) return
    e.preventDefault()
    dragDepth += 1
  }

  function handleDragOver(e: DragEvent) {
    if (!hasDraggedFiles(e)) return
    e.preventDefault()
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
  }

  function handleDragLeave(e: DragEvent) {
    if (!hasDraggedFiles(e)) return
    e.preventDefault()
    dragDepth = Math.max(0, dragDepth - 1)
  }

  function handleDrop(e: DragEvent) {
    if (!hasDraggedFiles(e)) return
    e.preventDefault()
    dragDepth = 0
    handleIncomingPhotoFiles(e.dataTransfer?.files)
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
    if (pendingPhotos.length > 0 && !canAttachImages) {
      visionNoticeOpen = true
      return
    }
    const trimmed = text.trim() || (pendingPhotos.length > 0 ? 'Check this photo for me!' : '')
    if (!trimmed || sending) return
    const attachedNow = [...pendingPhotos]
    composer = ''
    pendingPhotos = []
    queuedPhotosForVisionSwitch = []
    visionNoticeOpen = false
    sending = true
    pendingStreamBuffer = ''
    liveStreamedText = ''
    lastStreamStep = 0
    needsParagraphBreak = false
    activeStreamAbort?.abort()
    const gen = ++turnGeneration
    const streamCtrl = new AbortController()
    activeStreamAbort = streamCtrl
    const isTurnStale = () => gen !== turnGeneration || streamCtrl.signal.aborted
    let turnFailed = false

    const baseStaff = staffForAgentId(selectedAgentId)
    if (attachedNow.length > 0) {
      liveActor = NOMKIN_STAFF.vision
      liveMood = 'wiggle'
      liveSpeech = 'Zooming in on your attached photo…'
      activeToolStaff = NOMKIN_STAFF.vision
      activeToolLabel = 'Inspecting your attached photo…'
    } else {
      liveActor = baseStaff
      liveMood = 'dance'
      liveSpeech = baseStaff.quips[0] ?? 'On it!'
      activeToolStaff = baseStaff
      activeToolLabel = baseStaff.quips[0] ?? 'Thinking…'
    }

    messages = [
      ...messages,
      {
        id: `local-user-${Date.now()}-${++localMsgSeq}`,
        conversationId: activeConversationId ?? 'pending',
        role: 'user',
        content: trimmed,
        senderUserId: appState.user?.id ?? null,
        senderMemberId: appState.currentUserMember?.id ?? appState.activeMemberId ?? null,
        senderDisplayName: appState.currentUserMember?.displayName ?? appState.user?.name ?? null,
        imagePreviews: attachedNow.map((p) => ({ filename: p.filename, dataUrl: p.dataUrl })),
        createdAt: new Date().toISOString(),
      },
    ]
    void scrollToBottom()

    try {
      let browserTimeZone: string | undefined
      try {
        browserTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || undefined
      } catch {
        browserTimeZone = undefined
      }

      const payload = {
        agentId: selectedAgentId,
        conversationId: activeConversationId,
        memberId: appState.activeMemberId,
        visibility: activeConversationId ? undefined : draftVisibility,
        timeZone: browserTimeZone,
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

      const res = await api.streamChatTurn(payload, streamCtrl.signal)

      if (!res.ok || !res.body) {
        const errJson = (await res.json().catch(() => null)) as { error?: string } | null
        throw new Error(errJson?.error ?? `Chat request failed (HTTP ${res.status})`)
      }

      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let finalTurn: Record<string, unknown> | null = null
      let streamError: string | null = null
      let familyInboxTouched = false
      let logsTouched = false

      const processBlock = (block: string) => {
        if (isTurnStale()) return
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
          const speech = friendlyToolSpeech(tName, argHint)
          liveSpeech = speech
          activeToolStaff = st
          activeToolLabel = speech
          if (pendingStreamBuffer.trim().length > 0) {
            needsParagraphBreak = true
          }
          if (isNearBottom()) void scrollToBottom(false)
        } else if (eventType === 'tool_end' || eventType === 'tool_result') {
          const tName = typeof data.toolName === 'string' ? data.toolName : typeof data.name === 'string' ? data.name : ''
          if (tName === 'send_family_message' || tName === 'mark_family_message_read') {
            familyInboxTouched = true
            liveActor = NOMKIN_STAFF.chat
            liveMood = 'celebrate'
            liveSpeech = tName === 'send_family_message' ? 'Delivered to your family!' : 'Inbox updated!'
            activeToolStaff = NOMKIN_STAFF.chat
            activeToolLabel = liveSpeech
          } else if (tName === 'get_day_food_logs') {
            liveActor = NOMKIN_STAFF.chat
            liveMood = 'think'
            liveSpeech = 'Reviewed your food log — putting totals together…'
            activeToolStaff = NOMKIN_STAFF.chat
            activeToolLabel = liveSpeech
          } else if (
            tName === 'log_meal_capture' ||
            tName === 'log_food' ||
            tName === 'update_food_log' ||
            tName === 'delete_food_log' ||
            tName === 'update_member_targets'
          ) {
            logsTouched = true
            const st = tName === 'update_member_targets' ? NOMKIN_STAFF.chat : NOMKIN_STAFF.chef
            liveActor = st
            liveMood = 'celebrate'
            liveSpeech = tName === 'update_member_targets' ? 'Targets updated!' : 'Food log updated! Wrapping up my reply…'
            activeToolStaff = st
            activeToolLabel = liveSpeech
          } else {
            liveMood = 'dance'
          }
        } else if (eventType === 'thinking' || eventType === 'reasoning') {
          liveMood = 'think'
        } else if (eventType === 'text_delta' || eventType === 'token' || eventType === 'delta') {
          const delta = typeof data.delta === 'string' ? data.delta : typeof data.text === 'string' ? data.text : ''
          if (delta) {
            const pinned = isNearBottom()
            const stepNum = typeof data.step === 'number' ? data.step : 0
            const crossedStep = stepNum > 0 && lastStreamStep > 0 && stepNum !== lastStreamStep
            if (
              (needsParagraphBreak || crossedStep) &&
              pendingStreamBuffer.length > 0 &&
              !/\n\s*$/.test(pendingStreamBuffer) &&
              !/^\s/.test(delta)
            ) {
              pendingStreamBuffer += '\n\n'
            }
            needsParagraphBreak = false
            if (stepNum > 0) lastStreamStep = stepNum
            pendingStreamBuffer += delta
            scheduleStreamFlush()
            liveActor = baseStaff
            liveMood = 'dance'
            liveSpeech = 'Writing back…'
            activeToolLabel = ''
            if (pinned) void scrollToBottom(false)
          }
        } else if (eventType === 'done') {
          flushStreamBuffer()
          finalTurn = data
        } else if (eventType === 'error') {
          flushStreamBuffer()
          streamError = typeof data.message === 'string' ? data.message : 'Chat stream failed'
        }
      }

      while (true) {
        const { done, value } = await reader.read()
        if (isTurnStale()) {
          try {
            await reader.cancel()
          } catch {
            // ignore
          }
          return
        }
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

      if (isTurnStale()) return
      if (streamError) throw new Error(streamError)
      if (!finalTurn) throw new Error('No response returned from chat.')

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
        familyMessages?: SentFamilyMessageView[]
        huntedRecipes?: HuntedRecipeCardView[]
        recipeMatches?: RecipeStoreMatchView[]
        contextTokens?: number
        contextWindow?: number
      }

      if (turn.conversationId && turn.conversationId !== activeConversationId) {
        activeConversationId = turn.conversationId
      }
      void refreshConversations()

      const normalizedTurnFamilyMessages = Array.isArray(turn.familyMessages)
        ? turn.familyMessages
            .map((raw) =>
              raw && typeof raw === 'object'
                ? parseFamilyMessageFromPayload(raw as Record<string, unknown>)
                : null,
            )
            .filter((item): item is SentFamilyMessageView => item !== null)
        : undefined

      const nextAssistantMsg = hydrateFromTrace({
        id: `local-asst-${Date.now()}-${++localMsgSeq}`,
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
        familyMessages: normalizedTurnFamilyMessages?.length ? normalizedTurnFamilyMessages : undefined,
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
        void refreshDayHud()
      } else if (logsTouched) {
        void refreshDayHud()
      }

      const traceTouchedInbox = (nextAssistantMsg.traceJson ?? []).some(
        (ev) =>
          ev.kind === 'tool' &&
          !ev.error &&
          (ev.name === 'send_family_message' || ev.name === 'mark_family_message_read'),
      )
      if (familyInboxTouched || traceTouchedInbox || (nextAssistantMsg.familyMessages?.length ?? 0) > 0) {
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('mealplan:family-message-sent'))
        }
      }

      if (turn.ok === false) {
        turnFailed = true
        if (turn.error) appState.pushToast(turn.error, 'warning')
      }
    } catch (err) {
      turnFailed = true
      if (isTurnStale() || (err instanceof DOMException && err.name === 'AbortError')) return
      const errMsg = err instanceof Error ? err.message : 'Request failed'
      messages = [
        ...messages,
        {
          id: `local-err-${Date.now()}-${++localMsgSeq}`,
          conversationId: activeConversationId ?? 'pending',
          role: 'assistant',
          content: `**I couldn’t answer that just now.** ${errMsg}\n\nIf this keeps happening, check your connection in **Family Settings › Family AI Providers** (\`/settings/providers\`) or pick another model from the model menu above.`,
          createdAt: new Date().toISOString(),
        },
      ]
    } finally {
      if (activeStreamAbort === streamCtrl) activeStreamAbort = null
      if (gen === turnGeneration) {
        sending = false
        liveStreamedText = ''
      }
      if (pendingSseRefresh) {
        pendingSseRefresh = false
        if (!turnFailed && !isTurnStale() && activeConversationId) {
          void silentRefreshActiveThread(activeConversationId)
        }
      }
      if (!isTurnStale()) {
        void scrollToBottom()
      }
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
      void refreshDayHud()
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

{#snippet railContent()}
  <!-- Live Personal Day HUD -->
  {#if appState.user}
    <div class="shrink-0 p-2.5 pb-1.5">
      <a
        href="/log"
        onclick={() => (mobileHistoryOpen = false)}
        title="Open today’s food timeline"
        class="group block rounded-xl bg-surface-raised/75 p-2.5 transition hover:bg-hover/75"
      >
        {#if appState.isKidProfile}
          <div class="flex items-center justify-between gap-2 text-xs">
            <span class="inline-flex items-center gap-1.5 font-semibold text-success">
              <Sprout class="h-3.5 w-3.5" />
              <span>Growth Mode</span>
            </span>
            <ArrowUpRight class="h-3 w-3 text-muted opacity-60 transition group-hover:opacity-100 group-hover:text-primary" />
          </div>
          <p class="mt-1.5 text-[11px] text-muted tabular-nums">
            {#if loadingHud && !dayHud}
              Loading today…
            {:else}
              <span class="font-semibold text-fg">{dayProtein}g</span> P ·
              <span class="font-semibold text-fg">{dayFiber}g</span> Fib
            {/if}
          </p>
        {:else}
          <div class="flex items-baseline justify-between gap-2">
            <span class="text-[10px] font-semibold uppercase tracking-wider text-muted">Today</span>
            <span class="text-xs tabular-nums text-muted">
              {#if loadingHud && !dayHud}
                Loading…
              {:else}
                <span class="font-bold text-fg">{dayCalories.toLocaleString()}</span>
                / {Math.round(dayTargetCal).toLocaleString()} kcal
              {/if}
            </span>
          </div>
          <div class="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-border/60">
            <div
              class={`h-full rounded-full transition-[width] duration-500 ${
                dayTargetCal > 0 && dayCalories > dayTargetCal * 1.05 ? 'bg-warning' : 'bg-primary'
              }`}
              style={`width: ${dayCalPct}%`}
            ></div>
          </div>
          <div class="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-muted tabular-nums">
            <span>{dayProtein}g P · {dayCarbs}g C · {dayFat}g F</span>
            <ArrowUpRight class="h-3 w-3 shrink-0 opacity-60 transition group-hover:opacity-100 group-hover:text-primary" />
          </div>
        {/if}
      </a>
    </div>
  {/if}

  <!-- Thread History List: Family Chats + Private Chats -->
  <div class="min-h-0 flex-1 overflow-y-auto px-2 pb-2 space-y-3">
    <!-- Family Chats Section -->
    <div class="space-y-1">
      <div class="flex items-center justify-between gap-2 px-1 pt-2 pb-0.5">
        <span class="inline-flex min-w-0 items-center gap-1 text-[11px] font-semibold text-muted">
          <Users class="h-3 w-3 shrink-0 text-primary" />
          <span class="truncate">Family Chats</span>
        </span>
        <button
          type="button"
          onclick={() => startNewChat(selectedAgentId, 'household')}
          title="Start a new shared family chat"
          class="inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-[11px] font-semibold text-primary transition hover:bg-hover cursor-pointer"
        >
          <MessageSquarePlus class="h-3 w-3" />
          <span>New Family</span>
        </button>
      </div>

      {#if !loadingList}
        {#if familyConversations.length === 0}
          <p class="px-2.5 py-1.5 text-[11px] text-muted/80">
            No family chats yet.
          </p>
        {:else}
          <div class="space-y-0.5">
            {#each familyConversations as conv, cIdx (`fam-${conv.id}-${cIdx}`)}
              {@const a = assistantFor(conv.agentId)}
              {@const st = NOMKIN_STAFF[a.staffId]}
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
                  <img src={st.sprite} alt={a.name} class="mt-0.5 h-4 w-4 shrink-0 pixel-art" />
                  <span class="min-w-0 flex-1">
                    <span class={`block truncate text-xs ${activeConversationId === conv.id ? 'font-semibold' : ''}`}>
                      {conv.title}
                    </span>
                    <span class="block text-[10px] opacity-65">{a.name} · {timeLabel(conv.updatedAt)}</span>
                  </span>
                </button>
                {#if canManageConversation(conv)}
                  <button
                    type="button"
                    aria-label={`Delete family chat ${conv.title}`}
                    title="Delete chat"
                    onclick={() => deleteConversation(conv)}
                    class="mr-1 shrink-0 rounded-md p-1.5 text-muted opacity-0 transition hover:bg-hover hover:text-danger group-hover:opacity-100 focus-visible:opacity-100 cursor-pointer"
                  >
                    <Trash2 class="h-3 w-3" />
                  </button>
                {/if}
              </div>
            {/each}
          </div>
        {/if}
      {/if}
    </div>

    <!-- Private Chats Section -->
    <div class="space-y-1">
      <div class="flex items-center justify-between gap-2 px-1 pt-1 pb-0.5">
        <span class="inline-flex min-w-0 items-center gap-1 text-[11px] font-semibold text-muted">
          <Lock class="h-3 w-3 shrink-0 text-primary/75" />
          <span class="truncate">Private Chats</span>
        </span>
        <button
          type="button"
          onclick={() => startNewChat(selectedAgentId, 'private')}
          title="Start a new private chat"
          class="inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-[11px] font-semibold text-primary transition hover:bg-hover cursor-pointer"
        >
          <MessageSquarePlus class="h-3 w-3" />
          <span>New</span>
        </button>
      </div>

      {#if loadingList}
        <div class="flex items-center justify-center gap-2 py-8 text-xs text-muted">
          <Loader2 class="h-3.5 w-3.5 animate-spin text-primary" /> Loading chats…
        </div>
      {:else if groupedPrivateConversations.length === 0}
        <p class="px-2.5 py-4 text-center text-xs text-muted">Your private chats appear here.</p>
      {:else}
        {#each groupedPrivateConversations as group (group.label)}
          <div class="space-y-0.5">
            <p class="px-2.5 pt-1 pb-0.5 text-[10px] font-semibold uppercase tracking-wider text-muted">{group.label}</p>
            {#each group.items as conv, cIdx (`${conv.id}-${cIdx}`)}
              {@const a = assistantFor(conv.agentId)}
              {@const st = NOMKIN_STAFF[a.staffId]}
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
                  <img src={st.sprite} alt={a.name} class="mt-0.5 h-4 w-4 shrink-0 pixel-art" />
                  <span class="min-w-0 flex-1">
                    <span class={`block truncate text-xs ${activeConversationId === conv.id ? 'font-semibold' : ''}`}>
                      {conv.title}
                    </span>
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
  </div>

  <!-- Pinned Family Messages Footer Button -->
  {#if appState.user}
    <div class="shrink-0 border-t border-border/50 p-2">
      <button
        type="button"
        onclick={() => openFamilyInbox('inbox')}
        class="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-xs font-medium text-fg transition hover:bg-hover cursor-pointer"
      >
        <span class="flex items-center gap-2 min-w-0">
          <Mail class="h-4 w-4 shrink-0 text-primary" />
          <span class="truncate">Family Messages</span>
        </span>
        {#if familyUnreadCount > 0}
          <span class="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-primary px-1.5 text-[10px] font-bold leading-none text-primary-fg tabular-nums">
            {familyUnreadCount > 99 ? '99+' : familyUnreadCount}
          </span>
        {:else}
          <ArrowUpRight class="h-3.5 w-3.5 shrink-0 text-muted" />
        {/if}
      </button>
    </div>
  {/if}
{/snippet}

<!-- Mobile Thread & HUD Slide-Over Drawer -->
<Sheet
  bind:open={mobileHistoryOpen}
  side="left"
  title="Crew HQ"
  description={userFirstName ? `Private to ${userFirstName}` : 'Private to your account'}
  padded={false}
  class="bg-surface lg:hidden"
  bodyClass="flex flex-col min-h-0 overflow-hidden"
>
  {@render railContent()}
</Sheet>

<!-- Full-Bleed, Edge-to-Edge Crew HQ Workspace -->
<div class="flex h-full max-h-[calc(100dvh-3.5rem)] min-h-0 flex-1 w-full overflow-hidden bg-bg">
  <!-- Collapsible Desktop Left Rail -->
  {#if sidebarOpen}
    <aside class="hidden lg:flex w-64 shrink-0 flex-col border-r border-border/60 bg-surface/45 min-h-0">
      {@render railContent()}
    </aside>
  {/if}

  <!-- Main Conversation Stream + Full-Pane Drag & Drop Target -->
  <section
    aria-label="Crew conversation"
    class="relative flex min-h-0 min-w-0 flex-1 flex-col bg-bg"
    ondragenter={handleDragEnter}
    ondragover={handleDragOver}
    ondragleave={handleDragLeave}
    ondrop={handleDrop}
  >
    <!-- Full-Area Drag & Drop Translucent Overlay -->
    {#if isDraggingFiles}
      <div
        class="pointer-events-none absolute inset-3 z-30 flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-primary/60 bg-bg/85 backdrop-blur-sm text-center px-6"
      >
        <div class="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/12 text-primary mb-3">
          {#if canAttachImages}
            <ImagePlus class="h-6 w-6" />
          {:else}
            <ImageOff class="h-6 w-6 text-warning" />
          {/if}
        </div>
        <p class="text-sm font-bold text-fg">
          {#if canAttachImages}
            Drop photos to attach to {assistant.name}
          {:else}
            {activeModelLabel} doesn’t support images
          {/if}
        </p>
        <p class="mt-1 text-xs text-muted">
          {#if canAttachImages}
            Nutrition labels, meal plates, or receipts — up to {MAX_ATTACHED_PHOTOS} photos
          {:else if bestVisionFallback}
            Drop anyway to switch to {bestVisionFallback.modelLabel} in 1 click
          {:else}
            Configure a vision-capable model in Family AI Providers
          {/if}
        </p>
      </div>
    {/if}

    {#snippet visibilityControl(compact: boolean)}
      {#if canChangeVisibility}
        <div
          role="group"
          aria-label="Conversation visibility"
          class={`items-center rounded-full border border-border bg-surface p-0.5 text-[11px] ${
            compact ? 'inline-flex h-7' : 'hidden sm:inline-flex h-8'
          }`}
        >
          <button
            type="button"
            disabled={updatingVisibility}
            aria-pressed={activeVisibility === 'private'}
            onclick={() => void setVisibility('private')}
            title={`Private to ${userFirstName || 'you'}`}
            class={`inline-flex items-center gap-1 rounded-full px-2 transition cursor-pointer disabled:opacity-50 ${
              compact ? 'h-5.5' : 'h-6.5'
            } ${
              activeVisibility === 'private'
                ? 'bg-sidebar-accent text-sidebar-accent-fg font-semibold'
                : 'text-muted hover:text-fg'
            }`}
          >
            <Lock class="h-3 w-3" />
            <span>Private</span>
          </button>
          <button
            type="button"
            disabled={updatingVisibility}
            aria-pressed={activeVisibility === 'household'}
            onclick={() => void setVisibility('household')}
            title="Shared with everyone in your household"
            class={`inline-flex items-center gap-1 rounded-full px-2 transition cursor-pointer disabled:opacity-50 ${
              compact ? 'h-5.5' : 'h-6.5'
            } ${
              activeVisibility === 'household'
                ? 'bg-primary text-primary-fg font-semibold'
                : 'text-muted hover:text-fg'
            }`}
          >
            <Users class="h-3 w-3" />
            <span>Family</span>
          </button>
        </div>
      {:else}
        <span
          class={`items-center gap-1 rounded-full border border-primary/35 bg-primary/10 text-[11px] font-semibold text-primary ${
            compact ? 'inline-flex px-2 py-0.5' : 'hidden sm:inline-flex h-8 px-2.5'
          }`}
        >
          <Users class="h-3 w-3" />
          <span>Family Chat</span>
        </span>
      {/if}
    {/snippet}

    <!-- Slim Top Bar: Sidebar Toggle · Visible Squad Switcher Pills · Model+Vision Pill · Voice -->
    <header class="flex h-12 shrink-0 items-center gap-2 border-b border-border/60 bg-bg/90 px-3 sm:px-4 backdrop-blur">
      <!-- Mobile drawer toggle -->
      <button
        type="button"
        class="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-hover hover:text-fg lg:hidden cursor-pointer"
        aria-label="Show day summary and chat history"
        onclick={() => (mobileHistoryOpen = true)}
      >
        <PanelLeft class="h-4 w-4" />
      </button>

      <!-- Desktop rail collapse toggle -->
      <button
        type="button"
        class="hidden lg:inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-hover hover:text-fg cursor-pointer"
        aria-label={sidebarOpen ? 'Hide left rail' : 'Show left rail'}
        title={sidebarOpen ? 'Hide left rail' : 'Show left rail'}
        onclick={() => (sidebarOpen = !sidebarOpen)}
      >
        {#if sidebarOpen}
          <PanelLeftClose class="h-4 w-4" />
        {:else}
          <PanelLeft class="h-4 w-4" />
        {/if}
      </button>

      {#if !sidebarOpen}
        <button
          type="button"
          onclick={() => startNewChat()}
          title="New chat"
          aria-label="New chat"
          class="hidden lg:inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-hover hover:text-fg cursor-pointer"
        >
          <MessageSquarePlus class="h-4 w-4" />
        </button>
      {/if}

      <!-- Visible 1-Click Squad Switcher Pills -->
      <div
        role="tablist"
        aria-label="Choose crew buddy"
        class="flex min-w-0 items-center gap-1 overflow-x-auto no-scrollbar"
      >
        {#each ASSISTANTS as a (a.id)}
          {@const st = NOMKIN_STAFF[a.staffId]}
          {@const active = selectedAgentId === a.id}
          <button
            type="button"
            role="tab"
            aria-selected={active}
            onclick={() => selectSquadBuddy(a.id)}
            title={`${a.name} — ${a.role}`}
            class={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 ${
              active
                ? 'bg-sidebar-accent text-sidebar-accent-fg font-semibold'
                : 'text-muted hover:bg-hover hover:text-fg font-medium'
            }`}
          >
            <NomkinPixelSprite staff={a.staffId} mood={active ? 'dance' : 'idle'} size="xs" />
            <span>{a.name}</span>
            {#if a.id === 'bug-reporter'}
              <Bug class="h-3 w-3 text-danger/80" />
            {/if}
          </button>
        {/each}
      </div>

      <!-- Right Controls: Visibility Switcher · Model + Vision Pill · Voice -->
      <div class="ml-auto flex items-center gap-1.5 shrink-0">
        {@render visibilityControl(false)}
        <div class="hidden sm:block">
          <AgentSessionHeader
            agentId={selectedAgentId}
            agentConfig={currentAgentConfig}
            {providers}
            overrides={sessionOverrides}
            onchange={(next) => (sessionOverrides = next)}
          />
        </div>
        <button
          type="button"
          onclick={() => {
            memoriesOpen = !memoriesOpen
            if (memoriesOpen) void loadChatMemories()
          }}
          title="View & manage remembered preferences"
          class={`inline-flex h-8 shrink-0 items-center gap-1 rounded-full border px-2.5 text-xs font-medium transition cursor-pointer ${
            memoriesOpen
              ? 'border-primary bg-sidebar-accent text-sidebar-accent-fg'
              : 'border-border text-muted hover:bg-hover hover:text-fg'
          }`}
        >
          <Brain class="h-3.5 w-3.5" />
          <span class="hidden md:inline">Memories ({chatMemories.length})</span>
        </button>
        <Button
          size="sm"
          variant={appState.voiceReady ? 'primary' : 'outline'}
          class="h-8 shrink-0 rounded-full"
          aria-disabled={!appState.voiceReady}
          title={appState.voiceReady
            ? 'Start Hands-Free Voice Mode'
            : 'Voice Mode needs a connected voice provider (Family Settings › Family AI Providers)'}
          onclick={handleVoiceClick}
        >
          <AudioWaveform class="h-3.5 w-3.5" />
          <span class="hidden md:inline">Voice</span>
        </Button>
        <button
          type="button"
          class="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-hover hover:text-fg lg:hidden cursor-pointer"
          onclick={() => startNewChat()}
          aria-label="New chat"
          title="New chat"
        >
          <MessageSquarePlus class="h-4 w-4" />
        </button>
      </div>
    </header>

    <!-- Compact Mobile Visibility & Model Pill Row (<sm only) -->
    <div class="flex shrink-0 items-center justify-between gap-2 border-b border-border/50 px-3 py-1.5 sm:hidden">
      {@render visibilityControl(true)}
      <AgentSessionHeader
        agentId={selectedAgentId}
        agentConfig={currentAgentConfig}
        {providers}
        overrides={sessionOverrides}
        onchange={(next) => (sessionOverrides = next)}
      />
    </div>

    {#if memoriesOpen}
      <div class="shrink-0 border-b border-border bg-surface-raised px-3.5 py-2.5 space-y-2">
        <div class="flex items-center justify-between gap-2">
          <p class="text-[11px] font-bold text-fg flex items-center gap-1.5">
            <Brain class="h-3.5 w-3.5 text-primary" /> Crew AI Memories (automatically shared across chats)
          </p>
          <button
            type="button"
            onclick={() => (memoriesOpen = false)}
            aria-label="Close memories"
            class="text-muted hover:text-fg cursor-pointer"
          >
            <X class="h-3.5 w-3.5" />
          </button>
        </div>
        <form onsubmit={addChatMemory} class="flex gap-1.5">
          <input
            type="text"
            bind:value={chatMemoryDraft}
            placeholder="Teach crew a preference (e.g. No dairy in smoothies, Prefer dumbbell workouts)"
            class="h-8 flex-1 rounded-lg border border-input bg-surface px-2.5 text-xs text-fg"
          />
          <Button type="submit" size="sm" variant="primary"><Plus class="h-3.5 w-3.5" /> Save</Button>
        </form>
        {#if chatMemories.length > 0}
          <div class="flex flex-wrap gap-1.5">
            {#each chatMemories as m (m.id)}
              <span class="inline-flex items-center gap-1 rounded-full border border-border bg-surface px-2.5 py-0.5 text-[11px] text-fg">
                <span>{m.fact}</span>
                <button
                  type="button"
                  onclick={() => void deleteChatMemory(m.id)}
                  aria-label="Delete memory"
                  class="text-muted hover:text-danger cursor-pointer"
                >
                  <X class="h-3 w-3" />
                </button>
              </span>
            {/each}
          </div>
        {/if}
      </div>
    {/if}

    <!-- Scrollable Message Stream (min-h-0 flex-1 keeps bottom composer always in viewport) -->
    <div bind:this={streamEl} class="min-h-0 flex-1 overflow-y-auto">
      {#if loadingThread}
        <div class="flex h-full items-center justify-center gap-2 py-12 text-xs text-muted">
          <Loader2 class="h-4 w-4 animate-spin text-primary" /> Loading conversation…
        </div>
      {:else if threadLoadError && activeConversationId}
        <div class="mx-auto flex min-h-full w-full max-w-xl flex-col items-center justify-center px-4 py-10 text-center space-y-3">
          <p class="text-sm font-bold text-fg">Couldn’t load this conversation</p>
          <p class="text-xs text-muted">{threadLoadError}</p>
          <div class="flex flex-wrap items-center justify-center gap-2">
            {#if activeConversation}
              <Button size="sm" variant="primary" onclick={() => void selectConversation(activeConversation, true)}>
                Retry
              </Button>
            {/if}
            <Button size="sm" variant="secondary" onclick={() => startNewChat()}>
              Start New Chat
            </Button>
          </div>
        </div>
      {:else if activeConversationId && messages.length === 0}
        <div class="mx-auto flex min-h-full w-full max-w-xl flex-col items-center justify-center px-4 py-10 text-center space-y-3">
          <NomkinActor staff={assistant.staffId} mood="idle" size="md" />
          <div class="space-y-1">
            <p class="text-sm font-bold text-fg">
              {activeConversation?.title || 'Saved conversation'}
            </p>
            <p class="text-xs text-muted">
              The earlier turn in this session didn’t finish saving messages. Type below to continue right here, or start a fresh chat.
            </p>
          </div>
          {#if !appState.chatReady && appState.user && !appState.loadingCapabilities}
            <a
              href="/settings/providers"
              class="inline-flex items-center gap-1.5 rounded-full border border-warning/40 bg-warning/10 px-3.5 py-1.5 text-xs font-medium text-warning hover:brightness-105"
            >
              Check Family AI Providers →
            </a>
          {/if}
          <div class="flex flex-wrap items-center justify-center gap-2 pt-1">
            {#if activeConversation}
              <Button size="sm" variant="ghost" onclick={() => void selectConversation(activeConversation, true)}>
                Refresh thread
              </Button>
            {/if}
            <Button size="sm" variant="secondary" onclick={() => startNewChat()}>
              Start New Chat
            </Button>
          </div>
        </div>
      {:else if messages.length === 0}
        <!-- Alive Interactive RPG-Party Empty State -->
        <div class="mx-auto flex min-h-full w-full max-w-3xl flex-col items-center justify-center px-4 py-6 sm:px-6 text-center">
          <!-- Interactive 5-Buddy Squad Lineup -->
          <div class="mb-4 flex flex-wrap items-end justify-center gap-4 sm:gap-6">
            {#each partyLineup as buddy (buddy.id)}
              {@const isCenter = buddy.id === selectedAgentId}
              <button
                type="button"
                onclick={() => selectSquadBuddy(buddy.id)}
                aria-pressed={isCenter}
                title={`Chat with ${buddy.name} (${buddy.role})`}
                class={`group flex flex-col items-center rounded-2xl px-2 py-1.5 transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 ${
                  isCenter
                    ? 'scale-100'
                    : 'opacity-75 hover:opacity-100 hover:-translate-y-1'
                }`}
              >
                <NomkinPixelSprite
                  staff={buddy.staffId}
                  mood={isCenter ? 'dance' : 'idle'}
                  size={isCenter ? 'lg' : 'md'}
                  animate={true}
                />
                <span
                  class={`mt-1.5 text-xs leading-tight transition ${
                    isCenter ? 'font-bold text-fg' : 'font-medium text-muted group-hover:text-fg'
                  }`}
                >
                  {buddy.name}
                </span>
                <span class="text-[10px] text-muted/85">{buddy.role}</span>
              </button>
            {/each}
          </div>

          <!-- Crisp Personal Headline + Live Context Subtitle -->
          <h2 class="text-xl sm:text-2xl font-extrabold tracking-tight text-fg">
            Hey {userFirstName || 'there'} — what are we working on?
          </h2>
          <p class="mt-1.5 inline-flex flex-wrap items-center justify-center gap-1.5 text-xs sm:text-sm text-muted">
            {#if activeVisibility === 'household'}
              <Users class="h-3.5 w-3.5 shrink-0 text-primary" />
            {:else}
              <Lock class="h-3.5 w-3.5 shrink-0 text-primary/80" />
            {/if}
            <span>{emptyStateSubtitle}</span>
          </p>

          {#if !appState.chatReady && appState.user && !appState.loadingCapabilities}
            <a
              href="/settings/providers"
              class="mt-3.5 inline-flex items-center gap-1.5 rounded-full border border-warning/40 bg-warning/10 px-3.5 py-1.5 text-xs font-medium text-warning hover:brightness-105"
            >
              Connect an AI provider to start chatting →
            </a>
          {/if}

          <!-- Rich 2x2 Visual Action Cards (Zero generic oval text pills) -->
          <div class="mt-6 grid w-full max-w-xl grid-cols-1 gap-2.5 sm:grid-cols-2">
            {#each assistant.cards as card (card.title)}
              {@const CardIcon = card.icon}
              <button
                type="button"
                onclick={() => sendMessage(card.prompt)}
                class="group flex items-start gap-3 rounded-2xl bg-surface-raised/80 p-3.5 text-left transition hover:bg-hover/80 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
              >
                <span class={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${card.iconTone}`}>
                  <CardIcon class="h-4 w-4" />
                </span>
                <span class="min-w-0 flex-1">
                  <span class="block text-xs font-bold text-fg group-hover:text-primary transition">
                    {card.title}
                  </span>
                  <span class="mt-0.5 block text-[11px] leading-snug text-muted line-clamp-2">
                    {card.preview}
                  </span>
                </span>
              </button>
            {/each}
          </div>
        </div>
      {:else}
        <div class="mx-auto w-full max-w-3xl space-y-6 px-4 py-6 sm:px-6">
          {#each messages as msg, mIdx (`${msg.id}-${mIdx}`)}
            {#if msg.role === 'user'}
              {@const own = activeVisibility !== 'household' || isOwnMessage(msg)}
              <div class={`flex flex-col ${own ? 'items-end' : 'items-start'}`}>
                {#if activeVisibility === 'household'}
                  <span class="mb-1 px-1 text-[11px] font-semibold text-muted">
                    {senderLabel(msg)}
                  </span>
                {/if}
                <div
                  class={`max-w-[82%] space-y-2 rounded-2xl px-4 py-2.5 text-sm text-fg ${
                    own
                      ? 'rounded-br-sm border border-primary/20 bg-sidebar-accent/85'
                      : 'rounded-bl-sm border border-border bg-surface-raised'
                  }`}
                >
                  {#if msg.imagePreviews && msg.imagePreviews.length > 0}
                    <div class="flex flex-wrap gap-1.5">
                      {#each msg.imagePreviews as img, i (i)}
                        <img
                          src={img.dataUrl}
                          alt={img.filename}
                          class="h-24 w-24 rounded-xl object-cover border border-border/60"
                        />
                      {/each}
                    </div>
                  {/if}
                  <div class="whitespace-pre-wrap break-words leading-relaxed">{msg.content}</div>
                </div>
              </div>
            {:else}
              {@const staff = NOMKIN_STAFF[assistant.staffId]}
              {@const crew = helpersFromTrace(msg.traceJson)}
              <div class="flex items-start gap-3">
                <img src={staff.sprite} alt={staff.name} class="mt-0.5 h-8 w-8 shrink-0 pixel-art" />
                <div class="min-w-0 flex-1 space-y-3">
                  <!-- Flat, borderless assistant prose -->
                  <div class="text-sm text-fg">
                    <MarkdownView content={msg.content} />
                  </div>

                  <!-- Inline Logged / Updated Food Strip -->
                  {#if msg.loggedItems && msg.loggedItems.length > 0}
                    <div class="overflow-hidden rounded-xl border border-success/30 bg-success/5">
                      <div class="flex items-center justify-between gap-2 border-b border-success/20 px-3 py-2">
                        <span class="flex items-center gap-1.5 text-xs font-semibold text-success">
                          <CheckCircle2 class="h-3.5 w-3.5" /> On your food timeline
                        </span>
                        <a href="/log" class="text-[11px] font-medium text-primary hover:underline">Open timeline →</a>
                      </div>
                      <ul class="divide-y divide-border/50">
                        {#each msg.loggedItems as item, i (`${item.id ?? item.title}-${i}`)}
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

                  <!-- Inline Sent Family Message Confirmation Pills -->
                  {#if msg.familyMessages && msg.familyMessages.length > 0}
                    <div class="space-y-1.5">
                      {#each msg.familyMessages as fm, idx (`${fm.id ?? 'fm'}-${idx}`)}
                        <div class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/25 bg-sidebar-accent/45 px-3 py-2 text-xs">
                          <div class="flex min-w-0 items-center gap-2">
                            <Mail class="h-3.5 w-3.5 shrink-0 text-primary" />
                            <div class="min-w-0">
                              <span class="font-semibold text-fg">
                                Sent to {fm.toMemberName || 'Whole Family'}
                              </span>
                              {#if fm.body}
                                <span class="ml-1.5 text-muted truncate">“{fm.body.length > 72 ? `${fm.body.slice(0, 70)}…` : fm.body}”</span>
                              {/if}
                            </div>
                          </div>
                          <button
                            type="button"
                            onclick={() => openFamilyInbox('sent')}
                            class="inline-flex shrink-0 items-center gap-1 font-semibold text-primary hover:underline cursor-pointer"
                          >
                            <span>Open Inbox</span>
                            <ArrowUpRight class="h-3 w-3" />
                          </button>
                        </div>
                      {/each}
                    </div>
                  {/if}

                  <!-- Inline Discovered Recipes -->
                  {#if msg.huntedRecipes && msg.huntedRecipes.length > 0}
                    <div class="space-y-2">
                      <div class="flex items-center justify-between gap-2">
                        <span class="flex items-center gap-1.5 text-xs font-semibold text-fg">
                          <BookMarked class="h-3.5 w-3.5 text-primary" /> Discovered Recipes ({msg.huntedRecipes.length})
                        </span>
                        <a href="/meals" class="text-[11px] font-medium text-primary hover:underline">Open Cookbooks →</a>
                      </div>
                      <div class="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                        {#each msg.huntedRecipes as card, idx (`${card.id || card.url || 'hr'}-${idx}`)}
                          {@const impState = importingRecipes[card.url]}
                          {@const savedId =
                            impState && impState !== 'importing'
                              ? impState.id
                              : card.dedupBadge?.status === 'already_in_family' || card.dedupBadge?.status === 'already_in_global'
                                ? card.dedupBadge.matchedRecipeId
                                : undefined}
                          <div class="flex flex-col justify-between gap-2.5 rounded-xl border border-border/70 bg-surface p-3 text-xs">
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
                              </div>
                            </div>

                            <div class="flex items-center justify-between gap-2 pt-1.5 border-t border-border/50">
                              {#if sanitizeHref(card.url)}
                                <a
                                  href={sanitizeHref(card.url)}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  class="inline-flex items-center gap-1 text-[11px] text-muted hover:text-fg"
                                >
                                  Source <ExternalLink class="h-3 w-3" />
                                </a>
                              {:else}
                                <span class="text-[11px] text-muted">Source</span>
                              {/if}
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

                  <!-- Inline Recipe Store Matches -->
                  {#if msg.recipeMatches && msg.recipeMatches.length > 0}
                    <div class="space-y-2">
                      {#each msg.recipeMatches as match, idx (`${match.recipeId}-${idx}`)}
                        <div class="rounded-xl border border-primary/25 bg-sidebar-accent/35 p-3 text-xs space-y-1.5">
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

                  <!-- Inline Product Cards -->
                  {#if msg.productCards && msg.productCards.length > 0}
                    <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
                      {#each msg.productCards as card, idx (`${card.id}-${idx}`)}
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

                  <!-- Quiet Helper Credits & Optional Turn Trace -->
                  {#if crew.length > 0 || (msg.traceJson && msg.traceJson.length > 0) || msg.reasoning}
                    <div class="space-y-1.5">
                      <div class="flex flex-wrap items-center gap-2 text-[11px] text-muted">
                        {#if crew.length > 0}
                          <span class="inline-flex items-center gap-1.5 rounded-full bg-surface-raised/80 border border-border/60 px-2 py-0.5">
                            <span class="flex -space-x-1">
                              {#each crew as c, idx (`${c.id}-${idx}`)}
                                <img src={c.sprite} alt={c.name} class="h-4 w-4 pixel-art" />
                              {/each}
                            </span>
                            <span>{crew.map((c) => c.name).join(' · ')} helped</span>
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

          <!-- Steady Live Reply Row (Selected buddy stays on avatar; active helper shown cleanly inline) -->
          {#if sending}
            {@const baseStaff = NOMKIN_STAFF[assistant.staffId]}
            {@const helperStaff = activeToolStaff ?? baseStaff}
            <div class="flex items-start gap-3 py-1" aria-live="polite">
              <div class="mt-0.5 shrink-0">
                <NomkinPixelSprite staff={assistant.staffId} mood={liveMood} size="sm" animate={true} />
              </div>
              <div class="min-w-0 flex-1 space-y-2">
                {#if activeToolLabel || !liveStreamedText}
                  <div class="inline-flex max-w-full items-center gap-2 rounded-full border border-border bg-surface-raised/90 px-2.5 py-1 text-xs text-muted shadow-2xs">
                    <NomkinPixelSprite staff={helperStaff.id} mood={liveMood} size="xs" animate={true} />
                    <span class="font-bold text-fg shrink-0">{helperStaff.name}</span>
                    <span class="truncate">{activeToolLabel || liveSpeech}</span>
                    <span class="flex gap-0.5 shrink-0">
                      <span class="h-1 w-1 rounded-full bg-primary animate-bounce" style="animation-delay:0ms"></span>
                      <span class="h-1 w-1 rounded-full bg-gold animate-bounce" style="animation-delay:140ms"></span>
                      <span class="h-1 w-1 rounded-full bg-xp animate-bounce" style="animation-delay:280ms"></span>
                    </span>
                  </div>
                {/if}
                {#if liveStreamedText}
                  <div class="text-sm text-fg">
                    <MarkdownView content={liveStreamedText} />
                    <span class="inline-block h-3.5 w-1.5 align-middle rounded-xs bg-primary/70 animate-pulse ml-0.5"></span>
                  </div>
                {/if}
              </div>
            </div>
          {/if}
        </div>
      {/if}
    </div>

    <!-- Bottom Composer Dock (Always pinned inside viewport, Vision-Aware) -->
    <div class="shrink-0 bg-bg px-3 pt-2 pb-3 sm:px-6 sm:pb-3.5" onpaste={handleComposerPaste}>
      <div class="mx-auto w-full max-w-3xl space-y-2">
        <!-- Non-Intrusive Inline Vision Capability Notice -->
        {#if showVisionNotice}
          <div class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning/35 bg-warning/10 px-3 py-2 text-xs">
            <div class="flex min-w-0 items-center gap-2 text-fg">
              <ImageOff class="h-3.5 w-3.5 shrink-0 text-warning" />
              <span class="truncate">
                {#if hasAnyChatProvider}
                  <strong>{activeModelLabel}</strong> doesn’t support images.
                {:else}
                  No AI provider with vision is connected yet.
                {/if}
                {#if queuedPhotosForVisionSwitch.length > 0}
                  <span class="text-muted">
                    ({queuedPhotosForVisionSwitch.length} photo{queuedPhotosForVisionSwitch.length === 1 ? '' : 's'} ready)
                  </span>
                {/if}
              </span>
            </div>

            <div class="flex items-center gap-2 shrink-0">
              {#if bestVisionFallback}
                <button
                  type="button"
                  onclick={switchToVisionFallback}
                  class="inline-flex h-7 items-center gap-1 rounded-lg bg-primary px-2.5 text-[11px] font-semibold text-primary-fg hover:brightness-110 transition cursor-pointer"
                >
                  <Eye class="h-3 w-3" />
                  <span>Switch to {bestVisionFallback.modelLabel}</span>
                </button>
              {:else}
                <a
                  href="/settings/providers"
                  class="inline-flex items-center gap-1 text-[11px] font-semibold text-primary hover:underline"
                >
                  Configure a vision model →
                </a>
              {/if}
              <button
                type="button"
                onclick={dismissVisionNotice}
                aria-label="Dismiss vision notice"
                class="rounded-md p-1 text-muted hover:bg-hover hover:text-fg cursor-pointer"
              >
                <X class="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        {/if}

        <!-- Single Sleek Composer Pill (Zero double borders) -->
        <div class="rounded-2xl border border-border bg-surface px-2.5 py-2 shadow-xs transition focus-within:border-primary/60 focus-within:ring-2 focus-within:ring-primary/15">
          <!-- Attached Photo Thumbnails Inside Composer -->
          {#if pendingPhotos.length > 0}
            <div class="mb-2 flex flex-wrap items-center gap-2 px-0.5">
              {#each pendingPhotos as photo, idx (`${photo.id}-${idx}`)}
                <div class="relative group">
                  <img
                    src={photo.dataUrl}
                    alt={photo.filename}
                    class="h-14 w-14 rounded-xl border border-border/80 object-cover"
                  />
                  <button
                    type="button"
                    onclick={() => removePendingPhoto(photo.id)}
                    aria-label={`Remove ${photo.filename}`}
                    class="absolute -right-1.5 -top-1.5 inline-flex h-5 w-5 items-center justify-center rounded-full bg-fg/85 text-surface shadow-xs opacity-90 transition hover:bg-danger hover:text-white sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100 cursor-pointer"
                  >
                    <X class="h-3 w-3" />
                  </button>
                </div>
              {/each}
            </div>
          {/if}

          <div class="flex items-end gap-2">
            <input
              bind:this={photoInputEl}
              type="file"
              accept="image/*"
              multiple
              class="hidden"
              onchange={(e) => {
                const input = e.currentTarget as HTMLInputElement
                handleIncomingPhotoFiles(input.files)
                input.value = ''
              }}
            />

            <button
              type="button"
              disabled={sending || (canAttachImages && pendingPhotos.length >= MAX_ATTACHED_PHOTOS) || (!providersLoaded && Boolean(appState.user))}
              onclick={handleAttachButtonClick}
              title={!providersLoaded
                ? 'Attach photo'
                : !hasAnyChatProvider
                  ? 'Connect an AI provider in Family Settings'
                  : canAttachImages
                    ? `Attach photo · Vision enabled on ${activeModelLabel}`
                    : `No vision on ${activeModelLabel}`}
              aria-label={!providersLoaded
                ? 'Attach photo'
                : canAttachImages
                  ? 'Attach photo (Vision supported)'
                  : `No vision on ${activeModelLabel}`}
              class={`relative inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition cursor-pointer disabled:opacity-40 ${
                !providersLoaded || canAttachImages
                  ? 'text-muted hover:bg-hover hover:text-primary'
                  : 'text-muted/50 hover:bg-hover/60 hover:text-muted'
              }`}
            >
              {#if !providersLoaded}
                <ImagePlus class="h-4 w-4" />
              {:else if canAttachImages}
                <ImagePlus class="h-4 w-4" />
                <span
                  class="absolute top-1.5 right-1.5 h-1.5 w-1.5 rounded-full bg-primary"
                  aria-hidden="true"
                ></span>
              {:else}
                <ImageOff class="h-4 w-4" />
              {/if}
            </button>

            <div class="min-w-0 flex-1 py-0.5">
              <VoiceInput
                bind:value={composer}
                multiline
                rows={1}
                sttReady={appState.sttReady}
                ariaLabel={`Message ${assistant.name}`}
                disabled={sending}
                class="[&>div]:border-0 [&>div]:bg-transparent [&>div]:p-0 [&>div]:rounded-none [&>div]:focus-within:ring-0 [&>div]:focus-within:border-transparent"
                placeholder={canAttachImages
                  ? `Ask ${assistant.name} anything, log a meal, or drop a photo…`
                  : `Ask ${assistant.name} anything or log a meal…`}
                onsubmit={(val) => sendMessage(val)}
              />
            </div>

            <Button
              variant="primary"
              size="md"
              class="h-9 w-9 shrink-0 rounded-xl !px-0"
              disabled={(!composer.trim() && pendingPhotos.length === 0) || sending || (pendingPhotos.length > 0 && !canAttachImages)}
              onclick={() => sendMessage()}
              aria-label="Send message"
            >
              {#if sending}<Loader2 class="h-4 w-4 animate-spin" />{:else}<ArrowUp class="h-4 w-4" />{/if}
            </Button>
          </div>
        </div>

        <p class="px-1 text-center text-[10px] text-muted">
          {#if !providersLoaded}
            Drag &amp; drop or paste meal photos and nutrition labels
          {:else if !hasAnyChatProvider}
            <a href="/settings/providers" class="font-medium text-primary hover:underline">
              Connect an AI provider
            </a>
            in Family Settings to chat and analyze photos
          {:else if canAttachImages}
            Drag &amp; drop or paste meal photos and nutrition labels · Vision ready on {activeModelLabel}
          {:else}
            No vision on {activeModelLabel} ·
            {#if bestVisionFallback}
              <button
                type="button"
                onclick={switchToVisionFallback}
                class="font-medium text-primary hover:underline cursor-pointer"
              >
                Switch to {bestVisionFallback.modelLabel}
              </button>
              to attach photos
            {:else}
              <a href="/settings/providers" class="font-medium text-primary hover:underline">
                Configure a vision model
              </a>
              to attach photos
            {/if}
          {/if}
        </p>
      </div>
    </div>
  </section>
</div>

<style>
  .no-scrollbar::-webkit-scrollbar {
    display: none;
  }
  .no-scrollbar {
    -ms-overflow-style: none;
    scrollbar-width: none;
  }
</style>
