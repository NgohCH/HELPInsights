-- Recheck deadlines after obtaining the locks. Unchanged locked tuples need
-- not have the WHERE clause's time predicates evaluated again by PostgreSQL.
CREATE OR REPLACE FUNCTION public.begin_synthetic_case_send(p_event_id uuid, p_lease uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
    v_lease_until timestamptz;
    v_approved_at timestamptz;
    v_expires_at timestamptz;
    v_revoked_at timestamptz;
    v_survey_id uuid;
    v_has_basis boolean;
    v_now timestamptz;
BEGIN
    SELECT d.lease_until INTO v_lease_until FROM public.synthetic_case_deliveries d
    WHERE d.event_id = p_event_id AND d.state = 'queued'
        AND d.lease_token = p_lease AND d.lease_until > clock_timestamp()
    FOR UPDATE OF d;
    IF NOT FOUND OR v_lease_until <= clock_timestamp() THEN RETURN false; END IF;

    SELECT b.approved_at, b.expires_at, b.revoked_at, s.id
        INTO v_approved_at, v_expires_at, v_revoked_at, v_survey_id
    FROM public.case_handoff_events e
    JOIN public.case_handoff_basis b ON b.id = e.basis_id
        AND b.workspace_id = e.workspace_id AND b.survey_version_id = e.survey_version_id
    JOIN public.surveys s ON s.id = e.survey_id AND s.workspace_id = e.workspace_id
    JOIN public.survey_versions v ON v.id = e.survey_version_id AND v.survey_id = s.id
    WHERE e.event_id = p_event_id AND b.kind = 'synthetic_fixture'
    FOR SHARE OF b, s, v;

    v_has_basis := FOUND;
    v_now := clock_timestamp();
    IF v_lease_until <= v_now THEN RETURN false; END IF;
    IF NOT v_has_basis OR v_revoked_at IS NOT NULL
        OR v_approved_at > v_now OR v_expires_at <= v_now
        OR EXISTS (SELECT 1 FROM public.survey_disposal_tombstones t WHERE t.survey_id = v_survey_id)
    THEN
        UPDATE public.synthetic_case_deliveries SET state = 'cancelled', next_attempt_at = NULL,
            lease_token = NULL, lease_until = NULL
        WHERE event_id = p_event_id AND lease_until > clock_timestamp();
        RETURN false;
    END IF;

    UPDATE public.synthetic_case_deliveries SET sends_started = sends_started + 1
    WHERE event_id = p_event_id AND lease_until > clock_timestamp()
        AND v_expires_at > clock_timestamp();
    RETURN FOUND;
END
$$;

CREATE OR REPLACE FUNCTION public.finish_synthetic_case_delivery(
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
    IF NOT FOUND OR delivery.lease_until <= clock_timestamp() THEN RETURN; END IF;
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
