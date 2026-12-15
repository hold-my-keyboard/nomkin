<script lang="ts">
  import type { Snippet } from 'svelte'
  import type { HTMLAttributes } from 'svelte/elements'

  interface Props extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
    title?: string
    subtitle?: string
    class?: string
    bodyClass?: string
    padded?: boolean
    header?: Snippet
    actions?: Snippet
    footer?: Snippet
    children?: Snippet
  }

  let {
    title,
    subtitle,
    class: className = '',
    bodyClass = '',
    padded = true,
    header,
    actions,
    footer,
    children,
    ...rest
  }: Props = $props()
</script>

<section
  {...rest}
  class={`overflow-hidden rounded-2xl border border-border bg-surface nk-card ${className}`}
>
  {#if header || title || subtitle || actions}
    <header class="flex flex-wrap items-start justify-between gap-3 border-b border-border/80 bg-surface-raised/50 px-4 py-3">
      {#if header}
        <div class="min-w-0 flex-1">
          {@render header()}
        </div>
      {:else}
        <div class="min-w-0 flex-1">
          {#if title}
            <h3 class="text-sm font-semibold leading-snug text-fg break-words">{title}</h3>
          {/if}
          {#if subtitle}
            <p class="mt-0.5 text-xs text-muted break-words">{subtitle}</p>
          {/if}
        </div>
      {/if}
      {#if actions}
        <div class="flex max-w-full flex-wrap items-center gap-2">
          {@render actions()}
        </div>
      {/if}
    </header>
  {/if}
  <div class={`${padded ? 'p-4' : ''} ${bodyClass}`}>
    {@render children?.()}
  </div>
  {#if footer}
    <footer class="border-t border-border/80 bg-surface-raised/35 px-4 py-3">
      {@render footer()}
    </footer>
  {/if}
</section>
