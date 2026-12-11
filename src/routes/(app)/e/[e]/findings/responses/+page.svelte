<script lang="ts">
	import { page } from '$app/state';
	import { enhance } from '$app/forms';
	import FormMessage from '#lib/components/FormMessage.svelte';
	import AiAction from '#lib/components/ai/AiAction.svelte';

	let { data, form } = $props();
	type Result = { message?: string; success?: string; finding?: string; values?: Record<string, string> };
	const result = $derived((form ?? null) as Result | null);
	const keep = () => {
		return async ({ update }: { update: (o?: { reset?: boolean }) => Promise<void> }) => {
			await update({ reset: false });
		};
	};
	let doc = $state('');
	const answered = $derived(data.items.filter((i) => i.answer && !i.answer.proposed).length);
</script>

<svelte:head><title>Action plan · Findings · {page.data.instance}</title></svelte:head>

<FormMessage form={result} />
<p class="au-muted">
	Each approved non-conformity, with the auditee's answer: accepted or disputed, the correction, the root
	cause, the corrective action, the owner and the due date. The report's action plan shows them, and the next
	version is issued on <a href="/e/{data.engagement.id}/findings/report#versions">Report</a>. {answered} of {data
		.items.length} answered.
</p>

{#if data.items.length && data.documents.length}
	<section class="au-item" aria-labelledby="read-title">
		<h2 class="au-section__title" id="read-title">Read a filled-in plan</h2>
		<div class="au-field">
			<label for="plan-doc">The auditee's filled-in plan (uploaded as a document)</label>
			<select id="plan-doc" bind:value={doc}>
				<option value="">Choose the document</option>
				{#each data.documents as d (d.id)}<option value={d.id}>{d.name}</option>{/each}
			</select>
		</div>
		<AiAction
			action="read_responses"
			label="Read the answers with AI"
			context={{ artifact_id: doc || undefined }}
			validate={() => (doc ? null : 'Choose the filled-in plan first.')}
			hint="Records each answer the document gives as written, as a proposal for you to accept."
		/>
	</section>
{/if}

{#if data.items.some((i) => i.answer && !i.answer.proposed)}
	<AiAction
		action="review_responses"
		label="Review the answers with AI"
		hint="Comments on each answer: whether the root cause and action hold up, owner and date, and a dispute. Changes nothing."
	/>
{/if}

{#if data.items.length === 0}
	<div class="au-empty"><p>No approved non-conformity, so nothing for the auditee to answer.</p></div>
{:else}
	<ul class="au-list" aria-label="Action plan">
		{#each data.items as it (it.findingId)}
			{@const a = it.answer}
			{@const v = result?.finding === it.findingId ? result.values : undefined}
			<li class="au-item" class:au-item--proposed={a?.proposed} data-testid="answer-{it.refCode}">
				<span class="au-ref">{it.refCode} · {it.grade}</span>
				<h3 class="au-item__title">{it.requirement}</h3>
				<p>{it.statement}</p>
				{#if a?.proposed}
					<div class="au-row au-wrap">
						<span class="au-badge au-badge--ai">Read by AI</span>
						<form method="POST" action="?/accept" use:enhance={keep}>
							<input type="hidden" name="id" value={a.id} />
							<button
								class="au-btn au-btn--small au-btn--primary"
								type="submit"
								aria-label="Accept the answer to {it.refCode}">Accept</button
							>
						</form>
						<form method="POST" action="?/reject" use:enhance={keep}>
							<input type="hidden" name="id" value={a.id} />
							<button
								class="au-btn au-btn--small au-btn--ghost"
								type="submit"
								aria-label="Reject the answer to {it.refCode}">Reject</button
							>
						</form>
					</div>
				{/if}
				<form method="POST" action="?/record" class="au-form" use:enhance={keep}>
					<input type="hidden" name="finding" value={it.findingId} />
					<div class="au-field">
						<label for="d-{it.findingId}">The auditee</label>
						<select id="d-{it.findingId}" name="decision">
							<option value="accepted" selected={(v?.decision ?? a?.decision) !== 'disputed'}
								>Accepts it</option
							>
							<option value="disputed" selected={(v?.decision ?? a?.decision) === 'disputed'}
								>Disputes it</option
							>
						</select>
					</div>
					<div class="au-field">
						<label for="rcv-{it.findingId}">Received on</label>
						<input
							id="rcv-{it.findingId}"
							name="received_on"
							type="date"
							value={v?.received_on ?? a?.receivedOn ?? ''}
						/>
					</div>
					{#each [['dispute_reason', 'Why disputed', a?.disputeReason], ['correction', 'Correction', a?.correction], ['root_cause', 'Root cause', a?.rootCause], ['action', 'Corrective action', a?.action]] as [k, label, val] (k)}
						<div class="au-field au-wide">
							<label for="{k}-{it.findingId}">{label}</label>
							<textarea id="{k}-{it.findingId}" name={k} rows="2" defaultValue={v?.[k as string] ?? val ?? ''}
							></textarea>
						</div>
					{/each}
					<div class="au-field">
						<label for="o-{it.findingId}">Owner</label>
						<input id="o-{it.findingId}" name="owner" value={v?.owner ?? a?.owner ?? ''} />
					</div>
					<div class="au-field">
						<label for="due-{it.findingId}">Due date</label>
						<input
							id="due-{it.findingId}"
							name="due_date"
							type="date"
							value={v?.due_date ?? a?.dueDate ?? ''}
						/>
					</div>
					<div class="au-wide">
						<button class="au-btn au-btn--small" type="submit" aria-label="Save the answer to {it.refCode}"
							>Save the answer</button
						>
					</div>
				</form>
				{#if a && !a.proposed && a.decision === 'disputed'}
					{#if a.disputeOutcome}
						<p class="au-muted" data-testid="dispute-{it.refCode}">
							Grade {a.disputeOutcome === 'upheld' ? 'upheld' : 'changed'}: {a.disputeNote}
						</p>
					{:else}
						<form method="POST" action="?/settle" class="au-form au-item" use:enhance={keep}>
							<input type="hidden" name="finding" value={it.findingId} />
							<div class="au-field">
								<label for="out-{it.findingId}">The grade</label>
								<select id="out-{it.findingId}" name="outcome">
									<option value="upheld">Stands</option>
									<option value="changed">Changes to</option>
								</select>
							</div>
							<div class="au-field">
								<label for="nv-{it.findingId}">New value (when it changes)</label>
								<select id="nv-{it.findingId}" name="value">
									<option value="">—</option>
									{#each data.scale.filter((s) => s.id !== it.valueId) as s (s.id)}<option value={s.id}
											>{s.label}</option
										>{/each}
								</select>
							</div>
							<div class="au-field au-wide">
								<label for="why-{it.findingId}">Reason</label>
								<textarea id="why-{it.findingId}" name="reason" rows="2"></textarea>
							</div>
							<div class="au-wide">
								<button class="au-btn au-btn--small au-btn--primary" type="submit"
									>Decide on the dispute</button
								>
							</div>
						</form>
					{/if}
				{/if}
			</li>
		{/each}
	</ul>
{/if}
