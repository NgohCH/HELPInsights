# Live lobby QR acceptance

- A presenter with the currently visible Live Poll, Classroom or Game Show lobby PIN can display a QR to share with participants. The manual PIN and join page remain available. Closed or resumed rooms without the original PIN do not reconstruct a QR.
- The QR contains the absolute same-origin join URL with the eight-digit PIN in its fragment. The guest form clears the fragment from the current URL and pre-fills the PIN. The participant chooses whether to join. Ordinary HTTP navigation and script requests carry no PIN in the URL.
- The existing HTTP join endpoint applies room, PIN expiry and rate checks. The WebSocket transport has a separate connection cap. QR admission uses the same endpoint and creates no separate credential. A malformed QR fragment never submits a join.
- A mobile Chromium guest reaches the exact host room over a real WebSocket and PostgreSQL records one participant. A PIN seen in a saved QR cannot join after the real room ends. The formal assessment admission workflow retains its existing institutional eligibility checks.
