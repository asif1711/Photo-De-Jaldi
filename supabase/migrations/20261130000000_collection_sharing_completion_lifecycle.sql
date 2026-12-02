-- Collection sharing, participant completion, and one-hour completion countdown.

ALTER TABLE public.bucket_members
    ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT TRUE;

ALTER TABLE public.buckets
    ADD COLUMN IF NOT EXISTS completion_scheduled_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS cleanup_original_status TEXT;

ALTER TABLE public.buckets
    DROP CONSTRAINT IF EXISTS buckets_status_check;

ALTER TABLE public.buckets
    ADD CONSTRAINT buckets_status_check
    CHECK (status IN ('active', 'completion_pending', 'completed', 'expired', 'deleting'));

UPDATE public.bucket_members
SET active = TRUE
WHERE active IS NULL OR active = FALSE;

CREATE TABLE IF NOT EXISTS public.bucket_participants (
    bucket_id UUID NOT NULL REFERENCES public.buckets(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'member')),
    is_complete BOOLEAN NOT NULL DEFAULT FALSE,
    click_count INTEGER NOT NULL DEFAULT 0 CHECK (click_count >= 0),
    completed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (bucket_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_bucket_participants_user_id
    ON public.bucket_participants(user_id);
CREATE INDEX IF NOT EXISTS idx_bucket_participants_completion
    ON public.bucket_participants(bucket_id, is_complete);

INSERT INTO public.bucket_participants (bucket_id, user_id, role, is_complete, click_count)
SELECT b.id, b.created_by, 'owner', FALSE, 0
FROM public.buckets b
ON CONFLICT (bucket_id, user_id) DO UPDATE
SET role = 'owner';

INSERT INTO public.bucket_participants (bucket_id, user_id, role, is_complete, click_count)
SELECT bm.bucket_id, bm.user_id, 'member', FALSE, 0
FROM public.bucket_members bm
WHERE bm.active = TRUE
ON CONFLICT (bucket_id, user_id) DO UPDATE
SET role = 'member';

CREATE OR REPLACE FUNCTION public.handle_bucket_participant_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_bucket_participants_updated_at ON public.bucket_participants;
CREATE TRIGGER trg_bucket_participants_updated_at
BEFORE UPDATE ON public.bucket_participants
FOR EACH ROW
EXECUTE FUNCTION public.handle_bucket_participant_updated_at();

CREATE OR REPLACE FUNCTION public.ensure_owner_participant()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    INSERT INTO public.bucket_participants (bucket_id, user_id, role)
    VALUES (NEW.id, NEW.created_by, 'owner')
    ON CONFLICT (bucket_id, user_id) DO UPDATE
    SET role = 'owner';
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_buckets_owner_participant ON public.buckets;
CREATE TRIGGER trg_buckets_owner_participant
AFTER INSERT ON public.buckets
FOR EACH ROW
EXECUTE FUNCTION public.ensure_owner_participant();

CREATE OR REPLACE FUNCTION public.ensure_member_participant()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF NEW.active THEN
        INSERT INTO public.bucket_participants (bucket_id, user_id, role)
        VALUES (NEW.bucket_id, NEW.user_id, 'member')
        ON CONFLICT (bucket_id, user_id) DO UPDATE
        SET role = 'member';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_bucket_members_participant ON public.bucket_members;
CREATE TRIGGER trg_bucket_members_participant
AFTER INSERT OR UPDATE OF active ON public.bucket_members
FOR EACH ROW
EXECUTE FUNCTION public.ensure_member_participant();

CREATE OR REPLACE FUNCTION public.recalculate_bucket_completion(p_bucket_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_bucket public.buckets%ROWTYPE;
    v_all_complete BOOLEAN;
BEGIN
    SELECT * INTO v_bucket
    FROM public.buckets
    WHERE id = p_bucket_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'Bucket not found.');
    END IF;

    IF v_bucket.expires_at <= now()
       OR v_bucket.status IN ('completed', 'expired', 'deleting') THEN
        UPDATE public.buckets
        SET status = CASE WHEN v_bucket.status = 'completed' THEN 'completed'
                          WHEN v_bucket.status = 'deleting' THEN 'deleting'
                          ELSE 'expired' END,
            completion_scheduled_at = NULL
        WHERE id = p_bucket_id;

        IF v_bucket.status = 'active'
           OR v_bucket.status = 'completion_pending'
           OR v_bucket.expires_at <= now() THEN
            UPDATE public.buckets
            SET status = 'expired',
                completion_scheduled_at = NULL
            WHERE id = p_bucket_id;
        END IF;

        RETURN jsonb_build_object('success', false, 'error', 'This bucket is no longer available.');
    END IF;

    SELECT EXISTS (
        SELECT 1
        FROM public.bucket_participants bp
        WHERE bp.bucket_id = p_bucket_id
          AND bp.is_complete = FALSE
    ) INTO v_all_complete;

    IF v_all_complete THEN
        v_all_complete := FALSE;
    ELSE
        v_all_complete := TRUE;
    END IF;

    IF v_all_complete THEN
        IF v_bucket.status = 'completion_pending'
           AND v_bucket.completion_scheduled_at IS NOT NULL THEN
            UPDATE public.buckets
            SET status = 'completion_pending',
                completion_scheduled_at = v_bucket.completion_scheduled_at,
                updated_at = now()
            WHERE id = p_bucket_id;
        ELSE
            UPDATE public.buckets
            SET status = 'completion_pending',
                completion_scheduled_at = now(),
                updated_at = now()
            WHERE id = p_bucket_id;
        END IF;
    ELSE
        UPDATE public.buckets
        SET status = 'active',
            completion_scheduled_at = NULL,
            updated_at = now()
        WHERE id = p_bucket_id;
    END IF;

    RETURN jsonb_build_object('success', true, 'all_complete', v_all_complete);
END;
$$;

CREATE OR REPLACE FUNCTION public.toggle_bucket_completion(
    p_bucket_id UUID,
    p_user_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_bucket public.buckets%ROWTYPE;
    v_participant public.bucket_participants%ROWTYPE;
    v_new_click_count INTEGER;
    v_new_complete BOOLEAN;
    v_recalc JSONB;
BEGIN
    SELECT * INTO v_bucket
    FROM public.buckets
    WHERE id = p_bucket_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'Bucket not found.');
    END IF;
    IF v_bucket.expires_at <= now()
       OR v_bucket.status IN ('expired', 'completed', 'deleting') THEN
        IF v_bucket.status <> 'completed' AND v_bucket.status <> 'deleting' THEN
            UPDATE public.buckets
            SET status = 'expired', completion_scheduled_at = NULL
            WHERE id = p_bucket_id;
        END IF;
        RETURN jsonb_build_object('success', false, 'error', 'This bucket is completed or expired.');
    END IF;
    IF v_bucket.status NOT IN ('active', 'completion_pending') THEN
        RETURN jsonb_build_object('success', false, 'error', 'This bucket is not active.');
    END IF;

    SELECT * INTO v_participant
    FROM public.bucket_participants
    WHERE bucket_id = p_bucket_id AND user_id = p_user_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'You are not a participant in this bucket.');
    END IF;
    IF v_participant.role = 'member' THEN
        IF NOT EXISTS (
            SELECT 1 FROM public.bucket_members
            WHERE bucket_id = p_bucket_id AND user_id = p_user_id AND active = TRUE
        ) THEN
            RETURN jsonb_build_object('success', false, 'error', 'Your membership is no longer active.');
        END IF;
    ELSIF v_bucket.created_by <> p_user_id THEN
        RETURN jsonb_build_object('success', false, 'error', 'You are not a participant in this bucket.');
    END IF;

    v_new_click_count := v_participant.click_count + 1;

    IF v_participant.click_count < 6 AND v_new_click_count >= 6 THEN
        v_new_complete := TRUE;
    ELSE
        v_new_complete := NOT v_participant.is_complete;
    END IF;

    UPDATE public.bucket_participants
    SET is_complete = v_new_complete,
        click_count = v_new_click_count,
        completed_at = CASE WHEN v_new_complete THEN COALESCE(completed_at, now()) ELSE NULL END
    WHERE bucket_id = p_bucket_id AND user_id = p_user_id;

    v_recalc := public.recalculate_bucket_completion(p_bucket_id);

    SELECT status, completion_scheduled_at
    INTO v_bucket
    FROM public.buckets
    WHERE id = p_bucket_id;

    RETURN jsonb_build_object(
        'success', true,
        'is_complete', v_new_complete,
        'click_count', v_new_click_count,
        'bucket_status', v_bucket.status,
        'completion_scheduled_at', v_bucket.completion_scheduled_at,
        'all_complete', COALESCE((v_recalc->>'all_complete')::BOOLEAN, false)
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.add_bucket_member(
    p_bucket_id UUID,
    p_actor_id UUID,
    p_target_user_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_bucket public.buckets%ROWTYPE;
BEGIN
    SELECT * INTO v_bucket
    FROM public.buckets
    WHERE id = p_bucket_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'Bucket not found.');
    END IF;
    IF v_bucket.created_by <> p_actor_id THEN
        RETURN jsonb_build_object('success', false, 'error', 'Only the bucket owner can add members.');
    END IF;
    IF v_bucket.expires_at <= now()
       OR v_bucket.status IN ('completed', 'expired', 'deleting') THEN
        UPDATE public.buckets
        SET status = CASE WHEN v_bucket.status = 'completed' THEN 'completed'
                          WHEN v_bucket.status = 'deleting' THEN 'deleting'
                          ELSE 'expired' END,
            completion_scheduled_at = NULL
        WHERE id = p_bucket_id;
        RETURN jsonb_build_object('success', false, 'error', 'Cannot add members to a completed or expired bucket.');
    END IF;
    IF v_bucket.status NOT IN ('active', 'completion_pending') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Cannot add members to this bucket.');
    END IF;
    IF p_target_user_id = v_bucket.created_by THEN
        RETURN jsonb_build_object('success', false, 'error', 'The bucket owner is already a participant.');
    END IF;
    IF EXISTS (
        SELECT 1
        FROM public.bucket_members
        WHERE bucket_id = p_bucket_id
          AND user_id = p_target_user_id
          AND active = TRUE
    ) THEN
        RETURN jsonb_build_object('success', false, 'error', 'This user is already a member of the bucket.');
    END IF;

    INSERT INTO public.bucket_members (bucket_id, user_id, role, active, joined_at)
    VALUES (p_bucket_id, p_target_user_id, 'member', TRUE, now())
    ON CONFLICT (bucket_id, user_id) DO UPDATE
    SET active = TRUE,
        role = 'member',
        joined_at = COALESCE(public.bucket_members.joined_at, now());

    UPDATE public.bucket_participants
    SET role = 'member',
        is_complete = FALSE,
        completed_at = NULL,
        updated_at = now()
    WHERE bucket_id = p_bucket_id AND user_id = p_target_user_id;

    UPDATE public.buckets
    SET status = 'active',
        completion_scheduled_at = NULL,
        updated_at = now()
    WHERE id = p_bucket_id;

    RETURN jsonb_build_object(
        'success', true,
        'bucket_id', p_bucket_id,
        'user_id', p_target_user_id
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.remove_bucket_member(
    p_bucket_id UUID,
    p_actor_id UUID,
    p_target_user_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_bucket public.buckets%ROWTYPE;
    v_recalc JSONB;
BEGIN
    SELECT * INTO v_bucket
    FROM public.buckets
    WHERE id = p_bucket_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'Bucket not found.');
    END IF;
    IF v_bucket.created_by <> p_actor_id THEN
        RETURN jsonb_build_object('success', false, 'error', 'Only the bucket owner can remove members.');
    END IF;
    IF v_bucket.expires_at <= now()
       OR v_bucket.status IN ('completed', 'expired', 'deleting') THEN
        UPDATE public.buckets
        SET status = CASE WHEN v_bucket.status = 'completed' THEN 'completed'
                          WHEN v_bucket.status = 'deleting' THEN 'deleting'
                          ELSE 'expired' END,
            completion_scheduled_at = NULL
        WHERE id = p_bucket_id;
        RETURN jsonb_build_object('success', false, 'error', 'Cannot remove members from a completed or expired bucket.');
    END IF;
    IF p_target_user_id = v_bucket.created_by THEN
        RETURN jsonb_build_object('success', false, 'error', 'The bucket owner cannot be removed.');
    END IF;

    DELETE FROM public.bucket_members
    WHERE bucket_id = p_bucket_id
      AND user_id = p_target_user_id;

    DELETE FROM public.bucket_participants
    WHERE bucket_id = p_bucket_id
      AND user_id = p_target_user_id;

    v_recalc := public.recalculate_bucket_completion(p_bucket_id);

    RETURN jsonb_build_object(
        'success', true,
        'bucket_id', p_bucket_id,
        'user_id', p_target_user_id,
        'all_complete', COALESCE((v_recalc->>'all_complete')::BOOLEAN, false)
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.finalize_bucket_completions(p_limit INTEGER DEFAULT 50)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_candidate public.buckets%ROWTYPE;
    v_all_complete BOOLEAN;
    v_processed INTEGER := 0;
BEGIN
    FOR v_candidate IN
        SELECT b.*
        FROM public.buckets b
        WHERE b.status = 'completion_pending'
          AND b.completion_scheduled_at IS NOT NULL
          AND b.completion_scheduled_at <= now() - INTERVAL '1 hour'
        ORDER BY b.completion_scheduled_at, b.id
        LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200)
        FOR UPDATE SKIP LOCKED
    LOOP
        v_processed := v_processed + 1;

        IF v_candidate.expires_at <= now()
           OR v_candidate.status <> 'completion_pending' THEN
            UPDATE public.buckets
            SET status = 'expired',
                completion_scheduled_at = NULL,
                updated_at = now()
            WHERE id = v_candidate.id
              AND status = 'completion_pending';
            CONTINUE;
        END IF;

        SELECT NOT EXISTS (
            SELECT 1
            FROM public.bucket_participants bp
            WHERE bp.bucket_id = v_candidate.id
              AND bp.is_complete = FALSE
        ) INTO v_all_complete;

        IF v_all_complete THEN
            UPDATE public.buckets
            SET status = 'completed',
                completed_at = now(),
                completion_scheduled_at = NULL,
                updated_at = now()
            WHERE id = v_candidate.id
              AND status = 'completion_pending';
        ELSE
            UPDATE public.buckets
            SET status = 'active',
                completion_scheduled_at = NULL,
                updated_at = now()
            WHERE id = v_candidate.id
              AND status = 'completion_pending';
        END IF;
    END LOOP;

    RETURN v_processed;
END;
$$;

-- Fix the active-membership helper and RLS membership check.
CREATE OR REPLACE FUNCTION public.is_bucket_member(p_bucket_id UUID, p_user_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
STABLE
AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.bucket_members
        WHERE bucket_id = p_bucket_id
          AND user_id = p_user_id
          AND active = TRUE
    );
$$;

ALTER TABLE public.bucket_participants ENABLE ROW LEVEL SECURITY;

-- Membership changes and lifecycle status changes are handled only by Worker RPCs.
DROP POLICY IF EXISTS "Only bucket owners can add members" ON public.bucket_members;
CREATE POLICY "Only bucket owners can add members"
ON public.bucket_members
FOR INSERT
TO authenticated
WITH CHECK (FALSE);

DROP POLICY IF EXISTS "Only bucket owners can update members" ON public.bucket_members;
CREATE POLICY "Only bucket owners can update members"
ON public.bucket_members
FOR UPDATE
TO authenticated
USING (FALSE)
WITH CHECK (FALSE);

DROP POLICY IF EXISTS "Owners can remove members or members can leave" ON public.bucket_members;
CREATE POLICY "Owners can remove members or members can leave"
ON public.bucket_members
FOR DELETE
TO authenticated
USING (FALSE);

CREATE OR REPLACE FUNCTION public.guard_bucket_completion_lifecycle()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
    IF COALESCE(auth.role(), '') <> 'service_role' THEN
        IF NEW.status IS DISTINCT FROM OLD.status
           OR NEW.completion_scheduled_at IS DISTINCT FROM OLD.completion_scheduled_at
           OR NEW.completed_at IS DISTINCT FROM OLD.completed_at THEN
            RAISE EXCEPTION 'Collection completion lifecycle is managed by the server.';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_bucket_completion_lifecycle ON public.buckets;
CREATE TRIGGER trg_guard_bucket_completion_lifecycle
BEFORE UPDATE ON public.buckets
FOR EACH ROW
EXECUTE FUNCTION public.guard_bucket_completion_lifecycle();

DROP POLICY IF EXISTS "Participants can view bucket completion" ON public.bucket_participants;
CREATE POLICY "Participants can view bucket completion"
ON public.bucket_participants
FOR SELECT
TO authenticated
USING (
    public.is_bucket_owner(bucket_id, auth.uid())
    OR public.is_bucket_member(bucket_id, auth.uid())
);

REVOKE ALL ON TABLE public.bucket_participants FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.bucket_participants FROM authenticated;
GRANT SELECT ON TABLE public.bucket_participants TO authenticated;

REVOKE ALL ON FUNCTION public.recalculate_bucket_completion(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.toggle_bucket_completion(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.add_bucket_member(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.remove_bucket_member(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finalize_bucket_completions(INTEGER) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.toggle_bucket_completion(UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.add_bucket_member(UUID, UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.remove_bucket_member(UUID, UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.finalize_bucket_completions(INTEGER) TO service_role;

-- Completed collections use the existing B2 cleanup pipeline too.
CREATE OR REPLACE FUNCTION public.mark_terminal_buckets_for_cleanup(p_limit INTEGER DEFAULT 50)
RETURNS TABLE(bucket_id UUID, cleanup_after TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    RETURN QUERY
    WITH candidates AS (
        SELECT b.id
        FROM public.buckets AS b
        WHERE b.status IN ('expired', 'completed')
          AND b.cleanup_completed_at IS NULL
        ORDER BY COALESCE(b.completed_at, b.expires_at), b.id
        LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200)
        FOR UPDATE SKIP LOCKED
    )
    UPDATE public.buckets AS b
    SET status = 'deleting',
        cleanup_original_status = b.status,
        cleanup_marked_at = now(),
        cleanup_retry_at = now() + INTERVAL '15 minutes',
        cleanup_last_error = NULL
    FROM candidates
    WHERE b.id = candidates.id
    RETURNING b.id, b.cleanup_retry_at;
END;
$$;

REVOKE ALL ON FUNCTION public.mark_terminal_buckets_for_cleanup(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_terminal_buckets_for_cleanup(INTEGER) TO service_role;

CREATE OR REPLACE FUNCTION public.claim_expired_buckets_for_cleanup(
    p_limit INTEGER DEFAULT 3,
    p_lease_seconds INTEGER DEFAULT 300
)
RETURNS TABLE(bucket_id UUID, cleanup_attempts INTEGER, lease_token UUID)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    RETURN QUERY
    WITH candidates AS (
        SELECT b.id
        FROM public.buckets AS b
        WHERE b.status = 'deleting'
          AND b.cleanup_completed_at IS NULL
          AND b.cleanup_marked_at <= now() - INTERVAL '15 minutes'
          AND (b.cleanup_retry_at IS NULL OR b.cleanup_retry_at <= now())
          AND (b.cleanup_lease_expires_at IS NULL OR b.cleanup_lease_expires_at <= now())
          AND (
              b.cleanup_original_status IN ('completed', 'expired')
              OR b.expires_at <= now()
          )
        ORDER BY b.cleanup_marked_at, b.expires_at, b.id
        LIMIT LEAST(GREATEST(COALESCE(p_limit, 3), 1), 10)
        FOR UPDATE SKIP LOCKED
    )
    UPDATE public.buckets AS b
    SET cleanup_attempts = b.cleanup_attempts + 1,
        cleanup_lease_token = gen_random_uuid(),
        cleanup_lease_expires_at = now()
            + make_interval(secs => LEAST(GREATEST(COALESCE(p_lease_seconds, 300), 60), 900)),
        cleanup_retry_at = NULL
    FROM candidates
    WHERE b.id = candidates.id
    RETURNING b.id, b.cleanup_attempts, b.cleanup_lease_token;
END;
$$;

-- The existing cleanup finalizer always ended with status=expired. Extend it
-- so completed collections can also use the same idempotent B2 pipeline.
CREATE OR REPLACE FUNCTION public.complete_expired_bucket_cleanup(
    p_bucket_id UUID,
    p_lease_token UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_bucket public.buckets%ROWTYPE;
    v_committed_bytes BIGINT;
    v_reserved_bytes BIGINT;
    v_terminal_status TEXT;
BEGIN
    SELECT * INTO v_bucket
    FROM public.buckets
    WHERE id = p_bucket_id
    FOR UPDATE;

    IF NOT FOUND
        OR v_bucket.status <> 'deleting'
        OR v_bucket.cleanup_lease_token IS DISTINCT FROM p_lease_token THEN
        RAISE EXCEPTION 'Bucket cleanup lease is no longer valid.';
    END IF;

    v_terminal_status := COALESCE(v_bucket.cleanup_original_status, 'expired');
    IF v_terminal_status NOT IN ('expired', 'completed') THEN
        v_terminal_status := 'expired';
    END IF;

    SELECT COALESCE(SUM(file_size), 0)
    INTO v_committed_bytes
    FROM public.bucket_files
    WHERE bucket_id = p_bucket_id
      AND upload_status = 'uploaded';

    SELECT COALESCE(SUM(reserved_bytes), 0)
    INTO v_reserved_bytes
    FROM public.upload_reservations
    WHERE bucket_id = p_bucket_id
      AND reservation_status = 'active';

    UPDATE public.global_storage_usage
    SET committed_bytes = GREATEST(0, committed_bytes - v_committed_bytes),
        reserved_bytes = GREATEST(0, reserved_bytes - v_reserved_bytes),
        updated_at = now()
    WHERE id = 1;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Global storage usage row is missing.';
    END IF;

    UPDATE public.bucket_files
    SET upload_status = 'deleted',
        updated_at = now()
    WHERE bucket_id = p_bucket_id
      AND upload_status <> 'deleted';

    UPDATE public.upload_reservations
    SET reservation_status = 'aborted'
    WHERE bucket_id = p_bucket_id
      AND reservation_status = 'active';

    UPDATE public.multipart_uploads
    SET status = 'aborted',
        updated_at = now()
    WHERE bucket_id = p_bucket_id
      AND status IN ('initiated', 'uploading', 'paused');

    UPDATE public.buckets
    SET status = v_terminal_status,
        completed_at = CASE WHEN v_terminal_status = 'completed'
                            THEN COALESCE(completed_at, now())
                            ELSE completed_at END,
        completion_scheduled_at = NULL,
        cleanup_original_status = NULL,
        cleanup_retry_at = NULL,
        cleanup_lease_expires_at = NULL,
        cleanup_lease_token = NULL,
        cleanup_last_error = NULL,
        cleanup_verified_at = NULL,
        cleanup_completed_at = now()
    WHERE id = p_bucket_id;

    RETURN jsonb_build_object(
        'success', true,
        'terminal_status', v_terminal_status,
        'freed_committed_bytes', v_committed_bytes,
        'freed_reserved_bytes', v_reserved_bytes
    );
END;
$$;
