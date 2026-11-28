import { useEffect, useState } from "react";
import { api } from "./api.ts";

type CaseDelivery = {
  eventId: string;
  state: "queued" | "delivered" | "failed" | "cancelled";
  ticketId?: string;
  ticketStatus?: "open" | "acknowledged" | "resolved" | "closed";
};

const stateLabels = {
  queued: "Delivery queued",
  delivered: "Ticket created",
  failed: "Delivery failed",
  cancelled: "Delivery cancelled",
} as const;

const ticketLabels = {
  open: "Ticket open",
  acknowledged: "Ticket acknowledged",
  resolved: "Ticket resolved",
  closed: "Ticket closed",
} as const;

export function CaseDeliveryStatus({
  eventId,
  token,
}: {
  eventId: string;
  token: string;
}) {
  const [delivery, setDelivery] = useState<CaseDelivery>();
  const [error, setError] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let nextRead: ReturnType<typeof setTimeout> | undefined;
    async function readDelivery() {
      try {
        const { data } = await api<CaseDelivery>("/case-handoffs/" + eventId, {
          token,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setDelivery(data);
        if (
          data.state === "queued" ||
          (data.state === "delivered" && data.ticketStatus !== "closed")
        )
          nextRead = setTimeout(readDelivery, 500);
      } catch {
        if (!controller.signal.aborted) setError(true);
      }
    }
    void readDelivery();
    return () => {
      controller.abort();
      clearTimeout(nextRead);
    };
  }, [eventId, token]);

  const label = error
    ? "Delivery status is unavailable"
    : delivery?.ticketStatus
      ? ticketLabels[delivery.ticketStatus]
      : delivery
        ? stateLabels[delivery.state]
        : "Checking delivery status";
  return (
    <section className="panel" aria-labelledby="case-delivery-heading">
      <h2 id="case-delivery-heading">Delivery status</h2>
      <p aria-live="polite">{label}</p>
      {!error && delivery?.ticketId && (
        <p>Ticket reference {delivery.ticketId}</p>
      )}
    </section>
  );
}
