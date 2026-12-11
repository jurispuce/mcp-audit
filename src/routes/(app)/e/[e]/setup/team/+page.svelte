<script lang="ts">
	import { page } from '$app/state';
	import { enhance } from '$app/forms';
	import AutoSubmit from '#lib/components/AutoSubmit.svelte';
	import FormMessage from '#lib/components/FormMessage.svelte';
	import { ENGAGEMENT_ROLE_LABELS, ENGAGEMENT_ROLES } from '#lib/domain/roles.ts';

	let { data, form } = $props();
	const keep =
		() =>
		async ({ update }: { update: (o?: { reset?: boolean }) => Promise<void> }) =>
			update({ reset: false });
	const ROLES = ENGAGEMENT_ROLES.map((r) => [r, ENGAGEMENT_ROLE_LABELS[r]] as [string, string]);
	const lead = $derived(data.members.find((m) => m.role === 'lead_auditor'));
</script>

<svelte:head><title>Audit team · Set-up · {page.data.instance}</title></svelte:head>

<FormMessage form={form as { message?: string; success?: string } | null} />

<section class="au-section" aria-labelledby="team-title">
	<h2 class="au-section__title" id="team-title">Audit team</h2>
	<p class="au-muted">
		Who audits this engagement. The reports name them: the findings report's authors on the cover, the team in
		part 3 and the sign-off in Annex F (the lead auditor and reviewers), the audit plan and the post-event
		reports, with the lead auditor as the contact. Reports already issued keep the team they had.
	</p>
	{#if !data.canManage}
		<p class="au-alert au-alert--info">
			Only the lead auditor{lead ? ` (${lead.name})` : ''} or an admin changes the team.
		</p>
	{/if}
	<ul class="au-list" aria-label="Audit team">
		{#each data.members as m (m.id)}
			<li class="au-item au-row au-between au-wrap" data-testid="member-{m.name}">
				<span
					><strong>{m.name}</strong> <span class="au-muted">{m.email}</span><br /><span class="au-badge"
						>{ENGAGEMENT_ROLE_LABELS[m.role]}</span
					></span
				>
				{#if data.canManage}
					<span class="au-row au-wrap">
						<form method="POST" action="?/role" use:enhance={keep}>
							<input type="hidden" name="member" value={m.id} />
							<AutoSubmit
								label="Role of {m.name}"
								name="role"
								value={m.role}
								options={m.role === 'lead_auditor' ? ROLES.filter(([r]) => r === 'lead_auditor') : ROLES}
								testid="role-{m.name}"
							/>
						</form>
						{#if m.role !== 'lead_auditor'}
							<form method="POST" action="?/remove" use:enhance={keep}>
								<input type="hidden" name="member" value={m.id} />
								<button class="au-btn au-btn--small au-btn--ghost" type="submit" aria-label="Remove {m.name}"
									>Remove</button
								>
							</form>
						{/if}
					</span>
				{/if}
			</li>
		{/each}
	</ul>
	{#if data.canManage && lead}
		<p class="au-muted">
			To hand over the lead, make another member lead auditor; {lead.name} then becomes an auditor.
		</p>
	{/if}
</section>

{#if data.canManage}
	<section class="au-section" aria-labelledby="add-title">
		<h2 class="au-section__title" id="add-title">Add to the team</h2>
		{#if data.candidates.length}
			<form method="POST" action="?/add" class="au-form" use:enhance={keep}>
				<div class="au-field">
					<label for="team-user">User</label>
					<select id="team-user" name="user" required>
						{#each data.candidates as u (u.id)}<option value={u.id}>{u.name} ({u.email})</option>{/each}
					</select>
				</div>
				<div class="au-field">
					<label for="team-role">Role</label>
					<select id="team-role" name="role">
						{#each ROLES as [v, l] (v)}<option value={v} selected={v === 'auditor'}>{l}</option>{/each}
					</select>
				</div>
				<div class="au-row au-wide">
					<button class="au-btn au-btn--primary" type="submit">Add to the team</button>
				</div>
			</form>
		{/if}
		<p class="au-muted">
			Only users of this instance can be on the team.{page.data.user?.role === 'admin'
				? ' Invite someone new on Settings, Users first.'
				: ' An admin invites someone new on Settings, Users.'}
		</p>
		{#if page.data.user?.role === 'admin'}<a class="au-btn au-btn--small" href="/settings/users"
				>Open Settings, Users</a
			>{/if}
	</section>
{/if}
