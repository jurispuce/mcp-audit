<script lang="ts">
	import { summaryBlocks } from '#lib/ai/summary.ts';

	/** An AI run's summary with its bold, code and lists shown as such, never as raw markdown (#220). */
	let { text }: { text: string } = $props();
	const blocks = $derived(summaryBlocks(text));
</script>

{#snippet parts(list: { text: string; bold?: boolean; code?: boolean }[])}
	{#each list as p, i (i)}{#if p.bold}<strong>{p.text}</strong>{:else if p.code}<code>{p.text}</code
			>{:else}{p.text}{/if}{/each}
{/snippet}

<div class="au-aisummary" data-testid="ai-summary">
	{#each blocks as b, i (i)}
		{#if b.kind === 'p'}
			<p>
				{#each b.lines as line, j (j)}{#if j}<br />{/if}{@render parts(line)}{/each}
			</p>
		{:else}
			<ul>
				{#each b.items as item, j (j)}
					<li class:au-aisummary__sub={item.depth > 0}>{@render parts(item.parts)}</li>
				{/each}
			</ul>
		{/if}
	{/each}
</div>
