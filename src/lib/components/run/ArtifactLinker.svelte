<script lang="ts">
	import { enhance } from '$app/forms';

	/**
	 * Link one artifact to planned evidence (#126): several items at once, found by search (EV code, text,
	 * requirement, INT code), this event's items first and other events' below, or a new item added on the
	 * spot when none fits. One where, excerpt and sufficiency for all of them. A full-height sheet on a phone.
	 */
	interface Item {
		id: string;
		ref: string;
		text: string;
		eventId: string;
		status: string;
		requirements: string[];
		internal: string[];
	}
	interface PickerEvent {
		id: string;
		title: string;
		date: string | null;
		requirements: { id: string; ref: string }[];
	}
	interface Props {
		artifactId: string;
		picker: { items: Item[]; events: PickerEvent[]; linked: Record<string, string[]> };
		/** The event the screen is about, or the event the artifact was captured at: its items come first. */
		eventId?: string | null;
	}
	let { artifactId, picker, eventId = null }: Props = $props();

	const STATUS: Record<string, string> = {
		planned: 'Planned',
		received: 'Received',
		partial: 'Partly received',
		promised: 'Promised',
		missing: 'Will not be provided'
	};
	let open = $state(false);
	let query = $state('');
	let chosen = $state<string[]>([]);
	let adding = $state(false);
	let newEvent = $state('');
	const p = $derived(`lnk-${artifactId.slice(0, 8)}`);
	const already = $derived(new Set(picker.linked[artifactId] ?? []));
	const q = $derived(query.trim().toLowerCase());
	const matches = (x: Item) =>
		!q || [x.ref, x.text, ...x.requirements, ...x.internal].some((s) => s.toLowerCase().includes(q));
	const openFirst = (a: Item, b: Item) =>
		(a.status === 'received' ? 1 : 0) - (b.status === 'received' ? 1 : 0) ||
		a.ref.localeCompare(b.ref, undefined, { numeric: true });
	// This event first; the others by date, as the plan runs.
	const groups = $derived(
		[...picker.events]
			.sort(
				(a, b) =>
					(a.id === eventId ? -1 : b.id === eventId ? 1 : 0) ||
					(a.date ?? '9999').localeCompare(b.date ?? '9999')
			)
			.map((ev) => ({
				ev,
				items: picker.items.filter((x) => x.eventId === ev.id && matches(x)).sort(openFirst)
			}))
			.filter((g) => g.items.length)
	);
	const found = $derived(groups.reduce((n, g) => n + g.items.length, 0));
	const target = $derived(picker.events.find((ev) => ev.id === (newEvent || eventId)) ?? null);

	function start() {
		open = true;
		query = '';
		chosen = [];
		adding = false;
		newEvent = eventId ?? picker.events[0]?.id ?? '';
	}
	// Arrows move between the items, Esc closes (#126).
	function keys(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			open = false;
			return;
		}
		if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
		const boxes = [
			...(e.currentTarget as HTMLElement).querySelectorAll<HTMLInputElement>(
				'input[name="evidence"]:not([disabled])'
			)
		];
		if (!boxes.length) return;
		e.preventDefault();
		const at = boxes.indexOf(document.activeElement as HTMLInputElement);
		const next = e.key === 'ArrowDown' ? Math.min(at + 1, boxes.length - 1) : Math.max(at - 1, 0);
		boxes[at < 0 ? 0 : next]!.focus();
	}
	const after =
		() =>
		async ({
			result,
			update
		}: {
			result: { type: string };
			update: (o?: { reset?: boolean }) => Promise<void>;
		}) => {
			await update({ reset: false });
			if (result.type === 'success') open = false;
		};
</script>

{#if !open}
	<button class="au-btn au-btn--small" type="button" onclick={start}>Link to evidence</button>
{:else}
	<div class="au-evpicker" role="dialog" aria-label="Link to planned evidence" tabindex="-1" onkeydown={keys}>
		<form method="POST" action="?/link" class="au-form au-evpicker__form" use:enhance={after}>
			<input type="hidden" name="artifact" value={artifactId} />
			<div class="au-field">
				<label for="{p}-q">Find planned evidence</label>
				<!-- svelte-ignore a11y_autofocus -->
				<input
					id="{p}-q"
					type="search"
					autocomplete="off"
					autofocus
					placeholder="EV code, text, requirement or INT code"
					bind:value={query}
				/>
			</div>
			<fieldset class="au-evpicker__list" aria-label="Planned evidence it shows">
				{#each groups as g (g.ev.id)}
					<details class="au-evpicker__group" open={g.ev.id === eventId || !!q || groups.length === 1}>
						<summary
							>{g.ev.id === eventId ? 'This event' : g.ev.title}{g.ev.date ? ` · ${g.ev.date}` : ''}
							<span class="au-muted">({g.items.length})</span></summary
						>
						{#each g.items as x (x.id)}
							<label class="au-evpicker__row" class:au-evpicker__row--done={already.has(x.id)}>
								<input
									type="checkbox"
									name="evidence"
									value={x.id}
									disabled={already.has(x.id)}
									bind:group={chosen}
									aria-label="{x.ref} {x.text}"
								/>
								<span class="au-stack au-stack--tight">
									<span><span class="au-ref">{x.ref}</span> {x.text}</span>
									<span class="au-muted"
										>{[
											already.has(x.id) ? 'Linked' : STATUS[x.status],
											x.requirements.join(', '),
											x.internal.length ? `tests ${x.internal.join(', ')}` : ''
										]
											.filter(Boolean)
											.join(' · ')}</span
									>
								</span>
							</label>
						{/each}
					</details>
				{:else}
					<p class="au-muted">No planned evidence matches "{query}".</p>
				{/each}
			</fieldset>
			<div class="au-row au-wrap">
				<div class="au-field">
					<label for="{p}-loc">Where (section, page, row, time)</label>
					<input id="{p}-loc" name="locator" autocomplete="off" placeholder="Empty for the whole document" />
				</div>
				<div class="au-field">
					<label for="{p}-suf">Sufficiency</label>
					<select id="{p}-suf" name="sufficiency">
						<option value="supports">Supports</option>
						<option value="partial">Partly supports</option>
						<option value="contradicts">Contradicts</option>
					</select>
				</div>
			</div>
			<div class="au-field">
				<label for="{p}-ex">Excerpt (optional)</label>
				<input id="{p}-ex" name="excerpt" autocomplete="off" />
			</div>
			{#if adding}
				<!-- Nothing fits (#126): a new planned evidence item, linked at once. -->
				<fieldset class="au-stack au-evpicker__new" data-testid="picker-new">
					<legend>New planned evidence</legend>
					<div class="au-field">
						<label for="{p}-new">What it shows</label>
						<input id="{p}-new" name="text" value={query} autocomplete="off" />
					</div>
					{#if !eventId}
						<div class="au-field">
							<label for="{p}-ev">Event</label>
							<select id="{p}-ev" name="event" bind:value={newEvent}>
								{#each picker.events as ev (ev.id)}<option value={ev.id}>{ev.title}</option>{/each}
							</select>
						</div>
					{:else}
						<input type="hidden" name="event" value={eventId} />
					{/if}
					{#if target?.requirements.length}
						<fieldset class="au-row au-wrap">
							<legend>Requirements</legend>
							{#each target.requirements as r (r.id)}
								<label class="au-check-row"
									><input type="checkbox" name="requirement" value={r.id} /> {r.ref}</label
								>
							{/each}
						</fieldset>
					{/if}
					<div class="au-row au-wrap">
						<button class="au-btn au-btn--primary au-btn--small" type="submit" formaction="?/linkNew"
							>Add planned evidence and link</button
						>
						<button class="au-btn au-btn--ghost au-btn--small" type="button" onclick={() => (adding = false)}
							>Back to the list</button
						>
					</div>
				</fieldset>
			{:else}
				<div class="au-row au-wrap">
					<button class="au-btn au-btn--primary au-btn--small" type="submit" disabled={!chosen.length}
						>{chosen.length > 1 ? `Link to ${chosen.length} items` : 'Link'}</button
					>
					<button class="au-btn au-btn--ghost au-btn--small" type="button" onclick={() => (adding = true)}
						>{found ? 'None fits? Add planned evidence' : 'Add planned evidence and link'}</button
					>
					<button class="au-btn au-btn--ghost au-btn--small" type="button" onclick={() => (open = false)}
						>Cancel</button
					>
				</div>
			{/if}
		</form>
	</div>
{/if}
