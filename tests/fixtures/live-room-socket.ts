import assert from "node:assert/strict";
import WebSocket from "ws";
import type { LiveSnapshot } from "../../apps/api/live-quiz-transport.ts";

export function observeLiveRoom(
  base: string,
  id: string,
  authorization: string,
  onSnapshot?: (snapshot: LiveSnapshot) => void,
) {
  const url = new URL("/api/v1/live-sessions/" + id + "/socket", base);
  url.protocol = "ws:";
  const socket = new WebSocket(url, { origin: base, handshakeTimeout: 5000 });
  let latest: LiveSnapshot | undefined;
  socket.on("error", () => socket.terminate());
  socket.once("open", () => socket.send(JSON.stringify({ authorization })));
  socket.on("message", (frame) => {
    latest = JSON.parse(frame.toString()).snapshot;
    if (latest) onSnapshot?.(latest);
  });
  return {
    close: () => socket.terminate(),
    async until(predicate: (current: NonNullable<typeof latest>) => boolean) {
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline && socket.readyState < WebSocket.CLOSING) {
        if (latest && predicate(latest)) return latest;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.fail("Expected WebSocket snapshot did not arrive");
    },
  };
}
