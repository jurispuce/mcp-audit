<script lang="ts">
	import type { InternalEvidence } from '#lib/domain/internal-evidence.ts';
	import SearchPick from './SearchPick.svelte';

	/**
	 * Evidence for an internal requirement (#191): the planned evidence that tests it and the documents
	 * found for it, with how well each supports it; link a document or planned evidence from here.
	 */
	let {
		itemId,
		context,
		onopen,
		onchange
	}: {
		itemId: string;
		/** `?engagement=…` */
		context: string;
		onopen: (key: string) => void;
		onchange: () => Promise<void> | void;
	} = $props();
	let data = $state<InternalEvidence | null>(null);
	let mode = $state<'document' | 'planned' | null>(null);
	let error = $state<string | null>(null);
	let busy = $state(false);
	const HOW = { supports: 'Supports', partial: 'Partly supports', contradicts: 'Contradicts' } as const;

	async function load() {
		const res = await fetch(`/api/items/requirement/${itemId}/evidence${context}`);
		data = res.ok ? ((await res.json()) as { evidence: InternalEvidence | null }).evidence : null;
	}
	$effect(() => {
		void itemId;
		load();
	});

	async function submit(e: SubmitEvent) {
		e.preventDefault();
		const form = new FormData(e.currentTarget as HTMLFormElement);
		busy = true;
		const res = await fetch(`/api/items/requirement/${itemId}/evidence${context}`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ mode, ...Object.fromEntries(form) })
		});
		busy = false;
		if (!res.ok) {
			error = ((await res.json().catch(() => null)) as { message?: string } | null)?.message ?? 'Not linked.';
			return;
		}
		error = null;
		mode = null;
		data = ((await res.json()) as { evidence: InternalEvidence | null }).evidence;
		await onchange();
	}
</script>

{#if data}
	<section class="au-stack" data-testid="internal-evidence">
		<h3 class="au-section__title">Evidence for {data.internal.refCode}</h3>
		{#if error}<div class="au-alert au-alert--danger" role="alert">{error}</div>{/if}
		{#if data.testing.length}
			<ul class="au-list">
				{#each data.testing as t (t.id)}
					<li class="au-stack au-stack--tight">
						<button class="au-linkbtn" type="button" onclick={() => onopen(`evidence_item:${t.id}`)}
							>{t.label}</button
						>
						{#each t.documents as d (d.id)}
							<span class="au-row au-wrap">
								<button class="au-linkbtn" type="button" onclick={() => onopen(`artifact:${d.id}`)}
									>{d.label}</button
								>
								<span class="au-muted"
									>{[HOW[d.sufficiency], d.locator, d.proposed ? 'Proposed' : null]
										.filter(Boolean)
										.join(' · ')}</span
								>
							</span>
						{:else}
							<span class="au-muted">No document linked yet.</span>
						{/each}
					</li>
				{/each}
			</ul>
		{:else}
			<p class="au-muted">No planned evidence tests it yet.</p>
		{/if}

		{#if mode === null}
			<span class="au-row au-wrap">
				<button class="au-btn au-btn--small" type="button" onclick={() => (mode = 'document')}
					>Link a document</button
				>
				{#if data.options.evidence.length}<button
						class="au-btn au-btn--small au-btn--ghost"
						type="button"
						onclick={() => (mode = 'planned')}>Link planned evidence</button
					>{/if}
			</span>
		{:else if mode === 'document'}
			<form class="au-stack" onsubmit={submit}>
				<SearchPick
					id="ie-doc-{itemId}"
					name="artifactId"
					label="Document"
					options={data.options.documents}
					placeholder="Type part of its name or ID"
				/>
				<div class="au-field">
					<label for="ie-how-{itemId}">How well it shows {data.internal.refCode} is met</label>
					<select id="ie-how-{itemId}" name="sufficiency">
						<option value="supports">Supports it</option>
						<option value="partial">Partly supports it</option>
						<option value="contradicts">Contradicts it</option>
					</select>
				</div>
				<div class="au-field">
					<label for="ie-where-{itemId}">Where (optional)</label>
					<input id="ie-where-{itemId}" name="locator" placeholder="For example: p. 4, section 8.2" />
				</div>
				{#if data.testing.length}
					<div class="au-field">
						<label for="ie-item-{itemId}">For planned evidence</label>
						<select id="ie-item-{itemId}" name="evidenceItemId">
							{#each data.testing as t (t.id)}<option value={t.id}>{t.label}</option>{/each}
							<option value="">New planned evidence</option>
						</select>
					</div>
				{/if}
				<div class="au-field">
					<label for="ie-event-{itemId}">Event, for new planned evidence</label>
					<select id="ie-event-{itemId}" name="eventId">
						{#each data.options.events as ev (ev.id)}<option value={ev.id}>{ev.label}</option>{/each}
					</select>
				</div>
				<span class="au-row">
					<button class="au-btn au-btn--small au-btn--primary" type="submit" disabled={busy}
						>{busy ? 'Linking…' : 'Link the document'}</button
					>
					<button class="au-btn au-btn--small au-btn--ghost" type="button" onclick={() => (mode = null)}
						>Cancel</button
					>
				</span>
			</form>
		{:else}
			<form class="au-stack" onsubmit={submit}>
				<SearchPick
					id="ie-ev-{itemId}"
					name="evidenceItemId"
					label="Planned evidence that tests {data.internal.refCode}"
					options={data.options.evidence}
					placeholder="Type an EV code or words"
				/>
				<span class="au-row">
					<button class="au-btn au-btn--small au-btn--primary" type="submit" disabled={busy}
						>{busy ? 'Linking…' : 'Link planned evidence'}</button
					>
					<button class="au-btn au-btn--small au-btn--ghost" type="button" onclick={() => (mode = null)}
						>Cancel</button
					>
				</span>
			</form>
		{/if}
	</section>
{/if}
