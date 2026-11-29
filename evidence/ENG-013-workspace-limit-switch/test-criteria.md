# Late permission decisions after switching workspaces

Use a synthetic University creator who can publish surveys in two workspaces. Under the approved policy the creator has a response-limit grant only in the first workspace. Preserve the scoped grants throughout. Hold delivery of an actual permission result while the browser switches workspace, without substituting a policy decision.

A delayed approval must not expose the control in a denied workspace. A delayed denial must not clear a value entered in the approved workspace. Publish an unlimited survey in the denied workspace and a capped survey after switching back. Verify the payloads and persisted distribution settings.
