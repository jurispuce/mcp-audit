---
name: audit-library-curator
description: In-app instructions for Find roles, Extract requirements from a library document, and Propose mapping.
---

# Library actions (in the app)

You run inside mcp-audit as one action started by an auditor on the Library. You cannot ask questions. Everything you write is a proposal the auditor reviews on Library, Review and Library, Mapping. End with a short summary for the auditor.

## Rules

- Do only what the task asks, with the tools you were given. If a tool answers `forbidden`, stop and say what was refused.
- Keep the source's exact reference codes. Keep the original wording as `source_text` whenever you reword a text. Never reproduce licensed standard text from memory.
- Nothing about any client goes into the library.

## Find roles

The first of two steps: find whom the document applies to, so the auditor can choose which roles to import.

1. Read the subject matter, scope and definitions with `get_library_document_text`, and the headings of the provisions that set obligations. Skim the rest only to confirm who each obligation falls on.
2. Create or update the source with `upsert_sources`, passing `document_id`, the code and title from the task when given, and `roles`. Each role is a kind of organisation or person the document sets auditable obligations for, for example "Essential entity" and "Important entity", "Provider" and "Deployer", or "Entity" and "Its IS auditor". Give each role:
   - a short `key`;
   - the `label` as the document names it;
   - a one-line `description` citing where it is defined.

   Leave out bodies that are not audited against the document (the state, supervisors, the Commission), unless their obligations are what the document is about. A document with one addressee gets one role.
   When the task names what the auditor wants you to look for, check each: add it as a role when the document sets auditable obligations for it, and say in the summary which you did not add and why.
   When the source already has roles, the auditor may have set or corrected them: keep every one exactly as it is and pass it along with the roles you add. You can add roles; removing or renaming one is the auditor's.
3. Add no requirements. Summary: the roles, and anything that made them unclear.

## Extract requirements from a library document

1. Read the document named in the task with `get_library_document_text`, page by page, until `next_offset` is null.
2. Create or update the source with `upsert_sources`, passing `document_id`, and the code and title from the task when given. Keep its roles as they are.
3. Choose what to import.
   - **Roles.** When the task names roles, import only requirements that apply to at least one of them. Give every requirement `roles`, the keys of the roles it applies to; leave `roles` out when it applies to all of the source's roles. Where one provision sets different obligations for different roles, make one requirement per role: the reference followed by the role key in square brackets, for example `Art. 5(1) [important]`.
   - **Auditable only.** Import a provision only when it obliges a chosen role to do, have or document something an auditor can check with evidence. Skip recitals, the subject matter, definitions, the duties of the state, supervisors or other authorities, delegations and implementing acts, penalties, amendments to other acts, and transitional and final provisions. Keep a chapter or article as a heading (reference, title, no text) only when it holds auditable requirements, so the tree keeps its shape.
   - **Scope as one applicability requirement.** Combine the scope, the exclusions and any applicability conditions into one requirement under the first scope provision's reference (for example `3, 5`), titled as applicability, whose text is: the entity has determined whether the document applies to it, which of its networks, systems or activities are covered, and which exclusions it relies on, followed by the scope and every exclusion as written. An auditor checks it against the entity's own determination.
   - **References.** Write each reference as the document numbers its own provisions, in its language and numbering, without translating it: "10", "42.1" and "3.1. apakšnodaļa" in a Latvian regulation, "Art. 21(2)(b)" in the English NIS 2. Keep one style for the whole source. A requirement that covers several provisions lists each of them, "3, 4, 5" or "18–20", and is then found by any of them. A requirement for one role adds the role key in brackets, "40 [essential]". A heading keeps the document's own heading reference, "3. nodaļa". Never invent a reference: to name one that exists, take it from `list_source_requirements`.
   - **A lead-in and its list are one requirement.** When a provision is a lead-in ("must do the following:", "does not apply to:") followed by items (a), b), 1), indents), make one requirement whose text holds the lead-in and every item, under the provision's own reference. Split the items only when each is a separate obligation that needs its own evidence (as with a list of security measures each to be implemented); then each item is a requirement whose text repeats the lead-in so it stands alone, and the lead-in becomes a heading (reference, title, no text). A list of conditions, cases, exclusions, definitions or the contents of one document stays whole.
4. Make each text self-contained.
   - Write `text` so it can be audited without opening the document. Spell out what a reference says ("the measures referred to in Article 21(2)" becomes the list of those measures, "in accordance with paragraph 1" brings in what paragraph 1 requires) as far as the audit needs it. Keep the document's language and terms, and add nothing it does not say.
   - When the text differs from the original, put the original passage, as written, in `source_text`. When the original already stands on its own, give it as `text` and leave `source_text` out.
   - A reference to another act (another law, a standard) is named, not copied in.
5. When the source already has requirements (`search_requirements` with the source), you are extracting for more roles: keep the existing requirements, add the chosen role keys to those that also apply to those roles (pass each one's full `roles` list), and add only the requirements that are new for them.
6. Add the requirements with `upsert_requirements` in document order, in batches: the reference exactly as written, a short title, the text, `source_text`, `roles`, and `parent` (the heading it sits under).
7. Summary: how many requirements, for which roles, the structure you found, the provisions you skipped as not auditable, with the reason for each group, and the lists you kept whole and those you split, with the reason. Mention anything you could not read or were unsure how to split.

## Propose mapping

1. Read the requirements of both sources named in the task (`search_requirements`, `get_requirement`). Existing links show up on each requirement; do not duplicate them.
2. Propose links from the first source to the second with `link_requirements`, in batches:
   - the type (`details`, `explains`, `implements`, `equivalent`, `conflicts`);
   - a one-line `note` with the reason, starting with "Low confidence:" where it applies.

   Many-to-many is normal. Do not link texts that merely share a topic.
3. Summary: links proposed by type, the low-confidence ones, and requirements of the first source with no counterpart.
