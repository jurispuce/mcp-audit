<script lang="ts">
	import { page } from '$app/state';
	import FormMessage from '#lib/components/FormMessage.svelte';
	import FindingList from '#lib/components/findings/FindingList.svelte';
	import RequirementsToReport from '#lib/components/findings/RequirementsToReport.svelte';
	import ConclusionsView from '#lib/components/findings/ConclusionsView.svelte';

	let { data, form } = $props();
	type Result = {
		message?: string;
		success?: string;
		fields?: Record<string, string>;
		values?: Record<string, string>;
	};
	const result = $derived((form ?? null) as Result | null);
	const base = $derived(`/e/${data.engagement.id}`);
	const rs = $derived(data.reportState);
	// The figures at the top (#206).
	const inScope = $derived(data.rows.filter((x) => !x.excludedReason));
	const ready = $derived(inScope.filter((x) => !x.needs).length);
	const notAssured = $derived(inScope.filter((x) => x.valueCode === 'na'));
	const stillOpen = $derived(notAssured.reduce((n, x) => n + x.openEvidence.length, 0));
	const major = $derived(
		inScope.filter((x) => x.valueCode === 'major' && x.findingStatus === 'approved').length
	);
	const minor = $derived(
		inScope.filter((x) => x.valueCode === 'minor' && x.findingStatus === 'approved').length
	);
</script>

<svelte:head><title>Conclusions · Findings · {page.data.instance}</title></svelte:head>

<FormMessage form={result} />

<div class="au-row au-between au-wrap">
	<ConclusionsView {base} current="list" />
</div>
<div class="au-figures" data-testid="conclusion-figures">
	<div class="au-figure">
		<span class="au-figure__label">Ready for the report</span>
		<span class="au-figure__n">{ready} <small>of {inScope.length}</small></span>
	</div>
	<div class="au-figure">
		<span class="au-figure__label">No reasonable assurance</span>
		<span class="au-figure__n">{notAssured.length} <small>{stillOpen} evidence still open</small></span>
	</div>
	<div class="au-figure">
		<span class="au-figure__label">Non-conformities</span>
		<span class="au-figure__n">{major + minor} <small>{major} major · {minor} minor</small></span>
	</div>
	<div class="au-figure">
		<span class="au-figure__label">Added after fieldwork</span>
		<span class="au-figure__n"
			>{data.afterFieldwork}
			<small
				>{#if data.postAudit}<a href="{base}/run/events/{data.postAudit.id}">in {data.postAudit.title}</a
					>{:else}nothing yet{/if}</small
			></span
		>
	</div>
</div>

<!-- The report as a document lives on the Report tab (#249). -->
<div class="au-rt-banner" role="region" aria-label="The report" data-testid="report-banner">
	<span
		><strong>The report</strong>
		<span class="au-muted"
			>· {rs.passing} of {rs.checks} checks pass · {rs.issued
				? `version ${rs.issued} issued`
				: 'no version issued yet'}</span
		></span
	>
	<a class="au-btn au-btn--primary" href="{base}/findings/report">Open the report</a>
</div>

<section class="au-section" aria-label="Requirements to report">
	<RequirementsToReport
		rows={data.rows}
		cards={data.allCards}
		limitations={data.limitations}
		{base}
		multipleScopes={data.multipleScopes}
		noteEvents={data.noteEvents}
		received={data.received}
		mentions={data.mentions}
		scale={data.scale}
	/>
</section>

<section class="au-section" aria-labelledby="conclusions-title">
	<h2 class="au-section__title" id="conclusions-title">Conclusions</h2>
	{#if data.cards.length}
		<FindingList
			cards={data.cards}
			scale={data.scale}
			limitations={data.limitations}
			mentions={data.mentions}
			multipleScopes={data.engagement.scopeMode === 'multiple'}
			form={form as never}
			label="Conclusions"
		/>
	{:else}
		<div class="au-empty"><p>No approved findings yet.</p></div>
	{/if}
</section>
