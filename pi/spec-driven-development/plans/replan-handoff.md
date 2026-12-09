# Preserve actionable replan blockers

The `/goal` integration stopped before edits because the accepted spec referred to an audit available only in the parent conversation. The planner could not recover that context, and the second worker report hit the existing replan bound without surfacing its reason.

- Put necessary, verified handoff facts in the accepted spec instead of sharing the parent transcript or broadening role access.
- Keep the one-replan bound. Include the latest worker constraint when the bound stops a run.
- Prove the diagnostic and the absence of a verifier dispatch with `node --test pi/spec-driven-development/graph.test.mjs`.

The existing failed checkpoint is not replayed. The `/goal` integration needs a fresh accepted run with the exact audited pin and tool effects in its handoff.
