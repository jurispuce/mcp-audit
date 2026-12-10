<script lang="ts">
	import { enhance } from '$app/forms';
	import { formatWhen } from '#lib/format.ts';
	import AiAction from '../ai/AiAction.svelte';
	import { page } from '$app/state';
	import FindingEvidenceForm from './FindingEvidenceForm.svelte';

	/**
	 * One assessment unit: requirement and scope, the evidence and what it showed, the auditee's own
	 * rules, suspected issues (auditor only), and the finding with its state and actions.
	 */
	interface ScaleValue {
		id: string;
		code?: string;
		label: string;
		tone: string;
		isNonconformity: boolean;
	}
	interface Card {
		unitId: string;
		refCode: string;
		sourceCode: string;
		title: string;
		scopeName: string;
		criticality: string;
		evidence: {
			id: string;
			refCode?: string;
			eventId?: string;
			eventTitle?: string | null;
			eventCode?: string | null;
			text: string;
			status: string;
			links: {
				sufficiency: string;
				status: string;
				artifactId?: string;
				artifactTitle: string;
				artifactCode?: string | null;
				locator: string | null;
			}[];
		}[];
		evidenceSummary: {
			total: number;
			received: number;
			partial: number;
			promised: number;
			missing: number;
			planned: number;
			contradicts: number;
		};
		internalRules: { id: string; refCode: string; title: string; coverage: string | null }[];
		suspectedIssues: { id: string; text: string }[];
		dismissedIssues?: {
			id: string;
			text: string;
			resolutionReason: string | null;
			resolvedBy: string | null;
		}[];
		finding: null | {
			id: string;
			value: ScaleValue | null;
			rationale: string | null;
			evidenceItemIds: string[];
			limitationIds?: string[];
			refCode?: string | null;
			statement?: string | null;
			/** What AI drafted for an empty statement (#194). */
			proposedStatement?: string | null;
			recommendation?: string | null;
			priority?: string | null;
			confidence: string | null;
			status: 'proposed' | 'draft' | 'approved';
			approvedByName: string | null;
			approvedAt: string | null;
			approvedVersion: number | null;
			version: number;
		};
	}
	interface Props {
		card: Card;
		scale: ScaleValue[];
		multipleScopes: boolean;
		error?: { message?: string; fields?: Record<string, string>; values?: Record<string, string> } | null;
		/** The selection bar's form id, when findings can be selected to review together (#151). */
		selectForm?: string;
		selected?: string[];
		/** The engagement's limitations, for a Not verified finding to name (#162). */
		limitations?: { id: string; refCode: string; text: string }[];
		/** What a note added as evidence can reference (#181). */
		mentions?: {
			type: 'requirement' | 'internal_requirement' | 'artifact' | 'person' | 'evidence_item';
			id: string;
			label: string;
			hint: string;
		}[];
	}
	let {
		card,
		scale,
		multipleScopes,
		error = null,
		selectForm,
		selected = $bindable([]),
		limitations = [],
		mentions = []
	}: Props = $props();
	const f = $derived(card.finding);
	const TONE: Record<string, string> = {
		ok: 'au-badge--ok',
		info: 'au-badge--info',
		warn: 'au-badge--warn',
		danger: 'au-badge--danger',
		neutral: ''
	};
	const STATUS: Record<string, string> = {
		received: 'received',
		partial: 'partly received',
		promised: 'promised',
		missing: 'missing',
		planned: 'planned'
	};
	const SUFF: Record<string, string> = {
		supports: 'supports',
		partial: 'partly supports',
		contradicts: 'contradicts'
	};
	const s = $derived(card.evidenceSummary);
	const summary = $derived(
		s.total
			? [
					`${s.received} of ${s.total} received`,
					s.partial && `${s.partial} partly`,
					s.promised && `${s.promised} promised`,
					s.missing && `${s.missing} missing`,
					s.contradicts && `${s.contradicts} contradicting`
				]
					.filter(Boolean)
					.join(', ')
			: 'No evidence planned'
	);
	const v = $derived(error?.values ?? null);
	const keep =
		() =>
		async ({ update }: { update: (o?: { reset?: boolean }) => Promise<void> }) =>
			update({ reset: false });
	const id = $derived(`u-${card.unitId.slice(0, 8)}`);
	const engagementId = $derived((page.params as { e?: string }).e ?? null);
	// The priority to propose (#163): from the finding and the requirement's criticality; none for a
	// conformity or Not verified.
	const suggested = $derived.by(() => {
		const code = scale.find((x) => x.id === chosen)?.code;
		if (!code || ['na', 'c', 'cp', 'cn'].includes(code)) return null;
		if (code === 'major' || card.criticality === 'high') return 'high';
		if (code === 'ofi' && card.criticality === 'low') return 'low';
		return 'medium';
	});
	// The value chosen in the dropdown, saved or not: Reword with AI rewrites the rationale for it (#151).
	let chosen = $derived(v?.finding_value_id ?? f?.value?.id ?? '');
	// The rationale reads in full: the field grows with its text (and field-sizing does it live).
	const why = $derived(v?.rationale ?? f?.rationale ?? '');
	const whyRows = $derived(
		Math.min(
			30,
			Math.max(5, why.split('\n').reduce((n, line) => n + Math.max(1, Math.ceil(line.length / 90)), 0) + 1)
		)
	);
</script>

<article
	class="au-item au-finding"
	class:au-item--proposed={f?.status === 'proposed'}
	class:au-item--locked={f?.status === 'approved'}
	id="unit-{card.unitId}"
	data-testid="unit-{card.refCode}{multipleScopes ? ` @ ${card.scopeName}` : ''}"
	data-state={f?.status ?? 'none'}
>
	<div class="au-item__head">
		<div>
			<span class="au-ref"
				>{f?.refCode ? `${f.refCode} · ` : ''}{card.refCode} · {card.sourceCode}{multipleScopes
					? ` · ${card.scopeName}`
					: ''} ·
				<span class="au-crit au-crit--{card.criticality}">{card.criticality}</span></span
			>
			<h3 class="au-item__title">{card.title}</h3>
		</div>
		<span class="au-row">
			{#if f?.value}<span class="au-badge {TONE[f.value.tone] ?? ''}" data-testid="finding-value"
					>{f.value.label}</span
				>{/if}
			<span
				class="au-badge {f?.status === 'approved'
					? 'au-badge--ok'
					: f?.status === 'proposed'
						? 'au-badge--ai'
						: ''}"
				data-testid="finding-status"
				>{f
					? f.status === 'approved'
						? 'Conclusion'
						: f.status === 'proposed'
							? 'Proposed by AI'
							: 'Draft'
					: 'No finding'}</span
			>
		</span>
	</div>

	<!-- The evidence behind this finding (#182): each item, document and meeting opens in one click. -->
	<details data-testid="finding-evidence">
		<summary>Evidence: {summary}</summary>
		{#if card.evidence.length === 0}<p class="au-muted">No planned evidence yet. Add evidence below.</p>{/if}
		<ul class="au-evidence-list">
			{#each card.evidence as x (x.id)}
				{@const relied = !!f && (!f.evidenceItemIds.length || f.evidenceItemIds.includes(x.id))}
				<li>
					<a href="?item=evidence_item:{x.id}" data-sveltekit-reset="false"
						>{#if x.refCode}<span class="au-ref">{x.refCode}</span>
						{/if}{x.text}</a
					>
					<span class="au-muted">({STATUS[x.status]})</span>
					{#if relied && f}<span class="au-badge au-badge--info">Relied on</span>{/if}
					{#if x.eventId && engagementId}<br /><span class="au-muted"
							>At <a href="/e/{engagementId}/run/events/{x.eventId}"
								>{x.eventCode ? `${x.eventCode} ` : ''}{x.eventTitle ?? 'the event'}</a
							></span
						>{/if}
					{#each x.links as l, i (i)}<br /><span class="au-muted"
							><a href="?item=artifact:{l.artifactId}" data-sveltekit-reset="false"
								>{l.artifactCode ? `${l.artifactCode} ` : ''}{l.artifactTitle}</a
							>{l.locator ? `, ${l.locator}` : ''}: {SUFF[l.sufficiency]}{l.status === 'proposed'
								? ' (proposed)'
								: ''}</span
						>{/each}
				</li>
			{/each}
		</ul>
	</details>
	{#if card.internalRules.length}
		<p class="au-muted">
			Internal rules: {card.internalRules
				.map((r) => `${r.refCode} ${r.title}${r.coverage ? ` (${r.coverage})` : ''}`)
				.join('; ')}
		</p>
	{/if}
	{#if card.suspectedIssues.length}
		<div class="au-alert au-alert--warn" data-testid="suspected-issues">
			<p class="au-alert__title">
				Suspected {card.suspectedIssues.length === 1 ? 'issue' : 'issues'} (auditor only)
			</p>
			<ul>
				{#each card.suspectedIssues as n (n.id)}<li>{n.text}</li>{/each}
			</ul>
		</div>
	{/if}
	{#if card.dismissedIssues?.length}
		<details class="au-muted" data-testid="dismissed-issues">
			<summary>
				{card.dismissedIssues.length} suspected {card.dismissedIssues.length === 1 ? 'issue' : 'issues'} dismissed
				as false positive
			</summary>
			<ul>
				{#each card.dismissedIssues as n (n.id)}<li>
						{n.text} <em>False positive{n.resolvedBy ? ` (${n.resolvedBy})` : ''}: {n.resolutionReason}</em>
					</li>{/each}
			</ul>
		</details>
	{/if}

	{#if f?.status === 'approved'}
		{#if f.statement}<p><strong>{f.statement}</strong></p>
		{:else if f.value?.code && !['c', 'cp', 'cn', 'na'].includes(f.value.code)}
			<!-- Approved before statements were asked for (#194): added without reopening. -->
			<form method="POST" action="?/fillGap" class="au-form" use:enhance={keep} data-testid="add-statement">
				<input type="hidden" name="id" value={f.id} /><input type="hidden" name="gap" value="statement" />
				<div class="au-field au-wide">
					<label for="{id}-add-statement"
						>{f.proposedStatement
							? 'Statement proposed by AI · not saved yet'
							: 'Statement · none yet'}</label
					>
					{#key f.proposedStatement}<textarea
							id="{id}-add-statement"
							name="statement"
							rows="2"
							defaultValue={f.proposedStatement ?? ''}
							aria-describedby="{id}-add-statement-hint"></textarea>{/key}
					<span class="au-muted" id="{id}-add-statement-hint"
						>{f.proposedStatement
							? `Drafted by AI from the rationale. Edit it if needed, then save it to ${f.refCode ?? 'the finding'}. The grade and the approval stay as they are.`
							: `Write the fact found, for the report, then save it to ${f.refCode ?? 'the finding'}. The grade and the approval stay as they are.`}</span
					>
				</div>
				<div class="au-row au-wrap au-wide">
					<button class="au-btn au-btn--small au-btn--primary" type="submit"
						>{f.proposedStatement ? 'Save this statement to' : 'Save statement to'}
						{f.refCode ?? 'the finding'}</button
					>
					{#if f.proposedStatement}<button
							class="au-btn au-btn--small au-btn--ghost"
							type="submit"
							formaction="?/reviewGap"
							name="verdict"
							value="reject">Discard AI's draft</button
						>{/if}
					<AiAction
						action="complete_findings"
						label={f.proposedStatement ? 'Draft again with AI' : 'Draft it with AI'}
						testid="ai-statement"
						context={{ gap: 'statement', unit_id: card.unitId }}
					/>
				</div>
			</form>
		{/if}
		<p>{f.rationale ?? ''}</p>
		{#if f.recommendation}<p class="au-muted">Recommendation: {f.recommendation}</p>{/if}
		{#if f.priority}<p class="au-muted">Priority: {f.priority}</p>{/if}
		{#if f.limitationIds?.length}
			<p class="au-muted" data-testid="finding-limitation-refs">
				Not verified because of: {limitations
					.filter((l) => f.limitationIds?.includes(l.id))
					.map((l) => `${l.refCode} ${l.text}`)
					.join('; ')}
			</p>
		{/if}
		<p class="au-muted">
			Approved by {f.approvedByName ?? 'someone'}{f.approvedAt ? `, ${formatWhen(f.approvedAt)}` : ''},
			version {f.approvedVersion}. Locked.
		</p>
		<div class="au-row">
			<form method="POST" action="?/reopen" use:enhance={keep}>
				<input type="hidden" name="id" value={f.id} /><button
					class="au-btn au-btn--small"
					type="submit"
					aria-label="Reopen {card.refCode}">Reopen</button
				>
			</form>
			<a
				class="au-btn au-btn--small au-btn--ghost"
				href="?item=finding:{f.id}&tab=history"
				data-sveltekit-reset="false">History</a
			>
		</div>
	{:else}
		{#if error?.message}<div class="au-alert au-alert--danger" role="alert">{error.message}</div>{/if}
		<form id="{id}-form" method="POST" action="?/save" class="au-finding__form" use:enhance={keep}>
			<input type="hidden" name="unit" value={card.unitId} />
			{#if f}<input type="hidden" name="base_version" value={f.version} />{/if}
			<div class="au-finding__value">
				<div class="au-field">
					<label for="{id}-value">Finding</label>
					<select
						id="{id}-value"
						name="finding_value_id"
						value={chosen}
						onchange={(ev) => (chosen = ev.currentTarget.value)}
					>
						<option value="">Not decided</option>
						{#each scale as sv (sv.id)}<option value={sv.id}>{sv.label}</option>{/each}
					</select>
				</div>
				<AiAction
					action="propose_findings"
					label="Reword with AI"
					testid="ai-reword"
					context={{ unit_id: card.unitId, value_id: chosen || undefined }}
					validate={() => (chosen ? null : 'Choose a finding value first.')}
				/>
			</div>
			<!-- After a save the text fields start again from the stored finding; the AI button keeps its run. -->
			{#key `${f?.version ?? 0}`}
				<div class="au-field">
					<label for="{id}-statement">Statement</label>
					<textarea
						id="{id}-statement"
						name="statement"
						rows="2"
						defaultValue={v?.statement ?? f?.statement ?? ''}
						aria-describedby="{id}-statement-hint"></textarea>
					<span class="au-muted" id="{id}-statement-hint"
						>The fact found, so the auditee can act on it and another auditor can check it.</span
					>
				</div>
				<div class="au-field">
					<label for="{id}-why">Rationale</label>
					<textarea id="{id}-why" class="au-finding__why" name="rationale" rows={whyRows} defaultValue={why}
					></textarea>
				</div>
				<div class="au-field">
					<label for="{id}-rec">Recommendation (optional)</label>
					<textarea
						id="{id}-rec"
						name="recommendation"
						rows="2"
						defaultValue={v?.recommendation ?? f?.recommendation ?? ''}></textarea>
				</div>
				{#if suggested}
					<div class="au-field au-finding__priority">
						<label for="{id}-priority">Priority</label>
						<select id="{id}-priority" name="priority">
							{#each ['high', 'medium', 'low'] as p (p)}
								<option value={p} selected={(v?.priority || f?.priority || suggested) === p}
									>{p.replace(/^./, (c) => c.toUpperCase())}{!f?.priority && p === suggested
										? ' (suggested)'
										: ''}</option
								>
							{/each}
						</select>
						<span class="au-muted">How soon to act: a scale of its own beside the finding.</span>
					</div>
				{/if}
				{#if scale.find((x) => x.id === chosen)?.code === 'na'}
					<fieldset class="au-stack" data-testid="finding-limitations">
						<legend>Why it could not be verified</legend>
						{#each limitations as l (l.id)}
							<label class="au-check-row"
								><input
									type="checkbox"
									name="limitation"
									value={l.id}
									checked={(v ? (v.limitations ?? '').split(',') : (f?.limitationIds ?? [])).includes(l.id)}
								/>
								{l.refCode}
								{l.text}</label
							>
						{:else}
							<p class="au-muted">
								No limitation yet. Approving makes one from this finding; or add one on Findings, Limitations.
							</p>
						{/each}
					</fieldset>
				{/if}
				{#if card.evidence.length}
					<fieldset class="au-stack">
						<legend>Evidence relied on</legend>
						{#each card.evidence as x (x.id)}
							<label class="au-check-row"
								><input
									type="checkbox"
									name="evidence"
									value={x.id}
									checked={(v ? (v.evidence ?? '').split(',') : (f?.evidenceItemIds ?? [])).includes(x.id)}
								/>
								{x.text}</label
							>
						{/each}
					</fieldset>
				{/if}
			{/key}
			<div class="au-row au-wrap">
				<button class="au-btn" type="submit">Save draft</button>
				{#if f && f.status !== 'proposed'}<a
						class="au-btn au-btn--small au-btn--ghost"
						href="?item=finding:{f.id}&tab=comments"
						data-sveltekit-reset="false">Comments and history</a
					>{/if}
			</div>
		</form>
		<!-- Evidence the auditor adds while deciding (#179); Reword with AI reads it. -->
		<FindingEvidenceForm
			unitId={card.unitId}
			refCode={card.refCode}
			evidence={card.evidence.map((x) => ({ id: x.id, text: x.text }))}
			options={mentions}
		/>
		<div class="au-row au-wrap au-finding__actions">
			{#if selectForm && f}
				<label class="au-check-row au-select">
					<input
						type="checkbox"
						form={selectForm}
						name="ids"
						value={f.id}
						bind:group={selected}
						aria-label="Select {card.refCode}"
					/>
					Select
				</label>
			{/if}
			{#if f?.status === 'proposed'}
				<!-- Accept as draft, with Accept and approve in its menu (#155). Approving takes the card's form,
				     so changes made on the card are saved first and what is approved is what is shown. -->
				<span class="au-splitbtn">
					<form method="POST" action="?/accept" use:enhance={keep}>
						<input type="hidden" name="id" value={f.id} /><button
							class="au-btn au-btn--primary au-btn--small"
							type="submit"
							aria-label="Accept proposal for {card.refCode}">Accept as draft</button
						>
					</form>
					<details class="au-splitbtn__more">
						<summary
							class="au-btn au-btn--primary au-btn--small"
							aria-label="More ways to accept {card.refCode}"><span aria-hidden="true">▾</span></summary
						>
						<div class="au-splitbtn__menu">
							<button
								class="au-btn au-btn--small au-btn--ghost"
								type="submit"
								form="{id}-form"
								formaction="?/saveAndApprove"
								disabled={!chosen}
								aria-label="Accept and approve {card.refCode}">Accept and approve</button
							>
						</div>
					</details>
				</span>
				<form method="POST" action="?/reject" use:enhance={keep}>
					<input type="hidden" name="id" value={f.id} /><button
						class="au-btn au-btn--ghost au-btn--small"
						type="submit"
						aria-label="Reject proposal for {card.refCode}">Reject proposal</button
					>
				</form>
			{:else if f?.status === 'draft'}
				<!-- Approves what the card shows: unsaved changes are saved first (#155). -->
				<button
					class="au-btn au-btn--primary"
					type="submit"
					form="{id}-form"
					formaction="?/saveAndApprove"
					disabled={!chosen}
					aria-label="Approve {card.refCode}">Approve</button
				>
			{/if}
		</div>
	{/if}
</article>
