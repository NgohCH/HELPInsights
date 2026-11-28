# Live lobby PIN expiry display

- A connected presenter sees the existing PIN, expiry time, and downloadable lobby QR while the PIN is current. At the expiry time, the screen removes the displayed PIN and any open QR automatically. The presenter sees an expiry status and retains access to the manual guest join page.
- Use the exact issued timestamp for deterministic Chromium clock advancement. Keep the application, PostgreSQL and WebSocket connection real. Expire the disposable PostgreSQL fixture separately and confirm the existing join endpoint denies a fresh guest while the room is still in its lobby, with zero participant rows.
- Do not change the PIN lifetime, the room state, stored credentials or the guest endpoint. A resumed room still uses the existing behavior for a PIN the browser does not hold.
