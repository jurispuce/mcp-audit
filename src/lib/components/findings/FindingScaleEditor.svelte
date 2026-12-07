<script lang="ts">
	import { enhance } from '$app/forms';

	/**
	 * The engagement's finding scale (#164): each value's label, report mark, meaning, tone, whether it is
	 * a non-conformity and whether it is offered. Each value is a versioned item, saved on its own.
	 */
	interface Value {
		id: string;
		code: string;
		label: string;
		mark: string | null;
		meaning: string | null;
		tone: string;
		isNonconformity: boolean;
		active: boolean;
		version: number;
	}
	let { values, canEdit }: { values: Value[]; canEdit: boolean } = $props();
	const TONES = ['neutral', 'ok', 'info', 'warn', 'danger'];
	let open = $state(false);
	let msg = $state<{ ok: boolean; text: string } | null>(null);
	const done =
		() =>
		async ({
			result,
			update
		}: {
			result: { type: string; data?: unknown };
			update: (o?: { reset?: boolean }) => Promise<void>;
		}) => {
			await update({ reset: false });
			msg =
				result.type === 'success'
					? { ok: true, text: String((result.data as { success?: string })?.success ?? 'Saved.') }
					: { ok: false, text: String((result.data as { message?: string })?.message ?? 'Not saved.') };
		};
</script>

<section class="au-section" aria-labelledby="scale-title" data-testid="finding-scale">
	<div class="au-row au-between au-wrap">
		<h2 class="au-section__title" id="scale-title">Finding scale</h2>
		{#if canEdit}<button class="au-btn au-btn--small" type="button" onclick={() => (open = !open)}
				>{open ? 'Done' : 'Edit the scale'}</button
			>{/if}
	</div>
	<p class="au-muted">
		The values a finding can take here, in this order, with the mark and meaning the report defines before the
		findings.{canEdit ? '' : ' A lead auditor or an admin can change them.'}
	</p>
	{#if msg}<p class={msg.ok ? 'au-muted' : 'au-field__error'} role={msg.ok ? 'status' : 'alert'}>
			{msg.text}
		</p>{/if}
	{#if !open}
		<table class="au-table">
			<thead><tr><th>Mark</th><th>Value</th><th>Meaning</th></tr></thead>
			<tbody>
				{#each values as v (v.id)}
					<tr class:au-muted={!v.active}>
						<td>{v.mark ?? ''}</td>
						<td>{v.label}{v.isNonconformity ? ' (non-conformity)' : ''}{v.active ? '' : ' · not offered'}</td>
						<td>{v.meaning ?? ''}</td>
					</tr>
				{/each}
			</tbody>
		</table>
	{:else}
		<ol class="au-list au-scale-edit">
			{#each values as v, i (v.id)}
				<li class="au-item" data-testid="scale-value-{v.code}">
					<form method="POST" action="?/scaleValue" class="au-form" use:enhance={done}>
						<input type="hidden" name="id" value={v.id} />
						<input type="hidden" name="base_version" value={v.version} />
						{#if v.code === 'na'}<input type="hidden" name="na" value="1" />{/if}
						<div class="au-field">
							<label for="sv-label-{v.id}">Value</label>
							<input id="sv-label-{v.id}" name="label" value={v.label} required />
						</div>
						<div class="au-field">
							<label for="sv-mark-{v.id}">Report mark</label>
							<input id="sv-mark-{v.id}" name="mark" value={v.mark ?? ''} maxlength="8" />
						</div>
						<div class="au-field au-wide">
							<label for="sv-meaning-{v.id}">Meaning</label>
							<textarea id="sv-meaning-{v.id}" name="meaning" rows="2" defaultValue={v.meaning ?? ''}
							></textarea>
						</div>
						<div class="au-field">
							<label for="sv-tone-{v.id}">Colour</label>
							<select id="sv-tone-{v.id}" name="tone">
								{#each TONES as t (t)}<option value={t} selected={v.tone === t}>{t}</option>{/each}
							</select>
						</div>
						<label class="au-check-row"
							><input
								type="checkbox"
								name="is_nonconformity"
								checked={v.isNonconformity}
								disabled={v.code === 'na'}
							/>
							Non-conformity</label
						>
						<label class="au-check-row"
							><input type="checkbox" name="active" checked={v.active} disabled={v.code === 'na'} /> Offered</label
						>
						<div class="au-row au-wrap au-wide">
							<button class="au-btn au-btn--small au-btn--primary" type="submit" aria-label="Save {v.label}"
								>Save</button
							>
							<button
								class="au-btn au-btn--small au-btn--ghost"
								type="submit"
								formaction="?/scaleMove&direction=up"
								disabled={i === 0}
								aria-label="Move {v.label} up">Up</button
							>
							<button
								class="au-btn au-btn--small au-btn--ghost"
								type="submit"
								formaction="?/scaleMove&direction=down"
								disabled={i === values.length - 1}
								aria-label="Move {v.label} down">Down</button
							>
						</div>
					</form>
				</li>
			{/each}
		</ol>
		<form method="POST" action="?/scaleAdd" class="au-form au-item" use:enhance={done}>
			<div class="au-field">
				<label for="sv-new-label">New value</label>
				<input id="sv-new-label" name="label" required />
			</div>
			<div class="au-field">
				<label for="sv-new-mark">Report mark</label>
				<input id="sv-new-mark" name="mark" maxlength="8" />
			</div>
			<div class="au-field au-wide">
				<label for="sv-new-meaning">Meaning</label>
				<textarea id="sv-new-meaning" name="meaning" rows="2"></textarea>
			</div>
			<label class="au-check-row"><input type="checkbox" name="is_nonconformity" /> Non-conformity</label>
			<div class="au-wide"><button class="au-btn au-btn--small" type="submit">Add the value</button></div>
		</form>
	{/if}
</section>
