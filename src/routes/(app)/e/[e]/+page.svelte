<script lang="ts">
	import { page } from '$app/state';
	import { enhance } from '$app/forms';
	import Field from '#lib/components/Field.svelte';
	import FormMessage from '#lib/components/FormMessage.svelte';
	import LanguageSelect from '#lib/components/LanguageSelect.svelte';
	import StaleNotice from '#lib/components/StaleNotice.svelte';
	import AuditPath from '#lib/components/guide/AuditPath.svelte';
	import WelcomeCard from '#lib/components/guide/WelcomeCard.svelte';
	import FindingScaleEditor from '#lib/components/findings/FindingScaleEditor.svelte';

	let { data, form } = $props();
	type Result = {
		message?: string;
		success?: string;
		fields?: Record<string, string>;
		values?: Record<string, unknown>;
		conflict?: { version: number; current: Record<string, unknown>; attempted: Record<string, unknown> };
	};
	const result = $derived((form ?? null) as Result | null);
	const o = $derived(data.overview);
	const e = $derived(o.engagement);
	const base = $derived(`/e/${e.id}`);
	let redoing = $state(false);
	let editing = $state(false);
	const LABELS = {
		name: 'Engagement name',
		start_date: 'Start date',
		end_date: 'End date',
		working_language: 'Working language',
		report_language: 'Report language',
		description: 'Description'
	};
	const current = $derived<Record<string, unknown>>({
		name: e.name,
		start_date: e.startDate,
		end_date: e.endDate ?? '',
		working_language: e.workingLanguage,
		report_language: e.reportLanguage,
		description: e.description ?? '',
		ai_allowed: e.aiAllowed,
		llm_profile: e.llmProfile ?? ''
	});
	const shown = $derived<Record<string, unknown>>(
		result?.conflict
			? redoing
				? result.conflict.attempted
				: current
			: result?.message
				? (result.values ?? current)
				: current
	);
	const f = $derived(result?.fields ?? {});
	const s = (k: string) => String(shown[k] ?? '');
	import { ENGAGEMENT_ROLE_LABELS } from '#lib/domain/roles.ts';
</script>

<svelte:head><title>Home · {e.name} · {page.data.instance}</title></svelte:head>

<section class="au-screen">
	<header class="au-screen__head">
		<span class="au-ref">{e.auditeeName} · {e.startDate}{e.endDate ? ` to ${e.endDate}` : ''}</span>
		<h1 class="au-screen__title">{e.name}</h1>
	</header>

	<WelcomeCard />

	<section class="au-section" aria-labelledby="path-title">
		<div class="au-row au-between">
			<h2 class="au-section__title" id="path-title">Audit path</h2>
			<span class="au-muted" data-testid="path-count">{o.path.doneCount} of {o.path.total} done</span>
		</div>
		<AuditPath path={o.path} {base} />
		<div class="au-row">
			{#if o.current}
				<a
					class="au-btn au-btn--primary au-path__continue"
					href="{base}{o.current.screen}"
					data-testid="continue">Continue: {o.current.number} {o.current.title}</a
				>
			{/if}
			<a class="au-btn au-btn--ghost" href="/guide?e={e.id}" data-testid="guide-link"
				>See what to do in each step</a
			>
		</div>
	</section>

	<section class="au-section" aria-labelledby="details-title">
		<div class="au-row au-between">
			<h2 class="au-section__title" id="details-title">Engagement details</h2>
			<span class="au-row">
				<a
					class="au-btn au-btn--ghost au-btn--small"
					href="?item=engagement:{e.id}&tab=history"
					data-sveltekit-reset="false">History</a
				>
				{#if !editing && !result?.message}
					<button class="au-btn au-btn--small" type="button" onclick={() => (editing = true)}
						>Edit details</button
					>
				{/if}
			</span>
		</div>
		{#if result?.conflict}
			<StaleNotice
				conflict={result.conflict}
				labels={LABELS}
				{redoing}
				onredo={() => (redoing = true)}
				onkeep={() => (redoing = false)}
			/>
		{:else if !['reportBasis', 'scale'].includes((result as { action?: string } | null)?.action ?? '')}
			<FormMessage form={result} />
		{/if}
		{#if editing || result?.message}
			{#key `${shown.name}-${redoing}-${result?.conflict?.version}`}
				<form
					method="POST"
					action="?/details"
					class="au-form au-item"
					use:enhance={() =>
						async ({ result: r, update }) => {
							redoing = false;
							await update({ reset: false });
							if (r.type === 'success') editing = false;
						}}
				>
					<input
						type="hidden"
						name="base_version"
						value={result?.conflict ? result.conflict.version : e.version}
					/>
					<Field label="Engagement name" name="name" required value={s('name')} error={f.name} />
					<Field
						label="Start date"
						name="start_date"
						type="date"
						required
						value={s('start_date')}
						error={f.start_date}
					/>
					<Field
						label="End date (optional)"
						name="end_date"
						type="date"
						value={s('end_date')}
						error={f.end_date}
					/>
					<LanguageSelect label="Working language" name="working_language" value={s('working_language')} />
					<LanguageSelect label="Report language" name="report_language" value={s('report_language')} />
					<div class="au-field">
						<label for="f-description">Description</label>
						<textarea id="f-description" name="description" rows="3" defaultValue={s('description')}
						></textarea>
					</div>
					<label class="au-check-row">
						<input type="checkbox" name="ai_allowed" checked={shown.ai_allowed === true} />
						AI may work on this engagement
					</label>
					{#if data.models.length || e.llmProfile}
						<div class="au-field" data-invalid={f.llm_profile ? '' : undefined}>
							<label for="f-llm_profile">Model for in-app AI</label>
							<select id="f-llm_profile" name="llm_profile">
								<option value="" selected={!s('llm_profile')}>Any: the model set per action</option>
								{#each [...new Set([...data.models, ...(e.llmProfile ? [e.llmProfile] : [])])] as m (m)}
									<option value={m} selected={s('llm_profile') === m}>Only {m}</option>
								{/each}
							</select>
							{#if f.llm_profile}<span class="au-field__error">{f.llm_profile}</span>
							{:else}<span class="au-muted"
									>Limit this engagement to one model, for example a local one for confidential material.</span
								>{/if}
						</div>
					{/if}
					<div class="au-row">
						<button class="au-btn au-btn--primary" type="submit">Save details</button>
						<button
							class="au-btn au-btn--ghost"
							type="button"
							onclick={() => {
								editing = false;
								form = null;
							}}>Cancel</button
						>
					</div>
				</form>
			{/key}
		{:else}
			<dl class="au-dl" data-testid="engagement-details">
				<dt>Auditee</dt>
				<dd>{e.auditeeName}</dd>
				<dt>Dates</dt>
				<dd>{e.startDate}{e.endDate ? ` to ${e.endDate}` : ', no end date'}</dd>
				<dt>Languages</dt>
				<dd>Working {e.workingLanguage.toUpperCase()}, report {e.reportLanguage.toUpperCase()}</dd>
				<dt>Audit team</dt>
				<dd data-testid="home-team">
					{data.team.map((m) => `${m.name} (${ENGAGEMENT_ROLE_LABELS[m.role].toLowerCase()})`).join(', ')}
					<a class="au-btn au-btn--small au-btn--ghost" href="/e/{e.id}/setup/team">Change the team</a>
				</dd>
				<dt>AI</dt>
				<dd>
					{e.aiAllowed ? 'Allowed' : 'Switched off'}{e.aiAllowed && e.llmProfile
						? `, limited to ${e.llmProfile}`
						: ''}
				</dd>
				{#if e.description}<dt>Description</dt>
					<dd>{e.description}</dd>{/if}
				<dt>Version</dt>
				<dd>v{e.version}</dd>
			</dl>
		{/if}
	</section>
	<!-- What the report states is written on Findings, Report, where it prints (#249). -->
	<section class="au-section" aria-labelledby="report-basis-title" data-testid="report-basis">
		<div class="au-row au-between au-wrap">
			<h2 class="au-section__title" id="report-basis-title">For the report</h2>
			<a class="au-btn au-btn--small" href="/e/{e.id}/findings/report">Open the report</a>
		</div>
		<p class="au-muted">
			{data.reportBasis.written} of {data.reportBasis.fields} parts you write are written{data.reportBasis
				.proposed
				? `; ${data.reportBasis.proposed} drafted by AI ${data.reportBasis.proposed === 1 ? 'waits' : 'wait'} for your review`
				: ''}. The verdict, objective, method, distribution and the rest are written on Findings, Report,
			where they print.
		</p>
	</section>
	<FindingScaleEditor values={data.scale} canEdit={data.canEditScale} />
</section>
