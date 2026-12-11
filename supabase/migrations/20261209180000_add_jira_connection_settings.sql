BEGIN;

-- Jira settings of a project (#75, FR-01): one row per project.
--
-- The table is in the private schema, which the Data API does not expose, and
-- no role may read it directly. Users reach it only through the functions
-- below, which check the project role. The API token is stored encrypted by
-- the Next.js server (AES-256-GCM, key in JIRA_TOKEN_ENCRYPTION_KEY), so the
-- database never holds the token in plain text and the stored value is useless
-- without the server's key.
CREATE TABLE meet2build_private.jira_connections (
    project_id UUID PRIMARY KEY
        REFERENCES public.projects(id) ON DELETE RESTRICT,
    -- Jira Cloud only. The server sends the token to this address, so it is
    -- limited to Atlassian sites.
    site_url TEXT NOT NULL
        CHECK (site_url ~ '^https://[a-z0-9]([a-z0-9-]*[a-z0-9])?\.atlassian\.net$'),
    project_key TEXT NOT NULL
        CHECK (project_key ~ '^[A-Z][A-Z0-9_]{1,254}$'),
    account_email TEXT NOT NULL
        CHECK (
            char_length(account_email) <= 254
            AND account_email ~ '^[^[:space:]@]+@[^[:space:]@]+$'
        ),
    api_token_encrypted TEXT NOT NULL
        CHECK (api_token_encrypted ~ '^v1:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$'),
    updated_by UUID NOT NULL
        REFERENCES auth.users(id) ON DELETE RESTRICT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE meet2build_private.jira_connections ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE meet2build_private.jira_connections
FROM PUBLIC, anon, authenticated, service_role;


-- What the project screen shows. A member sees only whether Jira is
-- configured; an owner also sees the settings and whether a token is saved.
-- The token itself is never returned.
CREATE FUNCTION meet2build_private.get_jira_settings(p_project_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_role TEXT;
    v_connection meet2build_private.jira_connections%ROWTYPE;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
    END IF;

    IF p_project_id IS NULL THEN
        RAISE EXCEPTION 'Project ID is required' USING ERRCODE = '22023';
    END IF;

    SELECT pm.role INTO v_role
    FROM public.project_members AS pm
    WHERE pm.project_id = p_project_id AND pm.user_id = auth.uid();

    IF NOT FOUND THEN
        RAISE SQLSTATE 'PT404' USING MESSAGE = 'Project not found';
    END IF;

    SELECT * INTO v_connection
    FROM meet2build_private.jira_connections AS c
    WHERE c.project_id = p_project_id;

    IF v_role <> 'owner' THEN
        RETURN jsonb_build_object('configured', FOUND);
    END IF;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('configured', false, 'hasToken', false);
    END IF;

    RETURN jsonb_build_object(
        'configured', true,
        'siteUrl', v_connection.site_url,
        'projectKey', v_connection.project_key,
        'email', v_connection.account_email,
        'hasToken', true
    );
END;
$$;


-- Saves the settings. Only owners; the project row is locked so a role change
-- cannot interleave. Without a new token the saved one is kept, and the first
-- save needs a token. Returns the owner's view of the saved settings.
CREATE FUNCTION meet2build_private.save_jira_settings(
    p_project_id UUID,
    p_site_url TEXT,
    p_project_key TEXT,
    p_email TEXT,
    p_api_token_encrypted TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    -- Authentication, owner role (PT403) and membership (PT404), with the
    -- project row locked.
    PERFORM meet2build_private.lock_project_for_membership_change(p_project_id);

    BEGIN
        IF p_api_token_encrypted IS NULL THEN
            UPDATE meet2build_private.jira_connections AS c
            SET site_url = p_site_url,
                project_key = p_project_key,
                account_email = p_email,
                updated_by = auth.uid(),
                updated_at = now()
            WHERE c.project_id = p_project_id;

            IF NOT FOUND THEN
                RAISE EXCEPTION 'API token is required' USING ERRCODE = '22023';
            END IF;
        ELSE
            INSERT INTO meet2build_private.jira_connections (
                project_id, site_url, project_key, account_email,
                api_token_encrypted, updated_by
            )
            VALUES (
                p_project_id, p_site_url, p_project_key, p_email,
                p_api_token_encrypted, auth.uid()
            )
            ON CONFLICT (project_id) DO UPDATE
            SET site_url = EXCLUDED.site_url,
                project_key = EXCLUDED.project_key,
                account_email = EXCLUDED.account_email,
                api_token_encrypted = EXCLUDED.api_token_encrypted,
                updated_by = EXCLUDED.updated_by,
                updated_at = now();
        END IF;
    EXCEPTION
        WHEN check_violation OR not_null_violation THEN
            RAISE EXCEPTION 'Invalid Jira settings' USING ERRCODE = '22023';
    END;

    RETURN meet2build_private.get_jira_settings(p_project_id);
END;
$$;


-- The saved connection for server code that talks to Jira (the connection
-- test and the export, #74). Any member may call it, because members export
-- tasks too. It returns the token only in its encrypted form, which the
-- Next.js server decrypts with its key. No row: Jira is not configured.
CREATE FUNCTION meet2build_private.get_jira_connection(p_project_id UUID)
RETURNS TABLE (
    site_url TEXT,
    project_key TEXT,
    account_email TEXT,
    api_token_encrypted TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
    END IF;

    IF p_project_id IS NULL THEN
        RAISE EXCEPTION 'Project ID is required' USING ERRCODE = '22023';
    END IF;

    IF NOT (SELECT meet2build_private.is_project_member(p_project_id)) THEN
        RAISE SQLSTATE 'PT404' USING MESSAGE = 'Project not found';
    END IF;

    RETURN QUERY
    SELECT c.site_url, c.project_key, c.account_email, c.api_token_encrypted
    FROM meet2build_private.jira_connections AS c
    WHERE c.project_id = p_project_id;
END;
$$;


CREATE FUNCTION public.get_jira_settings(p_project_id UUID)
RETURNS JSONB
LANGUAGE SQL
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
    SELECT meet2build_private.get_jira_settings(p_project_id);
$$;

CREATE FUNCTION public.save_jira_settings(
    p_project_id UUID,
    p_site_url TEXT,
    p_project_key TEXT,
    p_email TEXT,
    p_api_token_encrypted TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE SQL
SECURITY INVOKER
SET search_path = ''
AS $$
    SELECT meet2build_private.save_jira_settings(
        p_project_id, p_site_url, p_project_key, p_email, p_api_token_encrypted
    );
$$;

CREATE FUNCTION public.get_jira_connection(p_project_id UUID)
RETURNS TABLE (
    site_url TEXT,
    project_key TEXT,
    account_email TEXT,
    api_token_encrypted TEXT
)
LANGUAGE SQL
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
    SELECT * FROM meet2build_private.get_jira_connection(p_project_id);
$$;

REVOKE ALL ON FUNCTION
    meet2build_private.get_jira_settings(UUID),
    meet2build_private.save_jira_settings(UUID, TEXT, TEXT, TEXT, TEXT),
    meet2build_private.get_jira_connection(UUID),
    public.get_jira_settings(UUID),
    public.save_jira_settings(UUID, TEXT, TEXT, TEXT, TEXT),
    public.get_jira_connection(UUID)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    meet2build_private.get_jira_settings(UUID),
    meet2build_private.save_jira_settings(UUID, TEXT, TEXT, TEXT, TEXT),
    meet2build_private.get_jira_connection(UUID),
    public.get_jira_settings(UUID),
    public.save_jira_settings(UUID, TEXT, TEXT, TEXT, TEXT),
    public.get_jira_connection(UUID)
TO authenticated;

COMMIT;