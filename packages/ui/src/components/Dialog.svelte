<script lang="ts">
  import type { Snippet } from 'svelte'
  import { Dialog as BitsDialog } from 'bits-ui'
  import { X } from '@lucide/svelte'

  interface Props {
    open?: boolean
    title: string
    description?: string
    size?: 'sm' | 'md' | 'lg' | 'xl'
    fullscreenMobile?: boolean
    hideHeader?: boolean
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
    size = 'md',
    fullscreenMobile = false,
    hideHeader = false,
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

  const sizes: Record<NonNullable<Props['size']>, string> = {
    sm: 'max-w-sm',
    md: 'max-w-lg',
    lg: 'max-w-2xl',
    xl: 'max-w-4xl',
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
      class={fullscreenMobile
        ? `fixed inset-0 z-50 flex h-dvh w-screen flex-col overflow-hidden bg-surface text-fg shadow-2xl focus:outline-none sm:inset-auto sm:left-1/2 sm:top-1/2 sm:h-auto sm:max-h-[90dvh] sm:w-[calc(100vw-2rem)] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl sm:border sm:border-border ${sizes[size]} ${className}`
        : `fixed left-1/2 top-1/2 z-50 flex max-h-[90dvh] w-[calc(100vw-1.5rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-border bg-surface text-fg shadow-2xl focus:outline-none ${sizes[size]} ${className}`}
    >
      {#if !hideHeader}
        <header class="shrink-0 border-b border-border bg-surface-raised px-4 py-3.5 sm:px-5">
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
      {:else}
        <BitsDialog.Title class="sr-only">{title}</BitsDialog.Title>
        {#if description}
          <BitsDialog.Description class="sr-only">{description}</BitsDialog.Description>
        {/if}
      {/if}

      <div class={`min-h-0 flex-1 overflow-y-auto ${padded ? 'p-4 sm:p-5' : ''} ${bodyClass}`}>
        {@render children?.()}
      </div>

      {#if footer}
        <footer class="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border bg-surface-raised px-4 py-3 sm:px-5">
          {@render footer()}
        </footer>
      {/if}
    </BitsDialog.Content>
  </BitsDialog.Portal>
</BitsDialog.Root>
