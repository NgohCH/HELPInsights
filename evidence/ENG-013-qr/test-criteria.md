# Public survey QR sharing acceptance

- An authorised creator can open a QR code after explicitly publishing an open survey from saved details or the editor. The existing respondent link remains an accessible fallback.
- The image encodes the exact absolute survey URL from the publication receipt. An independent decoder reads the displayed pixels and the downloaded PNG. The browser does not send the URL to a QR service.
- The decoded link opens on a fresh mobile browser, accepts a response and persists the answer under the exact publication in PostgreSQL.
- After collection ends, the screen hides the QR and the printed URL no longer accepts responses. Invitation-only and University-only links retain their own access boundaries.
- The QR is available while the initial link is visible. The raw token stays out of persistent QR storage. Synthetic operation requires no live identity provider or messaging.
