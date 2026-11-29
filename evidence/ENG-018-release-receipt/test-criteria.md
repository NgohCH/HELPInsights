# Target and release identity on a checklist receipt

A synthetic operator can bind the deployment readiness receipt to a short target alias and an immutable SHA-256 artifact digest. Both identifiers are required together, must be unambiguous, and can be combined with optional feature checks. Invalid or partial identifiers stop before attestation and their raw values are never echoed. A failed or interrupted checklist retains the supplied identity. The existing rehearsal without release metadata remains compatible. Recording metadata does not contact the target.
