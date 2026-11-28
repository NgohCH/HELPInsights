# Question order randomization acceptance

- A creator can opt in per page from saved draft editing. Draft preview and the respondent page use the same ordering rule, and omit the option by default for older definitions.
- Questions linked to each other by same-page visibility or answer-label rules stay in their authored positions. The independent questions within that page are shuffled once per open form. Switching an answer, opening a follow-up and validating a form leave the remaining order and entered values intact.
- Page order, option order, IDs, answer validation, published snapshots and authored export columns stay stable. New publications may change the setting without rewriting an older publication.
- Browser acceptance uses a deterministic random sample to prove an actual order change. It submits a synthetic response from a mobile context and verifies the canonical answers and publication in PostgreSQL.
- This setting randomizes presentation order within a form visit. A fresh visit may use a new order. It is not a research assignment or audit trail for display order.
