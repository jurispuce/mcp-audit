<script lang="ts">
	import { enhance } from '$app/forms';
	import AiAction from '../ai/AiAction.svelte';
	import AddEvidencePanel from './AddEvidencePanel.svelte';
	import FindingGapPanel from './FindingGapPanel.svelte';
	import LimitationPicker from './LimitationPicker.svelte';
	import RedraftReview from './RedraftReview.svelte';
	import GapProposalReview from './GapProposalReview.svelte';
	import { EDIT_MODE, proposalOf, type Mode, type Row } from './requirement-fixes';

	/**
	 * What a fix opens (#201, #206, #225): under the requirement's row on Conclusions, or on its own page.
	 */
	interface Props {
		r: Row;
		mode: Mode;
		name: string;
		idBase: string;
		base: string;
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		card: any;
		limitations: { id: string; refCode: string; text: string; reason: string | null; proposed: boolean }[];
		picks: {
			id: string;
			refCode: string;
			text: string;
			reason: string | null;
			proposed: boolean;
			used: number;
		}[];
		noteEvents: { id: string; title: string; date: string | null; code: string | null }[];
		received: { id: string; code: string | null; name: string; receivedAt: string }[];
		mentions: Parameters<typeof AddEvidencePanel>[1]['options'];
		scale: { id: string; code: string; label: string }[];
		onclose: () => void;
		onmode: (mode: Mode) => void;
	}
	let {
		r,
		mode,
		name,
		idBase,
		base,
		card,
		limitations,
		picks,
		noteEvents,
		received,
		mentions,
		scale,
		onclose,
		onmode
	}: Props = $props();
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
			if (result.type === 'success') onclose();
		};
</script>

{#if mode === 'add'}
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
			<div data-testid="notes-on-{name}">
				<span class="au-label">Notes it rests on</span>
				{#if card?.notes?.length}
					<ul class="au-notes-on">
						{#each card.notes as n (n.id)}<li>
								<span class="au-muted">{n.eventTitle ?? 'Event'} · {String(n.at).slice(0, 10)}</span>
								<p class="au-gap-panel__text">{n.text}</p>
							</li>{/each}
					</ul>
				{:else}<p class="au-muted">No note mentions {r.refCode} yet.</p>{/if}
			</div>
		</div>
		<AddEvidencePanel
			units={[{ unitId: r.unitId, name: name }]}
			openEvidence={r.openEvidence}
			{noteEvents}
			{received}
			options={mentions}
		/>
	</div>
{:else if mode === 'redraft' && r.revision && r.findingId}
	<RedraftReview
		findingId={r.findingId}
		unitId={r.unitId}
		findingCode={r.findingCode}
		{name}
		revision={r.revision}
		{scale}
		{idBase}
		ondone={onclose}
	/>
{:else if mode === 'statement' && r.findingId}
	<FindingGapPanel
		g={{
			findingId: r.findingId,
			unitId: r.unitId,
			name: `${r.findingCode ?? ''} ${r.refCode}`.trim(),
			gap: 'statement',
			proposedStatement: r.proposedStatement,
			proposedLimitationIds: r.proposedLimitationIds
		}}
		{card}
		{limitations}
	/>
{:else if mode === 'review' && r.findingId && proposalOf(r)}
	{@const gap = proposalOf(r)!}
	<GapProposalReview
		{gap}
		findingId={r.findingId}
		findingCode={r.findingCode}
		{name}
		statement={r.statement}
		recommendation={r.recommendation}
		proposedStatement={r.proposedStatement}
		proposedRecommendation={r.proposedRecommendation}
		limitationIds={r.limitationIds}
		proposedLimitationIds={r.proposedLimitationIds}
		{limitations}
		onedit={() => onmode(EDIT_MODE[gap])}
		ondone={onclose}
	/>
{:else if mode === 'advice' && r.findingId}
	<FindingGapPanel
		g={{
			findingId: r.findingId,
			unitId: r.unitId,
			name: `${r.findingCode ?? ''} ${r.refCode}`.trim(),
			gap: 'advice',
			proposedStatement: r.proposedStatement,
			proposedRecommendation: r.proposedRecommendation,
			statement: r.statement,
			recommendation: r.recommendation,
			proposedLimitationIds: r.proposedLimitationIds
		}}
		{card}
		{limitations}
	/>
{:else if mode === 'decide' && r.findingId}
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
				testid="ai-name-{name}"
				context={{ gap: 'limitations', unit_id: r.unitId }}
				hint="Picks the limitation that explains it, reusing one that fits, for you to accept."
			/>
		</div>
		<form method="POST" action="?/nameLimitation" class="au-rtr__choice" use:enhance={done}>
			<input type="hidden" name="finding" value={r.findingId} />
			<strong>How should the report treat {name}?</strong>
			<p class="au-muted">
				Not verifiable because of a limitation: it stays in the scope and part 4 lists it.
			</p>
			<LimitationPicker id="{idBase}-lim" limitations={picks} suggested={r.proposedLimitationIds} />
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
				<button class="au-btn au-btn--ghost" type="button" onclick={() => onmode('exclude')}
					>Exclude it from scope instead</button
				>
			</div>
		</form>
	</div>
{:else if mode === 'exclude'}
	<form method="POST" action="?/exclude" class="au-form" use:enhance={done}>
		<input type="hidden" name="unit" value={r.unitId} />
		<div class="au-field au-wide">
			<label for="{idBase}-reason">Why {name} is excluded, as the report will print it</label>
			<textarea
				id="{idBase}-reason"
				name="reason"
				rows="2"
				required
				defaultValue={r.proposedExclusionReason ?? ''}></textarea>
			<span class="au-muted"
				>Outside the conformity opinion: listed under Exclusions in part 2 and printed as Excluded.
				Reversible.</span
			>
		</div>
		{#if r.openEvidence.length}<label class="au-check-row au-wide"
				><input type="checkbox" name="close_evidence" checked /> Also close its {r.openEvidence.length} open evidence
				as will not be provided</label
			>{/if}
		<div class="au-row au-wrap au-wide">
			<button class="au-btn au-btn--primary" type="submit">Exclude {name} from scope</button>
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
{:else if mode === 'evidence'}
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
			<label for="{idBase}-why">Why it will not be provided</label>
			<input id="{idBase}-why" name="reason" required />
		</div>
		<div class="au-row au-wrap au-wide">
			<button class="au-btn au-btn--primary" type="submit">Close as will not be provided</button>
			<a class="au-btn au-btn--ghost" href="{base}/run/evidence?status=waiting">Add it on Run, Evidence</a>
		</div>
	</form>
{:else if mode === 'propose'}
	<AiAction
		action="propose_findings"
		label="Propose a finding with AI"
		testid="ai-propose-{name}"
		context={{ unit_id: r.unitId }}
		hint="Proposes a finding with its rationale for {name}, for you to approve on To approve."
	/>
{/if}
