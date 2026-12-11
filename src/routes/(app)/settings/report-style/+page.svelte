<script lang="ts">
	import { page } from '$app/state';
	import { enhance } from '$app/forms';
	import FormMessage from '#lib/components/FormMessage.svelte';
	import {
		contrastProblems,
		FONT_LABEL,
		styleVars,
		TONE_LABEL,
		TONES,
		type ReportStyle,
		type Tone
	} from '#lib/reports/style.ts';
	import { formatWhen } from '#lib/format.ts';
	import { untrack } from 'svelte';

	let { data, form } = $props();
	// What the form holds now, saved or not; the preview and the contrast check follow it.
	// Seeded from what is stored; the effect below follows later saves.
	let draft = $state<ReportStyle>(untrack(() => structuredClone(data.style)));
	let removeLogo = $state(false);
	let newLogo = $state<string | null>(null);
	$effect(() => {
		// After a save or reset, start again from what is stored.
		draft = structuredClone(data.style);
		removeLogo = false;
		newLogo = null;
	});
	const preview = $derived<ReportStyle>({
		...draft,
		logo: removeLogo ? null : (newLogo ?? draft.logo)
	});
	const problems = $derived(contrastProblems(preview));
	const COLOURS: {
		key: 'accent' | 'heading' | 'text' | 'tableHeaderBg' | 'tableHeaderText' | 'tableBorder';
		label: string;
	}[] = [
		{ key: 'heading', label: 'Headings' },
		{ key: 'text', label: 'Body text' },
		{ key: 'accent', label: 'Links and accents' },
		{ key: 'tableHeaderBg', label: 'Table header background' },
		{ key: 'tableHeaderText', label: 'Table header text' },
		{ key: 'tableBorder', label: 'Table borders' }
	];
	const gradesOf = (t: Tone) =>
		data.scale
			.filter((v) => v.tone === t)
			.map((v) => v.label)
			.join(', ');
	function pickLogo(e: Event) {
		const f = (e.currentTarget as HTMLInputElement).files?.[0];
		if (newLogo) URL.revokeObjectURL(newLogo);
		newLogo = f ? URL.createObjectURL(f) : null;
		if (f) removeLogo = false;
	}
	const svg = $derived((preview.logo ?? '').startsWith('data:image/svg'));
</script>

<svelte:head><title>Report style · Settings · {page.data.instance}</title></svelte:head>

<section class="au-section" aria-labelledby="rs-title">
	<h2 class="au-section__title" id="rs-title">Report style</h2>
	<p class="au-muted">
		How this instance's reports look: the findings report (HTML, PDF and Word), the audit plan and the
		post-event reports. Reports already issued keep their look.
		{#if data.updatedAt}Last changed by {data.updatedBy ?? 'an admin'}, {formatWhen(data.updatedAt)}.{/if}
	</p>
	<FormMessage form={form as { message?: string; success?: string } | null} />

	<div class="au-rs">
		<form
			method="POST"
			action="?/save"
			enctype="multipart/form-data"
			class="au-form au-form--stack"
			data-testid="report-style-form"
			use:enhance={() =>
				async ({ update }) =>
					update({ reset: false })}
		>
			<fieldset class="au-field">
				<legend>Logo</legend>
				{#if preview.logo}<img class="au-rs__logo" src={preview.logo} alt="The logo now" />{/if}
				<label for="rs-logo">Upload a logo (PNG, JPEG or SVG, at most {data.logoLimitKb} KB)</label>
				<input
					id="rs-logo"
					name="logo"
					type="file"
					accept="image/png,image/jpeg,image/svg+xml"
					onchange={pickLogo}
				/>
				{#if data.style.logo}
					<label class="au-check-row"
						><input type="checkbox" name="remove_logo" value="1" bind:checked={removeLogo} /> Remove the logo</label
					>
				{/if}
				{#if svg}<span class="au-muted"
						>An SVG logo shows in the HTML report only; PDF and Word take PNG or JPEG.</span
					>{/if}
			</fieldset>

			<fieldset class="au-field">
				<legend>Fonts</legend>
				<div class="au-row au-wrap">
					<div class="au-field">
						<label for="rs-body">Body text</label>
						<select id="rs-body" name="bodyFont" bind:value={draft.bodyFont}>
							{#each Object.entries(FONT_LABEL) as [k, l] (k)}<option value={k}>{l}</option>{/each}
						</select>
					</div>
					<div class="au-field">
						<label for="rs-heading-font">Headings</label>
						<select id="rs-heading-font" name="headingFont" bind:value={draft.headingFont}>
							{#each Object.entries(FONT_LABEL) as [k, l] (k)}<option value={k}>{l}</option>{/each}
						</select>
					</div>
				</div>
				<span class="au-muted"
					>PDF embeds IBM Plex Sans or Serif, which cover Latvian and the other EU languages; Word uses Arial
					or Georgia, which every reader has.</span
				>
			</fieldset>

			<fieldset class="au-field">
				<legend>Colours</legend>
				<div class="au-rs__colours">
					{#each COLOURS as c (c.key)}
						<label class="au-rs__colour"
							><input type="color" name={c.key} bind:value={draft[c.key]} />
							<span>{c.label} <code>{draft[c.key]}</code></span></label
						>
					{/each}
					<label class="au-rs__colour"
						><input type="color" name="stripe" bind:value={draft.stripe} />
						<span>Striped rows <code>{draft.stripe}</code></span></label
					>
				</div>
				<label class="au-check-row"
					><input type="checkbox" name="striped" value="1" bind:checked={draft.striped} /> Shade every other table
					row</label
				>
			</fieldset>

			<fieldset class="au-field">
				<legend>Grade colours (HTML report)</legend>
				<div class="au-rs__colours">
					{#each TONES as t (t)}
						<label class="au-rs__colour"
							><input type="color" name="tone_{t}" bind:value={draft.tones[t]} />
							<span
								>{TONE_LABEL[t]} <code>{draft.tones[t]}</code>{#if gradesOf(t)}<br /><span class="au-muted"
										>{gradesOf(t)}</span
									>{/if}</span
							></label
						>
					{/each}
				</div>
			</fieldset>

			{#if problems.length}
				<div class="au-alert au-alert--warn" role="status" data-testid="contrast-problems">
					<p class="au-alert__title">Hard to read; this cannot be saved yet</p>
					<ul>
						{#each problems as p (p)}<li>{p}</li>{/each}
					</ul>
				</div>
			{/if}
			<div class="au-row au-wrap">
				<button class="au-btn au-btn--primary" type="submit">Save report style</button>
				<button class="au-btn au-btn--ghost" type="submit" formaction="?/reset" formnovalidate
					>Reset to default</button
				>
			</div>
		</form>

		<div class="au-rs__preview-wrap">
			<span class="au-label">Preview</span>
			<div class="au-rs-preview" style={styleVars(preview)} data-testid="report-style-preview">
				{#if preview.logo}<img class="au-rs-preview__logo" src={preview.logo} alt="" />{/if}
				<h3>Audit report</h3>
				<p>
					Of 8 requirements: 1 major non-conformity, 1 conforms. See <a href="#rs-title">F-01</a> and the
					limitation <a href="#rs-title">L-1</a>.
				</p>
				<h4>6. Findings register</h4>
				<table>
					<thead><tr><th>ID</th><th>Requirement</th><th>Result</th></tr></thead>
					<tbody>
						<tr
							><td>R-01</td><td>Access control</td><td
								><span class="au-rs-preview__badge au-rs-preview__badge--danger">Major</span></td
							></tr
						>
						<tr
							><td>R-02</td><td>Backups</td><td
								><span class="au-rs-preview__badge au-rs-preview__badge--ok">Conforms</span></td
							></tr
						>
						<tr
							><td>R-03</td><td>Training</td><td
								><span class="au-rs-preview__badge au-rs-preview__badge--info">Observation</span></td
							></tr
						>
						<tr
							><td>R-04</td><td>Incident log</td><td
								><span class="au-rs-preview__badge au-rs-preview__badge--warn">Not verified</span></td
							></tr
						>
					</tbody>
				</table>
			</div>
		</div>
	</div>
</section>
