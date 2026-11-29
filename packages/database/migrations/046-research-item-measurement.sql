-- Old configurations stay byte-for-byte intact. Only new studies acquire a declared
-- measurement level in each item, independent from optional labels for numeric values.
ALTER FUNCTION public.study_create(bytea,uuid,jsonb) RENAME TO study_create_without_measure;
REVOKE ALL ON FUNCTION public.study_create_without_measure(bytea,uuid,jsonb) FROM PUBLIC, helpinsights_app;

CREATE FUNCTION public.study_create(p_proof bytea,p_workspace uuid,p_config jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
    items jsonb;
    result jsonb;
    new_study_id uuid;
BEGIN
    IF NOT public.study_access(p_proof,p_workspace) THEN RETURN '{"outcome":"forbidden"}'; END IF;
    IF jsonb_typeof(p_config->'items') IS DISTINCT FROM 'array' THEN RETURN '{"outcome":"invalid"}'; END IF;
    IF EXISTS(SELECT FROM jsonb_array_elements(p_config->'items') item
        WHERE jsonb_typeof(item) <> 'object' OR (item ? 'measure' AND
            (jsonb_typeof(item->'measure') <> 'string' OR item->>'measure' NOT IN ('nominal','ordinal','scale')))) THEN
        RETURN '{"outcome":"invalid"}';
    END IF;

    -- Reuse the original authorization, governance, bounds and publication validation.
    SELECT COALESCE(jsonb_agg(item-'measure' ORDER BY n),'[]'::jsonb) INTO items
    FROM jsonb_array_elements(p_config->'items') WITH ORDINALITY entries(item,n);
    result := public.study_create_without_measure(p_proof,p_workspace,jsonb_set(p_config,'{items}',items));
    IF result->>'outcome'<>'ok' THEN RETURN result; END IF;
    new_study_id := (result->'data'->>'id')::uuid;

    SELECT jsonb_agg(item || jsonb_build_object('measure',COALESCE(item->>'measure',(
        SELECT CASE WHEN bool_and((w.item_types->>(item->>'code')) IN ('rating','nps')) THEN 'ordinal' ELSE 'scale' END
        FROM public.research_study_waves w WHERE w.study_id=new_study_id
    ))) ORDER BY n) INTO items
    FROM jsonb_array_elements(p_config->'items') WITH ORDINALITY entries(item,n);

    UPDATE public.research_studies s SET config=jsonb_set(s.config,'{items}',items)
        WHERE s.id=new_study_id RETURNING public.study_metadata(s) INTO result;
    RETURN jsonb_build_object('outcome','ok','data',result);
END
$$;
REVOKE ALL ON FUNCTION public.study_create(bytea,uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.study_create(bytea,uuid,jsonb) TO helpinsights_app;
