<script lang="ts">
  import type { Snippet } from 'svelte'
  import { Dialog as BitsDialog } from 'bits-ui'
  import { X } from '@lucide/svelte'

  interface Props {
    open?: boolean
    title: string
    description?: string
    side?: 'bottom' | 'left' | 'right'
    closeOnEscape?: boolean
    closeOnOutsideClick?: boolean
    padded?: boolean
    class?: string
    bodyClass?: string
    onclose?: () => void
    headerExtra?: Snippet
    footer?: Snippet
    children?: Snippet
  }

  let {
    open = $bindable(false),
    title,
    description,
    side = 'bottom',
    closeOnEscape = true,
    closeOnOutsideClick = true,
    padded = true,
    class: className = '',
    bodyClass = '',
    onclose,
    headerExtra,
    footer,
    children,
  }: Props = $props()

  const sideClasses: Record<NonNullable<Props['side']>, string> = {
    bottom:
      'inset-x-0 bottom-0 mx-auto w-full max-w-lg max-h-[92dvh] rounded-t-3xl border-t border-x pb-[env(safe-area-inset-bottom)]',
    left:
      'inset-y-0 left-0 w-[min(85vw,20rem)] max-h-dvh border-r pb-[env(safe-area-inset-bottom)]',
    right:
      'inset-y-0 right-0 w-[min(85vw,24rem)] max-h-dvh border-l pb-[env(safe-area-inset-bottom)]',
  }

  function handleOpenChange(next: boolean) {
    if (!next) onclose?.()
  }
</script>

<BitsDialog.Root bind:open onOpenChange={handleOpenChange}>
  <BitsDialog.Portal>
    <BitsDialog.Overlay class="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs" />
    <BitsDialog.Content
      escapeKeydownBehavior={closeOnEscape ? 'close' : 'ignore'}
      interactOutsideBehavior={closeOnOutsideClick ? 'close' : 'ignore'}
      class={`fixed z-50 flex flex-col overflow-hidden border-border bg-surface text-fg shadow-2xl focus:outline-none ${sideClasses[side]} ${className}`}
    >
      {#if side === 'bottom'}
        <div class="flex shrink-0 justify-center pt-2.5 pb-1" aria-hidden="true">
          <span class="h-1 w-10 rounded-full bg-border"></span>
        </div>
      {/if}

      <header class="shrink-0 border-b border-border bg-surface-raised px-4 py-3">
        <div class="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
          <div class="min-w-0 flex-1">
            <BitsDialog.Title level={2} class="text-base font-semibold leading-snug text-fg break-words">
              {title}
            </BitsDialog.Title>
            {#if description}
              <BitsDialog.Description class="mt-0.5 text-xs leading-relaxed text-muted break-words">
                {description}
              </BitsDialog.Description>
            {/if}
          </div>

          {#if headerExtra}
            <div class="order-3 flex w-full flex-wrap items-center gap-2 sm:order-2 sm:w-auto sm:justify-end">
              {@render headerExtra()}
            </div>
          {/if}

          <BitsDialog.Close
            type="button"
            aria-label="Close"
            class="order-2 inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-border bg-surface text-muted transition hover:bg-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 sm:order-3"
          >
            <X class="h-4 w-4" />
          </BitsDialog.Close>
        </div>
      </header>

      <div class={`min-h-0 flex-1 overflow-y-auto ${padded ? 'p-4' : ''} ${bodyClass}`}>
        {@render children?.()}
      </div>

      {#if footer}
        <footer class="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border bg-surface-raised px-4 py-3">
          {@render footer()}
        </footer>
      {/if}
    </BitsDialog.Content>
  </BitsDialog.Portal>
</BitsDialog.Root>
