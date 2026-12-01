<script lang="ts">
	import type { EvidenceLinksExtra } from '#lib/domain/execution.ts';

	/**
	 * The Links tab of planned evidence (#117): the requirements it serves, the auditee's own rules it
	 * tests, and the documents linked to it. Each opens in the sheet.
	 */
	let { extra, onopen }: { extra: EvidenceLinksExtra; onopen: (key: string) => void } = $props();
	const SUFFICIENCY = {
		supports: 'Supports',
		partial: 'Partly supports',
		contradicts: 'Contradicts'
	} as const;
	const empty = $derived(!extra.requirements.length && !extra.internal.length && !extra.documents.length);
</script>

{#if empty}
	<div class="au-empty">Nothing is linked to this item yet.</div>
{:else}
	<div class="au-stack" data-testid="evidence-links">
		{#each [{ title: 'Requirements', items: extra.requirements, testid: 'links-requirements' }, { title: 'Internal requirements it tests', items: extra.internal, testid: 'links-internal' }] as group (group.title)}
			{#if group.items.length}
				<section class="au-stack" data-testid={group.testid}>
					<h3 class="au-section__title">{group.title}</h3>
					<ul class="au-list">
						{#each group.items as r (r.id)}
							<li>
								<button class="au-linkbtn" type="button" onclick={() => onopen(`requirement:${r.id}`)}
									><span class="au-ref">{r.ref}</span> {r.title}</button
								>
							</li>
						{/each}
					</ul>
				</section>
			{/if}
		{/each}
		{#if extra.documents.length}
			<section class="au-stack" data-testid="links-documents">
				<h3 class="au-section__title">Documents</h3>
				<ul class="au-list">
					{#each extra.documents as d (d.artifactId)}
						<li>
							<button class="au-linkbtn" type="button" onclick={() => onopen(`artifact:${d.artifactId}`)}
								>{d.name}</button
							>
							<span class="au-muted"
								>{[d.locator, SUFFICIENCY[d.sufficiency], d.status === 'proposed' ? 'proposed' : null]
									.filter(Boolean)
									.join(' · ')}</span
							>
						</li>
					{/each}
				</ul>
			</section>
		{/if}
	</div>
{/if}
