<script lang="ts">
  import { untrack } from 'svelte'
  import { Button, Sheet } from '@meal-plan/ui'
  import {
    ArrowUpRight,
    Check,
    ChevronDown,
    ChevronUp,
    Loader2,
    Mail,
    MailOpen,
    PenLine,
    Send,
    Trash2,
    Users,
  } from '@lucide/svelte'
  import {
    api,
    type FamilyMessageCategory,
    type FamilyMessageDTO,
  } from '$lib/client/api'
  import { appState } from '$lib/client/state.svelte'

  interface MemberOption {
    id: string
    userId?: string | null
    displayName: string
    role?: 'owner' | 'adult' | 'child'
  }

  interface Props {
    /** Compact pill (icon-only when idle) for tight mobile headers. */
    compact?: boolean
    /** Optional explicit user ID (used on mobile shell where appState.user may not be hydrated). */
    userId?: string | null
    /** Optional household members list (used on mobile shell where appState.members may not be hydrated). */
    members?: MemberOption[]
  }

  let { compact = false, userId = null, members }: Props = $props()

  const CATEGORIES: readonly { id: FamilyMessageCategory; label: string }[] = [
    { id: 'note', label: 'Note' },
    { id: 'meal_idea', label: 'Meal Idea' },
    { id: 'grocery', label: 'Grocery' },
    { id: 'nudge', label: 'Nudge' },
  ]

  const CATEGORY_META: Record<FamilyMessageCategory, { label: string; tone: string }> = {
    note: { label: 'Note', tone: 'text-muted bg-hover/80' },
    meal_idea: { label: 'Meal Idea', tone: 'text-primary bg-primary/10' },
    grocery: { label: 'Grocery', tone: 'text-streak bg-streak/10' },
    nudge: { label: 'Nudge', tone: 'text-xp bg-xp/10' },
  }

  let open = $state(false)
  let activeTab = $state<'inbox' | 'sent'>('inbox')
  let composerOpen = $state(false)
  let messages = $state<FamilyMessageDTO[]>([])
  let myMemberId = $state<string | null>(null)
  let loading = $state(false)
  let hasLoadedOnce = $state(false)
  let sending = $state(false)
  let busyIds = $state<Record<string, boolean>>({})
  let now = $state(Date.now())

  // Composer fields
  let recipientId = $state<string>('')
  let category = $state<FamilyMessageCategory>('note')
  let draftBody = $state('')

  const effectiveUserId = $derived(userId ?? appState.user?.id ?? null)
  const allMembers = $derived<MemberOption[]>(members && members.length > 0 ? members : appState.members)
  const resolvedMyMemberId = $derived(
    myMemberId ??
      (effectiveUserId ? allMembers.find((m) => m.userId === effectiveUserId)?.id ?? null : null),
  )
  const otherMembers = $derived(
    allMembers.filter(
      (m) => m.id !== resolvedMyMemberId && (!effectiveUserId || m.userId !== effectiveUserId),
    ),
  )

  const inboxMessages = $derived(messages.filter((m) => !m.isMine))
  const sentMessages = $derived(messages.filter((m) => m.isMine))
  const unreadCount = $derived(inboxMessages.filter((m) => m.isUnread).length)
  const displayedMessages = $derived(activeTab === 'inbox' ? inboxMessages : sentMessages)

  $effect(() => {
    const count = unreadCount
    if (typeof window !== 'undefined' && effectiveUserId) {
      window.dispatchEvent(new CustomEvent('mealplan:family-inbox-count', { detail: { unreadCount: count } }))
    }
  })

  async function refreshMessages(silent = true) {
    if (!effectiveUserId) return
    if (!silent) loading = true
    try {
      const res = await api.listFamilyMessages()
      const seen = new Set<string>()
      messages = (res.messages ?? []).filter((m) => {
        if (!m?.id || seen.has(m.id)) return false
        seen.add(m.id)
        return true
      })
      myMemberId = res.myMemberId
      hasLoadedOnce = true
    } catch {
      // Keep existing messages silently during background poll
    } finally {
      if (!silent) loading = false
    }
  }

  $effect(() => {
    const uid = effectiveUserId
    if (!uid) {
      messages = []
      myMemberId = null
      hasLoadedOnce = false
      return
    }

    void refreshMessages(untrack(() => !hasLoadedOnce))

    const pollTimer = setInterval(() => {
      void refreshMessages(true)
    }, 30_000)

    const handleMessageSent = () => {
      void refreshMessages(true)
    }

    const handleOpenInbox = (ev: Event) => {
      const custom = ev as CustomEvent<{ tab?: 'inbox' | 'sent' }>
      if (custom.detail?.tab === 'sent' || custom.detail?.tab === 'inbox') {
        activeTab = custom.detail.tab
      }
      open = true
      void refreshMessages(false)
    }

    const handleCountRequest = () => {
      window.dispatchEvent(
        new CustomEvent('mealplan:family-inbox-count', { detail: { unreadCount } }),
      )
    }

    if (typeof window !== 'undefined') {
      window.addEventListener('mealplan:family-message-sent', handleMessageSent)
      window.addEventListener('mealplan:open-family-inbox', handleOpenInbox)
      window.addEventListener('mealplan:request-family-inbox-count', handleCountRequest)
    }

    return () => {
      clearInterval(pollTimer)
      if (typeof window !== 'undefined') {
        window.removeEventListener('mealplan:family-message-sent', handleMessageSent)
        window.removeEventListener('mealplan:open-family-inbox', handleOpenInbox)
        window.removeEventListener('mealplan:request-family-inbox-count', handleCountRequest)
      }
    }
  })

  $effect(() => {
    if (!open) return
    now = Date.now()
    void refreshMessages(untrack(() => !hasLoadedOnce))
    const clock = setInterval(() => {
      now = Date.now()
    }, 30_000)
    return () => clearInterval(clock)
  })

  async function handleSend() {
    const body = draftBody.trim()
    if (!body || sending) return
    sending = true
    try {
      const res = await api.sendFamilyMessage({
        toMemberId: recipientId || null,
        category,
        body,
      })
      messages = [res.message, ...messages.filter((m) => m.id !== res.message.id)]
      draftBody = ''
      category = 'note'
      composerOpen = false
      activeTab = 'sent'
      const targetName =
        res.message.toMemberName ??
        (recipientId ? otherMembers.find((m) => m.id === recipientId)?.displayName : null) ??
        'Whole Family'
      appState.pushToast(`Note sent to ${targetName}`, 'success', 3000)
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not send family note', 'danger')
    } finally {
      sending = false
    }
  }

  async function toggleRead(msg: FamilyMessageDTO) {
    if (busyIds[msg.id]) return
    const nextRead = msg.isUnread
    busyIds = { ...busyIds, [msg.id]: true }
    try {
      const res = await api.markFamilyMessageRead(msg.id, nextRead)
      messages = messages.map((m) => (m.id === msg.id ? res.message : m))
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not update message', 'danger')
    } finally {
      const { [msg.id]: _omit, ...rest } = busyIds
      busyIds = rest
    }
  }

  async function removeMessage(msg: FamilyMessageDTO) {
    if (busyIds[msg.id]) return
    busyIds = { ...busyIds, [msg.id]: true }
    try {
      await api.deleteFamilyMessage(msg.id)
      messages = messages.filter((m) => m.id !== msg.id)
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not delete message', 'danger')
    } finally {
      const { [msg.id]: _omit, ...rest } = busyIds
      busyIds = rest
    }
  }

  function timeAgo(iso: string): string {
    const ts = new Date(iso).getTime()
    if (!Number.isFinite(ts)) return ''
    const diff = Math.max(0, now - ts)
    const s = Math.round(diff / 1000)
    if (s < 45) return 'just now'
    const m = Math.round(s / 60)
    if (m < 60) return `${m}m ago`
    const h = Math.round(m / 60)
    if (h < 24) return `${h}h ago`
    const d = Math.round(h / 24)
    if (d < 7) return `${d}d ago`
    return new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric' })
  }

  function senderDisplayName(msg: FamilyMessageDTO): string {
    if (msg.isMine) return 'You'
    if (msg.fromMemberName) return msg.fromMemberName
    return msg.senderKind === 'pip' ? 'Pip' : 'Family'
  }

  function recipientDisplayLabel(msg: FamilyMessageDTO): string {
    if (!msg.toMemberId) return 'To Everyone'
    return `To ${msg.toMemberName ?? 'Member'}`
  }
</script>

{#if effectiveUserId}
  <button
    type="button"
    onclick={() => (open = true)}
    aria-label={unreadCount > 0 ? `${unreadCount} unread family messages` : 'Open Family Messages'}
    title="Family Messages"
    class={`relative inline-flex h-8 items-center justify-center gap-1.5 rounded-full border text-xs font-medium transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 ${
      compact ? 'px-2' : 'px-2.5'
    } ${
      unreadCount > 0
        ? 'border-primary/40 bg-sidebar-accent text-sidebar-accent-fg'
        : 'border-border bg-surface-raised text-muted hover:bg-hover hover:text-fg'
    }`}
  >
    <Mail class={`h-3.5 w-3.5 shrink-0 ${unreadCount > 0 ? 'text-primary' : ''}`} />
    {#if !compact}
      <span class="hidden sm:inline">Family</span>
    {/if}
    {#if unreadCount > 0}
      <span
        class="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold leading-none text-primary-fg tabular-nums"
      >
        {unreadCount > 99 ? '99+' : unreadCount}
      </span>
    {/if}
  </button>

  <Sheet
    bind:open
    side="right"
    title="Family Messages"
    description="Shared notes, meal ideas, and grocery nudges across your household."
    padded={false}
    class="sm:w-[26rem]"
    bodyClass="flex flex-col"
  >
    <!-- Flat Tabs + Compose Trigger -->
    <div class="flex items-center justify-between gap-2 border-b border-border/60 px-4">
      <div class="flex items-center gap-4" role="tablist" aria-label="Family message views">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'inbox'}
          onclick={() => (activeTab = 'inbox')}
          class={`relative inline-flex items-center gap-1.5 py-2.5 text-xs font-semibold transition cursor-pointer ${
            activeTab === 'inbox' ? 'text-fg' : 'text-muted hover:text-fg'
          }`}
        >
          <span>Inbox</span>
          {#if unreadCount > 0}
            <span class="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary/15 px-1 text-[10px] font-bold text-primary tabular-nums">
              {unreadCount}
            </span>
          {/if}
          {#if activeTab === 'inbox'}
            <span class="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-primary"></span>
          {/if}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'sent'}
          onclick={() => (activeTab = 'sent')}
          class={`relative inline-flex items-center gap-1.5 py-2.5 text-xs font-semibold transition cursor-pointer ${
            activeTab === 'sent' ? 'text-fg' : 'text-muted hover:text-fg'
          }`}
        >
          <span>Sent</span>
          {#if sentMessages.length > 0}
            <span class="text-[11px] font-normal text-muted tabular-nums">{sentMessages.length}</span>
          {/if}
          {#if activeTab === 'sent'}
            <span class="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-primary"></span>
          {/if}
        </button>
      </div>

      <button
        type="button"
        onclick={() => (composerOpen = !composerOpen)}
        class={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
          composerOpen
            ? 'bg-sidebar-accent text-sidebar-accent-fg'
            : 'text-primary hover:bg-hover'
        }`}
      >
        <PenLine class="h-3.5 w-3.5" />
        <span>Send a Note</span>
        {#if composerOpen}
          <ChevronUp class="h-3 w-3" />
        {:else}
          <ChevronDown class="h-3 w-3" />
        {/if}
      </button>
    </div>

    <!-- Flat Collapsible Inline Composer (Zero outer boxed cards) -->
    {#if composerOpen}
      <form
        class="border-b border-border/60 bg-surface-raised/60 px-4 py-3 space-y-2.5"
        onsubmit={(e) => {
          e.preventDefault()
          void handleSend()
        }}
      >
        <div class="flex items-center gap-2">
          <label for="family-msg-recipient" class="text-[11px] font-medium text-muted shrink-0">To</label>
          <select
            id="family-msg-recipient"
            bind:value={recipientId}
            class="h-8 min-w-0 flex-1 rounded-lg border border-input bg-surface px-2 text-xs text-fg focus:border-primary focus:outline-none"
          >
            <option value="">Whole Family</option>
            {#each otherMembers as m (m.id)}
              <option value={m.id}>{m.displayName}</option>
            {/each}
          </select>
        </div>

        <div class="flex flex-wrap items-center gap-1.5" role="group" aria-label="Message category">
          {#each CATEGORIES as cat (cat.id)}
            <button
              type="button"
              onclick={() => (category = cat.id)}
              class={`rounded-full px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                category === cat.id
                  ? 'bg-primary text-primary-fg'
                  : 'bg-hover/70 text-muted hover:text-fg'
              }`}
            >
              {cat.label}
            </button>
          {/each}
        </div>

        <textarea
          bind:value={draftBody}
          rows={3}
          maxlength={2000}
          placeholder="Write a quick note, meal idea, or grocery reminder…"
          onkeydown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && draftBody.trim()) {
              e.preventDefault()
              void handleSend()
            }
          }}
          class="w-full resize-none rounded-lg border border-input bg-surface px-3 py-2 text-sm text-fg placeholder:text-muted focus:border-primary focus:outline-none"
        ></textarea>

        <div class="flex items-center justify-between gap-2">
          <span class="text-[10px] text-muted">
            {recipientId ? 'Direct to member' : 'Visible to everyone in your household'}
          </span>
          <div class="flex items-center gap-1.5">
            <Button type="button" size="sm" variant="ghost" onclick={() => (composerOpen = false)}>
              Cancel
            </Button>
            <Button type="submit" size="sm" variant="primary" disabled={!draftBody.trim() || sending}>
              {#if sending}
                <Loader2 class="h-3.5 w-3.5 animate-spin" />
              {:else}
                <Send class="h-3.5 w-3.5" />
              {/if}
              <span>Send</span>
            </Button>
          </div>
        </div>
      </form>
    {/if}

    <!-- Flat Message Stream (divide-y divide-border/50, zero boxed cards) -->
    <div class="flex-1 overflow-y-auto">
      {#if loading && !hasLoadedOnce}
        <div class="flex items-center justify-center gap-2 py-12 text-xs text-muted">
          <Loader2 class="h-4 w-4 animate-spin text-primary" /> Loading messages…
        </div>
      {:else if displayedMessages.length === 0}
        <div class="flex flex-col items-center justify-center px-6 py-12 text-center">
          <Users class="h-7 w-7 text-muted/60 mb-2.5" />
          <p class="text-sm font-semibold text-fg">
            {activeTab === 'inbox' ? 'No family messages yet' : 'Nothing sent yet'}
          </p>
          <p class="mt-1 max-w-[16rem] text-xs leading-relaxed text-muted">
            {activeTab === 'inbox'
              ? 'Notes from household members or messages sent via Pip will appear right here.'
              : 'Send a note directly here or ask Pip in chat to deliver a message to your family.'}
          </p>
          {#if !composerOpen}
            <Button size="sm" variant="secondary" class="mt-4" onclick={() => (composerOpen = true)}>
              <PenLine class="h-3.5 w-3.5" /> Write a note
            </Button>
          {/if}
        </div>
      {:else}
        <ul class="divide-y divide-border/50">
          {#each displayedMessages as msg, idx (`${msg.id}-${idx}`)}
            {@const catMeta = CATEGORY_META[msg.category] ?? CATEGORY_META.note}
            {@const isBusy = Boolean(busyIds[msg.id])}
            <li
              class={`px-4 py-3.5 transition ${
                msg.isUnread ? 'bg-sidebar-accent/35' : 'hover:bg-hover/35'
              }`}
            >
              <div class="flex items-center justify-between gap-2 text-[11px]">
                <div class="flex min-w-0 flex-wrap items-center gap-1.5">
                  {#if msg.isUnread}
                    <span class="h-2 w-2 shrink-0 rounded-full bg-primary" aria-label="Unread"></span>
                  {/if}
                  <span class={`truncate font-semibold ${msg.isUnread ? 'text-fg' : 'text-fg/90'}`}>
                    {senderDisplayName(msg)}
                  </span>
                  {#if msg.senderKind === 'pip'}
                    <span class="inline-flex items-center gap-1 rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                      <img src="/brand/staff/chat.png" alt="" class="h-3 w-3 pixel-art" />
                      via Pip
                    </span>
                  {/if}
                  <span class="text-muted">· {recipientDisplayLabel(msg)}</span>
                </div>
                <span class="shrink-0 text-[10px] text-muted tabular-nums">{timeAgo(msg.createdAt)}</span>
              </div>

              <p class="mt-1.5 whitespace-pre-wrap break-words text-sm leading-relaxed text-fg/95">
                {msg.body}
              </p>

              <div class="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                <div class="flex items-center gap-2">
                  <span class={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-medium ${catMeta.tone}`}>
                    {catMeta.label}
                  </span>
                  {#if msg.linkedHref}
                    <a
                      href={msg.linkedHref}
                      onclick={() => (open = false)}
                      class="inline-flex items-center gap-0.5 text-[11px] font-medium text-primary hover:underline"
                    >
                      Open <ArrowUpRight class="h-3 w-3" />
                    </a>
                  {/if}
                </div>

                <div class="flex items-center gap-1">
                  {#if !msg.isMine}
                    <button
                      type="button"
                      disabled={isBusy}
                      onclick={() => toggleRead(msg)}
                      title={msg.isUnread ? 'Mark as read' : 'Mark as unread'}
                      class="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] text-muted transition hover:bg-hover hover:text-fg disabled:opacity-50 cursor-pointer"
                    >
                      {#if msg.isUnread}
                        <Check class="h-3 w-3 text-primary" />
                        <span>Read</span>
                      {:else}
                        <MailOpen class="h-3 w-3" />
                        <span>Unread</span>
                      {/if}
                    </button>
                  {/if}
                  <button
                    type="button"
                    disabled={isBusy}
                    onclick={() => removeMessage(msg)}
                    aria-label="Delete message"
                    title="Delete"
                    class="inline-flex items-center justify-center rounded-md p-1 text-muted transition hover:bg-hover hover:text-danger disabled:opacity-50 cursor-pointer"
                  >
                    <Trash2 class="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  </Sheet>
{/if}
