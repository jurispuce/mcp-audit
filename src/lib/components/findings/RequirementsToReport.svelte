<script lang="ts">
	import { enhance } from '$app/forms';
	import AiAction from '../ai/AiAction.svelte';
	import Icon from '../Icon.svelte';
	import type { IconName } from '../icons';
	import AddEvidencePanel from './AddEvidencePanel.svelte';
	import FindingGapPanel from './FindingGapPanel.svelte';
	import LimitationPicker from './LimitationPicker.svelte';

	/**
	 * Requirements to report (#201): every requirement in scope with what the report says about it, what
	 * is still missing, and the fixes on the row: name a limitation, exclude it from scope, write the
	 * statement, decide the finding, close the open evidence; one at a time or several selected together.
	 */
	type Kind = 'redraft' | 'limitation' | 'statement' | 'finding' | 'evidence' | 'excluded';
	interface Side {
		value: { label: string; tone: string; code: string } | null;
		rationale: string | null;
		statement: string | null;
		evidence: string[];
		limitations: string[];
	}
	interface Row {
		unitId: string;
		refCode: string;
		title: string;
		sourceCode: string;
		scopeId: string | null;
		scopeName: string;
		findingId: string | null;
		findingCode: string | null;
		status: { label: string; tone: string };
		findingStatus: 'none' | 'proposed' | 'draft' | 'approved';
		valueCode: string | null;
		kinds: Kind[];
		needs: boolean;
		missing: string[];
		excludedReason: string | null;
		proposedExclusionReason: string | null;
		proposedStatement: string | null;
		proposedLimitationIds: string[];
		limitationIds: string[];
		openEvidence: { id: string; refCode: string | null; text: string; status: string }[];
		revision: { now: Side; proposed: Side } | null;
	}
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
	let rdValue = $state<Record<string, string>>({});
	const NO_STATEMENT = ['c', 'cp', 'cn', 'na'];

	const KINDS: { key: Kind; label: string }[] = [
		{ key: 'redraft', label: 'Redraft to review' },
		{ key: 'limitation', label: 'No limitation' },
		{ key: 'statement', label: 'No statement' },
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
	type Mode = 'decide' | 'exclude' | 'statement' | 'evidence' | 'propose' | 'add' | 'redraft';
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
			chosen.filter((r) => r.kinds.includes('finding')).length &&
				`${chosen.filter((r) => r.kinds.includes('finding')).length} without a finding`
		]
			.filter(Boolean)
			.join(' · ')
	);

	/**
	 * The four fix slots of a row, always in that place: add evidence (#206), the manual fix, exclude, and
	 * the AI action.
	 */
	interface Fix {
		icon: IconName;
		label: string;
		hint: string;
		preview: string;
		ai?: boolean;
		mode?: Mode;
		href?: string;
		include?: boolean;
	}
	function fixesOf(r: Row): (Fix | null)[] {
		const fixes = fixesAfter(r);
		if (r.excludedReason) return [null, ...fixes];
		const add: Fix = {
			icon: 'addfile',
			label: 'Add evidence',
			hint: 'A document received late, or a note of what you saw or were told. AI then redrafts the finding from it, for you to accept.',
			preview: `${name(r)}: evidence after fieldwork`,
			mode: 'add'
		};
		if (r.revision)
			return [
				add,
				{
					icon: 'compare',
					label: 'Review the redraft',
					hint: 'AI redrafted the finding from the new evidence. Compare it with the approved one, then accept or reject it.',
					preview: `${r.findingCode ?? name(r)}: ${r.revision.now.value?.label ?? '—'} → ${r.revision.proposed.value?.label ?? '—'}`,
					mode: 'redraft',
					ai: true
				},
				fixes[1] ?? null,
				null
			];
		return [add, ...fixes];
	}
	function fixesAfter(r: Row): (Fix | null)[] {
		const n = name(r);
		if (r.excludedReason)
			return [
				null,
				{
					icon: 'include',
					label: 'Bring back into scope',
					hint: 'Undo the exclusion; the requirement needs its finding again.',
					preview: `${n}: back in the conformity opinion`,
					include: true
				},
				null
			];
		const exclude: Fix = {
			icon: 'exclude',
			label: 'Exclude from scope',
			hint: 'Take the requirement out of the conformity opinion, with the reason the report prints.',
			preview: `${n}: Excluded · part 2, Exclusions`,
			mode: 'exclude'
		};
		if (r.kinds.includes('limitation'))
			return [
				{
					icon: 'tag',
					label: 'Name a limitation',
					hint: 'Pick one of the limitations, or write a new one. It stays in scope, reported in part 4.',
					preview: `${n}: Not verified · part 4, Limitations`,
					mode: 'decide'
				},
				exclude,
				{
					icon: 'spark',
					label: 'Name it with AI',
					hint: 'AI picks the limitation that explains it, reusing one that fits, for you to accept.',
					preview: `${n}: limitation proposed by AI`,
					ai: true,
					mode: 'decide'
				}
			];
		if (r.kinds.includes('statement'))
			return [
				{
					icon: 'pen',
					label: 'Write the statement',
					hint: 'Opens the finding with its evidence and requirement; write the fact found.',
					preview: `${r.findingCode ?? n}: the statement, part 6`,
					mode: 'statement'
				},
				null,
				{
					icon: 'spark',
					label: 'Draft it with AI',
					hint: 'AI drafts it from the rationale and the evidence; you edit, accept or reject it.',
					preview: `${r.findingCode ?? n}: statement proposed by AI`,
					ai: true,
					mode: 'statement'
				}
			];
		if (r.kinds.includes('finding'))
			return [
				{
					icon: 'matrix',
					label: r.findingStatus === 'none' ? 'Decide on the Matrix' : 'Approve on To approve',
					hint:
						r.findingStatus === 'none'
							? 'Choose the finding for the requirement on the Matrix.'
							: 'The finding waits for approval; only approved findings are in the report.',
					preview: `${n}: ${r.status.label}`,
					href:
						r.findingStatus === 'none'
							? `${base}/findings/matrix#unit-${r.unitId}`
							: `${base}/findings/to-approve#unit-${r.unitId}`
				},
				exclude,
				r.findingStatus === 'none'
					? {
							icon: 'spark',
							label: 'Propose with AI',
							hint: 'AI proposes a finding with its rationale, for you to approve.',
							preview: `${n}: finding proposed by AI`,
							ai: true,
							mode: 'propose'
						}
					: null
			];
		// A Not verified requirement can be excluded whatever else it needs (#201).
		const notVerified = r.valueCode === 'na' ? exclude : null;
		if (r.kinds.includes('evidence'))
			return [
				{
					icon: 'list',
					label: 'Close the open evidence',
					hint: 'Record that what is still planned or promised will not be provided, or open it to add it.',
					preview: `${n}: nothing more expected`,
					mode: 'evidence'
				},
				notVerified,
				null
			];
		return [null, notVerified, null];
	}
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
	function toggleOpen(r: Row, mode: Mode) {
		open = open?.unitId === r.unitId && open.mode === mode ? null : { unitId: r.unitId, mode };
	}
	const fid = (r: Row) => `rq-${r.unitId.slice(0, 8)}`;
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

	{#if noStatement || noLimitation || proposedStatements || proposedLimitations}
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
					data-testid="rtr-{name(r)}"
				>
					<div class="au-rtr__row">
						<label class="au-rtr__pick"
							><input type="checkbox" bind:group={selected} value={r.unitId} /><span
								class="au-visually-hidden">Select {name(r)}</span
							></label
						>
						<span class="au-rtr__req"
							><span><span class="au-ref">{r.refCode}</span> <strong>{r.title}</strong></span>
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
							{#if r.proposedStatement || r.proposedLimitationIds.length || r.proposedExclusionReason}
								<span class="au-badge au-badge--ai"
									>{r.proposedExclusionReason ? 'Exclusion proposed by AI' : 'Proposed by AI'}</span
								>{/if}
						</span>
						<span class="au-rtr__fixes">
							{#each fixes as f, i (i)}
								{#if f}
									{@const popId = `${fid(r)}-pop-${i}`}
									<span class="au-fix">
										{#if f.href}
											<a
												class="au-fix__btn"
												class:au-fix__btn--ai={f.ai}
												href={f.href}
												aria-label="{f.label}: {name(r)}"
												aria-describedby={popId}><Icon name={f.icon} /></a
											>
										{:else if f.include}
											<form method="POST" action="?/include" use:enhance={done}>
												<input type="hidden" name="unit" value={r.unitId} />
												<button
													class="au-fix__btn"
													type="submit"
													aria-label="{f.label}: {name(r)}"
													aria-describedby={popId}><Icon name={f.icon} /></button
												>
											</form>
										{:else}
											<button
												class="au-fix__btn"
												class:au-fix__btn--ai={f.ai}
												class:au-fix__btn--ev={f.mode === 'add'}
												type="button"
												aria-label="{f.label}: {name(r)}"
												aria-describedby={popId}
												aria-expanded={isOpen && open?.mode === f.mode}
												onclick={() => toggleOpen(r, f.mode!)}><Icon name={f.icon} /></button
											>
										{/if}
										<span class="au-fix__pop" role="tooltip" id={popId}>
											<strong>{f.label}</strong>
											<span class="au-muted">{f.hint}</span>
											<span class="au-fix__preview">{f.preview}</span>
										</span>
									</span>
								{:else}
									<span class="au-fix" aria-hidden="true"></span>
								{/if}
							{/each}
						</span>
					</div>

					{#if isOpen && open}
						<div class="au-rtr__panel" data-testid="panel-{name(r)}">
							{#if open.mode === 'add'}
								{@const card = cardOf(r.unitId)}
								<div class="au-add-ev__split">
									<div class="au-stack">
										{#if card?.finding?.rationale}<div>
												<span class="au-label">Why it is {r.status.label} today</span>
												<p class="au-gap-panel__text">{card.finding.rationale}</p>
											</div>{/if}
										{#if r.openEvidence.length}<div>
												<span class="au-label">Evidence still open</span>
												<ul class="au-evidence-list">
													{#each r.openEvidence as x (x.id)}<li>
															{#if x.refCode}<span class="au-ref">{x.refCode}</span>{/if}
															{x.text} <span class="au-muted">({x.status})</span>
														</li>{/each}
												</ul>
											</div>{/if}
										<div data-testid="notes-on-{name(r)}">
											<span class="au-label">Notes it rests on</span>
											{#if card?.notes?.length}
												<ul class="au-notes-on">
													{#each card.notes as n (n.id)}<li>
															<span class="au-muted"
																>{n.eventTitle ?? 'Event'} · {String(n.at).slice(0, 10)}</span
															>
															<p class="au-gap-panel__text">{n.text}</p>
														</li>{/each}
												</ul>
											{:else}<p class="au-muted">No note mentions {r.refCode} yet.</p>{/if}
										</div>
									</div>
									<AddEvidencePanel
										units={[{ unitId: r.unitId, name: name(r) }]}
										openEvidence={r.openEvidence}
										{noteEvents}
										{received}
										options={mentions}
									/>
								</div>
							{:else if open.mode === 'redraft' && r.revision && r.findingId}
								{@const rv = r.revision}
								{@const proposedCode = rv.proposed.value?.code ?? ''}
								{@const chosenCode = rdValue[r.findingId] ?? proposedCode}
								{@const lines = [
									['Finding', rv.now.value?.label ?? '—', rv.proposed.value?.label ?? '—'],
									['Rationale', rv.now.rationale ?? '—', rv.proposed.rationale ?? '—'],
									['Evidence', rv.now.evidence.join('\n') || '—', rv.proposed.evidence.join('\n') || '—'],
									[
										'Limitations',
										rv.now.limitations.join(', ') || '—',
										rv.proposed.limitations.join(', ') || '—'
									]
								]}
								<form method="POST" action="?/acceptRedraft" class="au-redraft" use:enhance={done}>
									<input type="hidden" name="id" value={r.findingId} />
									<strong>AI redrafted {r.findingCode ?? name(r)} from the new evidence</strong>
									<div class="au-redraft__table" role="table" aria-label="Approved and proposed">
										<span class="au-redraft__head" role="columnheader"></span>
										<span class="au-redraft__head" role="columnheader">Approved now</span>
										<span class="au-redraft__head" role="columnheader">Proposed by AI</span>
										{#each lines as [what, before, after] (what)}
											<span class="au-redraft__what" role="rowheader">{what}</span>
											<span class="au-redraft__now" role="cell">{before}</span>
											<span class="au-redraft__new" role="cell">{after}</span>
										{/each}
									</div>
									<p class="au-muted">
										AI's redraft is where you start. Your conclusion decides: change the value, the rationale
										or the statement to what the evidence shows as you read it.
									</p>
									<div class="au-field">
										<label for="{fid(r)}-rd-v">Your conclusion</label>
										<select
											id="{fid(r)}-rd-v"
											name="finding_value_id"
											value={scale.find((v) => v.code === chosenCode)?.id ?? ''}
											onchange={(ev) => {
												const v = scale.find((x) => x.id === (ev.currentTarget as HTMLSelectElement).value);
												if (v) rdValue[r.findingId!] = v.code;
											}}
										>
											{#each scale as v (v.id)}<option value={v.id}
													>{v.label}{v.code === proposedCode ? ' (AI)' : ''}</option
												>{/each}
										</select>
									</div>
									<div class="au-field">
										<label for="{fid(r)}-rd-ra">Rationale</label>
										<textarea
											id="{fid(r)}-rd-ra"
											name="rationale"
											rows="6"
											defaultValue={rv.proposed.rationale ?? ''}></textarea>
									</div>
									{#if !NO_STATEMENT.includes(chosenCode)}
										<div class="au-field">
											<label for="{fid(r)}-rd-st">Statement for the report</label>
											<textarea
												id="{fid(r)}-rd-st"
												name="statement"
												rows="4"
												defaultValue={rv.proposed.statement ?? rv.now.statement ?? ''}></textarea>
										</div>
									{/if}
									<p class="au-muted">
										Approving replaces the approved finding; the history keeps the approved version.
									</p>
									<div class="au-row au-wrap">
										<button class="au-btn au-btn--primary" type="submit" data-testid="accept-redraft"
											>{chosenCode === proposedCode ? 'Accept and approve' : 'Approve my conclusion'}
											{r.findingCode ?? ''}</button
										>
										<button class="au-btn" type="submit" formaction="?/rejectRedraft" formnovalidate
											>Reject the redraft</button
										>
									</div>
								</form>
							{:else if open.mode === 'statement' && r.findingId}
								<FindingGapPanel
									g={{
										findingId: r.findingId,
										unitId: r.unitId,
										name: `${r.findingCode ?? ''} ${r.refCode}`.trim(),
										gap: 'statement',
										proposedStatement: r.proposedStatement,
										proposedLimitationIds: r.proposedLimitationIds
									}}
									card={cardOf(r.unitId)}
									{limitations}
								/>
							{:else if open.mode === 'decide' && r.findingId}
								{@const card = cardOf(r.unitId)}
								<div class="au-rtr__decide">
									<div class="au-stack">
										{#if card?.finding?.rationale}<div>
												<span class="au-label">Why it is Not verified</span>
												<p class="au-gap-panel__text">{card.finding.rationale}</p>
											</div>{/if}
										{#if r.openEvidence.length}<div>
												<span class="au-label">Evidence still open</span>
												<ul class="au-evidence-list">
													{#each r.openEvidence as x (x.id)}<li>
															<a href="?item=evidence_item:{x.id}" data-sveltekit-reset="false"
																>{#if x.refCode}<span class="au-ref">{x.refCode}</span>
																{/if}{x.text}</a
															> <span class="au-muted">({x.status})</span>
														</li>{/each}
												</ul>
											</div>{/if}
										<AiAction
											action="complete_findings"
											label={r.proposedLimitationIds.length ? 'Suggest again with AI' : 'Name it with AI'}
											testid="ai-name-{name(r)}"
											context={{ gap: 'limitations', unit_id: r.unitId }}
											hint="Picks the limitation that explains it, reusing one that fits, for you to accept."
										/>
									</div>
									<form method="POST" action="?/nameLimitation" class="au-rtr__choice" use:enhance={done}>
										<input type="hidden" name="finding" value={r.findingId} />
										<strong>How should the report treat {name(r)}?</strong>
										<p class="au-muted">
											Not verifiable because of a limitation: it stays in the scope and part 4 lists it.
										</p>
										<LimitationPicker
											id="{fid(r)}-lim"
											limitations={picks}
											suggested={r.proposedLimitationIds}
										/>
										<div class="au-row au-wrap">
											<button class="au-btn au-btn--primary" type="submit">Name the limitation</button>
											{#if r.proposedLimitationIds.length}<button
													class="au-btn au-btn--ghost"
													type="submit"
													formaction="?/reviewGap"
													formnovalidate
													name="verdict"
													value="reject">Reject AI's pick</button
												><input type="hidden" name="id" value={r.findingId} /><input
													type="hidden"
													name="gap"
													value="limitations"
												/>{/if}
											<button
												class="au-btn au-btn--ghost"
												type="button"
												onclick={() => (open = { unitId: r.unitId, mode: 'exclude' })}
												>Exclude it from scope instead</button
											>
										</div>
									</form>
								</div>
							{:else if open.mode === 'exclude'}
								<form method="POST" action="?/exclude" class="au-form" use:enhance={done}>
									<input type="hidden" name="unit" value={r.unitId} />
									<div class="au-field au-wide">
										<label for="{fid(r)}-reason">Why {name(r)} is excluded, as the report will print it</label
										>
										<textarea
											id="{fid(r)}-reason"
											name="reason"
											rows="2"
											required
											defaultValue={r.proposedExclusionReason ?? ''}></textarea>
										<span class="au-muted"
											>Outside the conformity opinion: listed under Exclusions in part 2 and printed as
											Excluded. Reversible.</span
										>
									</div>
									{#if r.openEvidence.length}<label class="au-check-row au-wide"
											><input type="checkbox" name="close_evidence" checked /> Also close its {r.openEvidence
												.length} open evidence as will not be provided</label
										>{/if}
									<div class="au-row au-wrap au-wide">
										<button class="au-btn au-btn--primary" type="submit">Exclude {name(r)} from scope</button>
										{#if r.proposedExclusionReason}<button
												class="au-btn au-btn--ghost"
												type="submit"
												formaction="?/reviewExclusion"
												formnovalidate
												name="verdict"
												value="reject">Reject the proposal</button
											>{/if}
									</div>
								</form>
							{:else if open.mode === 'evidence'}
								<form method="POST" action="?/closeOpen" class="au-form" use:enhance={done}>
									<ul class="au-evidence-list au-wide">
										{#each r.openEvidence as x (x.id)}<li>
												<label class="au-check-row"
													><input type="checkbox" name="item" value={x.id} checked />
													{#if x.refCode}<span class="au-ref">{x.refCode}</span>{/if}
													{x.text} <span class="au-muted">({x.status})</span></label
												>
												<a href="?item=evidence_item:{x.id}" data-sveltekit-reset="false">Open</a>
											</li>{/each}
									</ul>
									<div class="au-field au-wide">
										<label for="{fid(r)}-why">Why it will not be provided</label>
										<input id="{fid(r)}-why" name="reason" required />
									</div>
									<div class="au-row au-wrap au-wide">
										<button class="au-btn au-btn--primary" type="submit">Close as will not be provided</button
										>
										<a class="au-btn au-btn--ghost" href="{base}/run/evidence?status=waiting"
											>Add it on Run, Evidence</a
										>
									</div>
								</form>
							{:else if open.mode === 'propose'}
								<AiAction
									action="propose_findings"
									label="Propose a finding with AI"
									testid="ai-propose-{name(r)}"
									context={{ unit_id: r.unitId }}
									hint="Proposes a finding with its rationale for {name(
										r
									)}, for you to approve on To approve."
								/>
							{/if}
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
