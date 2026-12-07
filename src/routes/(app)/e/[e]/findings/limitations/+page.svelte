<script lang="ts">
	import { page } from '$app/state';
	import { enhance } from '$app/forms';
	import FormMessage from '#lib/components/FormMessage.svelte';
	import ItemCard from '#lib/components/ItemCard.svelte';

	let { data, form } = $props();
	type Result = {
		message?: string;
		success?: string;
		fields?: Record<string, string>;
		values?: Record<string, string>;
	};
	const result = $derived((form ?? null) as Result | null);
	const keep = () => {
		return async ({ update }: { update: (o?: { reset?: boolean }) => Promise<void> }) => {
			await update({ reset: false });
		};
	};
	let editing = $state<string | null>(null);
	const proposed = $derived(data.limitations.filter((l) => l.proposed).length);
</script>

<svelte:head><title>Limitations · Findings · {page.data.instance}</title></svelte:head>

<FormMessage form={result} />
<p class="au-muted">
	What could not be verified, and why. "Not verified" is a status with a reason: every finding of that value
	names a limitation here, and the report lists them. Approving a Not verified finding without one makes one
	from the finding, to edit here.
</p>

{#if proposed}
	<div class="au-proposal">
		<span class="au-proposal__text"
			>{proposed} {proposed === 1 ? 'limitation' : 'limitations'} proposed by AI</span
		>
		<form method="POST" action="?/acceptAll" use:enhance={keep}>
			<button class="au-btn au-btn--small au-btn--primary" type="submit">Accept all</button>
		</form>
	</div>
{/if}

{#if data.limitations.length}
	<ul class="au-list" aria-label="Limitations">
		{#each data.limitations as l (l.id)}
			<li>
				<ItemCard
					state={l.proposed ? 'proposed' : 'default'}
					ref={l.refCode}
					title={l.text}
					href="?item=limitation:{l.id}"
					body={l.reason}
					version={l.version}
					testid="limitation-{l.refCode}"
				>
					{#snippet details()}
						{#if l.findings.length}<p class="au-muted">Named by: {l.findings.join('; ')}</p>{/if}
						{#if editing === l.id}
							<form method="POST" action="?/save" class="au-form au-form--stack" use:enhance={keep}>
								<input type="hidden" name="id" value={l.id} />
								<input type="hidden" name="base_version" value={l.version} />
								<div class="au-field">
									<label for="t-{l.id}">What could not be verified</label>
									<textarea id="t-{l.id}" name="text" rows="2" defaultValue={l.text}></textarea>
								</div>
								<div class="au-field">
									<label for="r-{l.id}">Why</label>
									<textarea id="r-{l.id}" name="reason" rows="3" defaultValue={l.reason ?? ''}></textarea>
								</div>
								<div class="au-row">
									<button class="au-btn au-btn--small au-btn--primary" type="submit">Save</button>
									<button
										class="au-btn au-btn--small au-btn--ghost"
										type="button"
										onclick={() => (editing = null)}>Cancel</button
									>
								</div>
							</form>
						{/if}
					{/snippet}
					{#snippet actions()}
						{#if l.proposed}
							<form method="POST" action="?/accept" use:enhance={keep}>
								<input type="hidden" name="id" value={l.id} />
								<button
									class="au-btn au-btn--small au-btn--primary"
									type="submit"
									aria-label="Accept {l.refCode}">Accept</button
								>
							</form>
						{/if}
						<button
							class="au-btn au-btn--small au-btn--ghost"
							type="button"
							aria-label="Edit {l.refCode}"
							onclick={() => (editing = l.id)}>Edit</button
						>
						<form method="POST" action={l.proposed ? '?/reject' : '?/remove'} use:enhance={keep}>
							<input type="hidden" name="id" value={l.id} />
							<button
								class="au-btn au-btn--small au-btn--ghost"
								type="submit"
								aria-label="{l.proposed ? 'Reject' : 'Remove'} {l.refCode}"
								>{l.proposed ? 'Reject' : 'Remove'}</button
							>
						</form>
					{/snippet}
				</ItemCard>
			</li>
		{/each}
	</ul>
{:else}
	<div class="au-empty"><p>No limitation recorded yet.</p></div>
{/if}

<section class="au-section" aria-labelledby="add-limitation">
	<h2 class="au-section__title" id="add-limitation">Add a limitation</h2>
	<form method="POST" action="?/add" class="au-form au-form--stack" use:enhance={keep}>
		<div class="au-field" data-invalid={result?.fields?.text ? '' : undefined}>
			<label for="new-text">What could not be verified</label>
			<textarea
				id="new-text"
				name="text"
				rows="2"
				defaultValue={result?.values?.action === 'add' ? result.values.text : ''}></textarea>
			{#if result?.fields?.text}<span class="au-field__error">{result.fields.text}</span>{/if}
		</div>
		<div class="au-field">
			<label for="new-reason">Why</label>
			<textarea id="new-reason" name="reason" rows="3"></textarea>
			<span class="au-muted"
				>For example: the plan was confirmed as approved but not handed over, so its existence was assessed
				and not its content.</span
			>
		</div>
		<div><button class="au-btn au-btn--primary" type="submit">Add the limitation</button></div>
	</form>
</section>
