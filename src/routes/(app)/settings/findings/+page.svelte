<script lang="ts">
	import { page } from '$app/state';
	import { enhance } from '$app/forms';
	import FormMessage from '#lib/components/FormMessage.svelte';

	let { data, form } = $props();
</script>

<svelte:head><title>Finding scale · Settings · {page.data.instance}</title></svelte:head>

<section class="au-section" aria-labelledby="default-scale-title">
	<h2 class="au-section__title" id="default-scale-title">Default finding scale</h2>
	<p class="au-muted">
		The values a new engagement starts with, in this order, with the mark and meaning its report defines
		before the findings. Each engagement can change its own on Home. No reasonable assurance (printed as Not
		verified, NV) always stays.
	</p>
	<FormMessage form={form as { message?: string; success?: string } | null} />
	<form
		method="POST"
		action="?/save"
		use:enhance={() =>
			async ({ update }) =>
				update({ reset: false })}
	>
		<div class="au-table-scroll">
			<table class="au-table" data-testid="default-scale">
				<thead
					><tr
						><th>Value</th><th>Mark</th><th>Meaning</th><th>Colour</th><th>Non-conformity</th><th>Offered</th
						></tr
					></thead
				>
				<tbody>
					{#each data.values as v (v.code)}
						<tr>
							<td
								><input type="hidden" name="code" value={v.code} /><input
									name="label"
									value={v.label}
									aria-label="Label of {v.code}"
									required
								/></td
							>
							<td
								><input
									name="mark"
									value={v.mark ?? ''}
									maxlength="8"
									size="4"
									aria-label="Mark of {v.label}"
								/></td
							>
							<td
								><textarea
									name="meaning"
									rows="2"
									aria-label="Meaning of {v.label}"
									defaultValue={v.meaning ?? ''}></textarea></td
							>
							<td>
								<select name="tone" aria-label="Colour of {v.label}">
									{#each data.tones as t (t)}<option value={t} selected={v.tone === t}>{t}</option>{/each}
								</select>
							</td>
							<td
								><input
									type="checkbox"
									name="nonconformity"
									value={v.code}
									checked={v.is_nonconformity}
									disabled={v.code === 'na'}
									aria-label="{v.label} is a non-conformity"
								/></td
							>
							<td
								>{#if v.code === 'na'}<input type="hidden" name="active" value="na" />{/if}<input
									type="checkbox"
									name="active"
									value={v.code}
									checked={v.active !== false}
									disabled={v.code === 'na'}
									aria-label="{v.label} is offered"
								/></td
							>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
		<fieldset class="au-form">
			<legend>Add a value (optional)</legend>
			<div class="au-field">
				<label for="new-label">Value</label><input id="new-label" name="new_label" />
			</div>
			<div class="au-field">
				<label for="new-mark">Mark</label><input id="new-mark" name="new_mark" maxlength="8" />
			</div>
			<div class="au-field au-wide">
				<label for="new-meaning">Meaning</label><textarea id="new-meaning" name="new_meaning" rows="2"
				></textarea>
			</div>
			<label class="au-check-row"><input type="checkbox" name="new_nonconformity" /> Non-conformity</label>
		</fieldset>
		<button class="au-btn au-btn--primary" type="submit">Save the default scale</button>
	</form>
</section>
