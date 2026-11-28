CREATE TABLE public.first_admin_setup (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    issuer text COLLATE "C" NOT NULL CHECK (issuer = 'http://oidc-simulator:3002'),
    subject text COLLATE "C" NOT NULL CHECK (subject ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$'),
    proof_hash bytea CHECK (octet_length(proof_hash) = 32),
    issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    expires_at timestamptz NOT NULL CHECK (expires_at <= issued_at + interval '5 minutes'),
    completed_at timestamptz,
    completed_user_id uuid,
    CHECK (
        (proof_hash IS NOT NULL AND completed_at IS NULL AND completed_user_id IS NULL)
        OR (proof_hash IS NULL AND completed_at IS NOT NULL AND completed_user_id IS NOT NULL)
    )
);

ALTER TABLE public.first_admin_setup ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.first_admin_setup FROM PUBLIC, helpinsights_app, helpinsights_identity;

CREATE FUNCTION public.redeem_first_admin(p_issuer text, p_subject text, p_proof_hash bytea)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
    setup public.first_admin_setup%ROWTYPE;
    target_user uuid;
BEGIN
    IF current_database()::text !~ '^helpinsights_first_admin_[a-f0-9]{12}$' THEN
        RETURN false;
    END IF;

    SELECT * INTO setup FROM public.first_admin_setup WHERE singleton FOR UPDATE;
    IF NOT FOUND OR setup.completed_at IS NOT NULL OR setup.expires_at <= clock_timestamp()
        OR setup.issuer IS DISTINCT FROM p_issuer OR setup.subject IS DISTINCT FROM p_subject
        OR setup.proof_hash IS DISTINCT FROM p_proof_hash THEN
        RETURN false;
    END IF;

    LOCK TABLE public.system_administrators IN SHARE ROW EXCLUSIVE MODE;
    IF EXISTS (SELECT 1 FROM public.system_administrators) THEN
        RETURN false;
    END IF;

    SELECT b.user_id INTO target_user FROM public.institutional_principal_bindings b
    JOIN public.users u ON u.id = b.user_id
    WHERE b.issuer = setup.issuer AND b.subject = setup.subject
    FOR SHARE OF b, u;
    IF NOT FOUND OR setup.expires_at <= clock_timestamp() THEN
        RETURN false;
    END IF;

    INSERT INTO public.system_administrators (user_id) VALUES (target_user);
    UPDATE public.first_admin_setup SET
        proof_hash = NULL,
        completed_at = clock_timestamp(),
        completed_user_id = target_user
    WHERE singleton AND expires_at > clock_timestamp();
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Synthetic first administrator setup expired' USING ERRCODE = '55000';
    END IF;
    RETURN true;
END
$$;

REVOKE ALL ON FUNCTION public.redeem_first_admin(text, text, bytea) FROM PUBLIC, helpinsights_app, helpinsights_identity;
