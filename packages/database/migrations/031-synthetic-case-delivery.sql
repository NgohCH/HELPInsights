DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'helpinsights_ticket_relay') THEN
        CREATE ROLE helpinsights_ticket_relay NOLOGIN NOSUPERUSER NOBYPASSRLS;
    END IF;
END
$$;

CREATE TABLE public.synthetic_case_deliveries (
    event_id uuid PRIMARY KEY REFERENCES public.case_handoff_events (event_id),
    state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'delivered', 'cancelled', 'failed')),
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    sends_started integer NOT NULL DEFAULT 0 CHECK (sends_started >= 0),
    sync_failures integer NOT NULL DEFAULT 0 CHECK (sync_failures >= 0),
    next_attempt_at timestamptz DEFAULT clock_timestamp(),
    lease_token uuid,
    lease_until timestamptz,
    ticket_id uuid UNIQUE,
    ticket_status text,
    status_revision integer,
    CHECK ((lease_token IS NULL) = (lease_until IS NULL)),
    CHECK ((state = 'delivered') = (ticket_id IS NOT NULL)),
    CHECK (
        (ticket_id IS NULL AND ticket_status IS NULL AND status_revision IS NULL)
        OR (ticket_id IS NOT NULL AND ticket_status IS NOT NULL AND status_revision IS NOT NULL
            AND status_revision = CASE ticket_status
                WHEN 'open' THEN 1 WHEN 'acknowledged' THEN 2 WHEN 'resolved' THEN 3 WHEN 'closed' THEN 4 ELSE 0 END
            AND status_revision BETWEEN 1 AND 4)
    )
);
ALTER TABLE public.synthetic_case_deliveries ENABLE ROW LEVEL SECURITY;
CREATE INDEX synthetic_case_deliveries_due ON public.synthetic_case_deliveries (next_attempt_at, event_id)
    WHERE state IN ('queued', 'delivered') AND next_attempt_at IS NOT NULL;

CREATE FUNCTION public.schedule_synthetic_case_delivery()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
    IF current_setting('helpinsights.synthetic_ticketing_relay', true) = 'on' THEN
        INSERT INTO public.synthetic_case_deliveries (event_id) VALUES (NEW.event_id);
    END IF;
    RETURN NEW;
END
$$;

CREATE TRIGGER schedule_synthetic_case_delivery
    AFTER INSERT ON public.case_handoff_events
    FOR EACH ROW EXECUTE FUNCTION public.schedule_synthetic_case_delivery();

CREATE FUNCTION public.read_synthetic_case_delivery(p_event_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
    SELECT jsonb_strip_nulls(jsonb_build_object(
        'eventId', d.event_id, 'state', d.state, 'ticketId', d.ticket_id,
        'ticketStatus', d.ticket_status, 'statusRevision', d.status_revision
    ))
    FROM public.synthetic_case_deliveries d
    JOIN public.case_handoff_events e ON e.event_id = d.event_id
    JOIN public.case_handoff_reviewers r ON r.workspace_id = e.workspace_id
    WHERE d.event_id = p_event_id
        AND r.user_id = nullif(current_setting('helpinsights.actor_id', true), '')::uuid
$$;

CREATE FUNCTION public.claim_synthetic_case_delivery(p_lease uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
    delivery public.synthetic_case_deliveries;
    event public.case_handoff_events;
BEGIN
    IF p_lease IS NULL THEN RETURN NULL; END IF;
    SELECT d.* INTO delivery FROM public.synthetic_case_deliveries d
    WHERE d.state IN ('queued', 'delivered') AND d.next_attempt_at <= clock_timestamp()
        AND (d.lease_until IS NULL OR d.lease_until <= clock_timestamp())
    ORDER BY d.next_attempt_at, d.event_id
    LIMIT 1 FOR UPDATE OF d SKIP LOCKED;
    IF NOT FOUND THEN RETURN NULL; END IF;

    IF delivery.state = 'queued' AND delivery.attempts >= 4 THEN
        UPDATE public.synthetic_case_deliveries SET state = 'failed', next_attempt_at = NULL,
            lease_token = NULL, lease_until = NULL WHERE event_id = delivery.event_id;
        RETURN NULL;
    END IF;

    UPDATE public.synthetic_case_deliveries SET lease_token = p_lease,
        lease_until = clock_timestamp() + interval '8 seconds',
        attempts = attempts + CASE WHEN delivery.state = 'queued' THEN 1 ELSE 0 END
    WHERE event_id = delivery.event_id;

    SELECT e.* INTO STRICT event FROM public.case_handoff_events e WHERE e.event_id = delivery.event_id;
    RETURN jsonb_strip_nulls(jsonb_build_object(
        'eventId', event.event_id, 'category', event.category, 'priority', event.priority,
        'sanitisedSummary', event.sanitised_summary, 'ticketId', delivery.ticket_id
    ));
END
$$;

CREATE FUNCTION public.begin_synthetic_case_send(p_event_id uuid, p_lease uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
    PERFORM 1 FROM public.synthetic_case_deliveries d
    WHERE d.event_id = p_event_id AND d.state = 'queued'
        AND d.lease_token = p_lease AND d.lease_until > clock_timestamp()
    FOR UPDATE OF d;
    IF NOT FOUND THEN RETURN false; END IF;

    PERFORM 1
    FROM public.case_handoff_events e
    JOIN public.case_handoff_basis b ON b.id = e.basis_id
        AND b.workspace_id = e.workspace_id AND b.survey_version_id = e.survey_version_id
    JOIN public.surveys s ON s.id = e.survey_id AND s.workspace_id = e.workspace_id
    JOIN public.survey_versions v ON v.id = e.survey_version_id AND v.survey_id = s.id
    WHERE e.event_id = p_event_id AND b.kind = 'synthetic_fixture' AND b.revoked_at IS NULL
        AND b.approved_at <= clock_timestamp() AND b.expires_at > clock_timestamp()
        AND NOT EXISTS (SELECT 1 FROM public.survey_disposal_tombstones t WHERE t.survey_id = s.id)
    FOR SHARE OF b, s, v;
    IF NOT FOUND THEN
        UPDATE public.synthetic_case_deliveries SET state = 'cancelled', next_attempt_at = NULL,
            lease_token = NULL, lease_until = NULL WHERE event_id = p_event_id;
        RETURN false;
    END IF;

    UPDATE public.synthetic_case_deliveries SET sends_started = sends_started + 1
    WHERE event_id = p_event_id AND lease_until > clock_timestamp();
    RETURN FOUND;
END
$$;

CREATE FUNCTION public.finish_synthetic_case_delivery(
    p_event_id uuid, p_lease uuid, p_outcome text, p_ticket uuid, p_status text, p_revision integer
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
    delivery public.synthetic_case_deliveries;
    expected_revision integer;
BEGIN
    SELECT d.* INTO delivery FROM public.synthetic_case_deliveries d
    WHERE d.event_id = p_event_id AND d.lease_token = p_lease AND d.lease_until > clock_timestamp()
    FOR UPDATE OF d;
    IF NOT FOUND THEN RETURN; END IF;
    expected_revision := CASE p_status
        WHEN 'open' THEN 1 WHEN 'acknowledged' THEN 2 WHEN 'resolved' THEN 3 WHEN 'closed' THEN 4 END;

    IF p_outcome = 'observed' AND p_ticket IS NOT NULL AND expected_revision = p_revision
        AND (delivery.ticket_id IS NULL OR delivery.ticket_id = p_ticket)
        AND (delivery.status_revision IS NULL OR p_revision >= delivery.status_revision) THEN
        UPDATE public.synthetic_case_deliveries SET state = 'delivered',
            ticket_id = p_ticket, ticket_status = p_status, status_revision = p_revision,
            sync_failures = 0, lease_token = NULL, lease_until = NULL,
            next_attempt_at = CASE WHEN p_status <> 'closed' THEN clock_timestamp() + interval '1 second' END
        WHERE event_id = p_event_id;
    ELSIF delivery.state = 'delivered' THEN
        UPDATE public.synthetic_case_deliveries SET sync_failures = sync_failures + 1,
            lease_token = NULL, lease_until = NULL,
            next_attempt_at = CASE WHEN sync_failures < 3
                THEN clock_timestamp() + make_interval(secs => (1 << sync_failures)) END
        WHERE event_id = p_event_id;
    ELSE
        UPDATE public.synthetic_case_deliveries SET
            state = CASE WHEN p_outcome = 'rejected' OR attempts >= 4 THEN 'failed' ELSE 'queued' END,
            lease_token = NULL, lease_until = NULL,
            next_attempt_at = CASE WHEN p_outcome <> 'rejected' AND attempts < 4
                THEN clock_timestamp() + make_interval(secs => (1 << (attempts - 1))) END
        WHERE event_id = p_event_id;
    END IF;
END
$$;

REVOKE ALL ON FUNCTION public.schedule_synthetic_case_delivery() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.read_synthetic_case_delivery(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.claim_synthetic_case_delivery(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.begin_synthetic_case_send(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.finish_synthetic_case_delivery(uuid, uuid, text, uuid, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.read_synthetic_case_delivery(uuid) TO helpinsights_app;
GRANT EXECUTE ON FUNCTION public.claim_synthetic_case_delivery(uuid) TO helpinsights_ticket_relay;
GRANT EXECUTE ON FUNCTION public.begin_synthetic_case_send(uuid, uuid) TO helpinsights_ticket_relay;
GRANT EXECUTE ON FUNCTION public.finish_synthetic_case_delivery(uuid, uuid, text, uuid, text, integer) TO helpinsights_ticket_relay;
