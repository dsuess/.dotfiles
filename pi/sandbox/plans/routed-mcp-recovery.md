# Routed MCP idle and disconnect recovery

## Outcome

Keep healthy routed MCP connections usable throughout a Pi session without an
idle timeout. After a detected disconnect, the next tool call may revalidate
its original authority and reconnect before dispatch. A request already sent is
never replayed. Disabling, removing, changing or revoking a server, policy or
controller retirement, reload and shutdown invalidate existing declarations.
Unchanged restrictions include loopback-only HTTP, stdio confinement, message
limits, request deadlines, no OAuth or redirects, and host-native `--yolo`.

## Implementation

1. Reproduce idle GET expiry and blocked post-disconnect calls in transport and
   installed-manager tool-pipeline tests.
2. Bound HTTP GET setup but not an established SSE stream; retain request/body
   and cleanup deadlines. Forward send cancellation options through observation.
3. Retain previously verified tool declarations across transport loss, bound to
   server definition, tool identity and schema, controller and policy generation.
   Serialize on-demand recovery, revalidate authority, await old cleanup, and
   dispatch only the compatible fresh offering once. Explicit authority retirement
   invalidates disconnected records too. No automatic POST retry.
4. Exercise idle, HTTP restart, stdio exit, mid-call loss, concurrency, offering
   changes and authority retirement through the real manager/tool pipeline; keep
   transport safety and bypass regression checks. Update sandbox documentation.

## Live verification still required

In a deployed host session, separately observe: (1) Fibery search after two
minutes idle; (2) restart the loopback proxy and verify exactly one receipt on
the next call; (3) disable Fibery in user configuration and verify refusal with
no new connection. Local fixtures are not evidence of these live observations.
Run the full `npm --prefix pi run check` gate from an ordinary host terminal.
