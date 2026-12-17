<script lang="ts">
  import { tick } from 'svelte'
  import { ArrowUp, AudioWaveform, Loader2 } from '@lucide/svelte'
  import { Badge, Card } from '@meal-plan/ui'
  import type { NomkinStaffId } from '$lib/client/nomkin-staff'
  import MarkdownView from '$lib/components/MarkdownView.svelte'
  import NomkinPixelSprite from '$lib/components/nomkin/NomkinPixelSprite.svelte'
  import { useMobileShell } from '../_lib/context.svelte'

  const shell = useMobileShell()

  const CREW: ReadonlyArray<{
    id: 'kitchen-chat' | 'fitness-coach' | 'quest-keeper' | 'meal-planner' | 'store-scout'
    name: string
    staffId: NomkinStaffId
    hint: string
  }> = [
    { id: 'kitchen-chat', name: 'Pip', staffId: 'chat', hint: 'Log food, check macros, ask anything' },
    { id: 'fitness-coach', name: 'Bolt', staffId: 'coach', hint: 'Log workouts, PRs, steps & hydration' },
    { id: 'quest-keeper', name: 'Tally', staffId: 'keeper', hint: 'Daily habits, streaks & checklists' },
    { id: 'meal-planner', name: 'Miso', staffId: 'chef', hint: 'Plan dinners & browse cookbooks' },
    { id: 'store-scout', name: 'Dash', staffId: 'shopper', hint: 'Local store deals & smart hauls' },
  ]

  let selectedAgentId = $state<(typeof CREW)[number]['id']>('kitchen-chat')
  let conversationId = $state<string | undefined>(undefined)
  let messages = $state<Array<{ role: 'user' | 'assistant'; text: string }>>([])
  let promptInput = $state('')
  let sending = $state(false)
  let streamEl = $state<HTMLDivElement | null>(null)

  const selectedCrew = $derived(CREW.find((c) => c.id === selectedAgentId) ?? CREW[0]!)

  function switchAgent(id: (typeof CREW)[number]['id']) {
    if (selectedAgentId === id) return
    selectedAgentId = id
    conversationId = undefined
    messages = []
  }

  async function sendMessage(e: Event) {
    e.preventDefault()
    const msg = promptInput.trim()
    if (!msg || sending) return
    promptInput = ''
    messages = [...messages, { role: 'user', text: msg }]
    sending = true
    await tick()
    if (streamEl) streamEl.scrollTop = streamEl.scrollHeight

    try {
      const httpRes = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          agentId: selectedAgentId,
          conversationId,
          memberId: shell.activeMember?.id,
          message: msg,
        }),
      })
      const res = (await httpRes.json()) as {
        ok?: boolean
        conversationId?: string
        response?: string
        error?: string
      }
      if (!httpRes.ok) {
        throw new Error(res.error || 'Could not reach crew right now.')
      }
      if (res.conversationId) conversationId = res.conversationId
      const reply = res.response?.trim() || 'Done!'
      messages = [...messages, { role: 'assistant', text: reply }]
    } catch (err) {
      messages = [
        ...messages,
        {
          role: 'assistant',
          text: err instanceof Error ? err.message : 'Could not reach crew right now.',
        },
      ]
    } finally {
      sending = false
      await tick()
      if (streamEl) streamEl.scrollTop = streamEl.scrollHeight
    }
  }
</script>

<div class="flex flex-col h-[calc(100dvh-11rem)] p-3.5 gap-3">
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
          <Badge tone="neutral">Private to your household</Badge>
        </div>
      </Card>
    {:else}
      {#each messages as m, idx (idx)}
        <div class={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
          <div
            class={`max-w-[88%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed ${
              m.role === 'user'
                ? 'bg-primary text-primary-fg rounded-br-sm'
                : 'border border-border bg-surface text-fg rounded-bl-sm'
            }`}
          >
            {#if m.role === 'user'}
              {m.text}
            {:else}
              <MarkdownView content={m.text} />
            {/if}
          </div>
        </div>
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
      placeholder={`Ask ${selectedCrew.name}…`}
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
