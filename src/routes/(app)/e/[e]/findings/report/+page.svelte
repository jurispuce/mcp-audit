<script lang="ts">
	import { page } from '$app/state';
	import { enhance } from '$app/forms';
	import FormMessage from '#lib/components/FormMessage.svelte';
	import ReportField from '#lib/components/findings/ReportField.svelte';

	/**
	 * The Report tab (#249): the findings report part by part, as it will print, with what the auditor writes
	 * in each part edited right there (by hand or with AI) and where the rest comes from; and what concerns
	 * the document: export, the checks before sending, versions, earlier exports.
	 */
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
	const basis = $derived(data.basis as unknown as Record<string, string | null>);
	const templates = $derived(data.templates as unknown as Record<string, string>);
	const proposedOf = (f: string) => basis[`proposed${f[0]!.toUpperCase()}${f.slice(1)}`] ?? null;
	type Check = (typeof data.checks)[number];
	const othersOf = (c: Check) => c.problems.filter((p) => !c.gaps.some((g) => g.text === p));
	// Where a failing check is fixed: the part it is about, or Conclusions for the findings (#249).
	const FIX: Record<string, string> = {
		verdict: '#p1',
		scope: '#p2',
		control: '#cover',
		findings: '/findings/conclusions',
		conformities: '/findings/conclusions',
		advice: '/findings/conclusions'
	};
	const fixHref = (key: string) => (FIX[key]?.startsWith('#') ? FIX[key] : `${base}${FIX[key] ?? ''}`);
	/** A part's state in the outline: written, to write, or built from the data. */
	const stateOf = (p: (typeof data.parts)[number]) =>
		!p.written.length ? 'built' : p.written.every((f) => basis[f]) ? 'done' : 'todo';
	const MARK = { done: '✓', todo: '!', built: '·' } as const;
	const STATE = { done: 'written', todo: 'to write', built: 'built from the data' } as const;
</script>

<svelte:head><title>Report · Findings · {page.data.instance}</title></svelte:head>

<FormMessage form={result} />
{#if result?.exported}<p>
		<a class="au-btn" href="{base}/documents/{result.exported.id}/file" download data-testid="download-report"
			>Download {result.exported.filename}</a
		>
	</p>{/if}

<div class="au-rt-top">
	<section class="au-item" aria-labelledby="export-title">
		<h2 class="au-section__title" id="export-title">Export</h2>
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
			{#if r.nonconformities}<button class="au-btn au-btn--ghost" type="submit" formaction="?/exportCap"
					>Export the action plan to fill in</button
				>{/if}
		</form>
		<a
			class="au-btn au-btn--small au-btn--ghost"
			href={data.includeDrafts ? '?' : '?drafts=1'}
			aria-current={data.includeDrafts ? 'true' : undefined}
			>{data.includeDrafts ? 'Approved findings only' : 'Include drafts (marked DRAFT)'}</a
		>
		<p class="au-muted">
			{r.approved} of {r.units} assessment units are approved conclusions{r.drafts
				? `; ${r.drafts} drafts are not in the report`
				: ''}. In the report language ({r.language.toUpperCase()}); suspected issues and criticality are never
			included.
		</p>
		{#if !r.translated}<div class="au-alert au-alert--warn">
				The template has no {r.language.toUpperCase()} version yet, so its headings are in English.
			</div>{/if}
	</section>

	<section class="au-item" aria-labelledby="checks-title" data-testid="report-checks">
		<h2 class="au-section__title" id="checks-title">
			Before you send it: {data.checks.filter((c) => c.ok).length} of {data.checks.length} checks pass
		</h2>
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
							{#if c.gaps.length}
								{@const g = c.gaps[0]!.gap}
								{@const n = c.gaps.length}
								<!-- Fixed in Requirements to report, opened filtered to them (#236). -->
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
										href="{base}/findings/conclusions?need={g === 'limitations' ? 'limitation' : g}"
										data-testid="check-fix-{c.key}"
										>Fix {n === 1 ? 'it' : `the ${n}`} in Requirements to report</a
									>
								</p>
							{/if}
							{#if others.length}<a class="au-btn au-btn--small au-btn--ghost" href={fixHref(c.key)}>Fix it</a
								>{/if}
						{/if}</span
					>
				</li>
			{/each}
		</ul>
	</section>

	<section class="au-item" aria-labelledby="versions-title" id="versions" data-testid="report-versions">
		<h2 class="au-section__title" id="versions-title">Versions</h2>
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
		{#if data.exports.length}
			<details>
				<summary>Earlier exports ({data.exports.length})</summary>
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
			</details>
		{/if}
	</section>
</div>

<p class="au-rt-legend">
	<span><mark class="au-rt-mine">Highlighted</mark> you write here</span>
	<span>The rest is built from the data: change it where it comes from.</span>
	<span data-testid="team-note"
		>The authors, team and sign-off come from the audit team. <a
			class="au-btn au-btn--small au-btn--ghost"
			href="{base}/setup/team">Set-up, Audit team</a
		></span
	>
</p>

<div class="au-rt">
	<nav class="au-rt-nav" aria-label="Parts of the report">
		{#each data.parts as p (p.key)}
			{@const s = stateOf(p)}
			<a href="#{p.key}"
				><span class="au-rt-nav__mark au-rt-nav__mark--{s}" aria-hidden="true">{MARK[s]}</span>{p.title}<span
					class="au-visually-hidden">, {STATE[s]}</span
				></a
			>
		{/each}
	</nav>

	<div class="au-rt-parts" data-testid="report-preview">
		{#each data.parts as p (p.key)}
			<section class="au-rt-part" id={p.key} aria-labelledby="{p.key}-title" data-testid="part-{p.key}">
				<div class="au-row au-between au-wrap">
					<h2 class="au-section__title" id="{p.key}-title">{p.title}</h2>
					<span class="au-muted"
						>{p.written.length
							? `${p.written.length} written by you · ${p.built.length} built`
							: 'built from the data'}</span
					>
				</div>
				{#if p.written.length}
					<div class="au-rt-cols">
						<article class="au-rt-print au-doc" aria-label="{p.title}, as it will print">
							<!-- eslint-disable-next-line svelte/no-at-html-tags -- the report's own HTML; raw HTML in it is escaped (render.ts) -->
							{@html p.html}
						</article>
						<div class="au-rt-into">
							<h3 class="au-label">You write</h3>
							{#each p.written as f (f)}
								<ReportField
									field={f}
									value={basis[f] ?? null}
									proposed={proposedOf(f)}
									template={templates[f] ?? null}
									version={data.version}
								/>
							{/each}
							{#if p.built.length}
								<h3 class="au-label">Built from the data</h3>
								<ul class="au-rt-built">
									{#each p.built as b (b.label)}<li><a href="{base}{b.href}">{b.label}</a></li>{/each}
								</ul>
							{/if}
						</div>
					</div>
				{:else}
					<ul class="au-rt-built">
						{#each p.built as b (b.label)}<li><a href="{base}{b.href}">{b.label}</a></li>{/each}
					</ul>
					<details>
						<summary>As it will print</summary>
						<article class="au-rt-print au-doc" aria-label="{p.title}, as it will print">
							<!-- eslint-disable-next-line svelte/no-at-html-tags -- the report's own HTML; raw HTML in it is escaped (render.ts) -->
							{@html p.html}
						</article>
					</details>
				{/if}
			</section>
		{/each}
	</div>
</div>
