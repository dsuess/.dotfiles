# Make automatic draft review reliable

Accept a single final top-level `pi-outcome-spec` block even after introductory prose or across assistant text parts. Ignore fenced examples. If a recognized draft is malformed or cannot open while another workflow or queued input is pending, show the reason and the manual `/drive-with-spec` path. Keep the explicit approval, diagram checks, worktree lock, and child admission unchanged.

Verify the final assistant message through `agent_settled` with both a malformed draft and a valid split draft; the latter must reach confirmation and rejecting it must start no work. Run the spec workflow tests and isolated profile discovery. Do not deploy from the harness.
