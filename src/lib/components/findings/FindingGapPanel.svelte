<script lang="ts">
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import { formatWhen } from '#lib/format.ts';
	import AiAction from '../ai/AiAction.svelte';
	import { ADVICE, sentences, splitAdvice } from '#lib/domain/advice.ts';

	/**
	 * A finding the report checks list as incomplete (#200): opened right in the check, with tabs for
	 * what to write (the statement, or the limitation of a Not verified finding), the finding, its
	 * evidence and its requirement. AI drafts this one finding's gap; the auditor edits, accepts or rejects.
	 */
	interface Gap {
		findingId: string;
		unitId: string;
		name: string;
		gap: 'statement' | 'limitations' | 'advice';
		proposedStatement: string | null;
		proposedLimitationIds: string[];
		/** For a statement that gives advice (#236): what it says now, and what AI proposes. */
		statement?: string | null;
		recommendation?: string | null;
		proposedRecommendation?: string | null;
	}
	interface Card {
		requirementId: string;
		refCode: string;
		sourceCode: string;
		title: string;
		text: string | null;
		scopeName: string;
		criticality: string;
		evidence: {
			id: string;
			refCode?: string | null;
			eventId?: string | null;
			eventTitle?: string | null;
			eventCode?: string | null;
			text: string;
			status: string;
			links: {
				sufficiency: string;
				status: string;
				artifactId: string;
				artifactTitle: string;
				artifactCode?: string | null;
				locator: string | null;
			}[];
		}[];
		finding: null | {
			value: { label: string; tone: string } | null;
			rationale: string | null;
			evidenceItemIds: string[];
			limitationIds: string[];
			recommendation?: string | null;
			priority?: string | null;
			confidence?: string | null;
			status: string;
			approvedByName: string | null;
			approvedAt: string | null;
			approvedVersion: number | null;
		};
	}
	interface Props {
		g: Gap;
		card: Card | undefined;
		limitations: { id: string; refCode: string; text: string; proposed?: boolean }[];
	}
	let { g, card, limitations }: Props = $props();

	type Tab = 'write' | 'finding' | 'evidence' | 'requirement';
	const tabs = $derived<{ key: Tab; label: string }[]>([
		{
			key: 'write',
			label: g.gap === 'statement' ? 'Statement' : g.gap === 'advice' ? 'Move the advice' : 'Limitation'
		},
		...(card
			? ([
					{ key: 'finding', label: 'Finding' },
					{ key: 'evidence', label: `Evidence (${card.evidence.length})` },
					{ key: 'requirement', label: 'Requirement' }
				] as const)
			: [])
	]);
	let tab = $state<Tab>('write');
	const fid = $derived(`gap-${g.gap}-${g.findingId.slice(0, 8)}`);
	const code = $derived(g.name.split(' ')[0]);
	const f = $derived(card?.finding ?? null);
	const proposed = $derived(
		g.gap === 'limitations' ? g.proposedLimitationIds.length > 0 : !!g.proposedStatement
	);
	// A first split by sentence (#236): the auditor checks both before saving, or takes AI's proposal.
	const split = $derived(splitAdvice(g.statement ?? '', g.recommendation ?? null));
	const adviceStart = $derived(
		g.proposedStatement
			? { statement: g.proposedStatement, recommendation: g.proposedRecommendation ?? '' }
			: split.statement
				? split
				: { statement: g.statement ?? '', recommendation: split.recommendation }
	);
	const parts = $derived(sentences(g.statement ?? '').map((t) => ({ t, advice: ADVICE.test(t) })));
	const engagementId = $derived((page.params as { e?: string }).e ?? null);
	const keep =
		() =>
		async ({ update }: { update: (o?: { reset?: boolean }) => Promise<void> }) =>
			update({ reset: false });
	const TONE: Record<string, string> = {
		ok: 'au-badge--ok',
		info: 'au-badge--info',
		warn: 'au-badge--warn',
		danger: 'au-badge--danger'
	};
	const STATUS: Record<string, string> = {
		received: 'received',
		partial: 'partly received',
		promised: 'promised',
		missing: 'will not be provided',
		planned: 'planned'
	};
	const SUFF: Record<string, string> = {
		supports: 'supports',
		partial: 'partly supports',
		contradicts: 'contradicts'
	};
	// Arrow keys move between the tabs, as a tab list does.
	function onkey(event: KeyboardEvent) {
		const i = tabs.findIndex((t) => t.key === tab);
		const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
		if (!step && event.key !== 'Home' && event.key !== 'End') return;
		event.preventDefault();
		const next =
			event.key === 'Home'
				? 0
				: event.key === 'End'
					? tabs.length - 1
					: (i + step + tabs.length) % tabs.length;
		tab = tabs[next]!.key;
		document.getElementById(`${fid}-tab-${tab}`)?.focus();
	}
</script>

<div class="au-gap-panel">
	<div class="au-tabs" role="tablist" aria-label="{code} in detail" tabindex="-1" onkeydown={onkey}>
		{#each tabs as t (t.key)}
			<button
				class="au-tab"
				type="button"
				role="tab"
				id="{fid}-tab-{t.key}"
				aria-controls="{fid}-panel"
				aria-selected={tab === t.key}
				tabindex={tab === t.key ? 0 : -1}
				onclick={() => (tab = t.key)}>{t.label}</button
			>
		{/each}
	</div>
	<div class="au-gap-panel__body" role="tabpanel" id="{fid}-panel" aria-labelledby="{fid}-tab-{tab}">
		{#if tab === 'write'}
			<form method="POST" action="?/fillGap" class="au-form" use:enhance={keep}>
				<input type="hidden" name="id" value={g.findingId} />
				<input type="hidden" name="gap" value={g.gap} />
				{#if g.gap === 'statement'}
					<div class="au-field au-wide">
						<label for="{fid}-text"
							>Statement of {g.name}{g.proposedStatement ? ' · proposed by AI, not saved yet' : ''}</label
						>
						{#key g.proposedStatement}<textarea
								id="{fid}-text"
								name="statement"
								rows="4"
								defaultValue={g.proposedStatement ?? ''}
								aria-describedby="{fid}-hint"></textarea>{/key}
						<span class="au-muted" id="{fid}-hint"
							>{g.proposedStatement
								? `Drafted by AI from the rationale and the evidence. Edit it if needed, then save it to ${code}. The grade and the approval stay as they are.`
								: `Write the fact found, for the report, then save it to ${code}. The grade and the approval stay as they are.`}</span
						>
					</div>
				{:else if g.gap === 'advice'}
					<div class="au-wide" data-testid="advice-now">
						<span class="au-label">The statement now · advice marked</span>
						<p class="au-gap-panel__text">
							{#each parts as p, i (i)}{i ? ' ' : ''}{#if p.advice}<mark>{p.t}</mark>{:else}{p.t}{/if}{/each}
						</p>
					</div>
					{#key adviceStart}
						<div class="au-field au-wide">
							<label for="{fid}-text"
								>Statement of {g.name}{g.proposedStatement ? ' · proposed by AI, not saved yet' : ''}</label
							>
							<textarea
								id="{fid}-text"
								name="statement"
								rows="3"
								defaultValue={adviceStart.statement}
								aria-describedby="{fid}-hint"></textarea>
							<span class="au-muted" id="{fid}-hint"
								>{g.proposedStatement
									? 'AI rewrote it as the fact found. Edit it if needed.'
									: split.statement
										? 'The marked sentences are moved to the recommendation below. Keep only the fact found here.'
										: 'Every sentence gives advice: rewrite it as the fact found, and move the advice below.'}</span
							>
						</div>
						<div class="au-field au-wide">
							<label for="{fid}-rec">Recommendation of {g.name}</label>
							<textarea
								id="{fid}-rec"
								name="recommendation"
								rows="3"
								defaultValue={adviceStart.recommendation}></textarea>
							<span class="au-muted"
								>What the auditee could do. The owner and the date are left for the auditee’s action plan.</span
							>
						</div>
					{/key}
				{:else}
					<fieldset class="au-field au-wide">
						<legend>Why {g.name} could not be verified</legend>
						{#each limitations as l (l.id)}<label class="au-check-row"
								><input
									type="checkbox"
									name="limitation"
									value={l.id}
									checked={g.proposedLimitationIds.includes(l.id)}
								/>
								{l.refCode}
								{l.text}{l.proposed ? ' (proposed by AI)' : ''}</label
							>{/each}
						{#if !limitations.length}<span class="au-muted"
								>No limitations yet: use Draft with AI, or Name the limitations above.</span
							>{/if}
					</fieldset>
				{/if}
				<div class="au-row au-wrap au-wide">
					<button class="au-btn au-btn--small au-btn--primary" type="submit"
						>{g.gap === 'advice'
							? `Save both to ${code}`
							: g.gap === 'statement'
								? proposed
									? `Save this statement to ${code}`
									: `Save statement to ${code}`
								: proposed
									? 'Accept the limitation'
									: 'Name limitation'}</button
					>
					{#if proposed}
						<button
							class="au-btn au-btn--small au-btn--ghost"
							type="submit"
							formaction="?/reviewGap"
							name="verdict"
							value="reject">{g.gap === 'limitations' ? 'Reject the proposal' : "Discard AI's draft"}</button
						>
					{/if}
					<a
						class="au-btn au-btn--small au-btn--ghost"
						href="?item=finding:{g.findingId}"
						data-sveltekit-reset="false">Open {code}</a
					>
				</div>
			</form>
			<AiAction
				action="complete_findings"
				label={g.gap === 'advice'
					? proposed
						? 'Separate it again with AI'
						: 'Separate it with AI'
					: proposed
						? 'Draft it again with AI'
						: 'Draft with AI'}
				testid="ai-draft-{code}"
				context={{ gap: g.gap, unit_id: g.unitId }}
				hint={g.gap === 'advice'
					? `Rewrites the statement of ${code} as the fact found and moves the advice to the recommendation, for you to edit or accept.`
					: g.gap === 'statement'
						? `Drafts the statement of ${code} from its rationale and evidence, for you to edit or accept.`
						: `Names the limitation that explains ${code}, for you to accept.`}
			/>
		{:else if tab === 'finding' && f}
			<p>
				{#if f.value}<span class="au-badge {TONE[f.value.tone] ?? ''}">{f.value.label}</span>{/if}
				{#if f.confidence}<span class="au-muted">Confidence: {f.confidence}</span>{/if}
			</p>
			<h4 class="au-gap-panel__label">Rationale</h4>
			<p class="au-gap-panel__text">{f.rationale || '—'}</p>
			{#if f.recommendation}<h4 class="au-gap-panel__label">Recommendation</h4>
				<p>{f.recommendation}</p>{/if}
			{#if f.priority}<p class="au-muted">Priority: {f.priority}</p>{/if}
			{#if f.limitationIds.length}<p class="au-muted">
					Not verified because of: {limitations
						.filter((l) => f.limitationIds.includes(l.id))
						.map((l) => `${l.refCode} ${l.text}`)
						.join('; ')}
				</p>{/if}
			<p class="au-muted">
				{#if f.status === 'approved'}Approved by {f.approvedByName ?? 'someone'}{f.approvedAt
						? `, ${formatWhen(f.approvedAt)}`
						: ''}, version {f.approvedVersion}.{:else}Draft, not approved yet.{/if}
			</p>
		{:else if tab === 'evidence' && card}
			{#if !card.evidence.length}<p class="au-muted">No evidence planned for this requirement.</p>{/if}
			<ul class="au-evidence-list">
				{#each card.evidence as x (x.id)}
					{@const relied = !!f && (!f.evidenceItemIds.length || f.evidenceItemIds.includes(x.id))}
					<li>
						<a href="?item=evidence_item:{x.id}" data-sveltekit-reset="false"
							>{#if x.refCode}<span class="au-ref">{x.refCode}</span>
							{/if}{x.text}</a
						>
						<span class="au-muted">({STATUS[x.status] ?? x.status})</span>
						{#if relied && f}<span class="au-badge au-badge--info">Relied on</span>{/if}
						{#if x.eventId && engagementId}<br /><span class="au-muted"
								>At <a href="/e/{engagementId}/run/events/{x.eventId}"
									>{x.eventCode ? `${x.eventCode} ` : ''}{x.eventTitle ?? 'the event'}</a
								></span
							>{/if}
						{#each x.links as l, i (i)}<br /><span class="au-muted"
								><a href="?item=artifact:{l.artifactId}" data-sveltekit-reset="false"
									>{l.artifactCode ? `${l.artifactCode} ` : ''}{l.artifactTitle}</a
								>{l.locator ? `, ${l.locator}` : ''}: {SUFF[l.sufficiency] ?? l.sufficiency}{l.status ===
								'proposed'
									? ' (proposed)'
									: ''}</span
							>{/each}
					</li>
				{/each}
			</ul>
		{:else if tab === 'requirement' && card}
			<p>
				<span class="au-ref">{card.sourceCode} {card.refCode}</span>
				<strong>{card.title}</strong>
			</p>
			{#if card.text}<p class="au-gap-panel__text">{card.text}</p>{/if}
			<p class="au-muted">Scope: {card.scopeName} · Criticality: {card.criticality}</p>
			<a
				class="au-btn au-btn--small au-btn--ghost"
				href="?item=requirement:{card.requirementId}"
				data-sveltekit-reset="false">Open the requirement</a
			>
		{/if}
	</div>
</div>
