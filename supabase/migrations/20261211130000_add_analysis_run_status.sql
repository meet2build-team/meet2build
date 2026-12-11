BEGIN;

-- Every analysis run is kept, also the ones that failed (#63), with the
-- version of the instructions that produced it, so a run can be traced back
-- to its exact inputs: transcript version, model and prompt version.
ALTER TABLE public.analysis_runs
    ADD COLUMN status TEXT NOT NULL DEFAULT 'succeeded'
        CHECK (status IN ('succeeded', 'failed')),
    ADD COLUMN failure_reason TEXT
        CHECK (failure_reason IS NULL OR failure_reason ~ '[^[:space:]]'),
    ADD COLUMN prompt_version TEXT
        CHECK (prompt_version IS NULL OR prompt_version ~ '[^[:space:]]'),
    ADD CONSTRAINT analysis_runs_failure_check
        CHECK ((status = 'failed') = (failure_reason IS NOT NULL));

-- save_analysis_result gains p_prompt_version. A new argument changes the
-- function's signature, so it is dropped and created again.
DROP FUNCTION public.save_analysis_result(UUID, UUID, TEXT, JSONB, TEXT, TEXT[]);
DROP FUNCTION meet2build_private.save_analysis_result(UUID, UUID, TEXT, JSONB, TEXT, TEXT[]);

CREATE FUNCTION meet2build_private.save_analysis_result(
    p_run_id UUID,
    p_transcript_version_id UUID,
    p_model TEXT,
    p_proposals JSONB,
    p_summary TEXT,
    p_decisions TEXT[],
    p_prompt_version TEXT
)
RETURNS public.analysis_runs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_project_id UUID;
    v_full_text TEXT;
    v_run public.analysis_runs%ROWTYPE;
    v_decision TEXT;
    v_proposal JSONB;
    v_field TEXT;
    v_due_date DATE;
    v_date_text TEXT;
    v_quote_value JSONB;
    v_quotes TEXT[];
    v_quote TEXT;
    v_match INTEGER;
    v_start INTEGER;
    v_end INTEGER;
    v_starts INTEGER[];
    v_ends INTEGER[];
    v_task_id UUID;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Authentication required'
            USING ERRCODE = '42501';
    END IF;

    IF p_run_id IS NULL OR p_transcript_version_id IS NULL THEN
        RAISE EXCEPTION 'Run ID and transcript version ID are required'
            USING ERRCODE = '22023';
    END IF;

    IF p_model IS NULL OR p_model !~ '[^[:space:]]' THEN
        RAISE EXCEPTION 'Model cannot be empty'
            USING ERRCODE = '22023';
    END IF;

    IF jsonb_typeof(p_proposals) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'Proposals must be a JSON array'
            USING ERRCODE = '22023';
    END IF;

    IF p_summary IS NOT NULL AND p_summary !~ '[^[:space:]]' THEN
        RAISE EXCEPTION 'Summary cannot be empty'
            USING ERRCODE = '22023';
    END IF;

    IF p_decisions IS NULL
        OR (
            cardinality(p_decisions) > 0
            AND array_ndims(p_decisions) <> 1
        )
    THEN
        RAISE EXCEPTION 'Decisions must be a one-dimensional array'
            USING ERRCODE = '22023';
    END IF;

    IF p_prompt_version IS NOT NULL AND p_prompt_version !~ '[^[:space:]]' THEN
        RAISE EXCEPTION 'Prompt version cannot be empty'
            USING ERRCODE = '22023';
    END IF;

    FOREACH v_decision IN ARRAY p_decisions
    LOOP
        IF v_decision IS NULL OR v_decision !~ '[^[:space:]]' THEN
            RAISE EXCEPTION 'Each decision must be nonempty text'
                USING ERRCODE = '22023';
        END IF;
    END LOOP;

    IF current_setting('transaction_isolation') <> 'read committed' THEN
        RAISE EXCEPTION 'Analysis saving requires READ COMMITTED'
            USING ERRCODE = '0A000';
    END IF;

    SELECT m.project_id, tv.full_text
    INTO v_project_id, v_full_text
    FROM public.transcript_versions AS tv
    JOIN public.meetings AS m ON m.id = tv.meeting_id
    JOIN public.projects AS p ON p.id = m.project_id
    WHERE tv.id = p_transcript_version_id
    FOR SHARE OF p;

    IF NOT FOUND OR NOT meet2build_private.is_project_member(v_project_id) THEN
        RAISE SQLSTATE 'PT404'
            USING MESSAGE = 'Transcript version not found';
    END IF;

    INSERT INTO public.analysis_runs (
        id,
        transcript_version_id,
        model,
        summary,
        decisions,
        prompt_version
    )
    VALUES (
        p_run_id,
        p_transcript_version_id,
        p_model,
        p_summary,
        p_decisions,
        p_prompt_version
    )
    ON CONFLICT (id) DO NOTHING
    RETURNING * INTO v_run;

    IF NOT FOUND THEN
        RAISE SQLSTATE 'PT409'
            USING MESSAGE = 'Analysis run already exists';
    END IF;

    FOR v_proposal IN
        SELECT item.value
        FROM jsonb_array_elements(p_proposals) AS item(value)
    LOOP
        IF jsonb_typeof(v_proposal) IS DISTINCT FROM 'object' THEN
            RAISE EXCEPTION 'Each proposal must be a JSON object'
                USING ERRCODE = '22023';
        END IF;

        FOR v_field IN
            SELECT jsonb_object_keys(v_proposal)
        LOOP
            IF v_field NOT IN (
                'title',
                'description',
                'assignee',
                'due_date',
                'source_quote',
                'source_quotes'
            ) THEN
                RAISE EXCEPTION 'Unknown proposal field: %', v_field
                    USING ERRCODE = '22023';
            END IF;

            IF v_field = 'source_quotes' THEN
                IF jsonb_typeof(v_proposal -> v_field) NOT IN ('array', 'null') THEN
                    RAISE EXCEPTION 'Proposal field source_quotes must be an array or null'
                        USING ERRCODE = '22023';
                END IF;
            ELSIF jsonb_typeof(v_proposal -> v_field) NOT IN ('string', 'null') THEN
                RAISE EXCEPTION 'Proposal field % must be text or null', v_field
                    USING ERRCODE = '22023';
            END IF;
        END LOOP;

        IF jsonb_typeof(v_proposal -> 'title') IS DISTINCT FROM 'string'
            OR (v_proposal ->> 'title') !~ '[^[:space:]]'
        THEN
            RAISE EXCEPTION 'Task title cannot be empty'
                USING ERRCODE = '22023';
        END IF;

        v_due_date := NULL;
        v_date_text := v_proposal ->> 'due_date';

        IF v_date_text IS NOT NULL THEN
            IF v_date_text !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
                RAISE EXCEPTION 'Due date must use YYYY-MM-DD'
                    USING ERRCODE = '22023';
            END IF;

            BEGIN
                v_due_date := v_date_text::DATE;
            EXCEPTION
                WHEN invalid_datetime_format OR datetime_field_overflow THEN
                    RAISE EXCEPTION 'Invalid due date'
                        USING ERRCODE = '22023';
            END;
        END IF;

        -- The quotes: source_quote first, then source_quotes.
        v_quotes := '{}'::TEXT[];

        IF jsonb_typeof(v_proposal -> 'source_quote') = 'string' THEN
            v_quotes := v_quotes || (v_proposal ->> 'source_quote');
        END IF;

        IF jsonb_typeof(v_proposal -> 'source_quotes') = 'array' THEN
            FOR v_quote_value IN
                SELECT item.value
                FROM jsonb_array_elements(v_proposal -> 'source_quotes') AS item(value)
            LOOP
                IF jsonb_typeof(v_quote_value) IS DISTINCT FROM 'string' THEN
                    RAISE EXCEPTION 'Each source quote must be text'
                        USING ERRCODE = '22023';
                END IF;
                v_quotes := v_quotes || (v_quote_value #>> '{}');
            END LOOP;
        END IF;

        IF cardinality(v_quotes) > 3 THEN
            RAISE EXCEPTION 'A proposal can have at most 3 source quotes'
                USING ERRCODE = '22023';
        END IF;

        v_starts := '{}'::INTEGER[];
        v_ends := '{}'::INTEGER[];

        FOREACH v_quote IN ARRAY v_quotes
        LOOP
            CONTINUE WHEN v_quote !~ '[^[:space:]]';

            v_match := strpos(
                v_full_text COLLATE pg_catalog."C",
                v_quote COLLATE pg_catalog."C"
            );

            CONTINUE WHEN v_match = 0
                OR strpos(
                    substr(v_full_text, v_match + 1) COLLATE pg_catalog."C",
                    v_quote COLLATE pg_catalog."C"
                ) > 0;

            v_start := v_match - 1;
            v_end := v_start + char_length(v_quote);

            -- The same passage quoted twice is one source.
            CONTINUE WHEN EXISTS (
                SELECT 1
                FROM unnest(v_starts, v_ends) AS seen(start_offset, end_offset)
                WHERE seen.start_offset = v_start AND seen.end_offset = v_end
            );

            v_starts := v_starts || v_start;
            v_ends := v_ends || v_end;
        END LOOP;

        INSERT INTO public.task_proposals (
            analysis_run_id,
            title,
            description,
            assignee,
            due_date,
            source_start,
            source_end
        )
        VALUES (
            v_run.id,
            v_proposal ->> 'title',
            v_proposal ->> 'description',
            v_proposal ->> 'assignee',
            v_due_date,
            v_starts[1],
            v_ends[1]
        )
        RETURNING id INTO v_task_id;

        INSERT INTO public.task_proposal_sources (task_id, position, source_start, source_end)
        SELECT v_task_id, source.ordinality - 1, source.start_offset, v_ends[source.ordinality]
        FROM unnest(v_starts) WITH ORDINALITY AS source(start_offset, ordinality);
    END LOOP;

    RETURN v_run;
END;
$$;

CREATE FUNCTION public.save_analysis_result(
    p_run_id UUID,
    p_transcript_version_id UUID,
    p_model TEXT,
    p_proposals JSONB DEFAULT '[]'::JSONB,
    p_summary TEXT DEFAULT NULL,
    p_decisions TEXT[] DEFAULT '{}'::TEXT[],
    p_prompt_version TEXT DEFAULT NULL
)
RETURNS public.analysis_runs
LANGUAGE SQL
SECURITY INVOKER
SET search_path = ''
AS $$
    SELECT *
    FROM meet2build_private.save_analysis_result(
        p_run_id,
        p_transcript_version_id,
        p_model,
        p_proposals,
        p_summary,
        p_decisions,
        p_prompt_version
    );
$$;

-- Records an analysis that did not produce a result: the model timed out,
-- failed or answered with an invalid result. The run has no proposals, and
-- the screens show failure_reason to the user.
CREATE FUNCTION meet2build_private.record_failed_analysis(
    p_run_id UUID,
    p_transcript_version_id UUID,
    p_model TEXT,
    p_prompt_version TEXT,
    p_failure_reason TEXT
)
RETURNS public.analysis_runs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_project_id UUID;
    v_run public.analysis_runs%ROWTYPE;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Authentication required'
            USING ERRCODE = '42501';
    END IF;

    IF p_run_id IS NULL OR p_transcript_version_id IS NULL THEN
        RAISE EXCEPTION 'Run ID and transcript version ID are required'
            USING ERRCODE = '22023';
    END IF;

    IF p_model IS NULL OR p_model !~ '[^[:space:]]' THEN
        RAISE EXCEPTION 'Model cannot be empty'
            USING ERRCODE = '22023';
    END IF;

    IF p_prompt_version IS NOT NULL AND p_prompt_version !~ '[^[:space:]]' THEN
        RAISE EXCEPTION 'Prompt version cannot be empty'
            USING ERRCODE = '22023';
    END IF;

    IF p_failure_reason IS NULL OR p_failure_reason !~ '[^[:space:]]' THEN
        RAISE EXCEPTION 'Failure reason cannot be empty'
            USING ERRCODE = '22023';
    END IF;

    SELECT m.project_id
    INTO v_project_id
    FROM public.transcript_versions AS tv
    JOIN public.meetings AS m ON m.id = tv.meeting_id
    WHERE tv.id = p_transcript_version_id;

    IF NOT FOUND OR NOT meet2build_private.is_project_member(v_project_id) THEN
        RAISE SQLSTATE 'PT404'
            USING MESSAGE = 'Transcript version not found';
    END IF;

    INSERT INTO public.analysis_runs (
        id,
        transcript_version_id,
        model,
        prompt_version,
        status,
        failure_reason
    )
    VALUES (
        p_run_id,
        p_transcript_version_id,
        p_model,
        p_prompt_version,
        'failed',
        p_failure_reason
    )
    ON CONFLICT (id) DO NOTHING
    RETURNING * INTO v_run;

    IF NOT FOUND THEN
        RAISE SQLSTATE 'PT409'
            USING MESSAGE = 'Analysis run already exists';
    END IF;

    RETURN v_run;
END;
$$;

CREATE FUNCTION public.record_failed_analysis(
    p_run_id UUID,
    p_transcript_version_id UUID,
    p_model TEXT,
    p_prompt_version TEXT,
    p_failure_reason TEXT
)
RETURNS public.analysis_runs
LANGUAGE SQL
SECURITY INVOKER
SET search_path = ''
AS $$
    SELECT *
    FROM meet2build_private.record_failed_analysis(
        p_run_id,
        p_transcript_version_id,
        p_model,
        p_prompt_version,
        p_failure_reason
    );
$$;

REVOKE ALL ON FUNCTION
    meet2build_private.save_analysis_result(UUID, UUID, TEXT, JSONB, TEXT, TEXT[], TEXT),
    public.save_analysis_result(UUID, UUID, TEXT, JSONB, TEXT, TEXT[], TEXT),
    meet2build_private.record_failed_analysis(UUID, UUID, TEXT, TEXT, TEXT),
    public.record_failed_analysis(UUID, UUID, TEXT, TEXT, TEXT)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    meet2build_private.save_analysis_result(UUID, UUID, TEXT, JSONB, TEXT, TEXT[], TEXT),
    public.save_analysis_result(UUID, UUID, TEXT, JSONB, TEXT, TEXT[], TEXT),
    meet2build_private.record_failed_analysis(UUID, UUID, TEXT, TEXT, TEXT),
    public.record_failed_analysis(UUID, UUID, TEXT, TEXT, TEXT)
TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
