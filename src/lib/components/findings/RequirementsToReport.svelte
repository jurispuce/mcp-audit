<script lang="ts">
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import { tick } from 'svelte';
	import { LIST_KEY, readListMemory, type ListMemory } from './requirement-list';
	import AiAction from '../ai/AiAction.svelte';
	import AddEvidencePanel from './AddEvidencePanel.svelte';
	import FixPanel from './FixPanel.svelte';
	import FixStrip from './FixStrip.svelte';
	import LimitationPicker from './LimitationPicker.svelte';
	import { fixesOf as fixesOf_, proposalOf, type Kind, type Mode, type Row } from './requirement-fixes';

	/**
	 * Requirements to report (#201): every requirement in scope with what the report says about it, what
	 * is still missing, and the fixes on the row: name a limitation, exclude it from scope, write the
	 * statement, decide the finding, close the open evidence; one at a time or several selected together.
	 */
	interface Props {
		rows: Row[];
		// The unit cards, for the finding's tabs (#200).
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		cards: any[];
		limitations: { id: string; refCode: string; text: string; reason: string | null; proposed: boolean }[];
		base: string;
		multipleScopes: boolean;
		/** Add evidence (#206): the held events a note can belong to, documents received, what @ offers. */
		noteEvents: { id: string; title: string; date: string | null; code: string | null }[];
		received: { id: string; code: string | null; name: string; receivedAt: string }[];
		mentions: Parameters<typeof AddEvidencePanel>[1]['options'];
		/** The engagement's finding scale: the auditor's own value when reviewing a redraft (#208). */
		scale: { id: string; code: string; label: string }[];
	}
	let { rows, cards, limitations, base, multipleScopes, noteEvents, received, mentions, scale }: Props =
		$props();
	/** The value the auditor picks while reviewing a redraft, by finding; AI's until changed. */

	const KINDS: { key: Kind; label: string }[] = [
		{ key: 'redraft', label: 'Redraft to review' },
		{ key: 'limitation', label: 'No limitation' },
		{ key: 'statement', label: 'No statement' },
		{ key: 'advice', label: 'Gives advice' },
		{ key: 'finding', label: 'No finding' },
		{ key: 'evidence', label: 'Evidence still open' },
		{ key: 'excluded', label: 'Excluded' }
	];
	type Show = 'action' | 'all' | 'ready';
	let show = $state<Show>('action');
	let kinds = $state<Kind[]>([]);
	let query = $state('');
	let selected = $state<string[]>([]);
	/** The row opened, and what for. */
	let open = $state<{ unitId: string; mode: Mode } | null>(null);
	let bulk = $state<'limitation' | 'exclude' | 'evidence' | null>(null);

	const inShow = (r: Row, s: Show) => s === 'all' || (s === 'action' ? r.needs : !r.needs);
	const matches = (r: Row) => {
		const q = query.trim().toLowerCase();
		return !q || `${r.refCode} ${r.title} ${r.findingCode ?? ''} ${r.scopeName}`.toLowerCase().includes(q);
	};
	const listed = $derived(
		rows.filter(
			(r) => inShow(r, show) && (!kinds.length || r.kinds.some((k) => kinds.includes(k))) && matches(r)
		)
	);
	const showCount = (s: Show) => rows.filter((r) => inShow(r, s)).length;
	const kindCount = (k: Kind) => rows.filter((r) => inShow(r, show) && r.kinds.includes(k)).length;
	const ready = $derived(rows.filter((r) => !r.needs).length);
	const noStatement = $derived(
		rows.filter((r) => r.kinds.includes('statement') && !r.proposedStatement).length
	);
	const noLimitation = $derived(
		rows.filter((r) => r.kinds.includes('limitation') && !r.proposedLimitationIds.length).length
	);
	const proposedStatements = $derived(
		rows.filter((r) => r.kinds.includes('statement') && r.proposedStatement).length
	);
	const proposedLimitations = $derived(
		rows.filter((r) => r.kinds.includes('limitation') && r.proposedLimitationIds.length).length
	);
	const noAdvice = $derived(rows.filter((r) => r.kinds.includes('advice') && !r.proposedStatement).length);
	const proposedAdvice = $derived(
		rows.filter((r) => r.kinds.includes('advice') && r.proposedStatement).length
	);
	const used = $derived.by(() => {
		const n: Record<string, number> = {};
		for (const r of rows) for (const id of r.limitationIds) n[id] = (n[id] ?? 0) + 1;
		return n;
	});
	const picks = $derived(limitations.map((l) => ({ ...l, used: used[l.id] ?? 0 })));
	const name = (r: Row) => (multipleScopes && r.scopeId ? `${r.refCode} @ ${r.scopeName}` : r.refCode);
	const cardOf = (unitId: string) => cards.find((c) => c.unitId === unitId);

	// Selection and what it allows.
	const chosen = $derived(rows.filter((r) => selected.includes(r.unitId)));
	const selNoLimitation = $derived(chosen.filter((r) => r.kinds.includes('limitation')));
	const selNoStatement = $derived(chosen.filter((r) => r.kinds.includes('statement')));
	const selAdvice = $derived(chosen.filter((r) => r.kinds.includes('advice')));
	const selExcludable = $derived(chosen.filter((r) => !r.excludedReason));
	const allListed = $derived(listed.length > 0 && listed.every((r) => selected.includes(r.unitId)));
	function toggleAll() {
		const ids = listed.map((r) => r.unitId);
		selected = allListed ? selected.filter((id) => !ids.includes(id)) : [...new Set([...selected, ...ids])];
	}
	const mix = $derived(
		[
			selNoLimitation.length && `${selNoLimitation.length} without a limitation`,
			selNoStatement.length && `${selNoStatement.length} without a statement`,
			selAdvice.length && `${selAdvice.length} giving advice`,
			chosen.filter((r) => r.kinds.includes('finding')).length &&
				`${chosen.filter((r) => r.kinds.includes('finding')).length} without a finding`
		]
			.filter(Boolean)
			.join(' · ')
	);

	const fixesOf = (r: Row) => fixesOf_(r, name(r), base);
	const TONE: Record<string, string> = {
		ok: 'au-badge--ok',
		info: 'au-badge--info',
		warn: 'au-badge--warn',
		danger: 'au-badge--danger'
	};
	/** After a fix: close the row (or the bulk form) and clear the selection. */
	const done =
		() =>
		async ({
			result,
			update
		}: {
			result: { type: string };
			update: (o?: { reset?: boolean }) => Promise<void>;
		}) => {
			await update({ reset: false });
			if (result.type === 'success') {
				open = null;
				bulk = null;
				selected = [];
			}
		};
	function closeRow() {
		open = null;
		selected = [];
	}
	function toggleOpen(r: Row, mode: Mode) {
		open = open?.unitId === r.unitId && open.mode === mode ? null : { unitId: r.unitId, mode };
	}
	const fid = (r: Row) => `rq-${r.unitId.slice(0, 8)}`;

	// The requirement page (#212): its name opens it; the list remembers its filter, search, order and
	// scroll, so Back to Conclusions returns to it as it was, with the requirement just done marked.
	const SHOW_LABEL: Record<Show, string> = { action: 'Needs action', all: 'All', ready: 'Ready' };
	function remember() {
		const memory: ListMemory = {
			order: listed.map((x) => x.unitId),
			label: [SHOW_LABEL[show], ...kinds.map((k) => KINDS.find((x) => x.key === k)?.label ?? k), query]
				.filter(Boolean)
				.join(' · '),
			show,
			kinds,
			query,
			scrollY: window.scrollY
		};
		try {
			sessionStorage.setItem(LIST_KEY, JSON.stringify(memory));
		} catch {
			// Without storage the page steps through all requirements and Back shows the list as it opens.
		}
	}
	// A report check's link opens the list filtered to what it found (#236): ?need=advice.
	const need = $derived(page.url.searchParams.get('need'));
	$effect(() => {
		const k = need;
		if (!k || !KINDS.some((x) => x.key === k)) return;
		show = 'action';
		kinds = [k as Kind];
		query = '';
		tick().then(() => document.getElementById('rtr-title')?.scrollIntoView({ block: 'start' }));
	});
	const just = $derived(page.url.searchParams.get('just'));
	let restored = false;
	$effect(() => {
		if (restored || !just) return;
		restored = true;
		const memory = readListMemory();
		if (memory) {
			show = (['action', 'all', 'ready'] as const).includes(memory.show as Show)
				? (memory.show as Show)
				: show;
			kinds = memory.kinds.filter((k): k is Kind => KINDS.some((x) => x.key === k));
			query = memory.query;
		}
		tick().then(() => {
			const row = document.getElementById(`rtr-row-${just}`);
			if (memory && !row) window.scrollTo(0, memory.scrollY);
			else row?.scrollIntoView({ block: 'center' });
		});
	});
</script>

<section class="au-section au-rtr" aria-labelledby="rtr-title" data-testid="requirements-to-report">
	<div class="au-rtr__head">
		<h2 class="au-section__title" id="rtr-title">Requirements to report</h2>
		<p class="au-muted">
			{rows.length - ready} of {rows.length} requirements need something before the report goes out; {ready} ready.
		</p>
		<div class="au-rtr__meter" aria-hidden="true">
			<span style:width="{rows.length ? Math.round((ready / rows.length) * 100) : 0}%"></span>
		</div>
	</div>

	<div class="au-rtr__filters">
		<div class="au-segmented" role="group" aria-label="Show">
			{#each [['action', 'Needs action'], ['all', 'All'], ['ready', 'Ready']] as [k, l] (k)}
				<button
					type="button"
					aria-pressed={show === k}
					onclick={() => {
						show = k as Show;
					}}>{l} · {showCount(k as Show)}</button
				>
			{/each}
		</div>
		<div class="au-row au-wrap" role="group" aria-label="Kind of fix">
			<span class="au-muted">Kind of fix</span>
			{#each KINDS as k (k.key)}
				<button
					type="button"
					class="au-chip"
					aria-pressed={kinds.includes(k.key)}
					onclick={() => {
						kinds = kinds.includes(k.key) ? kinds.filter((x) => x !== k.key) : [...kinds, k.key];
					}}>{k.label} · {kindCount(k.key)}</button
				>
			{/each}
		</div>
		<div class="au-field au-rtr__search">
			<label for="rtr-search">Search</label>
			<input id="rtr-search" type="search" bind:value={query} placeholder="Requirement or F-code" />
		</div>
	</div>

	{#if noStatement || noLimitation || noAdvice || proposedStatements || proposedLimitations || proposedAdvice}
		<div class="au-row au-wrap">
			{#if noStatement}<AiAction
					action="complete_findings"
					label="Draft the missing statements"
					testid="ai-complete-statement"
					context={{ gap: 'statement' }}
				/>{/if}
			{#if noLimitation}<AiAction
					action="complete_findings"
					label="Name the limitations"
					testid="ai-complete-limitations"
					context={{ gap: 'limitations' }}
				/>{/if}
			{#if noAdvice}<AiAction
					action="complete_findings"
					label="Separate the advice with AI"
					testid="ai-complete-advice"
					context={{ gap: 'advice' }}
				/>{/if}
			{#if proposedAdvice}<form method="POST" action="?/acceptAllGaps" use:enhance={done}>
					<input type="hidden" name="gap" value="advice" /><button class="au-btn au-btn--small" type="submit"
						>{proposedAdvice === 1
							? 'Accept the proposed separation'
							: `Accept all ${proposedAdvice} proposed separations`}</button
					>
				</form>{/if}
			{#if proposedStatements}<form method="POST" action="?/acceptAllGaps" use:enhance={done}>
					<input type="hidden" name="gap" value="statement" /><button
						class="au-btn au-btn--small"
						type="submit"
						>{proposedStatements === 1
							? 'Accept the proposed statement'
							: `Accept all ${proposedStatements} proposed statements`}</button
					>
				</form>{/if}
			{#if proposedLimitations}<form method="POST" action="?/acceptAllGaps" use:enhance={done}>
					<input type="hidden" name="gap" value="limitations" /><button
						class="au-btn au-btn--small"
						type="submit"
						>{proposedLimitations === 1
							? 'Accept the proposed limitation'
							: `Accept all ${proposedLimitations} proposed limitations`}</button
					>
				</form>{/if}
		</div>
	{/if}

	{#if chosen.length}
		<div class="au-rtr__bar" data-testid="selection-actions" role="region" aria-label="Selected requirements">
			<div class="au-row au-wrap">
				<strong>{chosen.length} selected</strong>
				{#if mix}<span class="au-muted">{mix}</span>{/if}
			</div>
			<div class="au-row au-wrap">
				{#if selExcludable.length}<button
						class="au-btn au-btn--small au-btn--primary"
						type="button"
						aria-expanded={bulk === 'evidence'}
						onclick={() => (bulk = bulk === 'evidence' ? null : 'evidence')}
						>Add evidence for {selExcludable.length}</button
					>{/if}
				{#if selNoLimitation.length}<button
						class="au-btn au-btn--small au-btn--primary"
						type="button"
						aria-expanded={bulk === 'limitation'}
						onclick={() => (bulk = bulk === 'limitation' ? null : 'limitation')}
						>Name a limitation for {selNoLimitation.length}</button
					>{/if}
				{#if selExcludable.length}<button
						class="au-btn au-btn--small"
						type="button"
						aria-expanded={bulk === 'exclude'}
						onclick={() => (bulk = bulk === 'exclude' ? null : 'exclude')}
						>Exclude {selExcludable.length} from scope</button
					>{/if}
				{#if selNoLimitation.length}<AiAction
						action="complete_findings"
						label="Name {selNoLimitation.length} {selNoLimitation.length === 1
							? 'limitation'
							: 'limitations'} with AI"
						testid="ai-bulk-limitations"
						context={{ gap: 'limitations', units: selNoLimitation.map((r) => r.unitId).join(',') }}
					/>{/if}
				{#if selNoStatement.length}<AiAction
						action="complete_findings"
						label="Draft {selNoStatement.length} {selNoStatement.length === 1
							? 'statement'
							: 'statements'} with AI"
						testid="ai-bulk-statements"
						context={{ gap: 'statement', units: selNoStatement.map((r) => r.unitId).join(',') }}
					/>{/if}
				{#if selAdvice.length}<AiAction
						action="complete_findings"
						label="Separate the advice of {selAdvice.length} with AI"
						testid="ai-bulk-advice"
						context={{ gap: 'advice', units: selAdvice.map((r) => r.unitId).join(',') }}
					/>{/if}
				<button class="au-btn au-btn--small au-btn--ghost" type="button" onclick={() => (selected = [])}
					>Clear</button
				>
			</div>
			{#if bulk === 'limitation'}
				<form method="POST" action="?/nameLimitation" class="au-form" use:enhance={done}>
					{#each selNoLimitation as r (r.unitId)}<input
							type="hidden"
							name="finding"
							value={r.findingId}
						/>{/each}
					<div class="au-wide">
						<LimitationPicker id="bulk-lim" limitations={picks} />
					</div>
					<p class="au-muted au-wide">
						Each finding stays approved; its history records “Limitation named after approval”.
					</p>
					<div class="au-wide">
						<button class="au-btn au-btn--primary" type="submit">Name it for {selNoLimitation.length}</button>
					</div>
				</form>
			{:else if bulk === 'evidence'}
				<AddEvidencePanel
					units={selExcludable.map((r) => ({ unitId: r.unitId, name: name(r) }))}
					{noteEvents}
					{received}
					options={mentions}
				/>
			{:else if bulk === 'exclude'}
				<form method="POST" action="?/exclude" class="au-form" use:enhance={done}>
					{#each selExcludable as r (r.unitId)}<input type="hidden" name="unit" value={r.unitId} />{/each}
					<div class="au-field au-wide">
						<label for="bulk-reason">Reason, as the report will print it</label>
						<textarea id="bulk-reason" name="reason" rows="2" required></textarea>
					</div>
					<label class="au-check-row au-wide"
						><input type="checkbox" name="close_evidence" checked /> Also close their open evidence as will not
						be provided</label
					>
					<div class="au-wide">
						<button class="au-btn au-btn--primary" type="submit"
							>Exclude {selExcludable.length} from scope</button
						>
					</div>
				</form>
			{/if}
		</div>
	{/if}

	<div class="au-rtr__table">
		<div class="au-rtr__row au-rtr__row--head" aria-hidden="true">
			<span></span><span>Requirement</span><span>In the report</span><span>Missing</span><span>Fix it</span>
		</div>
		<ul class="au-rtr__list" aria-label="Requirements to report">
			<li class="au-rtr__selectall">
				<label class="au-check-row"
					><input type="checkbox" checked={allListed} onchange={toggleAll} /> Select all {listed.length} listed</label
				>
			</li>
			{#each listed as r (r.unitId)}
				{@const fixes = fixesOf(r)}
				{@const isOpen = open?.unitId === r.unitId}
				<li
					class="au-rtr__item"
					class:au-rtr__item--open={isOpen}
					class:au-rtr__item--on={selected.includes(r.unitId)}
					class:au-rtr__item--just={just === r.unitId}
					id="rtr-row-{r.unitId}"
					data-testid="rtr-{name(r)}"
				>
					<div class="au-rtr__row">
						<label class="au-rtr__pick"
							><input type="checkbox" bind:group={selected} value={r.unitId} /><span
								class="au-visually-hidden">Select {name(r)}</span
							></label
						>
						<span class="au-rtr__req"
							><a class="au-rtr__name" href="{base}/findings/r/{r.unitId}" onclick={remember}
								><span class="au-ref">{r.refCode}</span> <strong>{r.title}</strong></a
							>
							<span class="au-muted"
								>{[r.findingCode, multipleScopes ? r.scopeName : null, r.sourceCode]
									.filter(Boolean)
									.join(' · ')}</span
							></span
						>
						<span
							><span class="au-badge {TONE[r.status.tone] ?? ''}" data-testid="report-status"
								>{r.status.label}</span
							></span
						>
						<span class="au-rtr__missing">
							{#if r.excludedReason}<span class="au-muted">{r.excludedReason}</span>
							{:else}{r.missing.join(' · ') || '—'}{/if}
							{#if proposalOf(r)}
								<!-- Opens the side-by-side review (#248). -->
								<button
									type="button"
									class="au-badge au-badge--ai au-badge--button"
									aria-expanded={open?.unitId === r.unitId && open.mode === 'review'}
									data-testid="review-proposal"
									onclick={() => toggleOpen(r, 'review')}>Proposed by AI: review</button
								>
							{:else if r.proposedStatement || r.proposedLimitationIds.length || r.proposedExclusionReason}
								<span class="au-badge au-badge--ai"
									>{r.proposedExclusionReason ? 'Exclusion proposed by AI' : 'Proposed by AI'}</span
								>{/if}
						</span>
						<span class="au-rtr__fixes">
							<FixStrip
								{fixes}
								name={name(r)}
								unitId={r.unitId}
								idBase={fid(r)}
								openMode={isOpen ? (open?.mode ?? null) : null}
								ontoggle={(m) => toggleOpen(r, m)}
								ondone={closeRow}
							/>
						</span>
					</div>

					{#if isOpen && open}
						<div class="au-rtr__panel" data-testid="panel-{name(r)}">
							<FixPanel
								{r}
								mode={open.mode}
								name={name(r)}
								idBase={fid(r)}
								{base}
								card={cardOf(r.unitId)}
								{limitations}
								{picks}
								{noteEvents}
								{received}
								{mentions}
								{scale}
								onclose={closeRow}
								onmode={(m) => (open = { unitId: r.unitId, mode: m })}
							/>
						</div>
					{/if}
				</li>
			{:else}
				<li class="au-muted au-rtr__empty">
					{show === 'action' && !kinds.length && !query
						? 'Nothing left to fix: every requirement is ready for the report.'
						: 'No requirement matches these filters.'}
				</li>
			{/each}
		</ul>
	</div>
</section>
