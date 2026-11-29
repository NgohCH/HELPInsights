-- Reuse immutable question types captured at publication pinning, including studies created before this migration.
CREATE FUNCTION public.study_wave_item_types(p_study uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
    SELECT COALESCE(jsonb_object_agg(w.wave,w.item_types),'{}'::jsonb)
    FROM public.research_study_waves w WHERE w.study_id=p_study
$$;
REVOKE ALL ON FUNCTION public.study_wave_item_types(uuid) FROM PUBLIC, helpinsights_app;

CREATE OR REPLACE FUNCTION public.study_metadata(s public.research_studies) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
    SELECT s.config || jsonb_build_object('id',s.id,'workspaceId',s.workspace_id,'createdAt',s.created_at,'expiresAt',s.expires_at,
        'waveItemTypes',public.study_wave_item_types(s.id),'waveVersionHashes',COALESCE((SELECT jsonb_object_agg(w.wave,w.version_hash) FROM public.research_study_waves w WHERE w.study_id=s.id),'{}'::jsonb))
$$;

CREATE OR REPLACE FUNCTION public.study_participant_read(p_digest bytea) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
    SELECT COALESCE((SELECT jsonb_build_object('outcome','ok','data',jsonb_build_object(
        'title',s.config->'title','expiresAt',s.expires_at,'waveItemTypes',public.study_wave_item_types(s.id),'items',s.config->'items','waves',(
            SELECT jsonb_agg(jsonb_build_object('wave',w.wave,'label',wave_entry->'label','completed',r.wave IS NOT NULL) ORDER BY w.wave)
              FROM jsonb_array_elements(s.config->'waves') wave_entry JOIN public.research_study_waves w
              ON w.study_id=s.id AND w.wave=(wave_entry->>'wave')::integer LEFT JOIN public.research_study_records r
              ON r.study_id=s.id AND r.participant_key=l.participant_key AND r.wave=w.wave
        ))) FROM public.research_study_links l JOIN public.research_studies s ON s.id=l.study_id
        WHERE l.token_digest=p_digest AND s.expires_at>statement_timestamp() AND public.study_link_allowed(l.issued_by,s.workspace_id)),
        '{"outcome":"missing"}'::jsonb)
$$;
