<script lang="ts">
	import type { ItemLink } from '#lib/domain/item-links.ts';

	/**
	 * The Links tab of any item (#187): what it names and what names it, grouped by how they relate.
	 * Each opens in the sheet; a link the auditor may take back has Remove, inside an engagement.
	 */
	let {
		links,
		onopen,
		onremove
	}: {
		links: ItemLink[];
		onopen: (key: string) => void;
		/** Missing outside an engagement: links are shown, not changed. */
		onremove?: (link: ItemLink) => Promise<void>;
	} = $props();
	let busy = $state<string | null>(null);

	const groups = $derived.by(() => {
		const out: [string, ItemLink[]][] = [];
		for (const l of links) {
			const group = out.find(([r]) => r === l.relation);
			if (group) group[1].push(l);
			else out.push([l.relation, [l]]);
		}
		return out;
	});
	const slug = (s: string) =>
		s
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, '-')
			.replace(/^-|-$/g, '');

	async function remove(l: ItemLink) {
		if (!onremove) return;
		busy = l.key;
		try {
			await onremove(l);
		} finally {
			busy = null;
		}
	}
</script>

{#if !links.length}
	<div class="au-empty">Nothing is linked to this item yet.</div>
{:else}
	<div class="au-stack" data-testid="item-links">
		{#each groups as [relation, list] (relation)}
			<section class="au-stack" data-testid="links-{slug(relation)}">
				<h3 class="au-section__title">{relation} <span class="au-muted">{list.length}</span></h3>
				<ul class="au-list">
					{#each list as l (l.key)}
						<li class="au-links__row">
							<span class="au-stack au-stack--tight">
								<button class="au-linkbtn" type="button" onclick={() => onopen(`${l.type}:${l.id}`)}
									>{l.title}</button
								>
								{#if l.note}<span class="au-muted">{l.note}</span>{/if}
							</span>
							{#if l.removable && onremove}
								<button
									class="au-btn au-btn--small au-btn--ghost"
									type="button"
									aria-label="Remove the link to {l.title}"
									disabled={busy === l.key}
									onclick={() => remove(l)}>{busy === l.key ? 'Removing…' : 'Remove'}</button
								>
							{/if}
						</li>
					{/each}
				</ul>
			</section>
		{/each}
	</div>
{/if}
