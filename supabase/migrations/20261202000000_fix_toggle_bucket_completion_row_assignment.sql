-- Fix completion RPC assignment of selected fields into a full buckets row.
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
    v_bucket_status TEXT;
    v_completion_scheduled_at TIMESTAMPTZ;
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
    INTO v_bucket_status, v_completion_scheduled_at
    FROM public.buckets
    WHERE id = p_bucket_id;

    RETURN jsonb_build_object(
        'success', true,
        'is_complete', v_new_complete,
        'click_count', v_new_click_count,
        'bucket_status', v_bucket_status,
        'completion_scheduled_at', v_completion_scheduled_at,
        'all_complete', COALESCE((v_recalc->>'all_complete')::BOOLEAN, false)
    );
END;
$$;
