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
		{#if extra.requirements.length}
			<section class="au-stack" data-testid="links-requirements">
				<h3 class="au-section__title">Requirements</h3>
				<ul class="au-list">
					{#each extra.requirements as r (r.id)}
						<li>
							<button class="au-linkbtn" type="button" onclick={() => onopen(`requirement:${r.id}`)}
								><span class="au-ref">{r.ref}</span> {r.title}</button
							>
						</li>
					{/each}
				</ul>
			</section>
		{/if}
		{#if extra.internal.length}
			<section class="au-stack" data-testid="links-internal">
				<h3 class="au-section__title">Internal requirements it tests</h3>
				<ul class="au-list">
					{#each extra.internal as r (r.id)}
						<li class="au-stack au-stack--tight">
							<button class="au-linkbtn" type="button" onclick={() => onopen(`requirement:${r.id}`)}
								><span class="au-ref">{r.ref}</span> {r.title}</button
							>
							<!-- Where the rule is written (#123): the document opens in the sheet. -->
							{#if r.where}
								{#if r.artifactId}
									<button
										class="au-linkbtn au-muted"
										type="button"
										data-testid="internal-source"
										onclick={() => onopen(`artifact:${r.artifactId}`)}>{r.where}</button
									>
								{:else}
									<span class="au-muted" data-testid="internal-source">{r.where}</span>
								{/if}
							{/if}
						</li>
					{/each}
				</ul>
			</section>
		{/if}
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
