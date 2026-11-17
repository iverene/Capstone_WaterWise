-- Change authentication request limiting from a fixed window to a cooldown
-- that starts only after all allowed requests have been consumed.
--
-- With RATE_LIMIT_AUTH_MAX=15 and a 10-minute window:
--   * requests 1 through 15 are allowed;
--   * request 16 starts a full 10-minute cooldown;
--   * blocked retries do not extend the cooldown;
--   * after the cooldown, the counter starts again at request 1.

CREATE OR REPLACE FUNCTION public.reserve_auth_request(
    p_key TEXT,
    p_max INTEGER,
    p_window_ms INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    bucket public.auth_request_limits%ROWTYPE;
BEGIN
    IF p_key IS NULL
       OR p_key !~ '^request:[a-f0-9]{64}$'
       OR p_max IS NULL
       OR p_max < 1
       OR p_window_ms IS NULL
       OR p_window_ms < 1000 THEN
        RAISE EXCEPTION 'Invalid limiter parameters';
    END IF;

    INSERT INTO public.auth_request_limits(key, reset_at)
    VALUES (p_key, clock_timestamp())
    ON CONFLICT DO NOTHING;

    SELECT *
    INTO bucket
    FROM public.auth_request_limits
    WHERE key = p_key
    FOR UPDATE;

    IF bucket.reset_at <= clock_timestamp() THEN
        bucket.request_count := 0;
    END IF;

    -- A value above p_max marks an active cooldown. Do not move reset_at here,
    -- otherwise repeated blocked requests could keep extending the lock.
    IF bucket.request_count > p_max THEN
        RETURN jsonb_build_object(
            'allowed', false,
            'count', bucket.request_count,
            'retry_after_seconds', GREATEST(
                1,
                CEIL(EXTRACT(EPOCH FROM bucket.reset_at - clock_timestamp()))
            )
        );
    END IF;

    -- The first request after the allowance is exhausted starts the full
    -- cooldown. p_max itself remains an allowed request.
    IF bucket.request_count = p_max THEN
        bucket.request_count := p_max + 1;
        bucket.reset_at := clock_timestamp()
            + p_window_ms * interval '1 millisecond';

        UPDATE public.auth_request_limits
        SET request_count = bucket.request_count,
            reset_at = bucket.reset_at
        WHERE key = p_key;

        RETURN jsonb_build_object(
            'allowed', false,
            'count', bucket.request_count,
            'retry_after_seconds', GREATEST(
                1,
                CEIL(EXTRACT(EPOCH FROM bucket.reset_at - clock_timestamp()))
            )
        );
    END IF;

    bucket.request_count := bucket.request_count + 1;
    bucket.reset_at := clock_timestamp()
        + p_window_ms * interval '1 millisecond';

    UPDATE public.auth_request_limits
    SET request_count = bucket.request_count,
        reset_at = bucket.reset_at
    WHERE key = p_key;

    RETURN jsonb_build_object(
        'allowed', true,
        'count', bucket.request_count,
        'retry_after_seconds', GREATEST(
            1,
            CEIL(EXTRACT(EPOCH FROM bucket.reset_at - clock_timestamp()))
        )
    );
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_auth_request(TEXT, INTEGER, INTEGER)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.reserve_auth_request(TEXT, INTEGER, INTEGER)
TO service_role;
