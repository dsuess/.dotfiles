---
name: spec-review
description: Resolve feedback on a Pi specification, including full-document and revision-diff tuicr comments, before requesting explicit spec agreement. Use when the user comments on a spec or the workflow returns spec-review feedback.
---

# Specification Feedback

Use the complete comment set and exact revision supplied by the workflow. Do not
search for the newest plan, edit workflow artifacts directly, or interpret ordinary
comments as Claude's `!`/`?` marker protocol. Historical/old-side anchors provide
context, not instructions to restore deleted requirements.

1. Inventory every comment in supplied order, including questions without a `?`.
2. Quote each comment's exact text; prefix every line of multiline comments with
   `> `. Follow it with **Resolution:**, answering the question or describing the
   requested change and its effect on the spec. IDs are internal tracking aids,
   not substitutes for the user's words.
3. Investigate answerable questions from repository evidence. Clearly label
   assumptions. Do not silently convert questions into spec changes.
4. Reconcile conflicting feedback. Collect unresolved user-owned decisions and ask
   them together after useful investigation; recommend an answer for each. Do not
   ask the user to choose routine implementation details.
5. Once all material questions are resolved, present one complete revised spec
   through `show_spec`, preserving acceptance IDs where their meaning is unchanged.
   Record accepted decisions, outcomes, edge cases, non-goals and verification.
   A changed spec requires fresh agreement; review dismissal is not approval.

The coordinator handles this interaction. Delegated children report gaps rather
than invoking approval tools or questioning users. The output is a revised spec,
not code changes or an implementation plan for user approval.
