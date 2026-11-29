ALTER TABLE public.creator_tool_settings DROP CONSTRAINT creator_tool_settings_tool_check;
ALTER TABLE public.creator_tool_settings ADD CONSTRAINT creator_tool_settings_tool_check
    CHECK (tool IN ('template-copy', 'research-consent', 'response-limit'));
INSERT INTO public.creator_tool_settings (tool, mode) VALUES ('response-limit', 'all');

-- Order an administrator's grant changes with in-flight publication decisions.
CREATE FUNCTION public.lock_response_limit_policy() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
    PERFORM 1 FROM public.creator_tool_settings WHERE tool='response-limit' FOR UPDATE;
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public.lock_response_limit_policy() FROM PUBLIC;
CREATE TRIGGER response_limit_grant_insert BEFORE INSERT ON public.creator_tool_grants
    FOR EACH ROW WHEN (NEW.tool='response-limit') EXECUTE FUNCTION public.lock_response_limit_policy();
CREATE TRIGGER response_limit_grant_delete BEFORE DELETE ON public.creator_tool_grants
    FOR EACH ROW WHEN (OLD.tool='response-limit') EXECUTE FUNCTION public.lock_response_limit_policy();

CREATE FUNCTION public.response_limit_allowed(p_proof bytea, p_issuer text, p_workspace uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
    SELECT CASE WHEN p_issuer IS NULL THEN
        public.creator_tool_allowed(p_proof, p_workspace, 'response-limit')
    ELSE EXISTS (
        SELECT 1 FROM public.resolve_public_creator_session(p_proof, p_issuer) actor
        JOIN public.creator_tool_settings policy ON policy.tool = 'response-limit'
        WHERE actor.workspace_id = p_workspace AND (policy.mode = 'all' OR
            (policy.mode = 'approved' AND EXISTS (
                SELECT 1 FROM public.creator_tool_grants g
                WHERE g.tool = policy.tool AND g.workspace_id = p_workspace AND (
                    (g.subject_type = 'user' AND g.subject_id = actor.id) OR
                    (g.subject_type = 'group' AND EXISTS (
                        SELECT 1 FROM public.approved_identity_groups local_group
                        JOIN public.approved_identity_group_members m ON m.group_id = local_group.id
                        WHERE local_group.id = g.subject_id AND local_group.entra_issuer IS NULL AND m.user_id = actor.id
                    ))
                )
            ))
        )
    ) END
$$;
REVOKE ALL ON FUNCTION public.response_limit_allowed(bytea,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.response_limit_allowed(bytea,text,uuid) TO helpinsights_app;

ALTER FUNCTION public.register_capped_publication(bytea,uuid,integer) RENAME TO insert_capped_publication;
REVOKE ALL ON FUNCTION public.insert_capped_publication(bytea,uuid,integer) FROM helpinsights_app;

-- Older callers supply no session proof and can register caps only in the legacy all-creators mode.
CREATE FUNCTION public.register_capped_publication(p_token bytea, p_version uuid, p_limit integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
    PERFORM 1 FROM public.creator_tool_settings WHERE tool='response-limit' AND mode='all' FOR SHARE;
    IF NOT FOUND THEN RETURN false; END IF;
    RETURN public.insert_capped_publication(p_token,p_version,p_limit);
END
$$;
REVOKE ALL ON FUNCTION public.register_capped_publication(bytea,uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.register_capped_publication(bytea,uuid,integer) TO helpinsights_app;

CREATE FUNCTION public.register_capped_publication(p_token bytea, p_version uuid, p_limit integer, p_proof bytea, p_issuer text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE workspace uuid;
        actor uuid := nullif(current_setting('helpinsights.actor_id', true), '')::uuid;
BEGIN
    SELECT s.workspace_id INTO workspace FROM public.survey_versions v JOIN public.surveys s ON s.id=v.survey_id WHERE v.id=p_version;
    IF actor IS NULL OR workspace IS NULL THEN RETURN false; END IF;
    IF p_issuer IS NULL THEN
        IF NOT EXISTS (SELECT 1 FROM public.resolve_session(p_proof) s WHERE s.id=actor) THEN RETURN false; END IF;
    ELSIF NOT EXISTS (SELECT 1 FROM public.resolve_public_creator_session(p_proof,p_issuer) s WHERE s.id=actor AND s.workspace_id=workspace)
    THEN RETURN false; END IF;
    PERFORM 1 FROM public.creator_tool_settings WHERE tool='response-limit' FOR SHARE;
    IF NOT public.response_limit_allowed(p_proof,p_issuer,workspace) THEN RETURN false; END IF;
    RETURN public.insert_capped_publication(p_token,p_version,p_limit);
END
$$;
REVOKE ALL ON FUNCTION public.register_capped_publication(bytea,uuid,integer,bytea,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.register_capped_publication(bytea,uuid,integer,bytea,text) TO helpinsights_app;
