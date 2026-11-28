# Public survey response cap acceptance

An optional integer from 1 to 10,000 limits an ordinary anonymous publication. A blank saved-publication field omits the setting. Use a separate counter and receipt namespace for each published version. Additive migration 040 follows the exact 038 and 039 predecessors.

- Before any product change, observe that the real API rejects a valid cap and that the saved publication form lacks the labelled control.
- Reject out-of-range, fractional and nonnumeric values and capped University, invitation or research-consent publications before any version is created. The restricted modes still publish through their existing authorized path when no cap is supplied.
- With cap two, run concurrent distinct-key submissions against PostgreSQL. Exactly two valid responses commit. Each later valid submission returns 409 with the existing error envelope and the message "This survey has reached its response limit". A full response reveals no totals. The same accepted key and canonical answers retain their original 200 receipt. A changed valid answer with that key retains the existing conflict.
- Publish a new version with its own cap. It accepts responses independently. The original link stays full and the matching earlier receipt remains unchanged.
- Configure the cap in the mobile saved-publication form. A fresh anonymous guest submits successfully and another is refused. Leave the next cap blank and verify independent submissions. Select the older publication in Results and verify its exact PostgreSQL count and JASP CSV.
- A complete public definition or receipt never includes the cap or its counter. Verify that the application role cannot read or modify the counter table directly and that its stored count matches the accepted rows.
- Exhaustion raises a dedicated PostgreSQL error through the existing acceptance entry point so older code cannot report a receipt. Capped registration enforces an approved public creator's workspace even if the actor has memberships in both workspaces.

## Upgrade and restore

Seed a publication and receipt at migration 039. Applying 040 must preserve the receipt and leave the existing publication uncapped. Back up and restore a full capped publication, verify the stored count and retry receipt, and confirm further new responses are refused.
