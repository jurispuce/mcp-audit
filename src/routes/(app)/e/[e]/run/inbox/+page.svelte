<script lang="ts">
	import { page } from '$app/state';
	import FormMessage from '#lib/components/FormMessage.svelte';
	import AiAction from '#lib/components/ai/AiAction.svelte';
	import ArtifactLinker from '#lib/components/run/ArtifactLinker.svelte';
	import NewVersionOffer from '#lib/components/run/NewVersionOffer.svelte';
	let { data, form } = $props();
	const base = $derived(`/e/${data.engagement.id}`);
	const ORIGIN: Record<string, string> = {
		upload: 'Uploaded',
		mcp: 'From Claude',
		mention: 'Mentioned',
		generated: 'Generated'
	};
</script>

<svelte:head><title>Inbox · Run · {page.data.instance}</title></svelte:head>

<FormMessage form={form as { message?: string; success?: string } | null} />
<p class="au-muted">Files, transcripts and documents not yet linked to planned evidence.</p>
{#if data.items.length}
	<ul class="au-list" aria-label="Inbox">
		{#each data.items as a (a.id)}
			<li class="au-item" data-testid="inbox-{a.filename ?? a.title}">
				<div class="au-inbox__file">
					{#if a.imageUrl}<a
							class="au-inbox__thumb"
							href="?item=artifact:{a.id}"
							data-sveltekit-reset="false"
							tabindex="-1"
							aria-hidden="true"><img src={a.imageUrl} alt="" loading="lazy" /></a
						>{/if}
					<div class="au-row au-between au-wrap au-inbox__head">
						<a class="au-titlelink" href="?item=artifact:{a.id}" data-sveltekit-reset="false"
							>{#if a.registerCode}<span class="au-ref">{a.registerCode}</span>
							{/if}<strong>{a.title}</strong></a
						>
						<span class="au-muted"
							>{ORIGIN[a.origin] ?? a.origin}{a.eventTitle ? ` · ${a.eventTitle}` : ''}</span
						>
					</div>
				</div>
				{#if a.description}
					<details class="au-inbox__description" data-testid="inbox-description">
						<summary>What the image shows</summary>
						<p>{a.description}</p>
					</details>
				{/if}
				{#if data.earlier[a.id]}<NewVersionOffer
						artifactId={a.id}
						name={a.title}
						earlier={data.earlier[a.id]!}
					/>{/if}
				<div class="au-row au-wrap">
					{#if data.picker.events.length}<ArtifactLinker
							artifactId={a.id}
							picker={data.picker}
							eventId={a.eventId}
						/>{/if}
					{#if a.eventId}<a class="au-btn au-btn--small au-btn--ghost" href="{base}/run/events/{a.eventId}"
							>Open event</a
						>{/if}
					<!-- Process uploaded files for this one file (#160): describe, recognise, propose links. -->
					<AiAction
						action="process_files"
						label="Process with AI"
						testid="ai-process-{a.filename ?? a.title}"
						context={{ artifact_id: a.id }}
					/>
				</div>
			</li>
		{/each}
	</ul>
{:else}
	<div class="au-empty"><p>Nothing waiting. Everything received is linked to planned evidence.</p></div>
{/if}
