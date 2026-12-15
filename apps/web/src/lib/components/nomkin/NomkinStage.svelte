<script lang="ts">
  import { onDestroy } from 'svelte'
  import { X } from '@lucide/svelte'
  import type { AiJobDTO } from '$lib/client/jobs-api'
  import { staffForJobType } from '$lib/client/nomkin-staff'
  import NomkinActor from './NomkinActor.svelte'

  interface Props {
    activeJobs: readonly AiJobDTO[]
    recentCompletedJob?: AiJobDTO | null
    onOpenQueue?: () => void
  }

  let { activeJobs, recentCompletedJob = null, onOpenQueue }: Props = $props()

  let dismissedSignature = $state('')
  let celebrateJob = $state<AiJobDTO | null>(null)
  let celebrateTimer: ReturnType<typeof setTimeout> | null = null
  let lastCelebratedId = ''

  const currentSignature = $derived(activeJobs.map((j) => j.id).sort().join(','))
  const isDismissed = $derived(currentSignature.length > 0 && dismissedSignature === currentSignature)

  $effect(() => {
    if (recentCompletedJob && recentCompletedJob.id !== lastCelebratedId) {
      lastCelebratedId = recentCompletedJob.id
      celebrateJob = recentCompletedJob
      if (celebrateTimer) clearTimeout(celebrateTimer)
      celebrateTimer = setTimeout(() => {
        celebrateJob = null
      }, 3600)
    }
  })

  onDestroy(() => {
    if (celebrateTimer) clearTimeout(celebrateTimer)
  })

  const visibleJobs = $derived(isDismissed ? [] : activeJobs.slice(0, 2))
  const showCelebrate = $derived(visibleJobs.length === 0 && celebrateJob !== null)
</script>

{#if visibleJobs.length > 0 || showCelebrate}
  <aside
    aria-live="polite"
    aria-label="Nomkin crew live activity"
    class="pointer-events-none fixed bottom-20 left-3 right-3 z-40 flex flex-col items-end gap-2 sm:bottom-5 sm:left-auto sm:right-5 sm:max-w-md"
  >
    {#if visibleJobs.length > 0}
      <div class="pointer-events-auto relative flex flex-col gap-2 rounded-2xl border border-primary/40 bg-surface/95 p-2.5 pr-8 shadow-xl backdrop-blur-md">
        <button
          type="button"
          onclick={() => (dismissedSignature = currentSignature)}
          aria-label="Hide Nomkin stage for now"
          class="absolute right-2 top-2 inline-flex h-6 w-6 items-center justify-center rounded-lg text-muted hover:bg-hover hover:text-fg cursor-pointer"
        >
          <X class="h-3.5 w-3.5" />
        </button>

        {#each visibleJobs as job (job.id)}
          {@const staff = staffForJobType(job.jobType)}
          <NomkinActor
            {staff}
            mood={job.status === 'queued' ? 'think' : staff.defaultMood}
            thinking={true}
            size="sm"
            speech={job.currentStep?.trim() || staff.quips[0]}
            subtext={job.title}
            onclick={onOpenQueue}
          />
        {/each}

        {#if activeJobs.length > 2}
          <button
            type="button"
            onclick={onOpenQueue}
            class="self-end text-[10px] font-bold text-primary hover:underline cursor-pointer"
          >
            +{activeJobs.length - 2} more Nomkin working…
          </button>
        {/if}
      </div>
    {:else if showCelebrate && celebrateJob}
      {@const doneStaff = staffForJobType(celebrateJob.jobType)}
      <div class="pointer-events-auto rounded-2xl border border-gold/50 bg-surface/95 p-2.5 shadow-xl backdrop-blur-md">
        <NomkinActor
          staff={doneStaff}
          mood="celebrate"
          size="sm"
          speech={celebrateJob.summary?.trim() || celebrateJob.currentStep?.trim() || 'All done! ✨'}
          subtext={celebrateJob.title}
          onclick={onOpenQueue}
        />
      </div>
    {/if}
  </aside>
{/if}
