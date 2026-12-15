BEGIN;

-- Audio transcriptions that did not produce a transcript (FR-08), so the
-- processing history can show which step failed and why. A successful
-- transcription is a transcript version; a failed one is only recorded here.
--
-- id is the attempt ID the API route creates for each request, so one
-- request is recorded at most once. failure_code is one of a fixed list; the
-- screens translate it, so no provider message or other free text is kept.
CREATE TABLE public.failed_transcriptions (
    id UUID PRIMARY KEY,
    meeting_id UUID NOT NULL
        REFERENCES public.meetings(id) ON DELETE RESTRICT,
    -- The audio file, and its name as it was when the attempt failed. The
    -- name stays when the file itself is removed later.
    file_id UUID
        REFERENCES public.meeting_files(id) ON DELETE SET NULL,
    file_name TEXT NOT NULL CHECK (file_name ~ '[^[:space:]]'),
    model TEXT NOT NULL CHECK (model ~ '[^[:space:]]'),
    failure_code TEXT NOT NULL CHECK (failure_code IN (
        'not_configured',
        'download_failed',
        'provider_error',
        'timeout',
        'invalid_result',
        'diarization_error',
        'diarization_timeout',
        'diarization_invalid_result',
        'save_conflict',
        'save_failed',
        'unexpected_error'
    )),
    created_by UUID NOT NULL
        REFERENCES auth.users(id) ON DELETE RESTRICT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_failed_transcriptions_meeting_created
ON public.failed_transcriptions (meeting_id, created_at DESC);

ALTER TABLE public.failed_transcriptions ENABLE ROW LEVEL SECURITY;

-- Members read the attempts of their meetings; nobody writes the table
-- directly. record_failed_transcription is the only way in.
REVOKE ALL ON TABLE public.failed_transcriptions
FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT ON TABLE public.failed_transcriptions
TO authenticated;

CREATE POLICY failed_transcriptions_member_select
ON public.failed_transcriptions
FOR SELECT TO authenticated
USING (
    EXISTS (
        SELECT 1
        FROM public.meetings AS m
        WHERE m.id = failed_transcriptions.meeting_id
    )
);

-- Records a transcription that failed after the request was checked: the
-- caller must be a member of the meeting's project, and the file must be an
-- uploaded audio file of that meeting. The same attempt ID twice is PT409.
CREATE FUNCTION meet2build_private.record_failed_transcription(
    p_attempt_id UUID,
    p_meeting_id UUID,
    p_file_id UUID,
    p_model TEXT,
    p_failure_code TEXT
)
RETURNS public.failed_transcriptions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user_id UUID := auth.uid();
    v_project_id UUID;
    v_file_name TEXT;
    v_row public.failed_transcriptions%ROWTYPE;
BEGIN
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required'
            USING ERRCODE = '42501';
    END IF;

    IF p_attempt_id IS NULL OR p_meeting_id IS NULL OR p_file_id IS NULL THEN
        RAISE EXCEPTION 'Attempt ID, meeting ID and file ID are required'
            USING ERRCODE = '22023';
    END IF;

    IF p_model IS NULL OR p_model !~ '[^[:space:]]' THEN
        RAISE EXCEPTION 'Model cannot be empty'
            USING ERRCODE = '22023';
    END IF;

    SELECT m.project_id
    INTO v_project_id
    FROM public.meetings AS m
    WHERE m.id = p_meeting_id;

    IF NOT FOUND OR NOT meet2build_private.is_project_member(v_project_id) THEN
        RAISE SQLSTATE 'PT404'
            USING MESSAGE = 'Meeting not found';
    END IF;

    SELECT f.original_name
    INTO v_file_name
    FROM public.meeting_files AS f
    WHERE f.id = p_file_id
      AND f.meeting_id = p_meeting_id
      AND f.status = 'uploaded'
      AND f.format IN ('mp3', 'wav');

    IF NOT FOUND THEN
        RAISE SQLSTATE 'PT404'
            USING MESSAGE = 'Uploaded audio file not found';
    END IF;

    -- An unknown failure code fails the table's CHECK constraint.
    INSERT INTO public.failed_transcriptions (
        id,
        meeting_id,
        file_id,
        file_name,
        model,
        failure_code,
        created_by
    )
    VALUES (
        p_attempt_id,
        p_meeting_id,
        p_file_id,
        v_file_name,
        p_model,
        p_failure_code,
        v_user_id
    )
    ON CONFLICT (id) DO NOTHING
    RETURNING * INTO v_row;

    IF NOT FOUND THEN
        RAISE SQLSTATE 'PT409'
            USING MESSAGE = 'Transcription attempt already recorded';
    END IF;

    RETURN v_row;
END;
$$;

CREATE FUNCTION public.record_failed_transcription(
    p_attempt_id UUID,
    p_meeting_id UUID,
    p_file_id UUID,
    p_model TEXT,
    p_failure_code TEXT
)
RETURNS public.failed_transcriptions
LANGUAGE SQL
SECURITY INVOKER
SET search_path = ''
AS $$
    SELECT *
    FROM meet2build_private.record_failed_transcription(
        p_attempt_id,
        p_meeting_id,
        p_file_id,
        p_model,
        p_failure_code
    );
$$;

REVOKE ALL ON FUNCTION
    meet2build_private.record_failed_transcription(UUID, UUID, UUID, TEXT, TEXT),
    public.record_failed_transcription(UUID, UUID, UUID, TEXT, TEXT)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    meet2build_private.record_failed_transcription(UUID, UUID, UUID, TEXT, TEXT),
    public.record_failed_transcription(UUID, UUID, UUID, TEXT, TEXT)
TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
