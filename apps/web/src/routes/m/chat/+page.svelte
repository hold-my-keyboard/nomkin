<script lang="ts">
  import { onMount, tick } from 'svelte'
  import { ArrowUp, AudioWaveform, Bug, Loader2, Lock, Users } from '@lucide/svelte'
  import { Badge, Card } from '@meal-plan/ui'
  import type { NomkinStaffId } from '$lib/client/nomkin-staff'
  import MarkdownView from '$lib/components/MarkdownView.svelte'
  import NomkinPixelSprite from '$lib/components/nomkin/NomkinPixelSprite.svelte'
  import {
    fetchMobileConversation,
    fetchMobileConversations,
    updateMobileConversationVisibility,
  } from '../_lib/api'
  import { useMobileShell } from '../_lib/context.svelte'
  import type {
    ConversationVisibility,
    MobileChatMessage,
    MobileConversationSummary,
  } from '../_lib/types'

  const shell = useMobileShell()

  const CREW: ReadonlyArray<{
    id: 'kitchen-chat' | 'fitness-coach' | 'quest-keeper' | 'meal-planner' | 'store-scout' | 'bug-reporter'
    name: string
    staffId: NomkinStaffId
    hint: string
  }> = [
    { id: 'kitchen-chat', name: 'Pip', staffId: 'chat', hint: 'Log food, check macros, ask anything' },
    { id: 'fitness-coach', name: 'Bolt', staffId: 'coach', hint: 'Log workouts, PRs, steps & hydration' },
    { id: 'quest-keeper', name: 'Tally', staffId: 'keeper', hint: 'Daily habits, streaks & checklists' },
    { id: 'meal-planner', name: 'Miso', staffId: 'chef', hint: 'Plan dinners & browse cookbooks' },
    { id: 'store-scout', name: 'Dash', staffId: 'shopper', hint: 'Local store deals & smart hauls' },
    { id: 'bug-reporter', name: 'Dev', staffId: 'keeper', hint: 'Report bugs & UX issues' },
  ]

  let selectedAgentId = $state<(typeof CREW)[number]['id']>('kitchen-chat')
  let conversationId = $state<string | undefined>(undefined)
  let conversationOwnerId = $state<string | null>(null)
  let visibility = $state<ConversationVisibility>('private')
  let updatingVisibility = $state(false)
  let familyThreads = $state<MobileConversationSummary[]>([])
  let messages = $state<MobileChatMessage[]>([])
  let promptInput = $state('')
  let sending = $state(false)
  let statusNotice = $state<{ text: string; tone: 'info' | 'danger' } | null>(null)
  let pendingSseRefresh = false
  let loadSeq = 0
  let activeFetchController: AbortController | null = null
  let streamEl = $state<HTMLDivElement | null>(null)

  const selectedCrew = $derived(CREW.find((c) => c.id === selectedAgentId) ?? CREW[0]!)
  const canChangeVisibility = $derived.by(() => {
    if (!conversationId) return true
    if (!shell.user) return false
    if (conversationOwnerId === shell.user.id) return true
    return shell.householdRole === 'owner'
  })

  async function refreshFamilyThreads() {
    const all = await fetchMobileConversations()
    familyThreads = all.filter((c) => c.visibility === 'household')
  }

  onMount(() => {
    void refreshFamilyThreads()
  })

  function resetToPrivateThread() {
    loadSeq++
    pendingSseRefresh = false
    activeFetchController?.abort()
    activeFetchController = null
    conversationId = undefined
    conversationOwnerId = null
    visibility = 'private'
    messages = []
  }

  async function refreshActiveConversation(id: string) {
    if (sending || conversationId !== id) return
    const seq = ++loadSeq
    const res = await fetchMobileConversation(id)
    if (seq !== loadSeq || conversationId !== id || sending) return
    if (res.error || !res.conversation) {
      if (res.status === 403 || res.status === 404) {
        resetToPrivateThread()
        void refreshFamilyThreads()
      }
      return
    }
    visibility = res.conversation.visibility
    conversationOwnerId = res.conversation.userId ?? null
    messages = res.messages
    await tick()
    if (streamEl) streamEl.scrollTop = streamEl.scrollHeight
  }

  $effect(() => {
    if (typeof window === 'undefined' || typeof EventSource === 'undefined') return
    const convId = conversationId
    const vis = visibility
    if (!convId || vis !== 'household') return

    const es = new EventSource(`/api/ai/conversations/${encodeURIComponent(convId)}/events`)
    let hasOpened = false
    const onUpdate = () => {
      if (sending) {
        pendingSseRefresh = true
        return
      }
      void refreshActiveConversation(convId)
      void refreshFamilyThreads()
    }
    const onOpen = () => {
      if (!hasOpened) {
        hasOpened = true
        return
      }
      onUpdate()
    }
    const onError = () => {
      if (es.readyState !== EventSource.CLOSED) return
      onUpdate()
    }
    const onDeleted = () => {
      es.close()
      resetToPrivateThread()
      familyThreads = familyThreads.filter((c) => c.id !== convId)
      void refreshFamilyThreads()
    }
    const onVisibilityChanged = (ev: MessageEvent) => {
      try {
        const payload = JSON.parse(String(ev.data ?? '{}')) as {
          visibility?: ConversationVisibility
          userId?: string | null
        }
        if (payload.visibility === 'private') {
          es.close()
          const ownerId = payload.userId !== undefined ? payload.userId : conversationOwnerId
          if (ownerId !== shell.user?.id) {
            resetToPrivateThread()
          } else {
            conversationOwnerId = ownerId
            visibility = 'private'
          }
          void refreshFamilyThreads()
          return
        }
      } catch {
        // ignore malformed payload
      }
      void refreshFamilyThreads()
      if (!sending) void refreshActiveConversation(convId)
    }

    es.addEventListener('open', onOpen)
    es.addEventListener('error', onError)
    es.addEventListener('message_created', onUpdate)
    es.addEventListener('turn_done', onUpdate)
    es.addEventListener('visibility_changed', onVisibilityChanged)
    es.addEventListener('deleted', onDeleted)

    return () => {
      es.removeEventListener('open', onOpen)
      es.removeEventListener('error', onError)
      es.removeEventListener('message_created', onUpdate)
      es.removeEventListener('turn_done', onUpdate)
      es.removeEventListener('visibility_changed', onVisibilityChanged)
      es.removeEventListener('deleted', onDeleted)
      es.close()
    }
  })

  function switchAgent(id: (typeof CREW)[number]['id']) {
    if (selectedAgentId === id && !conversationId) return
    loadSeq++
    statusNotice = null
    activeFetchController?.abort()
    activeFetchController = null
    selectedAgentId = id
    conversationId = undefined
    conversationOwnerId = null
    messages = []
  }

  async function openFamilyThread(id: string) {
    const seq = ++loadSeq
    statusNotice = null
    activeFetchController?.abort()
    activeFetchController = null
    if (!id) {
      conversationId = undefined
      conversationOwnerId = null
      visibility = 'household'
      messages = []
      return
    }
    const res = await fetchMobileConversation(id)
    if (seq !== loadSeq || !res.conversation) return
    const matchedCrew = CREW.find((c) => c.id === res.conversation!.agentId)
    if (matchedCrew) selectedAgentId = matchedCrew.id
    conversationId = res.conversation.id
    conversationOwnerId = res.conversation.userId ?? null
    visibility = res.conversation.visibility
    messages = res.messages
    await tick()
    if (streamEl) streamEl.scrollTop = streamEl.scrollHeight
  }

  async function setVisibility(next: ConversationVisibility) {
    if (updatingVisibility || next === visibility) return
    statusNotice = null
    if (!conversationId) {
      visibility = next
      return
    }
    if (!canChangeVisibility) return
    if (visibility === 'private' && next === 'household') {
      if (
        typeof window !== 'undefined' &&
        !window.confirm(
          'Share this thread with everyone in your household? They can read all earlier messages and the data that the assistant looked up.',
        )
      ) {
        return
      }
    }
    const targetId = conversationId
    const targetOwnerId = conversationOwnerId
    updatingVisibility = true
    try {
      const res = await updateMobileConversationVisibility(targetId, next)
      if (res.error) {
        statusNotice = { text: res.error, tone: 'danger' }
        return
      }
      const nextVis = res.conversation?.visibility ?? next
      const ownerId = res.conversation?.userId ?? targetOwnerId
      if (nextVis === 'private' && ownerId !== null && ownerId !== shell.user?.id) {
        familyThreads = familyThreads.filter((c) => c.id !== targetId)
        if (conversationId === targetId) {
          resetToPrivateThread()
        }
        statusNotice = { text: 'Thread made private and closed.', tone: 'info' }
        void refreshFamilyThreads()
        return
      }
      if (conversationId === targetId) {
        visibility = nextVis
        conversationOwnerId = ownerId
      }
      void refreshFamilyThreads()
    } finally {
      updatingVisibility = false
    }
  }

  function isOwnMessage(m: MobileChatMessage): boolean {
    if (!shell.user) return true
    if (m.senderUserId) return m.senderUserId === shell.user.id
    if (m.senderMemberId) {
      return Boolean(shell.currentUserMember?.id && m.senderMemberId === shell.currentUserMember.id)
    }
    if (visibility !== 'household') return true
    return conversationOwnerId !== null && conversationOwnerId === shell.user?.id
  }

  function senderLabel(m: MobileChatMessage): string {
    if (isOwnMessage(m)) return m.senderDisplayName || 'You'
    return m.senderDisplayName || 'Family member'
  }

  async function sendMessage(e: Event) {
    e.preventDefault()
    const msg = promptInput.trim()
    if (!msg || sending) return
    statusNotice = null
    promptInput = ''
    messages = [
      ...messages,
      {
        role: 'user',
        text: msg,
        senderUserId: shell.user?.id ?? null,
        senderMemberId: shell.currentUserMember?.id ?? shell.activeMember?.id ?? null,
        senderDisplayName: shell.currentUserMember?.displayName ?? shell.user?.name ?? null,
      },
    ]
    sending = true
    let turnFailed = false
    const seq = ++loadSeq
    activeFetchController?.abort()
    const controller = new AbortController()
    activeFetchController = controller
    await tick()
    if (streamEl) streamEl.scrollTop = streamEl.scrollHeight

    try {
      const httpRes = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          agentId: selectedAgentId,
          conversationId,
          memberId: shell.activeMember?.id,
          ...(conversationId ? {} : { visibility }),
          message: msg,
        }),
      })
      if (seq !== loadSeq) return
      const res = (await httpRes.json()) as {
        ok?: boolean
        conversationId?: string
        response?: string
        error?: string
      }
      if (seq !== loadSeq) return
      if (!httpRes.ok) {
        throw new Error(res.error || 'Could not reach crew right now.')
      }
      if (res.ok === false) {
        throw new Error(res.error || 'Something went wrong.')
      }
      if (res.conversationId) {
        if (!conversationId) conversationOwnerId = shell.user?.id ?? null
        conversationId = res.conversationId
        if (visibility === 'household') void refreshFamilyThreads()
      }
      if (res.ok === false) {
        turnFailed = true
        const partial = res.response?.trim()
        const errText = res.error?.trim() || 'Could not reach crew right now.'
        messages = [...messages, { role: 'assistant', text: partial ? `${partial}\n\n${errText}` : errText }]
        return
      }
      const reply = res.response?.trim() || 'Done!'
      messages = [...messages, { role: 'assistant', text: reply }]
    } catch (err) {
      turnFailed = true
      if (err instanceof DOMException && err.name === 'AbortError') return
      if (seq !== loadSeq) return
      messages = [
        ...messages,
        {
          role: 'assistant',
          text: err instanceof Error ? err.message : 'Could not reach crew right now.',
        },
      ]
    } finally {
      if (activeFetchController === controller) activeFetchController = null
      sending = false
      if (pendingSseRefresh) {
        pendingSseRefresh = false
        if (!turnFailed && seq === loadSeq && conversationId) {
          void refreshActiveConversation(conversationId)
        }
      }
      await tick()
      if (streamEl) streamEl.scrollTop = streamEl.scrollHeight
    }
  }
</script>

<div class="flex flex-col h-[calc(100dvh-11rem)] p-3.5 gap-2.5">
  <!-- Crew Selector Chips + Voice Shortcut -->
  <div class="flex items-center justify-between gap-2 shrink-0">
    <div class="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
      {#each CREW as member (member.id)}
        {@const active = member.id === selectedAgentId}
        <button
          type="button"
          onclick={() => switchAgent(member.id)}
          class={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-xs font-bold transition cursor-pointer ${
            active
              ? 'border-primary bg-sidebar-accent text-sidebar-accent-fg'
              : 'border-border bg-surface text-muted'
          }`}
        >
          <NomkinPixelSprite staff={member.staffId} mood={active ? 'dance' : 'idle'} size="xs" />
          <span>{member.name}</span>
          {#if member.id === 'bug-reporter'}
            <Bug class="h-3 w-3 text-danger/80" />
          {/if}
        </button>
      {/each}
    </div>

    <a
      href="/m/voice"
      aria-label="Open Voice Mode"
      class="inline-flex h-8 shrink-0 items-center gap-1 rounded-full bg-primary px-2.5 text-xs font-bold text-primary-fg"
    >
      <AudioWaveform class="h-3.5 w-3.5" /> Voice
    </a>
  </div>

  <!-- Visibility Switcher + Open Family Thread Picker -->
  <div class="flex items-center justify-between gap-2 shrink-0">
    {#if canChangeVisibility}
      <div
        role="group"
        aria-label="Chat visibility"
        class="inline-flex h-7 items-center rounded-full border border-border bg-surface p-0.5 text-[11px]"
      >
        <button
          type="button"
          disabled={updatingVisibility}
          aria-pressed={visibility === 'private'}
          onclick={() => void setVisibility('private')}
          class={`inline-flex h-5.5 items-center gap-1 rounded-full px-2 transition cursor-pointer disabled:opacity-50 ${
            visibility === 'private'
              ? 'bg-sidebar-accent text-sidebar-accent-fg font-semibold'
              : 'text-muted'
          }`}
        >
          <Lock class="h-3 w-3" />
          <span>Private</span>
        </button>
        <button
          type="button"
          disabled={updatingVisibility}
          aria-pressed={visibility === 'household'}
          onclick={() => void setVisibility('household')}
          class={`inline-flex h-5.5 items-center gap-1 rounded-full px-2 transition cursor-pointer disabled:opacity-50 ${
            visibility === 'household'
              ? 'bg-primary text-primary-fg font-semibold'
              : 'text-muted'
          }`}
        >
          <Users class="h-3 w-3" />
          <span>Family</span>
        </button>
      </div>
    {:else}
      <span class="inline-flex h-7 items-center gap-1 rounded-full border border-primary/35 bg-primary/10 px-2.5 text-[11px] font-semibold text-primary">
        <Users class="h-3 w-3" />
        <span>Family Chat</span>
      </span>
    {/if}

    {#if familyThreads.length > 0}
      <select
        aria-label="Family chats"
        value={visibility === 'household' && conversationId ? conversationId : ''}
        onchange={(e) => void openFamilyThread((e.currentTarget as HTMLSelectElement).value)}
        class="h-7 max-w-[55%] truncate rounded-full border border-border bg-surface px-2.5 text-[11px] text-fg focus:outline-none"
      >
        <option value="">New Family Chat…</option>
        {#each familyThreads as thread (thread.id)}
          <option value={thread.id}>{thread.title}</option>
        {/each}
      </select>
    {/if}
  </div>

  {#if statusNotice}
    <div
      role="status"
      class={`shrink-0 flex items-center justify-between gap-2 rounded-xl border px-3 py-1.5 text-[11px] ${
        statusNotice.tone === 'danger'
          ? 'border-danger/40 bg-danger/10 text-danger'
          : 'border-border bg-surface-raised text-fg'
      }`}
    >
      <span>{statusNotice.text}</span>
      <button
        type="button"
        onclick={() => (statusNotice = null)}
        aria-label="Dismiss notice"
        class="text-muted hover:text-fg cursor-pointer"
      >
        ×
      </button>
    </div>
  {/if}

  <!-- Messages Stream -->
  <div bind:this={streamEl} class="flex-1 min-h-0 overflow-y-auto space-y-2.5 pr-0.5">
    {#if messages.length === 0}
      <Card>
        <div class="py-4 text-center space-y-2">
          <div class="inline-block nomkin-anim-idle">
            <NomkinPixelSprite staff={selectedCrew.staffId} mood="idle" size="md" />
          </div>
          <p class="text-sm font-extrabold text-fg">{selectedCrew.name}</p>
          <p class="text-xs text-muted">{selectedCrew.hint}</p>
          {#if visibility === 'household'}
            <Badge tone="primary">Family Chat · Shared with your household</Badge>
          {:else}
            <Badge tone="neutral">Private to you</Badge>
          {/if}
        </div>
      </Card>
    {:else}
      {#each messages as m, idx (m.id ?? idx)}
        {#if m.role === 'user'}
          {@const own = visibility !== 'household' || isOwnMessage(m)}
          <div class={`flex flex-col ${own ? 'items-end' : 'items-start'}`}>
            {#if visibility === 'household'}
              <span class="mb-0.5 px-1 text-[10px] font-semibold text-muted">
                {senderLabel(m)}
              </span>
            {/if}
            <div
              class={`max-w-[88%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed ${
                own
                  ? 'bg-primary text-primary-fg rounded-br-sm'
                  : 'border border-border bg-surface-raised text-fg rounded-bl-sm'
              }`}
            >
              {m.text}
            </div>
          </div>
        {:else}
          <div class="flex justify-start">
            <div class="max-w-[88%] rounded-2xl rounded-bl-sm border border-border bg-surface px-3.5 py-2.5 text-xs leading-relaxed text-fg">
              <MarkdownView content={m.text} />
            </div>
          </div>
        {/if}
      {/each}
      {#if sending}
        <div class="flex items-center gap-2 text-xs text-muted px-2">
          <Loader2 class="h-3.5 w-3.5 animate-spin text-primary" /> {selectedCrew.name} is thinking…
        </div>
      {/if}
    {/if}
  </div>

  <!-- Bottom Composer -->
  <form onsubmit={sendMessage} class="shrink-0 flex items-center gap-2 rounded-2xl border border-border bg-surface p-1.5 shadow-sm">
    <input
      type="text"
      bind:value={promptInput}
      placeholder={visibility === 'household' ? `Message ${selectedCrew.name} with your family…` : `Ask ${selectedCrew.name}…`}
      class="h-9 flex-1 bg-transparent px-2.5 text-xs text-fg focus:outline-none"
    />
    <button
      type="submit"
      disabled={sending || !promptInput.trim()}
      aria-label="Send message"
      class="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-fg disabled:opacity-50 cursor-pointer"
    >
      <ArrowUp class="h-4 w-4" />
    </button>
  </form>
</div>
