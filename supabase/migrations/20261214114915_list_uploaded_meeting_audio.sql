BEGIN;

CREATE FUNCTION meet2build_private.list_uploaded_meeting_audio(
    p_meeting_id UUID
)
RETURNS TABLE (
    file_id UUID,
    original_name TEXT,
    format TEXT,
    size_bytes BIGINT,
    uploaded_at TIMESTAMPTZ
)
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT
        f.id,
        f.original_name,
        f.format,
        f.size_bytes,
        f.uploaded_at
    FROM public.meeting_files AS f
    JOIN public.meetings AS m ON m.id = f.meeting_id
    WHERE f.meeting_id = p_meeting_id
      AND f.status = 'uploaded'
      AND f.format IN ('mp3', 'wav')
      AND meet2build_private.is_project_member(m.project_id)
    ORDER BY f.uploaded_at DESC, f.id DESC;
$$;

CREATE FUNCTION public.list_uploaded_meeting_audio(
    p_meeting_id UUID
)
RETURNS TABLE (
    file_id UUID,
    original_name TEXT,
    format TEXT,
    size_bytes BIGINT,
    uploaded_at TIMESTAMPTZ
)
LANGUAGE SQL
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
    SELECT *
    FROM meet2build_private.list_uploaded_meeting_audio(p_meeting_id);
$$;

REVOKE ALL ON FUNCTION
    meet2build_private.list_uploaded_meeting_audio(UUID),
    public.list_uploaded_meeting_audio(UUID)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    meet2build_private.list_uploaded_meeting_audio(UUID),
    public.list_uploaded_meeting_audio(UUID)
TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;