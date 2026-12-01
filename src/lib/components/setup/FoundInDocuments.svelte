<script lang="ts">
	import type { DocumentFindings } from '#lib/domain/recognition.ts';

	/**
	 * "Found in these documents" (#115): what the auditee's documents hold for the later steps, so that
	 * nothing is asked for twice. Registers and the SoA are reused where they are needed; external rules
	 * the documents refer to can be selected or imported; sites they name can become scopes.
	 */
	let { found, engagementId }: { found: DocumentFindings; engagementId: string } = $props();
	const base = $derived(`/e/${engagementId}`);
	const missing = $derived(found.references.filter((r) => !r.inLibrary));
	const known = $derived(found.references.filter((r) => r.inLibrary));
</script>

{#if found.reused.length || found.references.length || found.sites.length}
	<section class="au-found" aria-labelledby="found-title" data-testid="found-in-documents">
		<h3 id="found-title">Found in these documents</h3>
		<ul>
			{#each found.reused as d (d.id)}
				<li data-testid="found-{d.kind}">
					<strong>{d.kindLabel}</strong>: {d.name}{d.proposed ? ' (recognised; confirm its kind)' : ''}. Used
					in
					<a href="{base}{d.path}">{d.usedIn}</a>.
				</li>
			{/each}
			{#if known.length}
				<li data-testid="found-references-known">
					Refers to rules in the library: {known.map((r) => `${r.title} (${r.inLibrary})`).join('; ')}. Select
					their requirements on <a href="{base}/setup/requirements">Set-up, Requirements</a>.
				</li>
			{/if}
			{#if missing.length}
				<li data-testid="found-references-missing">
					Refers to rules the library does not hold: {missing.map((r) => r.title).join('; ')}.
					<a href="/library/import">Import them into the library</a> to audit against them.
				</li>
			{/if}
			{#if found.sites.length}
				<li data-testid="found-sites">
					Names {found.sites.length === 1 ? 'a site' : 'sites'}: {found.sites.map((x) => x.name).join(', ')}.
					Decide the scopes on <a href="{base}/setup/scopes">Set-up, Scopes</a>.
				</li>
			{/if}
		</ul>
	</section>
{/if}
