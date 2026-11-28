# ENG-017b worker recovery inbox test criteria

The inbox projects existing redacted recovery episodes. Only appointed
platform operators can read or acknowledge a notice. Each operator owns
a separate immutable receipt. The scope is opt-in test recording and
in-app visibility with no delivery channel.

- A recovery event produces one fixed notice. The paired detection and a
  manually recorded recovery are excluded. GET and POST reject absent
  credentials, viewers and ordinary workspace actors.
- Acknowledging one notice twice concurrently returns the same timestamp.
  SQL shows one receipt bound to the verified operator. A second operator
  still sees an open notice, and cannot read the first operator's receipt
  under the application role. Reject unknown, detection and manual IDs.
- Chromium shows the inbox only after operator authentication. Acknowledge
  the selected recovery and verify the status survives page reload. The
  existing incident history grants no additional rights.
- Both a signed University operator and a disposable development operator
  can use the inbox. A University peer has an independent receipt. Viewers,
  an approved public creator even with a fixture operations membership, and
  a cross-origin University acknowledgement are refused.
- Seed an existing worker episode under migration 028, apply 029 twice,
  preserve every old migration checksum and episode row, then acknowledge
  the existing recovery with the application role.
- The default configuration does not expose either inbox route or
  acknowledgement. All data and role membership are synthetic.
- Keyboard acknowledgement moves focus to the same notice's status. At the
  100-item limit, older unread notices outrank newer acknowledged history
  for the current operator. A peer with 100 newer unread notices finds the
  next unread entry on the next fetch after acknowledging one.

Expected baseline red is HTTP 404 for the inbox and a missing browser
notice region. Use the labeled disposable local PostgreSQL stack.
