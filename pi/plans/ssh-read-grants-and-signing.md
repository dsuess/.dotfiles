# SSH read grants and sandboxed Git signing

- Permit explicitly configured read-only grants under the SSH credential root; keep read-write grants and special-file targets rejected, including through aliases. Other protected roots remain excluded.
- Preserve generated HOME while exposing the host global Git configuration to sandboxed Git and resolving a home-relative global signing key to its host path. Do not grant the signing key automatically; repository Git configuration retains precedence.
- Cover grant validation and policy composition, plus native Git signing with a synthetic key and generated HOME. Document the key-disclosure risk and the explicit grant step.
- Run focused deterministic tests and native tests when supported. The full Pi gate must be run in an ordinary host terminal; do not deploy from the sandbox.
