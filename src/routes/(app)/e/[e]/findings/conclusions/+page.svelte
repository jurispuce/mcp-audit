<script lang="ts">
	import { page } from '$app/state';
	import { enhance } from '$app/forms';
	import FormMessage from '#lib/components/FormMessage.svelte';
	import FindingList from '#lib/components/findings/FindingList.svelte';
	import AiAction from '#lib/components/ai/AiAction.svelte';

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
	const keep =
		() =>
		async ({ update }: { update: (o?: { reset?: boolean }) => Promise<void> }) =>
			update({ reset: false });
	// What a Not verified finding can name: accepted limitations, and AI's proposed ones (#194).
	const limitOptions = $derived(data.limitations);
	type Check = (typeof data.checks)[number];
	const othersOf = (c: Check) => c.problems.filter((p) => !c.gaps.some((g) => g.text === p));
	const proposedIn = (c: Check) =>
		c.gaps.filter((g) => (g.gap === 'statement' ? !!g.proposedStatement : g.proposedLimitationIds.length > 0))
			.length;
</script>

<svelte:head><title>Conclusions · Findings · {page.data.instance}</title></svelte:head>

<FormMessage form={result} />
{#if result?.exported}<p>
		<a class="au-btn" href="{base}/documents/{result.exported.id}/file" download data-testid="download-report"
			>Download {result.exported.filename}</a
		>
	</p>{/if}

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
								<!-- Written right here (#194). -->
								<form
									method="POST"
									action="?/setBasis"
									class="au-form"
									use:enhance={keep}
									data-testid="scope-basis"
								>
									{#if !data.basis.objective}<div class="au-field au-wide">
											<label for="basis-objective">Objective</label>
											<textarea id="basis-objective" name="objective" rows="2"></textarea>
										</div>{/if}
									{#if others.some((p) => p.startsWith('The exclusions'))}<div class="au-field au-wide">
											<label for="basis-exclusions">Exclusions</label>
											<textarea
												id="basis-exclusions"
												name="exclusions"
												rows="2"
												aria-describedby="basis-exclusions-hint"></textarea>
											<span class="au-muted" id="basis-exclusions-hint"
												>What was left out of the audit and why; “None” if nothing. Limitations you exclude
												below are added to it.</span
											>
										</div>{/if}
									<div class="au-wide"><button class="au-btn au-btn--small" type="submit">Save</button></div>
								</form>
							{/if}
							{#if c.gaps.length}
								{@const gap = c.gaps[0]!.gap}
								<div class="au-row au-wrap">
									<AiAction
										action="complete_findings"
										label={gap === 'statement' ? 'Draft the missing statements' : 'Name the limitations'}
										testid="ai-complete-{gap}"
										context={{ gap }}
										hint={gap === 'statement'
											? 'Drafts each statement from the finding’s rationale and evidence, for you to accept here. Grades and approvals stay.'
											: 'Names the limitation that explains each one, reusing those that fit, for you to accept here.'}
									/>
									{#if proposedIn(c)}<form method="POST" action="?/acceptAllGaps" use:enhance={keep}>
											<input type="hidden" name="gap" value={gap} /><button
												class="au-btn au-btn--small"
												type="submit">Accept all {proposedIn(c)} proposed</button
											>
										</form>{/if}
								</div>
								<ul class="au-gaps" aria-label="To complete">
									{#each c.gaps as g (`${g.findingId}-${g.gap}`)}
										{@const fid = `gap-${g.gap}-${g.findingId.slice(0, 8)}`}
										<li data-testid="gap-{g.gap}-{g.name.split(' ')[0]}">
											<details>
												<summary
													>{g.text}{#if g.gap === 'statement' ? g.proposedStatement : g.proposedLimitationIds.length}
														<span class="au-badge au-badge--ai">Proposed by AI</span>{/if}</summary
												>
												<form method="POST" action="?/fillGap" class="au-form" use:enhance={keep}>
													<input type="hidden" name="id" value={g.findingId} />
													<input type="hidden" name="gap" value={g.gap} />
													{#if g.gap === 'statement'}
														<div class="au-field au-wide">
															<label for="{fid}-text">Statement of {g.name}</label>
															<textarea
																id="{fid}-text"
																name="statement"
																rows="3"
																defaultValue={g.proposedStatement ?? ''}></textarea>
														</div>
													{:else}
														<fieldset class="au-field au-wide">
															<legend>Why {g.name} could not be verified</legend>
															{#each limitOptions as l (l.id)}<label class="au-check-row"
																	><input
																		type="checkbox"
																		name="limitation"
																		value={l.id}
																		checked={g.proposedLimitationIds.includes(l.id)}
																	/>
																	{l.refCode}
																	{l.text}{l.proposed ? ' (proposed by AI)' : ''}</label
																>{/each}
															{#if !limitOptions.length}<span class="au-muted"
																	>No limitations yet: use Name the limitations, or record one on the finding.</span
																>{/if}
														</fieldset>
													{/if}
													<div class="au-row au-wrap au-wide">
														<button class="au-btn au-btn--small au-btn--primary" type="submit"
															>{g.gap === 'statement' ? 'Add statement' : 'Name limitation'}</button
														>
														{#if g.gap === 'statement' ? g.proposedStatement : g.proposedLimitationIds.length}
															<button
																class="au-btn au-btn--small au-btn--ghost"
																type="submit"
																formaction="?/reviewGap"
																name="verdict"
																value="reject">Reject the proposal</button
															>
														{/if}
														<a
															class="au-btn au-btn--small au-btn--ghost"
															href="?item=finding:{g.findingId}"
															data-sveltekit-reset="false">Open {g.name.split(' ')[0]}</a
														>
													</div>
												</form>
											</details>
										</li>
									{/each}
								</ul>
							{/if}
							{#if others.length && c.key !== 'scope'}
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
	{#if data.notVerified.length}
		<section class="au-item" aria-labelledby="nv-title" data-testid="not-verified">
			<h3 class="au-section__title" id="nv-title">What could not be verified</h3>
			<p class="au-muted">
				For each limitation, decide: exclude its requirements from the audit scope (listed under Exclusions,
				outside the conformity opinion), or report them as not verifiable (part 4, Limitations).
			</p>
			<ul class="au-list">
				{#each data.notVerified as l (l.id)}
					<li class="au-row au-between au-wrap" data-testid="nv-{l.refCode}">
						<span
							><strong>{l.refCode}</strong>
							{l.text}{l.reason ? ` (${l.reason})` : ''}<br /><span class="au-muted"
								>{l.requirements.length}
								{l.requirements.length === 1 ? 'requirement' : 'requirements'}: {l.requirements.join(
									', '
								)}</span
							></span
						>
						<form method="POST" action="?/treatment" class="au-row" use:enhance={keep}>
							<input type="hidden" name="id" value={l.id} />
							<span class="au-badge {l.excluded ? 'au-badge--warn' : 'au-badge--info'}"
								>{l.excluded ? 'Excluded from scope' : 'Not verifiable'}</span
							>
							<button
								class="au-btn au-btn--small"
								type="submit"
								name="treatment"
								value={l.excluded ? 'not_verifiable' : 'excluded'}
								aria-label="{l.excluded ? 'Report as not verifiable' : 'Exclude from scope'}: {l.refCode}"
								>{l.excluded ? 'Report as not verifiable' : 'Exclude from scope'}</button
							>
						</form>
					</li>
				{/each}
			</ul>
		</section>
	{/if}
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
			</div>
		</form>
	</section>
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
