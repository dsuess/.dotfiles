# Choose Pi workflows from the user request

Update `pi/agent/AGENTS.md` so Pi loads `spec-driven-development` for substantial code changes without waiting for `/drive-with-spec`. Keep explicit spec acceptance and leave routine fixes, mechanical edits, and read-only requests out of the formal workflow.

Recommend `/goal <objective>` once the task is clear and Pi can name the check or evidence that would prove completion. Keep persistent goal creation opt-in and independent of spec acceptance. Do not change either extension or its permissions.

Review the prompt against a substantial compatibility change, a routine fix with a known regression test, and a vague request without a finish check. Check the diff for whitespace errors. The repository's full Pi gate runs separately in a host terminal.
