CREATE FUNCTION public.public_creator_approval_json(a public.public_creator_approvals)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog, public
AS $$
    SELECT jsonb_build_object(
        'id', a.id,
        'issuer', a.issuer,
        'subject', a.subject,
        'userId', a.user_id,
        'workspaceId', a.workspace_id,
        'approvedBy', a.approved_by,
        'approvedAt', a.approved_at,
        'revokedBy', a.revoked_by,
        'revokedAt', a.revoked_at
    )
$$;

CREATE FUNCTION public.read_public_creator_approvals(p_proof bytea, p_issuer text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
    SELECT coalesce((
        SELECT jsonb_agg(public.public_creator_approval_json(a) ORDER BY a.approved_at DESC, a.id DESC)
        FROM public.public_creator_approvals a
        WHERE a.issuer = p_issuer
    ), '[]'::jsonb)
    WHERE public.tool_settings_admin(p_proof) IS NOT NULL
$$;

CREATE FUNCTION public.lock_public_creator_approval_admin(p_proof bytea)
RETURNS uuid LANGUAGE sql VOLATILE SET search_path = pg_catalog, public
AS $$
    SELECT administrator.user_id FROM public.system_administrators administrator
    WHERE administrator.user_id = public.tool_settings_admin(p_proof)
    FOR SHARE OF administrator
$$;

CREATE FUNCTION public.approve_public_creator(
    p_proof bytea, p_issuer text, p_subject text, p_user uuid, p_workspace uuid
)
RETURNS TABLE (outcome text, approval jsonb)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
    administrator uuid := public.lock_public_creator_approval_admin(p_proof);
    granted public.public_creator_approvals;
BEGIN
    IF administrator IS NULL THEN
        RETURN QUERY SELECT 'forbidden'::text, NULL::jsonb;
        RETURN;
    END IF;

    IF p_subject IS NULL OR p_subject COLLATE "C" !~ '^[!-~]{1,255}$' THEN
        RETURN QUERY SELECT 'invalid'::text, NULL::jsonb;
        RETURN;
    END IF;

    PERFORM 1 FROM public.workspace_memberships m
    WHERE m.user_id = p_user AND m.workspace_id = p_workspace AND m.role IN ('owner', 'editor')
    FOR SHARE OF m;
    IF NOT FOUND THEN
        RETURN QUERY SELECT 'invalid'::text, NULL::jsonb;
        RETURN;
    END IF;

    INSERT INTO public.public_creator_approvals (issuer, subject, user_id, workspace_id, approved_by)
    VALUES (p_issuer, p_subject, p_user, p_workspace, administrator)
    ON CONFLICT (issuer, subject) WHERE revoked_at IS NULL DO NOTHING
    RETURNING * INTO granted;
    IF NOT FOUND THEN
        RETURN QUERY SELECT 'conflict'::text, NULL::jsonb;
        RETURN;
    END IF;

    RETURN QUERY SELECT 'approved'::text, public.public_creator_approval_json(granted);
END
$$;

CREATE FUNCTION public.revoke_public_creator_approval(p_proof bytea, p_issuer text, p_approval uuid)
RETURNS TABLE (outcome text, approval jsonb)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
    administrator uuid := public.lock_public_creator_approval_admin(p_proof);
    granted public.public_creator_approvals;
BEGIN
    IF administrator IS NULL THEN
        RETURN QUERY SELECT 'forbidden'::text, NULL::jsonb;
        RETURN;
    END IF;

    SELECT a.* INTO granted FROM public.public_creator_approvals a
    WHERE a.id = p_approval AND a.issuer = p_issuer
    FOR UPDATE OF a;
    IF NOT FOUND THEN
        RETURN QUERY SELECT 'missing'::text, NULL::jsonb;
        RETURN;
    END IF;

    IF granted.revoked_at IS NULL THEN
        UPDATE public.public_creator_approvals a
        SET revoked_by = administrator, revoked_at = clock_timestamp()
        WHERE a.id = granted.id
        RETURNING * INTO granted;
    END IF;

    RETURN QUERY SELECT 'revoked'::text, public.public_creator_approval_json(granted);
END
$$;

REVOKE ALL ON FUNCTION public.public_creator_approval_json(public.public_creator_approvals) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.lock_public_creator_approval_admin(bytea) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.read_public_creator_approvals(bytea, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.approve_public_creator(bytea, text, text, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.revoke_public_creator_approval(bytea, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.read_public_creator_approvals(bytea, text) TO helpinsights_app;
GRANT EXECUTE ON FUNCTION public.approve_public_creator(bytea, text, text, uuid, uuid) TO helpinsights_app;
GRANT EXECUTE ON FUNCTION public.revoke_public_creator_approval(bytea, text, uuid) TO helpinsights_app;
