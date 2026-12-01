# Pi Sandbox Context

This glossary defines Pi's sandbox authority and grant scopes. It separates shared defaults from each client's access and each conversation's execution mode.

## Language

**Saved grant**:
A global configured default for read-only or read-write access to a safe existing regular file or directory.
_Avoid_: Session grant, once grant

**Effective grant**:
A configured file or directory grant, including validated target identity and type, in one client's active effective policy.
_Avoid_: Global active grant

**Derived access**:
Workspace or tool access independent of saved grants.
_Avoid_: Editable grant

**Effective policy**:
One client's active snapshot of derived access and effective grants.
_Avoid_: Shared session policy

**Sandbox on**:
The execution mode that confines core file and shell operations to sandbox authority.
_Avoid_: Planning mode

**Sandbox off**:
An explicit conversation-local execution mode with ordinary host-user authority.
_Avoid_: Controller bypass mode, permanent grant

**Project trust**:
Permission for Pi to read project configuration and load project resources in the current session.
_Avoid_: MCP approval, filesystem grant

**User-configured routed authority**:
Authority derived from an enabled, valid user MCP definition, independent of project trust and saved project approval.
It adds no filesystem access; stdio remains sandboxed and loopback HTTP authorizes host endpoint access.
_Avoid_: Project approval, host stdio permission

**Routed MCP approval**:
Saved authority for project-local stdio launch definitions or literal loopback HTTP endpoints in one canonical workspace.
It binds launch or endpoint fingerprints, not source contents, and adds no filesystem access.
HTTP authorizes host proxy access; proxy operations run outside SRT.
_Avoid_: Project trust, folder grant

**Planning mutation guard**:
An independent restriction on mutations, separate from sandbox execution mode.
_Avoid_: Sandbox permission

**Private Docker**:
The workspace-specific Docker authority isolated from host containers and host Docker credentials.
_Avoid_: Host Docker exception

**Host Docker**:
The Docker authority selected by ordinary host-user configuration.
_Avoid_: Private sidecar

## Relationships

- One **Saved grant** can supply **Effective grants** in multiple clients.
- Each client has one **Effective policy**, separate from other clients that share a controller.
- An **Effective policy** combines **Derived access** and **Effective grants**.
- Removal of a **Saved grant** does not revoke **Derived access**.
- **Sandbox off** belongs to one conversation in one client, not the shared controller or its child agents.
- The **Planning mutation guard** restricts mutations in both **Sandbox on** and **Sandbox off**.
- **Sandbox on** selects **Private Docker**. **Sandbox off** selects **Host Docker**.
- **Project trust** permits the project MCP configuration read but does not supply **Routed MCP approval**.
- **User-configured routed authority** requires no **Routed MCP approval**. A project-controlled override requires project approval instead.
- **Routed MCP approval** adds no **Saved grant** or **Effective grant** and does not change **Sandbox on** or **Sandbox off**.
- Routed MCP stdio processes retain sandbox authority even during **Sandbox off**. Eligible HTTP retains host endpoint authority, bound to the current client policy.
- The **Planning mutation guard** blocks general MCP tools for both transports. User servers and HTTP cannot receive the reviewed project Serena inspection exception.

## Example dialogue

> **Dev:** "Does a new **Saved grant** change every client's **Effective policy**?"
> **Domain expert:** "No. Existing clients retain separate snapshots until an explicit refresh. New clients use the saved defaults."
> **Dev:** "Does **Sandbox off** also disable the **Planning mutation guard**?"
> **Domain expert:** "No. Host-user authority and permission to mutate are separate."

## Flagged ambiguities

- "Session grant" conflated saved defaults with active access. Resolved: **Saved grant** and **Effective grant** have distinct scopes.
- "Sandbox off" implied a shared-controller change. Resolved: it selects host execution for one client's current conversation only.
- "Docker access" conflated isolated and host authority. Resolved: **Private Docker** and **Host Docker** remain separate.
