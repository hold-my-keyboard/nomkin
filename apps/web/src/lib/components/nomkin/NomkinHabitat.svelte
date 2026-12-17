<script lang="ts">
  import { onMount } from 'svelte'
  import {
    Coins,
    Flame,
    Heart,
    Loader2,
    Pencil,
    ShoppingBag,
    Sparkles,
    Trophy,
    Zap,
  } from '@lucide/svelte'
  import { Badge, Button, Card } from '@meal-plan/ui'
  import { playSfx } from '$lib/client/nomkin-sfx'
  import { appState } from '$lib/client/state.svelte'
  import type { NomkinMood } from '$lib/client/nomkin-staff'
  import NomkinPixelSprite from './NomkinPixelSprite.svelte'

  interface CompanionProfileDTO {
    id: string
    companionName: string
    xpTotal: number
    level: number
    coins: number
    mood: string
    energyPct: number
    happinessPct: number
    equippedAccessory: string | null
    unlockedAccessoriesJson: string[]
    statusLine?: string
  }

  interface ShopItemDTO {
    id: string
    name: string
    description: string
    costCoins: number
    minLevel: number
  }

  interface FamilyQuestDTO {
    id: string
    title: string
    description: string
    currentValue: number
    targetValue: number
    rewardCoins: number
    completedAt: string | null
  }

  let loading = $state(true)
  let profile = $state<CompanionProfileDTO | null>(null)
  let levelProgress = $state<{ level: number; nextLevelXp: number; currentLevelFloorXp: number; progressPct: number }>({
    level: 1,
    nextLevelXp: 100,
    currentLevelFloorXp: 0,
    progressPct: 0,
  })
  let bestStreak = $state(0)
  let badges = $state<Array<{ id: string; badgeCode: string; title: string; description: string }>>([])
  let quests = $state<FamilyQuestDTO[]>([])
  let shopItems = $state<ShopItemDTO[]>([])

  let wardrobeOpen = $state(false)
  let renaming = $state(false)
  let nameDraft = $state('Pip')
  let petBurst = $state(false)
  let busyAction = $state(false)

  export async function refreshCompanion() {
    const mid = appState.activeMember?.id
    if (!mid) return
    try {
      const res = await fetch(`/api/companion?memberId=${encodeURIComponent(mid)}`)
      if (!res.ok) return
      const data = await res.json()
      if (!data.ok) return
      profile = data.profile
      levelProgress = data.levelProgress ?? levelProgress
      bestStreak = data.bestStreak ?? 0
      badges = data.badges ?? []
      quests = data.familyQuests ?? []
      shopItems = data.shopItems ?? []
      if (profile) nameDraft = profile.companionName
    } catch {
      // non-fatal
    } finally {
      loading = false
    }
  }

  $effect(() => {
    void appState.activeMember?.id
    void refreshCompanion()
  })

  onMount(() => {
    void refreshCompanion()
  })

  async function petCompanion() {
    if (!appState.activeMember?.id || busyAction) return
    busyAction = true
    petBurst = true
    playSfx('pet')
    setTimeout(() => {
      petBurst = false
    }, 1800)
    try {
      const res = await fetch('/api/companion/interact', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'pet', memberId: appState.activeMember.id }),
      })
      const data = await res.json()
      if (res.ok && data.ok) {
        if (data.xpAwarded > 0) {
          appState.pushToast(`${profile?.companionName ?? 'Pip'} loved that! +${data.xpAwarded} XP`, 'success', 2200)
        }
        await refreshCompanion()
      }
    } finally {
      busyAction = false
    }
  }

  async function saveRename(e: Event) {
    e.preventDefault()
    if (!nameDraft.trim() || !appState.activeMember?.id) return
    busyAction = true
    try {
      const res = await fetch('/api/companion/interact', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'rename',
          memberId: appState.activeMember.id,
          name: nameDraft.trim(),
        }),
      })
      if (res.ok) {
        renaming = false
        await refreshCompanion()
      }
    } finally {
      busyAction = false
    }
  }

  async function handleAccessoryAction(item: ShopItemDTO) {
    if (!appState.activeMember?.id || !profile || busyAction) return
    const unlocked = (profile.unlockedAccessoriesJson ?? []).includes(item.id)
    const equipped = profile.equippedAccessory === item.id
    busyAction = true
    try {
      const res = await fetch('/api/companion/interact', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          unlocked
            ? {
                action: 'equip',
                memberId: appState.activeMember.id,
                accessoryId: equipped ? null : item.id,
              }
            : {
                action: 'unlock',
                memberId: appState.activeMember.id,
                accessoryId: item.id,
              },
        ),
      })
      const data = await res.json()
      if (!res.ok || !data.ok) {
        appState.pushToast(data.error ?? 'Could not update accessory', 'warning')
        return
      }
      playSfx(unlocked ? 'tap' : 'levelup')
      await refreshCompanion()
    } finally {
      busyAction = false
    }
  }

  const effectiveMood = $derived<NomkinMood>(
    petBurst ? 'petted' : ((profile?.mood as NomkinMood | undefined) ?? 'idle'),
  )
</script>

<Card class="h-full overflow-hidden">
  {#if loading && !profile}
    <div class="py-10 flex items-center justify-center gap-2 text-xs text-muted">
      <Loader2 class="h-4 w-4 animate-spin text-primary" /> Waking up your Nomkin…
    </div>
  {:else if profile}
    <div class="space-y-3.5">
      <!-- Companion Top Strip -->
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2 min-w-0">
          {#if renaming}
            <form onsubmit={saveRename} class="flex items-center gap-1.5">
              <input
                type="text"
                bind:value={nameDraft}
                maxlength={32}
                aria-label="Companion name"
                class="h-7 w-28 rounded-lg border border-primary bg-surface-raised px-2 text-xs font-bold text-fg"
              />
              <Button type="submit" size="sm" variant="primary">Save</Button>
            </form>
          {:else}
            <h2 class="text-base font-extrabold tracking-tight text-fg truncate">{profile.companionName}</h2>
            <button
              type="button"
              onclick={() => (renaming = true)}
              aria-label="Rename companion"
              class="text-muted hover:text-fg cursor-pointer"
            >
              <Pencil class="h-3 w-3" />
            </button>
          {/if}
          <Badge tone="primary">Lv.{levelProgress.level}</Badge>
        </div>

        <div class="flex items-center gap-2 text-xs font-bold tabular-nums">
          {#if bestStreak > 0}
            <span class="inline-flex items-center gap-1 rounded-full border border-streak/30 bg-streak/10 px-2 py-0.5 text-streak">
              <Flame class="h-3 w-3" /> {bestStreak}d
            </span>
          {/if}
          <span class="inline-flex items-center gap-1 rounded-full border border-gold/30 bg-gold/10 px-2 py-0.5 text-gold">
            <Coins class="h-3 w-3" /> {profile.coins}
          </span>
        </div>
      </div>

      <!-- Cozy Pixel Habitat Viewport -->
      <div class="relative overflow-hidden rounded-2xl border border-border bg-surface-raised px-4 py-4">
        <div class="pointer-events-none absolute inset-x-0 bottom-0 h-5 bg-primary/10 border-t border-primary/15"></div>
        <div class="relative flex flex-col sm:flex-row items-center justify-between gap-4">
          <div class="flex items-center gap-4">
            <button
              type="button"
              onclick={() => void petCompanion()}
              title="Tap to give head pats!"
              class="relative cursor-pointer select-none transition hover:scale-105 active:scale-95"
            >
              <div class={effectiveMood === 'petted' ? 'nomkin-anim-petted' : effectiveMood === 'workout' ? 'nomkin-anim-workout' : effectiveMood === 'celebrate' ? 'nomkin-anim-celebrate' : 'nomkin-anim-idle'}>
                <NomkinPixelSprite
                  staff="chat"
                  mood={effectiveMood}
                  accessory={profile.equippedAccessory}
                  size="lg"
                />
              </div>
            </button>
            <div class="space-y-1.5 min-w-0">
              <p class="text-xs font-bold text-fg leading-snug">
                {profile.statusLine ?? 'Cozy & cheering you on!'}
              </p>
              <div class="flex flex-wrap gap-2 text-[10px] font-semibold text-muted tabular-nums">
                <span class="inline-flex items-center gap-1">
                  <Zap class="h-3 w-3 text-xp" /> Energy {profile.energyPct}%
                </span>
                <span class="inline-flex items-center gap-1">
                  <Heart class="h-3 w-3 text-danger" /> Joy {profile.happinessPct}%
                </span>
              </div>
            </div>
          </div>

          <div class="flex items-center gap-1.5 shrink-0">
            <Button size="sm" variant="secondary" onclick={() => void petCompanion()} disabled={busyAction}>
              <Heart class="h-3.5 w-3.5 text-danger" /> Pet
            </Button>
            <Button
              size="sm"
              variant={wardrobeOpen ? 'primary' : 'outline'}
              onclick={() => (wardrobeOpen = !wardrobeOpen)}
            >
              <ShoppingBag class="h-3.5 w-3.5" /> Gear
            </Button>
          </div>
        </div>
      </div>

      <!-- XP Progress Bar -->
      <div class="space-y-1">
        <div class="flex items-center justify-between text-[11px] font-semibold tabular-nums">
          <span class="text-xp flex items-center gap-1">
            <Sparkles class="h-3 w-3" /> {profile.xpTotal} XP
          </span>
          <span class="text-muted">Next level: {levelProgress.nextLevelXp} XP</span>
        </div>
        <div class="h-2 w-full overflow-hidden rounded-full bg-border/60">
          <div
            class="h-full rounded-full bg-xp transition-[width] duration-500"
            style={`width:${levelProgress.progressPct}%`}
          ></div>
        </div>
      </div>

      <!-- Wardrobe & Shop Panel -->
      {#if wardrobeOpen}
        <div class="rounded-xl border border-border bg-surface-raised p-3 space-y-2">
          <p class="text-[11px] font-bold text-fg">Companion Gear & Coin Shop</p>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {#each shopItems as item (item.id)}
              {@const unlocked = (profile.unlockedAccessoriesJson ?? []).includes(item.id)}
              {@const equipped = profile.equippedAccessory === item.id}
              <div class="flex items-center justify-between gap-2 rounded-lg border border-border bg-surface p-2">
                <div class="min-w-0">
                  <p class="text-[11px] font-bold text-fg truncate">{item.name}</p>
                  <p class="text-[10px] text-muted truncate">
                    {unlocked ? item.description : `${item.costCoins} coins · Lv.${item.minLevel}`}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant={equipped ? 'primary' : 'secondary'}
                  disabled={busyAction || (!unlocked && (profile.coins < item.costCoins || profile.level < item.minLevel))}
                  onclick={() => void handleAccessoryAction(item)}
                >
                  {equipped ? 'On' : unlocked ? 'Wear' : `${item.costCoins}c`}
                </Button>
              </div>
            {/each}
          </div>
        </div>
      {/if}

      <!-- Earned Badges + Weekly Family Village Quest -->
      {#if quests.length > 0}
        {@const q = quests[0]!}
        {@const pct = Math.min(100, Math.round((q.currentValue / Math.max(1, q.targetValue)) * 100))}
        <div class="rounded-xl border border-border bg-surface-raised px-3 py-2.5 space-y-1.5">
          <div class="flex items-center justify-between gap-2 text-[11px]">
            <span class="font-bold text-fg flex items-center gap-1">
              <Trophy class="h-3.5 w-3.5 text-gold" /> Family Quest: {q.title}
            </span>
            <span class="font-semibold text-muted tabular-nums">{q.currentValue}/{q.targetValue}</span>
          </div>
          <div class="h-1.5 w-full overflow-hidden rounded-full bg-border/60">
            <div class="h-full rounded-full bg-gold transition-[width] duration-300" style={`width:${pct}%`}></div>
          </div>
        </div>
      {/if}

      {#if badges.length > 0}
        <div class="flex flex-wrap gap-1.5 pt-0.5">
          {#each badges as b (b.id)}
            <Badge tone="success" title={b.description}>{b.title}</Badge>
          {/each}
        </div>
      {/if}
    </div>
  {/if}
</Card>
