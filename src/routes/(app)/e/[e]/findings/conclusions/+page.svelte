<script lang="ts">
	import { page } from '$app/state';
	import { enhance } from '$app/forms';
	import FormMessage from '#lib/components/FormMessage.svelte';
	import FindingList from '#lib/components/findings/FindingList.svelte';
	import AiAction from '#lib/components/ai/AiAction.svelte';
	import BasisInline from '#lib/components/BasisInline.svelte';
	import RequirementsToReport from '#lib/components/findings/RequirementsToReport.svelte';
	import ConclusionsView from '#lib/components/findings/ConclusionsView.svelte';

	let { data, form } = $props();
	type Result = {
		message?: string;
		success?: string;
		exported?: { id: string; filename: string };
		fields?: Record<string, string>;
		values?: Record<string, string>;
	};
	const result = $derived((form ?? null) as Result | null);
	const base = $derived(`/e/${data.engagement.id}`);
	const r = $derived(data.report);
	type Check = (typeof data.checks)[number];
	const othersOf = (c: Check) => c.problems.filter((p) => !c.gaps.some((g) => g.text === p));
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
{#if result?.exported}<p>
		<a class="au-btn" href="{base}/documents/{result.exported.id}/file" download data-testid="download-report"
			>Download {result.exported.filename}</a
		>
	</p>{/if}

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

<section class="au-section" aria-labelledby="report-title">
	<div class="au-row au-between au-wrap">
		<h2 class="au-section__title" id="report-title">Findings report</h2>
		<form
			method="POST"
			action="?/export"
			class="au-row au-wrap"
			use:enhance={() =>
				async ({ update }) =>
					update({ reset: false })}
		>
			<input type="hidden" name="drafts" value={data.includeDrafts ? '1' : ''} />
			<button class="au-btn au-btn--primary" type="submit" name="format" value="docx"
				>Export report as DOCX</button
			>
			<button class="au-btn" type="submit" name="format" value="pdf">Export report as PDF</button>
			<button class="au-btn" type="submit" name="format" value="html">Export report as HTML</button>
			{#if r.nonconformities}<button class="au-btn" type="submit" formaction="?/exportCap"
					>Export the action plan to fill in</button
				>{/if}
		</form>
	</div>
	<AiAction
		action="write_report"
		label="Draft the verdict and conclusion"
		hint="Drafts page one's verdict and the conclusion from the approved findings, for you to accept on Home."
	/>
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
	<section class="au-item" aria-labelledby="checks-title" data-testid="report-checks">
		<h3 class="au-section__title" id="checks-title">
			Before you send it: {data.checks.filter((c) => c.ok).length} of {data.checks.length} checks pass
		</h3>
		<ul class="au-checks">
			{#each data.checks as c (c.key)}
				{@const others = othersOf(c)}
				<li class:au-checks__fail={!c.ok} data-testid="check-{c.key}">
					<span aria-hidden="true">{c.ok ? '✓' : '!'}</span>
					<span
						>{c.label}{#if !c.ok}
							{#if others.length}<ul>
									{#each others as p (p)}<li>{p}</li>{/each}
								</ul>{/if}
							{#if c.key === 'scope' && (!data.basis.objective || others.some( (p) => p.startsWith('The exclusions') ))}
								<!-- Written right here (#194), with a template or drafted by AI (#230). -->
								<BasisInline
									testid="scope-basis"
									basis={data.basis}
									templates={data.reportTemplates}
									fields={[
										...(!data.basis.objective
											? [
													{
														key: 'objective',
														label: 'Objective',
														hint: 'Why the audit is done, and which decision it supports.'
													}
												]
											: []),
										...(others.some((p) => p.startsWith('The exclusions'))
											? [
													{
														key: 'exclusions',
														label: 'Exclusions',
														hint: 'What was left out of the audit and why; “None” if nothing. Limitations you exclude below are added to it.'
													}
												]
											: [])
									]}
								/>
							{/if}
							{#if c.key === 'control' && (!data.basis.distribution || !data.basis.classification)}
								<BasisInline
									testid="control-basis"
									basis={data.basis}
									templates={data.reportTemplates}
									fields={[
										...(!data.basis.distribution
											? [{ key: 'distribution', label: 'Distribution', hint: 'Who may receive the report.' }]
											: []),
										...(!data.basis.classification
											? [
													{
														key: 'classification',
														label: 'Classification',
														hint: "The auditee's own level when its documents define a scheme."
													}
												]
											: [])
									]}
								/>
							{/if}
							{#if c.gaps.length}
								<!-- Fixed in the requirements list above (#201), opened filtered to them (#236). -->
								{@const g = c.gaps[0]!.gap}
								{@const n = c.gaps.length}
								<p class="au-muted" data-testid="check-gaps-{c.key}">
									{n}
									{g === 'statement'
										? n === 1
											? 'finding has no statement'
											: 'findings have no statement'
										: g === 'advice'
											? n === 1
												? 'statement gives advice'
												: 'statements give advice'
											: n === 1
												? 'Not verified finding names no limitation'
												: 'Not verified findings name no limitation'}.
									<a
										class="au-btn au-btn--small au-btn--ghost"
										href="?need={g === 'limitations' ? 'limitation' : g}"
										data-sveltekit-noscroll
										data-testid="check-fix-{c.key}"
										>Fix {n === 1 ? 'it' : `the ${n}`} in Requirements to report</a
									>
								</p>
							{/if}
							{#if others.length && c.key !== 'scope' && !(c.key === 'control' && others.every( (p) => /distribution|classification/.test(p) ))}
								{#if c.fix}<a class="au-btn au-btn--small au-btn--ghost" href="{base}{c.fix}">Fix it</a
									>{:else}<a class="au-btn au-btn--small au-btn--ghost" href={base}
										>Fix it on Home, For the report</a
									>{/if}
							{/if}
						{/if}</span
					>
				</li>
			{/each}
		</ul>
	</section>
	<p class="au-muted">
		{r.approved} of {r.units} assessment units are approved conclusions{r.drafts
			? `; ${r.drafts} drafts are not in the report`
			: ''}. In the report language ({r.language.toUpperCase()}); suspected issues and criticality are never
		included.
	</p>
	<a
		class="au-btn au-btn--small"
		href={data.includeDrafts ? '?' : '?drafts=1'}
		aria-current={data.includeDrafts ? 'true' : undefined}
		>{data.includeDrafts ? 'Approved findings only' : 'Include drafts (marked DRAFT)'}</a
	>
	{#if !r.translated}<div class="au-alert au-alert--warn">
			The template has no {r.language.toUpperCase()} version yet, so its headings are in English.
		</div>{/if}
	<section class="au-item" aria-labelledby="versions-title" data-testid="report-versions">
		<h3 class="au-section__title" id="versions-title">Versions</h3>
		{#if data.versions.length}
			<ul class="au-list" aria-label="Issued versions">
				{#each data.versions as v (v.id)}
					<li class="au-row au-between au-wrap">
						<span
							><strong>v{v.label}</strong> · {v.issuedOn} · {v.issuedBy}: {v.change}{v.overrideReason
								? ` (issued although a check failed: ${v.overrideReason})`
								: ''}</span
						>
						{#if v.artifactId}<a
								class="au-btn au-btn--small"
								href="{base}/documents/{v.artifactId}/file"
								download>Download</a
							>{/if}
					</li>
				{/each}
			</ul>
		{:else}
			<p class="au-muted">
				No version issued yet. Version 1.0 goes to the auditee with the action plan to fill in.
			</p>
		{/if}
		<form
			method="POST"
			action="?/issue"
			class="au-form"
			use:enhance={() =>
				async ({ update }) =>
					update({ reset: false })}
		>
			<div class="au-field au-wide" data-invalid={result?.fields?.change ? '' : undefined}>
				<label for="v-change">What changed in version {data.next}</label>
				<textarea
					id="v-change"
					name="change"
					rows="2"
					defaultValue={result?.values?.change ??
						(data.versions.length
							? 'The auditee’s answers and the evidence they sent.'
							: 'Draft for the auditee’s response.')}></textarea>
			</div>
			{#if data.checks.some((c) => !c.ok)}
				<div class="au-field au-wide" data-invalid={result?.fields?.override_reason ? '' : undefined}>
					<label for="v-override">Why issue it although a check fails (lead auditor)</label>
					<textarea
						id="v-override"
						name="override_reason"
						rows="2"
						defaultValue={result?.values?.override_reason ?? ''}></textarea>
				</div>
			{/if}
			<div class="au-row au-wrap au-wide">
				<button class="au-btn au-btn--primary" type="submit" name="format" value="docx"
					>Issue version {data.next} as DOCX</button
				>
				<button class="au-btn" type="submit" name="format" value="pdf">Issue as PDF</button>
				<button class="au-btn" type="submit" name="format" value="html">Issue as HTML</button>
			</div>
		</form>
	</section>
	<p class="au-muted" data-testid="team-note">
		The authors, team and sign-off come from the audit team.
		<a class="au-btn au-btn--small au-btn--ghost" href="{base}/setup/team">Set-up, Audit team</a>
	</p>
	<details class="au-item">
		<summary>Preview</summary>
		<article class="au-doc" data-testid="report-preview">
			<!-- eslint-disable-next-line svelte/no-at-html-tags -->
			{@html r.html}
		</article>
	</details>
	{#if data.exports.length}
		<ul class="au-list" aria-label="Earlier reports">
			{#each data.exports as x (x.id)}
				<li class="au-row au-between">
					<span>{x.filename}</span><a
						class="au-btn au-btn--small"
						href="{base}/documents/{x.id}/file"
						download>Download</a
					>
				</li>
			{/each}
		</ul>
	{/if}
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
