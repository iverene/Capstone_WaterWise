-- ===============================================================================
-- WaterWise FULL SETUP MIGRATION (consolidated - schema only)
-- ===============================================================================
-- Pinagsama-samang schema migrations sa tamang order.
-- Old files HINDI binura - ito ay bagong file lang para sa one-shot setup.
-- HINDI kasama: seeds (*seed*), audit, remove_future cleanup,
-- fingerprint_migration.sql at drop_old_fingerprint_columns.sql (sadyang
-- tinanggal; user_device_sessions junction table ang source of truth).
--
-- GAMIT: i-run ang buong file nang isang beses sa Supabase SQL Editor.
-- Lahat ng statements ay idempotent (IF NOT EXISTS), kaya ligtas i-re-run.
--
-- ORDER:
--   1. migration.sql
--   2. system_settings_migration.sql
--   3. inactivity_migration.sql
--   4. multi-device junction table (adapted from multi_device_migration.sql)
--   5. device_session_expiry_migration.sql
--   6. payment_waterfall_migration.sql
-- ===============================================================================


-- -------------------------------------------------------------------------------
-- STEP 1/5 - Base schema (admins, consumers, meter_readers, consumption, billing, payments, notifications, events, functions, triggers, RLS). Source: migration.sql
-- -------------------------------------------------------------------------------
-- 1. ADMINS TABLE
CREATE TABLE IF NOT EXISTS admins (
    id SERIAL PRIMARY KEY,
    username VARCHAR(50) NOT NULL,
    email VARCHAR(255) NOT NULL UNIQUE,
    password VARCHAR(255) NOT NULL,
    status VARCHAR(20) DEFAULT 'active',
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now()
);

ALTER TABLE admins ADD COLUMN IF NOT EXISTS role VARCHAR(20) NOT NULL DEFAULT 'admin';
ALTER TABLE admins DROP CONSTRAINT IF EXISTS admins_role_check;
ALTER TABLE admins ADD CONSTRAINT admins_role_check CHECK (role IN ('admin', 'super-admin'));

-- Bootstrap exactly one existing administrator when upgrading an installation
-- that does not have a Super Admin yet.
UPDATE admins
SET role = 'super-admin', updated_at = NOW()
WHERE id = (
    SELECT id FROM admins
    WHERE NOT EXISTS (SELECT 1 FROM admins WHERE role = 'super-admin')
    ORDER BY created_at ASC, id ASC
    LIMIT 1
);

-- 2. CONSUMERS TABLE
CREATE TABLE IF NOT EXISTS consumers (
    id SERIAL PRIMARY KEY,
    username VARCHAR(50) NOT NULL,
    first_name VARCHAR(50) NOT NULL,
    middle_name VARCHAR(50),
    last_name VARCHAR(50) NOT NULL,
    email VARCHAR(255) NOT NULL UNIQUE,
    contact_number VARCHAR(20),
    purok_no INTEGER,
    password VARCHAR(255) NOT NULL,
    status VARCHAR(20) DEFAULT 'active',
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now()
);

-- Consumer first-login onboarding. Existing residents are grandfathered as
-- already onboarded, while newly created accounts start with onboarding pending.
ALTER TABLE consumers
ADD COLUMN IF NOT EXISTS onboarding_completed BOOLEAN NOT NULL DEFAULT TRUE;

ALTER TABLE consumers
ALTER COLUMN onboarding_completed SET DEFAULT FALSE;

-- 3. METER READERS TABLE
CREATE TABLE IF NOT EXISTS meter_readers (
    id SERIAL PRIMARY KEY,
    username VARCHAR(50) NOT NULL,
    email VARCHAR(255) NOT NULL UNIQUE,
    password VARCHAR(255) NOT NULL,
    status VARCHAR(20) DEFAULT 'active',
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now()
);

-- Account identities must remain unambiguous across every login role.
CREATE UNIQUE INDEX IF NOT EXISTS admins_username_ci_unique ON admins (lower(btrim(username)));
CREATE UNIQUE INDEX IF NOT EXISTS admins_email_ci_unique ON admins (lower(btrim(email)));
CREATE UNIQUE INDEX IF NOT EXISTS consumers_username_ci_unique ON consumers (lower(btrim(username)));
CREATE UNIQUE INDEX IF NOT EXISTS consumers_email_ci_unique ON consumers (lower(btrim(email)));
CREATE UNIQUE INDEX IF NOT EXISTS consumers_full_name_ci_unique
ON consumers (lower(regexp_replace(btrim(coalesce(first_name, '') || ' ' || coalesce(middle_name, '') || ' ' || coalesce(last_name, '')), '\s+', ' ', 'g')));
CREATE UNIQUE INDEX IF NOT EXISTS meter_readers_username_ci_unique ON meter_readers (lower(btrim(username)));
CREATE UNIQUE INDEX IF NOT EXISTS meter_readers_email_ci_unique ON meter_readers (lower(btrim(email)));

DO $$
DECLARE
    duplicate_username TEXT;
    duplicate_email TEXT;
BEGIN
    SELECT identity INTO duplicate_username
    FROM (
        SELECT lower(btrim(username)) AS identity FROM admins
        UNION ALL SELECT lower(btrim(username)) FROM consumers
        UNION ALL SELECT lower(btrim(username)) FROM meter_readers
    ) identities
    GROUP BY identity HAVING count(*) > 1 LIMIT 1;

    SELECT identity INTO duplicate_email
    FROM (
        SELECT lower(btrim(email)) AS identity FROM admins
        UNION ALL SELECT lower(btrim(email)) FROM consumers
        UNION ALL SELECT lower(btrim(email)) FROM meter_readers
    ) identities
    GROUP BY identity HAVING count(*) > 1 LIMIT 1;

    IF duplicate_username IS NOT NULL THEN
        RAISE EXCEPTION 'Resolve the existing duplicate username "%" before applying account uniqueness.', duplicate_username;
    END IF;
    IF duplicate_email IS NOT NULL THEN
        RAISE EXCEPTION 'Resolve the existing duplicate email "%" before applying account uniqueness.', duplicate_email;
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION enforce_global_account_identity()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
    normalized_username TEXT := lower(btrim(NEW.username));
    normalized_email TEXT := lower(btrim(NEW.email));
    normalized_full_name TEXT;
    normalized_first_name TEXT;
    normalized_middle_name TEXT;
    normalized_last_name TEXT;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtext('account-username:' || normalized_username));
    PERFORM pg_advisory_xact_lock(hashtext('account-email:' || normalized_email));

    IF EXISTS (
        SELECT 1 FROM admins account WHERE lower(btrim(account.username)) = normalized_username AND (TG_TABLE_NAME <> 'admins' OR account.id <> NEW.id)
        UNION ALL
        SELECT 1 FROM consumers account WHERE lower(btrim(account.username)) = normalized_username AND (TG_TABLE_NAME <> 'consumers' OR account.id <> NEW.id)
        UNION ALL
        SELECT 1 FROM meter_readers account WHERE lower(btrim(account.username)) = normalized_username AND (TG_TABLE_NAME <> 'meter_readers' OR account.id <> NEW.id)
    ) THEN
        RAISE EXCEPTION 'The username % is already in use.', NEW.username USING ERRCODE = '23505';
    END IF;

    IF EXISTS (
        SELECT 1 FROM admins account WHERE lower(btrim(account.email)) = normalized_email AND (TG_TABLE_NAME <> 'admins' OR account.id <> NEW.id)
        UNION ALL
        SELECT 1 FROM consumers account WHERE lower(btrim(account.email)) = normalized_email AND (TG_TABLE_NAME <> 'consumers' OR account.id <> NEW.id)
        UNION ALL
        SELECT 1 FROM meter_readers account WHERE lower(btrim(account.email)) = normalized_email AND (TG_TABLE_NAME <> 'meter_readers' OR account.id <> NEW.id)
    ) THEN
        RAISE EXCEPTION 'The email address % is already in use.', NEW.email USING ERRCODE = '23505';
    END IF;

    IF TG_TABLE_NAME = 'consumers' THEN
        normalized_first_name := regexp_replace(btrim(NEW.first_name), '\s+', ' ', 'g');
        normalized_middle_name := NULLIF(regexp_replace(btrim(coalesce(NEW.middle_name, '')), '\s+', ' ', 'g'), '');
        normalized_last_name := regexp_replace(btrim(NEW.last_name), '\s+', ' ', 'g');
        normalized_full_name := lower(regexp_replace(btrim(normalized_first_name || ' ' || coalesce(normalized_middle_name, '') || ' ' || normalized_last_name), '\s+', ' ', 'g'));
        PERFORM pg_advisory_xact_lock(hashtext('consumer-name:' || normalized_full_name));
        IF EXISTS (
            SELECT 1 FROM consumers account
            WHERE lower(regexp_replace(btrim(coalesce(account.first_name, '') || ' ' || coalesce(account.middle_name, '') || ' ' || coalesce(account.last_name, '')), '\s+', ' ', 'g')) = normalized_full_name
              AND account.id <> NEW.id
        ) THEN
            RAISE EXCEPTION 'The resident full name % is already in use.', normalized_full_name USING ERRCODE = '23505';
        END IF;
    END IF;

    NEW.username := normalized_username;
    NEW.email := normalized_email;
    IF TG_TABLE_NAME = 'consumers' THEN
        NEW.first_name := normalized_first_name;
        NEW.middle_name := normalized_middle_name;
        NEW.last_name := normalized_last_name;
    END IF;
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION enforce_global_account_identity() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_admin_account_identity ON admins;
CREATE TRIGGER trg_admin_account_identity BEFORE INSERT OR UPDATE OF username, email ON admins
FOR EACH ROW EXECUTE FUNCTION enforce_global_account_identity();
DROP TRIGGER IF EXISTS trg_consumer_account_identity ON consumers;
CREATE TRIGGER trg_consumer_account_identity BEFORE INSERT OR UPDATE OF username, email, first_name, middle_name, last_name ON consumers
FOR EACH ROW EXECUTE FUNCTION enforce_global_account_identity();

-- Keep newly added/changed resident names alphabetic without rewriting or
-- blocking legacy names that already contain digits and remain unchanged.
CREATE OR REPLACE FUNCTION enforce_consumer_name_letters()
RETURNS TRIGGER AS $$
DECLARE
    name_field TEXT;
    name_value TEXT;
BEGIN
    FOREACH name_field IN ARRAY ARRAY['first_name', 'middle_name', 'last_name'] LOOP
        IF TG_OP = 'INSERT' OR
           (name_field = 'first_name' AND NEW.first_name IS DISTINCT FROM OLD.first_name) OR
           (name_field = 'middle_name' AND NEW.middle_name IS DISTINCT FROM OLD.middle_name) OR
           (name_field = 'last_name' AND NEW.last_name IS DISTINCT FROM OLD.last_name) THEN
            name_value := regexp_replace(btrim(COALESCE(to_jsonb(NEW)->>name_field, '')), '\s+', ' ', 'g');
            IF name_value <> '' AND name_value !~ '^[[:alpha:]]+([ ''’‐-][[:alpha:]]+)*$' THEN
                RAISE EXCEPTION 'Names may contain letters, spaces, hyphens, and apostrophes only.'
                    USING ERRCODE = '23514';
            END IF;
        END IF;
    END LOOP;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_consumer_0_name_letters ON consumers;
CREATE TRIGGER trg_consumer_0_name_letters
BEFORE INSERT OR UPDATE OF first_name, middle_name, last_name ON consumers
FOR EACH ROW EXECUTE FUNCTION enforce_consumer_name_letters();
DROP TRIGGER IF EXISTS trg_meter_reader_account_identity ON meter_readers;
CREATE TRIGGER trg_meter_reader_account_identity BEFORE INSERT OR UPDATE OF username, email ON meter_readers
FOR EACH ROW EXECUTE FUNCTION enforce_global_account_identity();

-- Temporary login lockout shared by admins, consumers, and meter readers.
-- NOTE: lockout is enforced in JS (models/authModels.js) using
-- LOGIN_MAX_ATTEMPTS / LOGIN_LOCKOUT_MINUTES from backend/.env.
-- The old record_failed_login() DB function was intentionally removed so the
-- .env-driven JS path is the single source of truth.
ALTER TABLE admins ADD COLUMN IF NOT EXISTS failed_login_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE admins ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ;
ALTER TABLE admins ADD COLUMN IF NOT EXISTS staff_action_failed_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE admins ADD COLUMN IF NOT EXISTS staff_action_locked_until TIMESTAMPTZ;
ALTER TABLE consumers ADD COLUMN IF NOT EXISTS failed_login_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE consumers ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ;
ALTER TABLE meter_readers ADD COLUMN IF NOT EXISTS failed_login_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE meter_readers ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ;

-- 4. CONSUMPTION LOGS TABLE
CREATE TABLE IF NOT EXISTS consumption (
    id SERIAL PRIMARY KEY,
    consumer_id INTEGER NOT NULL REFERENCES consumers (id) ON DELETE CASCADE,
    reading_date DATE NOT NULL,
    previous_reading NUMERIC(10,2) NOT NULL DEFAULT 0.00,
    present_reading NUMERIC(10,2) NOT NULL,
    consumption NUMERIC(10,2) GENERATED ALWAYS AS (present_reading - previous_reading) STORED,
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now()
);

ALTER TABLE consumption ADD COLUMN IF NOT EXISTS idempotency_key TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_consumption_idempotency_key
ON consumption (idempotency_key)
WHERE idempotency_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_consumption_consumer_month
ON consumption (
    consumer_id,
    EXTRACT(YEAR FROM reading_date),
    EXTRACT(MONTH FROM reading_date)
);

-- 5. BILLING HISTORY TABLE
CREATE TABLE IF NOT EXISTS billing (
    id SERIAL PRIMARY KEY,
    consumption_id INTEGER NOT NULL REFERENCES consumption (id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES consumers (id) ON DELETE CASCADE,
    billing_date DATE NOT NULL,
    due_date DATE NOT NULL,
    total_bill NUMERIC(10,2) NOT NULL,
    remaining_balance NUMERIC(10,2) NOT NULL DEFAULT 0.00,
    status VARCHAR(30) DEFAULT 'Unpaid',
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE OR REPLACE FUNCTION set_billing_due_date_to_next_month_tenth()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.due_date := (
        date_trunc('month', NEW.billing_date) + INTERVAL '1 month 9 days'
    )::DATE;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_billing_due_date_policy ON billing;
CREATE TRIGGER trg_billing_due_date_policy
BEFORE INSERT ON billing
FOR EACH ROW
EXECUTE FUNCTION set_billing_due_date_to_next_month_tenth();

-- CREATE PAYMENTS TABLE
CREATE TABLE IF NOT EXISTS payments (
    id SERIAL PRIMARY KEY,
    billing_id INTEGER NOT NULL REFERENCES billing (id) ON DELETE CASCADE,
    total_paid NUMERIC(10,2) NOT NULL,
    amount_tendered NUMERIC(10,2) NOT NULL,
    change_given NUMERIC(10,2) NOT NULL DEFAULT 0.00,
    remaining_balance NUMERIC(10,2) NOT NULL DEFAULT 0.00,
    payment_date DATE NOT NULL DEFAULT CURRENT_DATE,
    payment_method VARCHAR(40) NOT NULL DEFAULT 'Cash',
    reference_number VARCHAR(100),
    idempotency_key TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE payments ADD COLUMN IF NOT EXISTS payment_date DATE NOT NULL DEFAULT CURRENT_DATE;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS payment_method VARCHAR(40) NOT NULL DEFAULT 'Cash';
ALTER TABLE payments ADD COLUMN IF NOT EXISTS reference_number VARCHAR(100);
ALTER TABLE payments ADD COLUMN IF NOT EXISTS idempotency_key TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS amount_tendered NUMERIC(10,2);
ALTER TABLE payments ADD COLUMN IF NOT EXISTS change_given NUMERIC(10,2) NOT NULL DEFAULT 0.00;

-- Index for fast lookup queries when fetching payment logs by billing record
CREATE INDEX IF NOT EXISTS idx_payments_billing_id ON payments (billing_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_idempotency_key
ON payments (idempotency_key)
WHERE idempotency_key IS NOT NULL;

-- Payment receipts are immutable financial history. Once a bill has any
-- payment, its source reading must be corrected through an audited adjustment
-- instead of silently recalculating the bill and invalidating the receipt.
CREATE OR REPLACE FUNCTION prevent_paid_consumption_mutation()
RETURNS TRIGGER AS $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM billing
        INNER JOIN payments ON payments.billing_id = billing.id
        WHERE billing.consumption_id = OLD.id
    ) THEN
        RAISE EXCEPTION
            'This meter reading cannot be changed because its bill already has a recorded payment.';
    END IF;

    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_prevent_paid_consumption_mutation ON consumption;
CREATE TRIGGER trg_prevent_paid_consumption_mutation
BEFORE UPDATE OR DELETE ON consumption
FOR EACH ROW
EXECUTE FUNCTION prevent_paid_consumption_mutation();

-- Persistent report metadata and immutable source-data snapshots.
CREATE TABLE IF NOT EXISTS generated_reports (
    id BIGSERIAL PRIMARY KEY,
    title VARCHAR(180) NOT NULL,
    report_type VARCHAR(30) NOT NULL CHECK (
        report_type IN ('consumption', 'billing', 'residents', 'analytics')
    ),
    start_date DATE NOT NULL,
    end_date DATE NOT NULL,
    sections TEXT[] NOT NULL DEFAULT ARRAY['summary']::TEXT[],
    generated_by INTEGER NOT NULL REFERENCES admins (id) ON DELETE RESTRICT,
    record_count INTEGER NOT NULL DEFAULT 0 CHECK (record_count >= 0),
    status VARCHAR(20) NOT NULL DEFAULT 'Ready' CHECK (status IN ('Ready', 'Failed')),
    report_data JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Tiered schedule from image/image.png:
-- Minimum (5) P270 | Excess 6-15 P17 | Excess 16-25 P20 | Excess 26-50 P23 | Excess 51+ P25
CREATE OR REPLACE FUNCTION compute_water_bill(p_consumption NUMERIC)
RETURNS NUMERIC(10,2)
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_remaining NUMERIC(10,2) := GREATEST(COALESCE(p_consumption, 0), 0);
  v_total NUMERIC(10,2) := 270.00;
  v_min NUMERIC(10,2) := 5;
  v_r1 NUMERIC(10,2) := 17.00;
  v_r2 NUMERIC(10,2) := 20.00;
  v_r3 NUMERIC(10,2) := 23.00;
  v_r4 NUMERIC(10,2) := 25.00;
BEGIN
  SELECT setting_value INTO v_min FROM public.system_settings WHERE setting_key = 'minimum_m3';
  IF v_min IS NULL OR v_min < 0 THEN v_min := 5; END IF;
  IF v_remaining <= v_min THEN
    SELECT setting_value INTO v_total FROM public.system_settings WHERE setting_key = 'minimum_charge';
    IF v_total IS NULL OR v_total < 0 THEN v_total := 270.00; END IF;
    RETURN ROUND(v_total, 2);
  END IF;

  SELECT setting_value INTO v_total FROM public.system_settings WHERE setting_key = 'minimum_charge';
  IF v_total IS NULL OR v_total < 0 THEN v_total := 270.00; END IF;
  SELECT setting_value INTO v_r1 FROM public.system_settings WHERE setting_key = 'rate_6_15';
  IF v_r1 IS NULL OR v_r1 < 0 THEN v_r1 := 17.00; END IF;
  SELECT setting_value INTO v_r2 FROM public.system_settings WHERE setting_key = 'rate_16_25';
  IF v_r2 IS NULL OR v_r2 < 0 THEN v_r2 := 20.00; END IF;
  SELECT setting_value INTO v_r3 FROM public.system_settings WHERE setting_key = 'rate_26_50';
  IF v_r3 IS NULL OR v_r3 < 0 THEN v_r3 := 23.00; END IF;
  SELECT setting_value INTO v_r4 FROM public.system_settings WHERE setting_key = 'rate_51_up';
  IF v_r4 IS NULL OR v_r4 < 0 THEN v_r4 := 25.00; END IF;

  v_remaining := v_remaining - v_min;
  v_total := v_total + LEAST(v_remaining, 10) * v_r1;
  v_remaining := v_remaining - LEAST(v_remaining, 10);
  v_total := v_total + LEAST(v_remaining, 10) * v_r2;
  v_remaining := v_remaining - LEAST(v_remaining, 10);
  v_total := v_total + LEAST(v_remaining, 25) * v_r3;
  v_remaining := v_remaining - LEAST(v_remaining, 25);
  v_total := v_total + v_remaining * v_r4;
  RETURN ROUND(v_total, 2);
END;
$$;

REVOKE ALL ON FUNCTION compute_water_bill(NUMERIC) FROM PUBLIC;
REVOKE ALL ON FUNCTION compute_water_bill(NUMERIC) FROM anon;
REVOKE ALL ON FUNCTION compute_water_bill(NUMERIC) FROM authenticated;
GRANT EXECUTE ON FUNCTION compute_water_bill(NUMERIC) TO service_role;

-- Record a cumulative meter value and its billing as one transaction. The
-- initial previous value is accepted only when digitizing a consumer with no
-- earlier digital reading.
DROP FUNCTION IF EXISTS record_consumption_and_billing(INTEGER, DATE, NUMERIC, NUMERIC);
DROP FUNCTION IF EXISTS record_consumption_and_billing(INTEGER, DATE, NUMERIC, NUMERIC, TEXT);
CREATE OR REPLACE FUNCTION record_consumption_and_billing(
    p_consumer_id INTEGER,
    p_present_reading NUMERIC,
    p_initial_previous_reading NUMERIC,
    p_idempotency_key TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_consumer consumers%ROWTYPE;
    v_latest consumption%ROWTYPE;
    v_reading consumption%ROWTYPE;
    v_billing billing%ROWTYPE;
    v_previous NUMERIC(10,2);
    v_total NUMERIC(10,2);
    v_reading_date DATE := (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::DATE;
BEGIN
    IF p_consumer_id IS NULL OR p_present_reading IS NULL OR NULLIF(TRIM(p_idempotency_key), '') IS NULL THEN
        RAISE EXCEPTION 'Consumer, present reading, and request key are required.';
    END IF;
    IF p_present_reading < 0 OR (p_initial_previous_reading IS NOT NULL AND p_initial_previous_reading < 0) THEN
        RAISE EXCEPTION 'Meter readings must be non-negative numbers.';
    END IF;

    -- Serialize readings for the same consumer, including simultaneous first records.
    PERFORM pg_advisory_xact_lock(p_consumer_id);

    SELECT * INTO v_consumer FROM consumers WHERE id = p_consumer_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Consumer account not found.' USING ERRCODE = '23503'; END IF;
    IF COALESCE(v_consumer.status, 'active') <> 'active' THEN
        RAISE EXCEPTION 'Readings cannot be recorded for an inactive consumer.';
    END IF;
    IF v_consumer.purok_no IS NULL THEN
        RAISE EXCEPTION 'Assign the consumer to a purok before recording a reading.';
    END IF;

    SELECT * INTO v_reading
    FROM consumption
    WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF v_reading.consumer_id <> p_consumer_id
           OR v_reading.reading_date <> v_reading_date
           OR v_reading.present_reading <> ROUND(p_present_reading, 2) THEN
            RAISE EXCEPTION 'This reading request key was already used for different details.';
        END IF;
        SELECT * INTO v_billing FROM billing WHERE consumption_id = v_reading.id;
        RETURN jsonb_build_object(
            'id', v_reading.id,
            'consumer_id', v_reading.consumer_id,
            'reading_date', v_reading.reading_date,
            'previous_reading', v_reading.previous_reading,
            'present_reading', v_reading.present_reading,
            'consumption', v_reading.consumption,
            'created_at', v_reading.created_at,
            'billing', to_jsonb(v_billing)
        );
    END IF;

    IF EXISTS (
        SELECT 1 FROM consumption
        WHERE consumer_id = p_consumer_id
          AND EXTRACT(YEAR FROM reading_date) = EXTRACT(YEAR FROM v_reading_date)
          AND EXTRACT(MONTH FROM reading_date) = EXTRACT(MONTH FROM v_reading_date)
    ) THEN
        RAISE EXCEPTION 'This consumer already has a consumption reading for the selected month.' USING ERRCODE = '23505';
    END IF;

    SELECT * INTO v_latest
    FROM consumption
    WHERE consumer_id = p_consumer_id
    ORDER BY reading_date DESC, id DESC
    LIMIT 1;

    IF FOUND THEN
        IF p_initial_previous_reading IS NOT NULL THEN
            RAISE EXCEPTION 'An initial previous reading may only be supplied for a consumer with no previous record.';
        END IF;
        IF v_reading_date <= v_latest.reading_date THEN
            RAISE EXCEPTION 'A reading has already been recorded for this consumer today or later.';
        END IF;
        v_previous := v_latest.present_reading;
    ELSE
        IF p_initial_previous_reading IS NULL THEN
            RAISE EXCEPTION 'Enter the previous logbook reading for this consumer''s first digital record.';
        END IF;
        v_previous := p_initial_previous_reading;
    END IF;

    IF p_present_reading < v_previous THEN
        RAISE EXCEPTION 'Present reading cannot be lower than the previous reading.';
    END IF;

    -- Requires system_settings_migration.sql before recording new readings.
    -- Tiered billing: existing bills retain their totals.
    INSERT INTO consumption (consumer_id, reading_date, previous_reading, present_reading, idempotency_key)
    VALUES (p_consumer_id, v_reading_date, v_previous, p_present_reading, p_idempotency_key)
    RETURNING * INTO v_reading;

    v_total := compute_water_bill(v_reading.consumption);
    INSERT INTO billing (
        consumption_id, user_id, billing_date, due_date, total_bill,
        remaining_balance, status
    ) VALUES (
        v_reading.id, p_consumer_id, v_reading_date,
        (date_trunc('month', v_reading_date) + INTERVAL '1 month 9 days')::DATE,
        v_total, v_total, 'Unpaid'
    ) RETURNING * INTO v_billing;

    RETURN jsonb_build_object(
        'id', v_reading.id,
        'consumer_id', v_reading.consumer_id,
        'reading_date', v_reading.reading_date,
        'previous_reading', v_reading.previous_reading,
        'present_reading', v_reading.present_reading,
        'consumption', v_reading.consumption,
        'created_at', v_reading.created_at,
        'billing', to_jsonb(v_billing)
    );
END;
$$;

REVOKE ALL ON FUNCTION record_consumption_and_billing(INTEGER, NUMERIC, NUMERIC, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION record_consumption_and_billing(INTEGER, NUMERIC, NUMERIC, TEXT) FROM anon;
REVOKE ALL ON FUNCTION record_consumption_and_billing(INTEGER, NUMERIC, NUMERIC, TEXT) FROM authenticated;
GRANT EXECUTE ON FUNCTION record_consumption_and_billing(INTEGER, NUMERIC, NUMERIC, TEXT) TO service_role;

-- Existing installations receive the resident contact field without invalidating
-- legacy accounts. New accounts require it through backend validation.
ALTER TABLE consumers
ADD COLUMN IF NOT EXISTS contact_number VARCHAR(20);

CREATE INDEX IF NOT EXISTS idx_generated_reports_created_at
ON generated_reports (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_generated_reports_generated_by
ON generated_reports (generated_by);

-- Records a payment and updates its billing balance in one database transaction.
-- The row lock prevents two admins from spending the same remaining balance.
DROP FUNCTION IF EXISTS record_payment_transaction(INTEGER, NUMERIC, DATE, TEXT, TEXT, TEXT);

CREATE OR REPLACE FUNCTION record_payment_transaction(
    p_billing_id INTEGER,
    p_amount NUMERIC,
    p_amount_tendered NUMERIC,
    p_payment_date DATE,
    p_payment_method TEXT,
    p_reference_number TEXT,
    p_idempotency_key TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    billing_record billing%ROWTYPE;
    payment_record payments%ROWTYPE;
    updated_billing billing%ROWTYPE;
    next_balance NUMERIC(10,2);
    next_status VARCHAR(30);
BEGIN
    IF p_amount IS NULL OR p_amount <= 0 THEN
        RAISE EXCEPTION 'Payment amount must be greater than zero.';
    END IF;

    IF p_amount_tendered IS NULL OR p_amount_tendered <= 0 THEN
        RAISE EXCEPTION 'Amount received must be greater than zero.';
    END IF;

    IF p_payment_method NOT IN ('Cash', 'GCash') THEN
        RAISE EXCEPTION 'Unsupported payment method.';
    END IF;

    IF p_payment_date IS NULL THEN
        RAISE EXCEPTION 'Payment date is required.';
    END IF;

    IF p_payment_method <> 'Cash' AND NULLIF(TRIM(p_reference_number), '') IS NULL THEN
        RAISE EXCEPTION 'An electronic payment reference number is required.';
    END IF;

    IF p_payment_method = 'Cash' AND p_amount_tendered < p_amount THEN
        RAISE EXCEPTION 'Cash received cannot be lower than the amount applied.';
    END IF;

    IF p_payment_method <> 'Cash' AND ROUND(p_amount_tendered, 2) <> ROUND(p_amount, 2) THEN
        RAISE EXCEPTION 'Electronic payment must equal the amount applied to the bill.';
    END IF;

    IF p_idempotency_key IS NOT NULL THEN
        SELECT * INTO payment_record
        FROM payments
        WHERE idempotency_key = p_idempotency_key;

        IF FOUND THEN
            IF payment_record.billing_id <> p_billing_id
               OR payment_record.total_paid <> ROUND(p_amount, 2)
               OR payment_record.amount_tendered <> ROUND(p_amount_tendered, 2) THEN
                RAISE EXCEPTION 'This payment request key was already used for different payment details.';
            END IF;

            SELECT * INTO updated_billing
            FROM billing
            WHERE id = payment_record.billing_id;

            RETURN (to_jsonb(payment_record) - 'idempotency_key')
                || jsonb_build_object('billing', to_jsonb(updated_billing));
        END IF;
    END IF;

    SELECT * INTO billing_record
    FROM billing
    WHERE id = p_billing_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Billing record not found.';
    END IF;

    IF billing_record.remaining_balance <= 0 OR billing_record.status = 'Paid' THEN
        RAISE EXCEPTION 'This billing record is already fully paid.';
    END IF;

    IF billing_record.status = 'Partially Paid'
       AND p_amount < billing_record.remaining_balance THEN
        RAISE EXCEPTION 'This bill already has a partial payment. The next payment must settle the full remaining balance.';
    END IF;

    IF p_amount > billing_record.remaining_balance THEN
        RAISE EXCEPTION 'Payment amount cannot exceed the remaining balance.';
    END IF;

    next_balance := ROUND(billing_record.remaining_balance - p_amount, 2);
    next_status := CASE WHEN next_balance = 0 THEN 'Paid' ELSE 'Partially Paid' END;

    INSERT INTO payments (
        billing_id,
        total_paid,
        amount_tendered,
        change_given,
        remaining_balance,
        payment_date,
        payment_method,
        reference_number,
        idempotency_key
    )
    VALUES (
        p_billing_id,
        ROUND(p_amount, 2),
        ROUND(p_amount_tendered, 2),
        CASE
            WHEN p_payment_method = 'Cash'
                THEN ROUND(p_amount_tendered - p_amount, 2)
            ELSE 0.00
        END,
        next_balance,
        p_payment_date,
        p_payment_method,
        NULLIF(TRIM(p_reference_number), ''),
        NULLIF(TRIM(p_idempotency_key), '')
    )
    RETURNING * INTO payment_record;

    UPDATE billing
    SET
        remaining_balance = next_balance,
        status = next_status,
        updated_at = NOW()
    WHERE id = p_billing_id
    RETURNING * INTO updated_billing;

    INSERT INTO notifications (
        consumer_id,
        announcement_type,
        notification_type,
        priority,
        title,
        announcement_date,
        message,
        billing_id,
        payment_id,
        action_path,
        event_key
    ) VALUES (
        billing_record.user_id,
        'Payment Alert',
        'payment_received',
        CASE WHEN next_balance = 0 THEN 'normal' ELSE 'high' END,
        CASE WHEN next_balance = 0 THEN 'Payment received' ELSE 'Partial payment received' END,
        (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::DATE,
        CASE
            WHEN next_balance = 0 THEN format(
                'We received your payment of PHP %s for bill #%s. This bill is now fully paid.',
                ROUND(p_amount, 2), p_billing_id
            )
            ELSE format(
                'We received your payment of PHP %s for bill #%s. Remaining balance: PHP %s.',
                ROUND(p_amount, 2), p_billing_id, next_balance
            )
        END,
        p_billing_id,
        payment_record.id,
        '/consumer/billing-ledger',
        format('payment-received:%s', payment_record.id)
    ) ON CONFLICT (event_key) DO NOTHING;

    RETURN (to_jsonb(payment_record) - 'idempotency_key')
        || jsonb_build_object('billing', to_jsonb(updated_billing));
END;
$$;

REVOKE ALL ON FUNCTION record_payment_transaction(INTEGER, NUMERIC, NUMERIC, DATE, TEXT, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION record_payment_transaction(INTEGER, NUMERIC, NUMERIC, DATE, TEXT, TEXT, TEXT) FROM anon;
REVOKE ALL ON FUNCTION record_payment_transaction(INTEGER, NUMERIC, NUMERIC, DATE, TEXT, TEXT, TEXT) FROM authenticated;
GRANT EXECUTE ON FUNCTION record_payment_transaction(INTEGER, NUMERIC, NUMERIC, DATE, TEXT, TEXT, TEXT) TO service_role;

-- Mirrors payment_waterfall_migration.sql so fresh installs get it.
DROP FUNCTION IF EXISTS record_payment_waterfall(INTEGER, NUMERIC, NUMERIC, DATE, TEXT, TEXT, TEXT);

-- Original request and result make allocation retries immutable.
CREATE TABLE IF NOT EXISTS payment_waterfall_requests (
    request_key TEXT PRIMARY KEY,
    request_data JSONB NOT NULL,
    result_data JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE payment_waterfall_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE payment_waterfall_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE payment_waterfall_requests TO service_role;

CREATE OR REPLACE FUNCTION record_payment_waterfall(
    p_consumer_id INTEGER,
    p_applied NUMERIC,
    p_amount_tendered NUMERIC,
    p_payment_date DATE,
    p_payment_method TEXT,
    p_reference_number TEXT,
    p_idempotency_key TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_bill RECORD;
    v_left NUMERIC(10,2) := ROUND(p_applied, 2);
    v_slice NUMERIC(10,2);
    v_actual_applied NUMERIC(10,2) := 0.00;
    v_next_balance NUMERIC(10,2);
    v_next_status VARCHAR(30);
    v_payment payments%ROWTYPE;
    v_updated billing%ROWTYPE;
    v_payments JSONB := '[]'::JSONB;
    v_billings JSONB := '[]'::JSONB;
    v_request JSONB;
    v_saved_request JSONB;
    v_result JSONB;
BEGIN
    IF p_applied IS NULL OR ROUND(p_applied, 2) <= 0 THEN
        RAISE EXCEPTION 'Payment amount must be greater than zero.';
    END IF;
    IF p_amount_tendered IS NULL OR ROUND(p_amount_tendered, 2) <= 0 THEN
        RAISE EXCEPTION 'Amount received must be greater than zero.';
    END IF;
    IF p_payment_method IS NULL OR p_payment_method NOT IN ('Cash', 'GCash') THEN
        RAISE EXCEPTION 'Unsupported payment method.';
    END IF;
    IF p_payment_date IS NULL THEN
        RAISE EXCEPTION 'Payment date is required.';
    END IF;
    IF p_payment_method <> 'Cash' AND NULLIF(TRIM(COALESCE(p_reference_number, '')), '') IS NULL THEN
        RAISE EXCEPTION 'An electronic payment reference number is required.';
    END IF;
    IF p_payment_method = 'Cash' AND ROUND(p_amount_tendered, 2) < ROUND(p_applied, 2) THEN
        RAISE EXCEPTION 'Cash received cannot be lower than the amount applied.';
    END IF;
    IF p_payment_method <> 'Cash' AND ROUND(p_amount_tendered, 2) <> ROUND(p_applied, 2) THEN
        RAISE EXCEPTION 'Electronic payment must equal the amount applied.';
    END IF;
    IF p_idempotency_key IS NULL OR TRIM(p_idempotency_key) = '' OR CHAR_LENGTH(TRIM(p_idempotency_key)) > 200 THEN
        RAISE EXCEPTION 'A valid payment idempotency key is required.';
    END IF;

    v_request := jsonb_build_object(
        'consumer_id', p_consumer_id, 'applied', ROUND(p_applied, 2),
        'amount_tendered', ROUND(p_amount_tendered, 2),
        'payment_date', p_payment_date, 'payment_method', p_payment_method,
        'reference_number', NULLIF(TRIM(COALESCE(p_reference_number, '')), '')
    );
    -- Lock before lookup, so concurrent retries see the committed result.
    PERFORM pg_advisory_xact_lock(hashtextextended('waterwise-payment-key:' || TRIM(p_idempotency_key), 0));
    PERFORM pg_advisory_xact_lock(hashtextextended('waterwise-payment-consumer:' || p_consumer_id, 0));
    SELECT request_data, result_data INTO v_saved_request, v_result
    FROM payment_waterfall_requests WHERE request_key = TRIM(p_idempotency_key);
    IF FOUND THEN
        IF v_saved_request IS DISTINCT FROM v_request THEN
            RAISE EXCEPTION 'This payment request key was already used for different payment details.';
        END IF;
        RETURN v_result || jsonb_build_object('replayed', true);
    END IF;
    -- Original cash/requested amounts cannot be recovered for old allocations.
    IF EXISTS (SELECT 1 FROM payments WHERE starts_with(idempotency_key, TRIM(p_idempotency_key) || ':')) THEN
        RAISE EXCEPTION 'This legacy payment request was already recorded. Review payment history before submitting another payment.';
    END IF;

    FOR v_bill IN SELECT * FROM billing WHERE user_id = p_consumer_id AND remaining_balance > 0 ORDER BY billing_date ASC, id ASC FOR UPDATE LOOP
        EXIT WHEN v_left <= 0;
        v_slice := LEAST(ROUND(v_bill.remaining_balance, 2), v_left);
        v_next_balance := ROUND(v_bill.remaining_balance - v_slice, 2);
        v_next_status := CASE WHEN v_next_balance = 0 THEN 'Paid' ELSE 'Partially Paid' END;

        INSERT INTO payments (billing_id, total_paid, amount_tendered, change_given, remaining_balance, payment_date, payment_method, reference_number, idempotency_key)
        VALUES (v_bill.id, v_slice, v_slice, 0.00, v_next_balance, p_payment_date, p_payment_method, NULLIF(TRIM(COALESCE(p_reference_number, '')), ''), TRIM(p_idempotency_key) || ':' || v_bill.id)
        RETURNING * INTO v_payment;

        UPDATE billing SET remaining_balance = v_next_balance, status = v_next_status, updated_at = NOW() WHERE id = v_bill.id RETURNING * INTO v_updated;

        INSERT INTO notifications (consumer_id, announcement_type, notification_type, priority, title, announcement_date, message, billing_id, payment_id, action_path, event_key)
        VALUES (v_bill.user_id, 'Payment Alert', 'payment_received', CASE WHEN v_next_balance = 0 THEN 'normal' ELSE 'high' END,
            CASE WHEN v_next_balance = 0 THEN 'Payment received' ELSE 'Partial payment received' END,
            (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::DATE,
            CASE WHEN v_next_balance = 0 THEN format('We received your payment of PHP %s for bill #%s. This bill is now fully paid.', v_slice, v_bill.id)
                 ELSE format('We received your payment of PHP %s for bill #%s. Remaining balance: PHP %s.', v_slice, v_bill.id, v_next_balance) END,
            v_bill.id, v_payment.id, '/consumer/billing-ledger', format('payment-received:%s', v_payment.id))
        ON CONFLICT (event_key) DO NOTHING;

        v_payments := v_payments || jsonb_build_array((to_jsonb(v_payment) - 'idempotency_key'));
        v_billings := v_billings || jsonb_build_array(to_jsonb(v_updated));
        v_left := ROUND(v_left - v_slice, 2);
        v_actual_applied := ROUND(v_actual_applied + v_slice, 2);
    END LOOP;

    IF ROUND(v_left, 2) > 0 AND p_payment_method <> 'Cash' THEN
        RAISE EXCEPTION 'Electronic payments cannot exceed the total outstanding balance.';
    END IF;

    IF v_payments = '[]'::JSONB THEN
        RAISE EXCEPTION 'No outstanding bills for this resident.';
    END IF;

    SELECT jsonb_agg(item || jsonb_build_object(
        'allocation_cash_received', ROUND(p_amount_tendered, 2),
        'allocation_change_given', CASE WHEN p_payment_method = 'Cash'
            THEN ROUND(p_amount_tendered - v_actual_applied, 2) ELSE 0.00 END,
        'allocation_total_applied', v_actual_applied,
        'cash_received_unavailable', false
    ) ORDER BY position) INTO v_payments
    FROM jsonb_array_elements(v_payments) WITH ORDINALITY AS entry(item, position);

    v_result := jsonb_build_object(
        'payments', v_payments,
        'billings', v_billings,
        'total_applied', v_actual_applied,
        'change_given', CASE WHEN p_payment_method = 'Cash' THEN ROUND(p_amount_tendered - v_actual_applied, 2) ELSE 0.00 END,
        'replayed', false
    );
    INSERT INTO payment_waterfall_requests (request_key, request_data, result_data)
    VALUES (TRIM(p_idempotency_key), v_request, v_result);
    RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION record_payment_waterfall(INTEGER, NUMERIC, NUMERIC, DATE, TEXT, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION record_payment_waterfall(INTEGER, NUMERIC, NUMERIC, DATE, TEXT, TEXT, TEXT) FROM anon;
REVOKE ALL ON FUNCTION record_payment_waterfall(INTEGER, NUMERIC, NUMERIC, DATE, TEXT, TEXT, TEXT) FROM authenticated;
GRANT EXECUTE ON FUNCTION record_payment_waterfall(INTEGER, NUMERIC, NUMERIC, DATE, TEXT, TEXT, TEXT) TO service_role;

-- 6. NOTIFICATIONS TABLE
-- Updated to allow a targeted consumer_id (NULL tracks system-wide admin announcements)
CREATE TABLE IF NOT EXISTS notifications (
    id SERIAL PRIMARY KEY,
    consumer_id INT REFERENCES consumers(id) ON DELETE CASCADE,
    announcement_type VARCHAR(50) NOT NULL,
    notification_type VARCHAR(50) NOT NULL DEFAULT 'announcement',
    priority VARCHAR(20) NOT NULL DEFAULT 'normal',
    title VARCHAR(255) NOT NULL,
    announcement_date DATE NOT NULL,
    message TEXT NOT NULL,
    billing_id INTEGER REFERENCES billing(id) ON DELETE SET NULL,
    consumption_id INTEGER REFERENCES consumption(id) ON DELETE SET NULL,
    payment_id INTEGER REFERENCES payments(id) ON DELETE SET NULL,
    action_path TEXT,
    event_key TEXT,
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now()
);

ALTER TABLE notifications
ADD COLUMN IF NOT EXISTS consumer_id INT REFERENCES consumers(id) ON DELETE CASCADE;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS notification_type VARCHAR(50) NOT NULL DEFAULT 'announcement';
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS priority VARCHAR(20) NOT NULL DEFAULT 'normal';
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS billing_id INTEGER REFERENCES billing(id) ON DELETE SET NULL;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS consumption_id INTEGER REFERENCES consumption(id) ON DELETE SET NULL;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS payment_id INTEGER REFERENCES payments(id) ON DELETE SET NULL;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS action_path TEXT;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS event_key TEXT;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'notifications_priority_check'
          AND conrelid = 'notifications'::regclass
    ) THEN
        ALTER TABLE notifications
        ADD CONSTRAINT notifications_priority_check
        CHECK (priority IN ('low', 'normal', 'high', 'critical'));
    END IF;
END;
$$;

-- Indexes for lightning-fast queries when filtering notifications by target consumer
CREATE INDEX IF NOT EXISTS notifications_consumer_id_idx
ON notifications (consumer_id);
CREATE INDEX IF NOT EXISTS notifications_consumer_created_at_idx
ON notifications (consumer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS notifications_billing_id_idx ON notifications (billing_id);
CREATE INDEX IF NOT EXISTS notifications_type_date_idx
ON notifications (notification_type, announcement_date DESC);
CREATE UNIQUE INDEX IF NOT EXISTS notifications_event_key_idx
ON notifications (event_key);

-- 7. NOTIFICATION READS (Junction table to handle isolated read/unread telemetry)
CREATE TABLE IF NOT EXISTS notification_reads (
    notification_id INTEGER NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
    consumer_id INT NOT NULL REFERENCES consumers(id) ON DELETE CASCADE,
    read_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    dismissed_at TIMESTAMPTZ,
    PRIMARY KEY (notification_id, consumer_id)
);

ALTER TABLE notification_reads
ADD COLUMN IF NOT EXISTS dismissed_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS notification_reads_consumer_id_idx
ON notification_reads (consumer_id);

-- Browser/device subscriptions used only for Web Push delivery. These records
-- never authenticate a consumer and are intentionally separate from
-- admin_trusted_devices.
CREATE TABLE IF NOT EXISTS consumer_push_subscriptions (
    id BIGSERIAL PRIMARY KEY,
    consumer_id INTEGER NOT NULL REFERENCES consumers(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL,
    endpoint_hash CHAR(64) NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth_key TEXT NOT NULL,
    user_agent VARCHAR(500),
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_used_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    revoked_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_consumer_push_subscriptions_consumer
ON consumer_push_subscriptions (consumer_id, enabled)
WHERE revoked_at IS NULL;

-- Every notification source (Express and PostgreSQL triggers alike) enters the
-- same delivery queue. The backend worker removes successful jobs and retries
-- transient push-service failures.
CREATE TABLE IF NOT EXISTS notification_push_jobs (
    notification_id INTEGER PRIMARY KEY REFERENCES notifications(id) ON DELETE CASCADE,
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    available_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_notification_push_jobs_available
ON notification_push_jobs (available_at, created_at);

CREATE OR REPLACE FUNCTION enqueue_notification_push()
RETURNS TRIGGER AS $$
BEGIN
    INSERT INTO notification_push_jobs (notification_id)
    VALUES (NEW.id)
    ON CONFLICT (notification_id) DO UPDATE SET
        attempts = 0,
        available_at = now(),
        last_error = NULL;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

REVOKE ALL ON FUNCTION enqueue_notification_push() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_enqueue_notification_push ON notifications;
CREATE TRIGGER trg_enqueue_notification_push
AFTER INSERT OR UPDATE OF title, message, priority, action_path ON notifications
FOR EACH ROW
EXECUTE FUNCTION enqueue_notification_push();

-- Generate the notice from the completed billing row so its amount, due date,
-- and related IDs always match the consumer's actual bill.
CREATE OR REPLACE FUNCTION generate_billing_notification()
RETURNS TRIGGER AS $$
DECLARE
    consumer_name VARCHAR(100);
    reading_record consumption%ROWTYPE;
BEGIN
    SELECT regexp_replace(btrim(coalesce(first_name, '') || ' ' || coalesce(middle_name, '') || ' ' || coalesce(last_name, '')), '\s+', ' ', 'g') INTO consumer_name
    FROM consumers
    WHERE id = NEW.user_id;

    SELECT * INTO reading_record
    FROM consumption
    WHERE id = NEW.consumption_id;

    INSERT INTO notifications (
        consumer_id,
        announcement_type,
        notification_type,
        priority,
        title,
        announcement_date,
        message,
        billing_id,
        consumption_id,
        action_path,
        event_key
    ) VALUES (
        NEW.user_id,
        'Billing Alert',
        'bill_generated',
        'high',
        'New water bill available',
        (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::DATE,
        format(
            'Hello %s, your meter reading for %s has been recorded. Consumption: %s cubic meters. Amount due: PHP %s. Due date: %s.',
            consumer_name,
            reading_record.reading_date,
            reading_record.consumption,
            NEW.total_bill,
            NEW.due_date
        ),
        NEW.id,
        NEW.consumption_id,
        '/consumer/billing-ledger',
        format('bill-generated:%s', NEW.id)
    ) ON CONFLICT (event_key) DO NOTHING;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 9. TRIGGER BINDING
DROP TRIGGER IF EXISTS trg_after_consumption_insert ON consumption;
DROP TRIGGER IF EXISTS trg_after_billing_insert ON billing;
DROP FUNCTION IF EXISTS generate_billing_announcement();

CREATE TRIGGER trg_after_billing_insert
AFTER INSERT ON billing
FOR EACH ROW
EXECUTE FUNCTION generate_billing_notification();

CREATE OR REPLACE FUNCTION generate_consumer_status_notification()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW.status IS DISTINCT FROM OLD.status THEN
        INSERT INTO notifications (
            consumer_id,
            announcement_type,
            notification_type,
            priority,
            title,
            announcement_date,
            message,
            action_path,
            event_key
        ) VALUES (
            NEW.id,
            'Account Alert',
            'account_status_changed',
            CASE WHEN NEW.status IN ('inactive', 'disconnected') THEN 'critical' ELSE 'high' END,
            CASE
                WHEN NEW.status = 'disconnected' THEN 'Water service disconnected'
                WHEN NEW.status = 'inactive' THEN 'Account deactivated'
                ELSE 'Account activated'
            END,
            (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::DATE,
            CASE
                WHEN NEW.status = 'disconnected'
                    THEN 'Your water service has been disconnected after administrative confirmation. You may still review your bills and payments. Contact the water district office for assistance.'
                WHEN NEW.status = 'inactive'
                    THEN 'Your WaterWise account has been deactivated. Contact the water district office if you need assistance.'
                ELSE 'Your WaterWise account is active again. You may now sign in and use the consumer portal.'
            END,
            '/consumer/profile-details',
            format('account-status:%s:%s:%s', NEW.id, NEW.status, txid_current())
        );
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_after_consumer_status_update ON consumers;
CREATE TRIGGER trg_after_consumer_status_update
AFTER UPDATE OF status ON consumers
FOR EACH ROW
EXECUTE FUNCTION generate_consumer_status_notification();

-- New unified cache query.

-- 13. UNIFIED GEMINI AI CONSUMPTION CACHE
-- Prediction and recommendation results are stored together.
-- result_type separates cache keys shared by the two AI features.
CREATE TABLE IF NOT EXISTS ai_consumption_cache (
    id BIGSERIAL PRIMARY KEY,
    result_type VARCHAR(30) NOT NULL CHECK (
        result_type IN ('prediction', 'recommendation')
    ),
    cache_key VARCHAR(255) NOT NULL,
    scope VARCHAR(30) NOT NULL CHECK (
        scope IN ('overall', 'all-puroks', 'purok')
    ),
    result_period VARCHAR(10) NOT NULL CHECK (
        result_period IN ('monthly', 'yearly')
    ),
    purok VARCHAR(100),
    result_payload JSONB NOT NULL,
    source_signature VARCHAR(255) NOT NULL,
    source_record_count INTEGER NOT NULL DEFAULT 0,
    latest_consumption_id INTEGER REFERENCES consumption(id) ON DELETE SET NULL,
    generated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_ai_consumption_cache_type_key
        UNIQUE (result_type, cache_key)
);

CREATE INDEX IF NOT EXISTS idx_ai_consumption_cache_lookup
ON ai_consumption_cache (result_type, scope, result_period);

CREATE INDEX IF NOT EXISTS idx_ai_consumption_cache_latest_consumption
ON ai_consumption_cache (latest_consumption_id);


-- 14. DISTRIBUTED SCHEDULER LEASES
-- PostgreSQL remains available as the scheduler coordinator when Redis is down.
CREATE TABLE IF NOT EXISTS scheduler_leases (
    lease_key VARCHAR(120) PRIMARY KEY,
    lease_token UUID NOT NULL,
    acquired_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    lease_expires_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS idx_scheduler_leases_expiry
ON scheduler_leases (lease_expires_at);

CREATE OR REPLACE FUNCTION acquire_scheduler_lease(
    p_lease_key TEXT,
    p_lease_token UUID,
    p_ttl_seconds INTEGER
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    acquired BOOLEAN := false;
BEGIN
    IF p_lease_key IS NULL OR p_lease_key !~ '^[a-z0-9:_-]{1,120}$' THEN
        RAISE EXCEPTION 'Invalid scheduler lease key';
    END IF;
    IF p_lease_token IS NULL THEN
        RAISE EXCEPTION 'Scheduler lease token is required';
    END IF;
    IF p_ttl_seconds IS NULL OR p_ttl_seconds NOT BETWEEN 60 AND 14400 THEN
        RAISE EXCEPTION 'Scheduler lease duration must be between 60 and 14400 seconds';
    END IF;

    INSERT INTO scheduler_leases (
        lease_key, lease_token, acquired_at, lease_expires_at, updated_at
    ) VALUES (
        p_lease_key,
        p_lease_token,
        clock_timestamp(),
        clock_timestamp() + make_interval(secs => p_ttl_seconds),
        clock_timestamp()
    )
    ON CONFLICT (lease_key) DO UPDATE
    SET lease_token = EXCLUDED.lease_token,
        acquired_at = EXCLUDED.acquired_at,
        lease_expires_at = EXCLUDED.lease_expires_at,
        updated_at = EXCLUDED.updated_at
    WHERE scheduler_leases.lease_expires_at <= clock_timestamp()
    RETURNING true INTO acquired;

    RETURN COALESCE(acquired, false);
END;
$$;

CREATE OR REPLACE FUNCTION release_scheduler_lease(
    p_lease_key TEXT,
    p_lease_token UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    released BOOLEAN := false;
BEGIN
    IF p_lease_key IS NULL OR p_lease_token IS NULL THEN
        RETURN false;
    END IF;

    DELETE FROM scheduler_leases
    WHERE lease_key = p_lease_key
      AND lease_token = p_lease_token
    RETURNING true INTO released;

    RETURN COALESCE(released, false);
END;
$$;

ALTER TABLE public.scheduler_leases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.scheduler_leases FROM anon, authenticated;
REVOKE ALL ON FUNCTION acquire_scheduler_lease(TEXT, UUID, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION release_scheduler_lease(TEXT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION acquire_scheduler_lease(TEXT, UUID, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION release_scheduler_lease(TEXT, UUID) TO service_role;


-- Trusted browsers can skip admin login OTP until their role-specific expiry.
-- Only a SHA-256 hash of the random browser token is stored.
CREATE TABLE IF NOT EXISTS admin_trusted_devices (
    id BIGSERIAL PRIMARY KEY,
    admin_id INTEGER NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
    token_hash CHAR(64) NOT NULL UNIQUE,
    role VARCHAR(20) NOT NULL CHECK (role IN ('admin', 'super-admin')),
    user_agent VARCHAR(500),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_used_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_admin_trusted_devices_admin
ON admin_trusted_devices (admin_id, expires_at)
WHERE revoked_at IS NULL;

-- Persistent password-reset OTP request throttling. The HMAC request key keeps
-- account email addresses out of this table while remaining stable per account.
CREATE TABLE IF NOT EXISTS password_reset_request_limits (
    request_key CHAR(64) PRIMARY KEY,
    request_timestamps TIMESTAMPTZ[] NOT NULL DEFAULT ARRAY[]::TIMESTAMPTZ[],
    locked_until TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION reserve_password_reset_otp_request(
    p_request_key TEXT,
    p_cooldown_seconds INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_now TIMESTAMPTZ := now();
    recent_requests TIMESTAMPTZ[];
    current_lock TIMESTAMPTZ;
    last_request TIMESTAMPTZ;
    retry_seconds INTEGER;
BEGIN
    IF p_request_key !~ '^[a-f0-9]{64}$' THEN
        RAISE EXCEPTION 'Invalid password reset request key';
    END IF;
    IF p_cooldown_seconds IS NULL OR p_cooldown_seconds NOT BETWEEN 30 AND 3600 THEN
        RAISE EXCEPTION 'OTP resend cooldown must be between 30 and 3600 seconds';
    END IF;

    INSERT INTO password_reset_request_limits (request_key)
    VALUES (p_request_key)
    ON CONFLICT (request_key) DO NOTHING;

    SELECT
        COALESCE(
            ARRAY(
                SELECT request_time
                FROM unnest(request_timestamps) AS request_time
                WHERE request_time > v_now - INTERVAL '1 hour'
                ORDER BY request_time
            ),
            ARRAY[]::TIMESTAMPTZ[]
        ),
        locked_until
    INTO recent_requests, current_lock
    FROM password_reset_request_limits
    WHERE request_key = p_request_key
    FOR UPDATE;

    IF current_lock IS NOT NULL AND current_lock > v_now THEN
        retry_seconds := GREATEST(1, CEIL(EXTRACT(EPOCH FROM current_lock - v_now))::INTEGER);
        RETURN jsonb_build_object(
            'allowed', false,
            'retry_after_seconds', retry_seconds,
            'reason', 'hourly_lock',
            'locked_until', current_lock
        );
    END IF;

    IF cardinality(recent_requests) > 0 THEN
        last_request := recent_requests[cardinality(recent_requests)];
        IF last_request > v_now - make_interval(secs => p_cooldown_seconds) THEN
            retry_seconds := GREATEST(
                1,
                CEIL(EXTRACT(EPOCH FROM (last_request + make_interval(secs => p_cooldown_seconds)) - v_now))::INTEGER
            );
            UPDATE password_reset_request_limits
            SET request_timestamps = recent_requests, locked_until = NULL, updated_at = v_now
            WHERE request_key = p_request_key;
            RETURN jsonb_build_object(
                'allowed', false,
                'retry_after_seconds', retry_seconds,
                'reason', 'cooldown'
            );
        END IF;
    END IF;

    IF cardinality(recent_requests) >= 5 THEN
        current_lock := v_now + INTERVAL '1 hour';
        UPDATE password_reset_request_limits
        SET request_timestamps = recent_requests, locked_until = current_lock, updated_at = v_now
        WHERE request_key = p_request_key;
        RETURN jsonb_build_object(
            'allowed', false,
            'retry_after_seconds', 3600,
            'reason', 'hourly_lock',
            'locked_until', current_lock
        );
    END IF;

    recent_requests := array_append(recent_requests, v_now);
    current_lock := CASE
        WHEN cardinality(recent_requests) >= 5 THEN v_now + INTERVAL '1 hour'
        ELSE NULL
    END;

    UPDATE password_reset_request_limits
    SET request_timestamps = recent_requests, locked_until = current_lock, updated_at = v_now
    WHERE request_key = p_request_key;

    RETURN jsonb_build_object(
        'allowed', true,
        'retry_after_seconds', 0,
        'request_count', cardinality(recent_requests),
        'locked_until', current_lock
    );
END;
$$;

-- Compatibility wrapper for older backend versions during a rolling deploy.
CREATE OR REPLACE FUNCTION reserve_password_reset_otp_request(p_request_key TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    RETURN reserve_password_reset_otp_request(p_request_key, 300);
END;
$$;

REVOKE ALL ON TABLE password_reset_request_limits FROM anon, authenticated;
REVOKE ALL ON FUNCTION reserve_password_reset_otp_request(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION reserve_password_reset_otp_request(TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION reserve_password_reset_otp_request(TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION reserve_password_reset_otp_request(TEXT, INTEGER) TO service_role;

-- Persistent community events managed through the authenticated backend.
CREATE TABLE IF NOT EXISTS events (
    id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    title VARCHAR(150) NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 150),
    description TEXT NOT NULL CHECK (char_length(btrim(description)) BETWEEN 1 AND 2000),
    event_date DATE NOT NULL,
    event_time TIME WITHOUT TIME ZONE NOT NULL,
    location VARCHAR(200) NOT NULL CHECK (char_length(btrim(location)) BETWEEN 1 AND 200),
    tags TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    status VARCHAR(20) NOT NULL DEFAULT 'Scheduled'
        CHECK (status IN ('Scheduled', 'Cancelled')),
    created_by BIGINT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS events_schedule_idx
ON events (event_date, event_time);

ALTER TABLE events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE events FROM anon, authenticated;
GRANT ALL ON TABLE events TO service_role;
GRANT USAGE, SELECT ON SEQUENCE events_id_seq TO service_role;

-- Keep one global consumer notification synchronized with every event.
CREATE OR REPLACE FUNCTION sync_event_notification()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_notification_id INTEGER;
    notification_title TEXT;
    notification_message TEXT;
BEGIN
    IF TG_OP = 'DELETE' THEN
        DELETE FROM notifications
        WHERE event_key = format('community-event:%s', OLD.id);
        RETURN OLD;
    END IF;

    notification_title := CASE
        WHEN NEW.status = 'Cancelled' THEN format('Event cancelled: %s', NEW.title)
        WHEN TG_OP = 'UPDATE' THEN format('Event updated: %s', NEW.title)
        ELSE format('New community event: %s', NEW.title)
    END;

    notification_message := CASE
        WHEN NEW.status = 'Cancelled' THEN
            format(
                '%s scheduled for %s at %s in %s has been cancelled.',
                NEW.title,
                to_char(NEW.event_date, 'FMMonth FMDD, YYYY'),
                to_char(NEW.event_time, 'FMHH12:MI AM'),
                NEW.location
            )
        ELSE
            format(
                '%s is scheduled on %s at %s in %s. %s',
                NEW.title,
                to_char(NEW.event_date, 'FMMonth FMDD, YYYY'),
                to_char(NEW.event_time, 'FMHH12:MI AM'),
                NEW.location,
                NEW.description
            )
    END;

    INSERT INTO notifications (
        consumer_id,
        announcement_type,
        notification_type,
        priority,
        title,
        announcement_date,
        message,
        action_path,
        event_key
    ) VALUES (
        NULL,
        left(COALESCE(NEW.tags[1], 'Community Event'), 50),
        'announcement',
        CASE WHEN NEW.status = 'Cancelled' THEN 'high' ELSE 'normal' END,
        notification_title,
        (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::DATE,
        notification_message,
        '/consumer/announcements',
        format('community-event:%s', NEW.id)
    )
    ON CONFLICT (event_key) DO UPDATE SET
        announcement_type = EXCLUDED.announcement_type,
        notification_type = EXCLUDED.notification_type,
        priority = EXCLUDED.priority,
        title = EXCLUDED.title,
        announcement_date = EXCLUDED.announcement_date,
        message = EXCLUDED.message,
        action_path = EXCLUDED.action_path,
        updated_at = now()
    RETURNING id INTO v_notification_id;

    -- An updated or cancelled event should appear unread again.
    IF TG_OP = 'UPDATE' THEN
        DELETE FROM notification_reads AS reads
        WHERE reads.notification_id = v_notification_id;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_event_notification ON events;
CREATE TRIGGER trg_sync_event_notification
AFTER INSERT OR UPDATE OR DELETE ON events
FOR EACH ROW
EXECUTE FUNCTION sync_event_notification();

-- Create notifications for events that existed before this trigger was installed.
INSERT INTO notifications (
    consumer_id,
    announcement_type,
    notification_type,
    priority,
    title,
    announcement_date,
    message,
    action_path,
    event_key
)
SELECT
    NULL,
    left(COALESCE(event.tags[1], 'Community Event'), 50),
    'announcement',
    CASE WHEN event.status = 'Cancelled' THEN 'high' ELSE 'normal' END,
    CASE
        WHEN event.status = 'Cancelled' THEN format('Event cancelled: %s', event.title)
        ELSE format('New community event: %s', event.title)
    END,
    (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::DATE,
    CASE
        WHEN event.status = 'Cancelled' THEN
            format(
                '%s scheduled for %s at %s in %s has been cancelled.',
                event.title,
                to_char(event.event_date, 'FMMonth FMDD, YYYY'),
                to_char(event.event_time, 'FMHH12:MI AM'),
                event.location
            )
        ELSE
            format(
                '%s is scheduled on %s at %s in %s. %s',
                event.title,
                to_char(event.event_date, 'FMMonth FMDD, YYYY'),
                to_char(event.event_time, 'FMHH12:MI AM'),
                event.location,
                event.description
            )
    END,
    '/consumer/announcements',
    format('community-event:%s', event.id)
FROM events AS event
ON CONFLICT (event_key) DO NOTHING;

REVOKE ALL ON FUNCTION sync_event_notification() FROM PUBLIC, anon, authenticated;


BEGIN;

ALTER TABLE public.admins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.consumers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meter_readers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.consumption ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.generated_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_reads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.consumer_push_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_push_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_consumption_cache ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_trusted_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.password_reset_request_limits ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.admins FROM anon, authenticated;
REVOKE ALL ON TABLE public.consumers FROM anon, authenticated;
REVOKE ALL ON TABLE public.meter_readers FROM anon, authenticated;
REVOKE ALL ON TABLE public.consumption FROM anon, authenticated;
REVOKE ALL ON TABLE public.billing FROM anon, authenticated;
REVOKE ALL ON TABLE public.payments FROM anon, authenticated;
REVOKE ALL ON TABLE public.generated_reports FROM anon, authenticated;
REVOKE ALL ON TABLE public.notifications FROM anon, authenticated;
REVOKE ALL ON TABLE public.notification_reads FROM anon, authenticated;
REVOKE ALL ON TABLE public.consumer_push_subscriptions FROM anon, authenticated;
REVOKE ALL ON TABLE public.notification_push_jobs FROM anon, authenticated;
REVOKE ALL ON TABLE public.ai_consumption_cache FROM anon, authenticated;
REVOKE ALL ON TABLE public.admin_trusted_devices FROM anon, authenticated;
REVOKE ALL ON TABLE public.password_reset_request_limits FROM anon, authenticated;

COMMIT;


-- -------------------------------------------------------------------------------
-- STEP 2/5 - system_settings table + default rate (required by record_consumption_and_billing). Source: system_settings_migration.sql
-- -------------------------------------------------------------------------------
-- SYSTEM SETTINGS TABLE
-- Stores configurable system-wide settings (e.g., water rate per cubic meter).
-- Only accessible by super-admin via API; all changes require OTP verification.

CREATE TABLE IF NOT EXISTS system_settings (
    id SERIAL PRIMARY KEY,
    setting_key VARCHAR(100) NOT NULL UNIQUE,
    setting_value NUMERIC(12, 2) NOT NULL,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now()
);

-- Drop the retired flat rate on upgrades; fresh installs never get it.
DELETE FROM system_settings WHERE setting_key = 'rate_per_cubic_meter';

-- Seed the tiered schedule from image/image.png
INSERT INTO system_settings (setting_key, setting_value, description) VALUES
  ('minimum_charge', 270.00, 'Flat charge covering the first minimum_m3 cubic meters'),
  ('minimum_m3', 5.00, 'Cubic meters covered by the minimum charge'),
  ('rate_6_15', 17.00, 'Per-m3 rate for consumption 6-15'),
  ('rate_16_25', 20.00, 'Per-m3 rate for consumption 16-25'),
  ('rate_26_50', 23.00, 'Per-m3 rate for consumption 26-50'),
  ('rate_51_up', 25.00, 'Per-m3 rate for consumption 51 and up')
ON CONFLICT (setting_key) DO NOTHING;

-- Index for fast key lookups
CREATE INDEX IF NOT EXISTS idx_system_settings_key ON system_settings (setting_key);

-- RLS
ALTER TABLE public.system_settings ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.system_settings FROM anon, authenticated;


-- -------------------------------------------------------------------------------
-- STEP 3/5 - Adds last_activity_at for 15-min inactivity expiry. Source: inactivity_migration.sql
-- -------------------------------------------------------------------------------
-- WaterWise 15-minute inactivity session expiry.
-- Run this in the Supabase SQL Editor. It only adds a nullable timestamp
-- that records the last user-initiated activity per account. Existing rows
-- keep NULL (treated as "no idle enforcement yet") until the next login or
-- activity ping overwrites them.

ALTER TABLE admins ADD COLUMN IF NOT EXISTS last_activity_at TIMESTAMPTZ;
ALTER TABLE consumers ADD COLUMN IF NOT EXISTS last_activity_at TIMESTAMPTZ;
ALTER TABLE meter_readers ADD COLUMN IF NOT EXISTS last_activity_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_admins_last_activity_at ON admins (last_activity_at);
CREATE INDEX IF NOT EXISTS idx_consumers_last_activity_at ON consumers (last_activity_at);
CREATE INDEX IF NOT EXISTS idx_meter_readers_last_activity_at ON meter_readers (last_activity_at);


-- -------------------------------------------------------------------------------
-- STEP 4/5 - user_device_sessions junction table (sole source of truth for device sessions). Fresh-create + conditional legacy migrate. Adapted from: multi_device_migration.sql
-- -------------------------------------------------------------------------------
-- Multi-device support: user_device_sessions junction table allows multiple
-- concurrent sessions per user. This is the sole source of truth for device
-- sessions (no single-column fingerprint on account tables).
-- Adapted for fresh setup: creates the table directly. The legacy data
-- migration below runs ONLY if the old device_fingerprint_hash columns still
-- exist (upgrading installs); fresh installs skip it automatically.

CREATE TABLE IF NOT EXISTS user_device_sessions (
  id BIGSERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('consumer', 'admin', 'super-admin', 'meter-reader')),
  fingerprint_hash VARCHAR(64) NOT NULL,
  device_info JSONB DEFAULT '{}',
  created_at TIMESTAMPTZ DEFAULT now(),
  last_used_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(user_id, role, fingerprint_hash)
);

CREATE INDEX IF NOT EXISTS idx_user_device_sessions_lookup
ON user_device_sessions (user_id, role);

-- Legacy upgrade path only: migrate old single-column data when present.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'admins'
      AND column_name = 'device_fingerprint_hash'
  ) THEN
    INSERT INTO user_device_sessions (user_id, role, fingerprint_hash)
    SELECT id, 'admin', device_fingerprint_hash FROM admins
    WHERE device_fingerprint_hash IS NOT NULL
    ON CONFLICT (user_id, role, fingerprint_hash) DO NOTHING;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'consumers'
      AND column_name = 'device_fingerprint_hash'
  ) THEN
    INSERT INTO user_device_sessions (user_id, role, fingerprint_hash)
    SELECT id, 'consumer', device_fingerprint_hash FROM consumers
    WHERE device_fingerprint_hash IS NOT NULL
    ON CONFLICT (user_id, role, fingerprint_hash) DO NOTHING;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'meter_readers'
      AND column_name = 'device_fingerprint_hash'
  ) THEN
    INSERT INTO user_device_sessions (user_id, role, fingerprint_hash)
    SELECT id, 'meter-reader', device_fingerprint_hash FROM meter_readers
    WHERE device_fingerprint_hash IS NOT NULL
    ON CONFLICT (user_id, role, fingerprint_hash) DO NOTHING;
  END IF;
END;
$$;

-- RLS: block direct browser access, backend uses service-role key
ALTER TABLE user_device_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE user_device_sessions FROM anon, authenticated;


-- -------------------------------------------------------------------------------
-- STEP 5/5 - Adds expires_at to user_device_sessions + per-role backfill. Source: device_session_expiry_migration.sql
-- -------------------------------------------------------------------------------
-- Device session expiry: bound each enrolled device to the role's absolute
-- session lifetime (refresh-token lifetime per role; 7 days for meter
-- readers who have no refresh token). Mirrors the admin_trusted_devices
-- expires_at pattern.
--
-- Run this BEFORE deploying the backend code that writes expires_at.
-- Backfill is a clean slate from now(): every login re-enrolls the device
-- row (upsert on user_id, role, fingerprint_hash), so existing sessions
-- self-heal on next sign-in. Rows with NULL expires_at are treated as
-- expired by the backend filter.
--
-- RLS is already enabled on user_device_sessions with anon/authenticated
-- revoked (see multi_device_migration.sql); the new column inherits it.

ALTER TABLE user_device_sessions
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;

-- Backfill per role, matching backend/.env refresh lifetimes and the
-- confirmed 7-day meter-reader device lifetime.
UPDATE user_device_sessions
SET expires_at = now() + INTERVAL '90 days'
WHERE role = 'consumer' AND expires_at IS NULL;

UPDATE user_device_sessions
SET expires_at = now() + INTERVAL '1 hour'
WHERE role = 'admin' AND expires_at IS NULL;

UPDATE user_device_sessions
SET expires_at = now() + INTERVAL '30 minutes'
WHERE role = 'super-admin' AND expires_at IS NULL;

UPDATE user_device_sessions
SET expires_at = now() + INTERVAL '7 days'
WHERE role = 'meter-reader' AND expires_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_user_device_sessions_expiry
  ON user_device_sessions (expires_at);


-- -------------------------------------------------------------------------------
-- STEP 6/6 - Payment waterfall (oldest-first allocation). Source: payment_waterfall_migration.sql
-- -------------------------------------------------------------------------------
-- Any positive admin amount cascades oldest -> newest. Idempotent, safe to re-run.
DROP FUNCTION IF EXISTS record_payment_waterfall(INTEGER, NUMERIC, NUMERIC, DATE, TEXT, TEXT, TEXT);

CREATE OR REPLACE FUNCTION record_payment_waterfall(
    p_consumer_id INTEGER,
    p_applied NUMERIC,
    p_amount_tendered NUMERIC,
    p_payment_date DATE,
    p_payment_method TEXT,
    p_reference_number TEXT,
    p_idempotency_key TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_bill RECORD;
    v_left NUMERIC(10,2) := ROUND(p_applied, 2);
    v_slice NUMERIC(10,2);
    v_actual_applied NUMERIC(10,2) := 0.00;
    v_next_balance NUMERIC(10,2);
    v_next_status VARCHAR(30);
    v_payment payments%ROWTYPE;
    v_updated billing%ROWTYPE;
    v_payments JSONB := '[]'::JSONB;
    v_billings JSONB := '[]'::JSONB;
    v_request JSONB;
    v_saved_request JSONB;
    v_result JSONB;
BEGIN
    IF p_applied IS NULL OR ROUND(p_applied, 2) <= 0 THEN
        RAISE EXCEPTION 'Payment amount must be greater than zero.';
    END IF;
    IF p_amount_tendered IS NULL OR ROUND(p_amount_tendered, 2) <= 0 THEN
        RAISE EXCEPTION 'Amount received must be greater than zero.';
    END IF;
    IF p_payment_method IS NULL OR p_payment_method NOT IN ('Cash', 'GCash') THEN
        RAISE EXCEPTION 'Unsupported payment method.';
    END IF;
    IF p_payment_date IS NULL THEN
        RAISE EXCEPTION 'Payment date is required.';
    END IF;
    IF p_payment_method <> 'Cash' AND NULLIF(TRIM(COALESCE(p_reference_number, '')), '') IS NULL THEN
        RAISE EXCEPTION 'An electronic payment reference number is required.';
    END IF;
    IF p_payment_method = 'Cash' AND ROUND(p_amount_tendered, 2) < ROUND(p_applied, 2) THEN
        RAISE EXCEPTION 'Cash received cannot be lower than the amount applied.';
    END IF;
    IF p_payment_method <> 'Cash' AND ROUND(p_amount_tendered, 2) <> ROUND(p_applied, 2) THEN
        RAISE EXCEPTION 'Electronic payment must equal the amount applied.';
    END IF;
    IF p_idempotency_key IS NULL OR TRIM(p_idempotency_key) = '' OR CHAR_LENGTH(TRIM(p_idempotency_key)) > 200 THEN
        RAISE EXCEPTION 'A valid payment idempotency key is required.';
    END IF;

    v_request := jsonb_build_object(
        'consumer_id', p_consumer_id, 'applied', ROUND(p_applied, 2),
        'amount_tendered', ROUND(p_amount_tendered, 2),
        'payment_date', p_payment_date, 'payment_method', p_payment_method,
        'reference_number', NULLIF(TRIM(COALESCE(p_reference_number, '')), '')
    );
    -- Lock before lookup, so concurrent retries see the committed result.
    PERFORM pg_advisory_xact_lock(hashtextextended('waterwise-payment-key:' || TRIM(p_idempotency_key), 0));
    PERFORM pg_advisory_xact_lock(hashtextextended('waterwise-payment-consumer:' || p_consumer_id, 0));
    SELECT request_data, result_data INTO v_saved_request, v_result
    FROM payment_waterfall_requests WHERE request_key = TRIM(p_idempotency_key);
    IF FOUND THEN
        IF v_saved_request IS DISTINCT FROM v_request THEN
            RAISE EXCEPTION 'This payment request key was already used for different payment details.';
        END IF;
        RETURN v_result || jsonb_build_object('replayed', true);
    END IF;
    -- Original cash/requested amounts cannot be recovered for old allocations.
    IF EXISTS (SELECT 1 FROM payments WHERE starts_with(idempotency_key, TRIM(p_idempotency_key) || ':')) THEN
        RAISE EXCEPTION 'This legacy payment request was already recorded. Review payment history before submitting another payment.';
    END IF;

    FOR v_bill IN SELECT * FROM billing WHERE user_id = p_consumer_id AND remaining_balance > 0 ORDER BY billing_date ASC, id ASC FOR UPDATE LOOP
        EXIT WHEN v_left <= 0;
        v_slice := LEAST(ROUND(v_bill.remaining_balance, 2), v_left);
        v_next_balance := ROUND(v_bill.remaining_balance - v_slice, 2);
        v_next_status := CASE WHEN v_next_balance = 0 THEN 'Paid' ELSE 'Partially Paid' END;

        INSERT INTO payments (billing_id, total_paid, amount_tendered, change_given, remaining_balance, payment_date, payment_method, reference_number, idempotency_key)
        VALUES (v_bill.id, v_slice, v_slice, 0.00, v_next_balance, p_payment_date, p_payment_method, NULLIF(TRIM(COALESCE(p_reference_number, '')), ''), TRIM(p_idempotency_key) || ':' || v_bill.id)
        RETURNING * INTO v_payment;

        UPDATE billing SET remaining_balance = v_next_balance, status = v_next_status, updated_at = NOW() WHERE id = v_bill.id RETURNING * INTO v_updated;

        INSERT INTO notifications (consumer_id, announcement_type, notification_type, priority, title, announcement_date, message, billing_id, payment_id, action_path, event_key)
        VALUES (v_bill.user_id, 'Payment Alert', 'payment_received', CASE WHEN v_next_balance = 0 THEN 'normal' ELSE 'high' END,
            CASE WHEN v_next_balance = 0 THEN 'Payment received' ELSE 'Partial payment received' END,
            (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::DATE,
            CASE WHEN v_next_balance = 0 THEN format('We received your payment of PHP %s for bill #%s. This bill is now fully paid.', v_slice, v_bill.id)
                 ELSE format('We received your payment of PHP %s for bill #%s. Remaining balance: PHP %s.', v_slice, v_bill.id, v_next_balance) END,
            v_bill.id, v_payment.id, '/consumer/billing-ledger', format('payment-received:%s', v_payment.id))
        ON CONFLICT (event_key) DO NOTHING;

        v_payments := v_payments || jsonb_build_array((to_jsonb(v_payment) - 'idempotency_key'));
        v_billings := v_billings || jsonb_build_array(to_jsonb(v_updated));
        v_left := ROUND(v_left - v_slice, 2);
        v_actual_applied := ROUND(v_actual_applied + v_slice, 2);
    END LOOP;

    IF ROUND(v_left, 2) > 0 AND p_payment_method <> 'Cash' THEN
        RAISE EXCEPTION 'Electronic payments cannot exceed the total outstanding balance.';
    END IF;

    IF v_payments = '[]'::JSONB THEN
        RAISE EXCEPTION 'No outstanding bills for this resident.';
    END IF;

    SELECT jsonb_agg(item || jsonb_build_object(
        'allocation_cash_received', ROUND(p_amount_tendered, 2),
        'allocation_change_given', CASE WHEN p_payment_method = 'Cash'
            THEN ROUND(p_amount_tendered - v_actual_applied, 2) ELSE 0.00 END,
        'allocation_total_applied', v_actual_applied,
        'cash_received_unavailable', false
    ) ORDER BY position) INTO v_payments
    FROM jsonb_array_elements(v_payments) WITH ORDINALITY AS entry(item, position);

    v_result := jsonb_build_object(
        'payments', v_payments,
        'billings', v_billings,
        'total_applied', v_actual_applied,
        'change_given', CASE WHEN p_payment_method = 'Cash' THEN ROUND(p_amount_tendered - v_actual_applied, 2) ELSE 0.00 END,
        'replayed', false
    );
    INSERT INTO payment_waterfall_requests (request_key, request_data, result_data)
    VALUES (TRIM(p_idempotency_key), v_request, v_result);
    RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION record_payment_waterfall(INTEGER, NUMERIC, NUMERIC, DATE, TEXT, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION record_payment_waterfall(INTEGER, NUMERIC, NUMERIC, DATE, TEXT, TEXT, TEXT) FROM anon;
REVOKE ALL ON FUNCTION record_payment_waterfall(INTEGER, NUMERIC, NUMERIC, DATE, TEXT, TEXT, TEXT) FROM authenticated;
GRANT EXECUTE ON FUNCTION record_payment_waterfall(INTEGER, NUMERIC, NUMERIC, DATE, TEXT, TEXT, TEXT) TO service_role;

-- ============================================================================
-- Meter replacement / reset + average-based billing
--
-- Appended from backend/db/meter_incident_migration.sql — keep both in sync.
-- Run in the Supabase SQL Editor against STAGING first, then production.
--
-- This migration:
--   1. seeds the average-billing settings
--   2. creates meter_incidents (admin pre-authorization + field discovery)
--   3. adds reading provenance to consumption
--   4. converts consumption.consumption from a generated column to a stored one
--   5. replaces record_consumption_and_billing with an incident-aware version
-- ============================================================================

-- ============================================================================
-- Meter replacement / reset + average-based billing
--
-- Run in the Supabase SQL Editor against STAGING first, then production.
-- Requires: full_setup_migration.sql (consumption, billing, system_settings).
--
-- This migration:
--   1. seeds the average-billing settings
--   2. creates meter_incidents (admin pre-authorization + field discovery)
--   3. adds reading provenance to consumption
--   4. converts consumption.consumption from a generated column to a stored one
--   5. replaces record_consumption_and_billing with an incident-aware version
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Settings
-- ---------------------------------------------------------------------------
INSERT INTO system_settings (setting_key, setting_value, description) VALUES
  ('incident_authorization_days', 30, 'Days a meter incident authorization stays valid.')
ON CONFLICT (setting_key) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Meter incidents
--
-- status        lifecycle of the incident authorization
-- review_status review state of an incident declared in the field
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS meter_incidents (
    id                SERIAL PRIMARY KEY,
    consumer_id       INTEGER NOT NULL REFERENCES consumers (id) ON DELETE CASCADE,
    incident_type     TEXT NOT NULL DEFAULT 'replacement'
                      CHECK (incident_type IN ('replacement', 'reset', 'defective')),
    effective_date    DATE NOT NULL DEFAULT CURRENT_DATE,

    old_meter_serial  TEXT,
    old_final_reading NUMERIC(10,2) CHECK (old_final_reading IS NULL OR old_final_reading >= 0),

    prior_usage       NUMERIC(10,2) NOT NULL CHECK (prior_usage >= 0),
    prior_usage_basis TEXT NOT NULL
                      CHECK (prior_usage_basis IN (
                        'final_reading',
                        'reported',
                        'average',
                        'previous_consumption',
                        'previous_reading_fallback',
                        'zero_carry',
                        'minimum_charge',
                        'three_month_average'
                      )),
    average_window    INTEGER,
    average_value     NUMERIC(10,2),

    new_meter_serial  TEXT,
    new_baseline      NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK (new_baseline >= 0),

    status            TEXT NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending', 'authorized', 'consumed', 'rejected', 'expired')),
    review_status     TEXT NOT NULL DEFAULT 'approved'
                      CHECK (review_status IN ('pending', 'approved', 'rejected')),
    source            TEXT NOT NULL CHECK (source IN ('admin', 'meter_reader')),

    recorded_by_id    INTEGER NOT NULL,
    recorded_by_role  TEXT NOT NULL,
    approved_by_id    INTEGER,
    approved_at       TIMESTAMPTZ,
    rejected_reason   TEXT,
    expires_at        TIMESTAMPTZ,
    notes             TEXT,
    idempotency_key   TEXT,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_meter_incidents_idempotency
ON meter_incidents (idempotency_key)
WHERE idempotency_key IS NOT NULL;

-- Only one open (not yet applied) incident per consumer.
CREATE UNIQUE INDEX IF NOT EXISTS idx_meter_incidents_one_open
ON meter_incidents (consumer_id)
WHERE status IN ('pending', 'authorized');

CREATE INDEX IF NOT EXISTS idx_meter_incidents_consumer
ON meter_incidents (consumer_id, effective_date DESC);

CREATE INDEX IF NOT EXISTS idx_meter_incidents_review
ON meter_incidents (review_status, status);

-- Meter incidents are accessed only through the authenticated backend.
-- With no browser policies, RLS denies direct anon/authenticated access;
-- service_role and SECURITY DEFINER database functions retain access.
ALTER TABLE public.meter_incidents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.meter_incidents FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.meter_incidents TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.meter_incidents_id_seq TO service_role;

-- Keep legacy review columns for compatibility, but the inventory workflow no
-- longer blocks readings or payments on a pending review.
UPDATE meter_incidents
   SET status = CASE WHEN status = 'pending' THEN 'authorized' ELSE status END,
       review_status = 'approved',
       expires_at = NULL,
       updated_at = now()
 WHERE review_status = 'pending';

ALTER TABLE meter_incidents
  ALTER COLUMN review_status SET DEFAULT 'approved';

-- ---------------------------------------------------------------------------
-- 3. Consumption provenance
-- ---------------------------------------------------------------------------
ALTER TABLE consumption
  ADD COLUMN IF NOT EXISTS reading_source      TEXT NOT NULL DEFAULT 'actual',
  ADD COLUMN IF NOT EXISTS carried_consumption NUMERIC(10,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS prior_usage_basis   TEXT,
  ADD COLUMN IF NOT EXISTS new_baseline        NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS meter_incident_id   INTEGER;

-- The FK is added separately so re-running the migration is safe.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'consumption_meter_incident_id_fkey'
  ) THEN
    ALTER TABLE consumption
      ADD CONSTRAINT consumption_meter_incident_id_fkey
      FOREIGN KEY (meter_incident_id) REFERENCES meter_incidents (id) ON DELETE SET NULL;
  END IF;
END $$;

ALTER TABLE consumption DROP CONSTRAINT IF EXISTS consumption_reading_source_check;
ALTER TABLE consumption
  ADD CONSTRAINT consumption_reading_source_check
  CHECK (reading_source IN ('actual', 'estimated', 'incident'));

ALTER TABLE consumption DROP CONSTRAINT IF EXISTS consumption_carried_check;
ALTER TABLE consumption
  ADD CONSTRAINT consumption_carried_check CHECK (carried_consumption >= 0);

-- An incident can fund at most one consumption record.
CREATE UNIQUE INDEX IF NOT EXISTS idx_consumption_meter_incident
ON consumption (meter_incident_id)
WHERE meter_incident_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_consumption_reading_source
ON consumption (reading_source);

-- ---------------------------------------------------------------------------
-- 4. Convert the generated consumption column to a stored column
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'consumption'
      AND column_name = 'consumption'
      AND is_generated = 'ALWAYS'
  ) THEN
    ALTER TABLE consumption ADD COLUMN IF NOT EXISTS consumption_stored NUMERIC(10,2);

    UPDATE consumption
       SET consumption_stored = ROUND(present_reading - previous_reading, 2)
     WHERE consumption_stored IS NULL;

    ALTER TABLE consumption DROP COLUMN consumption;
    ALTER TABLE consumption RENAME COLUMN consumption_stored TO consumption;
    ALTER TABLE consumption ALTER COLUMN consumption SET NOT NULL;
  END IF;
END $$;

ALTER TABLE consumption DROP CONSTRAINT IF EXISTS consumption_non_negative;
ALTER TABLE consumption
  ADD CONSTRAINT consumption_non_negative CHECK (consumption >= 0);

-- ---------------------------------------------------------------------------
-- 5. Incident-aware billing function
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS record_consumption_and_billing(INTEGER, NUMERIC, NUMERIC, TEXT);
DROP FUNCTION IF EXISTS record_consumption_and_billing(
  INTEGER, NUMERIC, NUMERIC, TEXT, DATE, TEXT, NUMERIC, JSONB
);

-- Whole-number readings and applied usage; decimal average_value remains an audit reference.
CREATE OR REPLACE FUNCTION waterwise_require_whole_meter_value(p_value NUMERIC, p_label TEXT)
RETURNS NUMERIC
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
BEGIN
    IF p_value IS NOT NULL AND (
        p_value < 0 OR p_value > 99999999 OR p_value <> TRUNC(p_value)
    ) THEN
        RAISE EXCEPTION '% must be a non-negative whole number (no decimals). Review historical decimal records with the office.', p_label
            USING ERRCODE = '23514';
    END IF;
    RETURN p_value;
END;
$$;

REVOKE ALL ON FUNCTION waterwise_require_whole_meter_value(NUMERIC, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION waterwise_require_whole_meter_value(NUMERIC, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION record_consumption_and_billing(
    p_consumer_id INTEGER,
    p_present_reading NUMERIC,
    p_initial_previous_reading NUMERIC,
    p_idempotency_key TEXT,
    p_reading_source TEXT DEFAULT 'actual',
    p_estimate_value NUMERIC DEFAULT NULL,
    p_incident JSONB DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_consumer consumers%ROWTYPE;
    v_latest consumption%ROWTYPE;
    v_reading consumption%ROWTYPE;
    v_billing billing%ROWTYPE;
    v_incident meter_incidents%ROWTYPE;
    v_previous NUMERIC(10,2);
    v_present NUMERIC(10,2);
    v_consumption NUMERIC(10,2);
    v_carried NUMERIC(10,2) := 0;
    v_total NUMERIC(10,2);
    v_incident_prior NUMERIC(10,2);
    v_incident_baseline NUMERIC(10,2);
    v_incident_auto BOOLEAN := false;
    v_average NUMERIC(10,2);
    v_force_zero BOOLEAN := false;
    v_force_minimum_charge BOOLEAN := false;
    v_estimated BOOLEAN := false;
    v_reading_date DATE := (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::DATE;
    v_previous_auto_billing_setting TEXT;
BEGIN
    IF p_consumer_id IS NULL
       OR NULLIF(TRIM(p_idempotency_key), '') IS NULL THEN
        RAISE EXCEPTION 'Consumer and request key are required.';
    END IF;

    IF p_reading_source NOT IN ('actual', 'estimated') THEN
        RAISE EXCEPTION 'Unsupported reading source.';
    END IF;

    IF p_reading_source = 'actual' AND p_present_reading IS NULL THEN
        RAISE EXCEPTION 'Present reading is required.';
    END IF;

    IF (p_present_reading IS NOT NULL AND p_present_reading < 0)
       OR (p_initial_previous_reading IS NOT NULL AND p_initial_previous_reading < 0) THEN
        RAISE EXCEPTION 'Meter readings must be non-negative numbers.';
    END IF;

    PERFORM waterwise_require_whole_meter_value(p_present_reading, 'Present reading');
    PERFORM waterwise_require_whole_meter_value(p_initial_previous_reading, 'Initial previous reading');
    PERFORM waterwise_require_whole_meter_value(p_estimate_value, 'Applied estimate');

    -- Serialize readings for the same consumer, including simultaneous first records.
    PERFORM pg_advisory_xact_lock(p_consumer_id);

    SELECT * INTO v_consumer FROM consumers WHERE id = p_consumer_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Consumer account not found.' USING ERRCODE = '23503';
    END IF;
    IF COALESCE(v_consumer.status, 'active') <> 'active' THEN
        RAISE EXCEPTION 'Readings cannot be recorded for an inactive consumer.';
    END IF;
    IF v_consumer.purok_no IS NULL THEN
        RAISE EXCEPTION 'Assign the consumer to a purok before recording a reading.';
    END IF;

    -- Idempotent replay.
    SELECT * INTO v_reading
    FROM consumption
    WHERE idempotency_key = p_idempotency_key;

    IF FOUND THEN
        IF v_reading.consumer_id <> p_consumer_id
           OR v_reading.reading_date <> v_reading_date
           OR (
                p_present_reading IS NOT NULL
                AND v_reading.present_reading <> ROUND(p_present_reading, 2)
              ) THEN
            RAISE EXCEPTION 'This reading request key was already used for different details.';
        END IF;

        SELECT * INTO v_billing FROM billing WHERE consumption_id = v_reading.id;
        RETURN jsonb_build_object(
            'id', v_reading.id,
            'consumer_id', v_reading.consumer_id,
            'reading_date', v_reading.reading_date,
            'previous_reading', v_reading.previous_reading,
            'present_reading', v_reading.present_reading,
            'consumption', v_reading.consumption,
            'reading_source', v_reading.reading_source,
            'carried_consumption', v_reading.carried_consumption,
            'meter_incident_id', v_reading.meter_incident_id,
            'created_at', v_reading.created_at,
            'billing', to_jsonb(v_billing)
        );
    END IF;

    IF EXISTS (
        SELECT 1 FROM consumption
        WHERE consumer_id = p_consumer_id
          AND EXTRACT(YEAR FROM reading_date) = EXTRACT(YEAR FROM v_reading_date)
          AND EXTRACT(MONTH FROM reading_date) = EXTRACT(MONTH FROM v_reading_date)
    ) THEN
        RAISE EXCEPTION 'This consumer already has a consumption reading for the selected month.'
            USING ERRCODE = '23505';
    END IF;

    SELECT * INTO v_latest
    FROM consumption
    WHERE consumer_id = p_consumer_id
    ORDER BY reading_date DESC, id DESC
    LIMIT 1;

    PERFORM waterwise_require_whole_meter_value(v_latest.present_reading, 'Historical previous reading');

    -- Resolve the incident (existing authorization or a field declaration).
    IF p_incident IS NOT NULL AND p_incident ? 'id' THEN
        SELECT * INTO v_incident
        FROM meter_incidents
        WHERE id = (p_incident->>'id')::INTEGER
        FOR UPDATE;

        IF NOT FOUND
           OR v_incident.consumer_id <> p_consumer_id
           OR v_incident.status NOT IN ('pending', 'authorized')
           OR v_incident.review_status = 'rejected'
           -- Only unreviewed incidents expire. An approved incident stays valid
           -- until a reading consumes it, however late that visit happens.
           OR (v_incident.expires_at IS NOT NULL
               AND v_incident.review_status = 'pending'
               AND v_incident.expires_at < now()) THEN
            RAISE EXCEPTION 'Meter incident is not valid for this consumer.';
        END IF;
    ELSIF p_incident IS NOT NULL THEN
        IF NULLIF(p_incident->>'priorUsage', '') IS NULL THEN
            RAISE EXCEPTION 'Prior usage is required for a meter incident.';
        END IF;

        IF EXISTS (
            SELECT 1 FROM meter_incidents
            WHERE consumer_id = p_consumer_id
              AND status IN ('pending', 'authorized')
              AND review_status <> 'rejected'
        ) THEN
            RAISE EXCEPTION 'This consumer already has an open meter incident. Use it before logging another.'
                USING ERRCODE = '23505';
        END IF;

        v_incident_prior := waterwise_require_whole_meter_value(
            (p_incident->>'priorUsage')::NUMERIC, 'Incident applied usage');
        v_incident_baseline := waterwise_require_whole_meter_value(
            COALESCE(NULLIF(p_incident->>'newBaseline', '')::NUMERIC, 0), 'New meter baseline');
        PERFORM waterwise_require_whole_meter_value(
            NULLIF(p_incident->>'oldFinalReading', '')::NUMERIC, 'Old meter final reading');

        -- The field discovery path is auto-approved only when the reader accepts
        -- the system average unchanged and the new meter starts at zero.
        v_incident_auto := COALESCE((p_incident->>'autoAuthorize')::BOOLEAN, false)
            AND v_incident_baseline = 0
            AND ROUND(COALESCE(NULLIF(p_incident->>'averageValue', '')::NUMERIC, -1), 0)
                = v_incident_prior;

        INSERT INTO meter_incidents (
            consumer_id, incident_type, effective_date, old_meter_serial,
            old_final_reading, prior_usage, prior_usage_basis, average_window,
            average_value, new_meter_serial, new_baseline, status, review_status,
            source, recorded_by_id, recorded_by_role, expires_at, notes,
            idempotency_key
        ) VALUES (
            p_consumer_id,
            COALESCE(NULLIF(p_incident->>'incidentType', ''), 'replacement'),
            COALESCE(NULLIF(p_incident->>'effectiveDate', '')::DATE, CURRENT_DATE),
            NULLIF(p_incident->>'oldMeterSerial', ''),
            NULLIF(p_incident->>'oldFinalReading', '')::NUMERIC,
            v_incident_prior,
            COALESCE(NULLIF(p_incident->>'priorUsageBasis', ''), 'average'),
            NULLIF(p_incident->>'averageWindow', '')::INTEGER,
            NULLIF(p_incident->>'averageValue', '')::NUMERIC,
            NULLIF(p_incident->>'newMeterSerial', ''),
            v_incident_baseline,
            CASE WHEN v_incident_auto THEN 'authorized' ELSE 'pending' END,
            CASE WHEN v_incident_auto THEN 'approved' ELSE 'pending' END,
            'meter_reader',
            (p_incident->>'recordedById')::INTEGER,
            COALESCE(NULLIF(p_incident->>'recordedByRole', ''), 'meter-reader'),
            now() + (COALESCE(NULLIF(p_incident->>'authorizationDays', '')::INTEGER, 30)
                     * INTERVAL '1 day'),
            NULLIF(p_incident->>'notes', ''),
            NULLIF(p_incident->>'idempotencyKey', '')
        )
        RETURNING * INTO v_incident;
    END IF;

    PERFORM waterwise_require_whole_meter_value(v_incident.old_final_reading, 'Stored old meter final reading');
    PERFORM waterwise_require_whole_meter_value(v_incident.new_baseline, 'Stored new meter baseline');
    PERFORM waterwise_require_whole_meter_value(v_incident.prior_usage, 'Stored incident applied usage');

    -- The average is resolved by the API (never by the browser). forceZero
    -- records the reader's choice not to carry it into this meter-change reading.
    IF p_incident IS NOT NULL THEN
        v_average := NULLIF(p_incident->>'averageFallback', '')::NUMERIC;
        v_force_zero := COALESCE((p_incident->>'forceZero')::BOOLEAN, false);
        v_force_minimum_charge := COALESCE((p_incident->>'forceMinimumCharge')::BOOLEAN, false);
    END IF;

    v_present := p_present_reading;

    -- Resolve the previous value used for the audit chain.
    IF v_latest.id IS NULL THEN
        IF v_incident.id IS NOT NULL THEN
            v_previous := v_incident.new_baseline;
        ELSE
            IF p_initial_previous_reading IS NULL THEN
                RAISE EXCEPTION 'Enter the previous logbook reading for this consumer''s first digital record.';
            END IF;
            v_previous := p_initial_previous_reading;
        END IF;
    ELSE
        IF p_initial_previous_reading IS NOT NULL THEN
            RAISE EXCEPTION 'An initial previous reading may only be supplied for a consumer with no previous record.';
        END IF;
        IF v_reading_date <= v_latest.reading_date THEN
            RAISE EXCEPTION 'A reading has already been recorded for this consumer today or later.';
        END IF;
        v_previous := v_latest.present_reading;
    END IF;

    IF v_incident.id IS NOT NULL THEN
        IF p_present_reading IS NULL THEN
            RAISE EXCEPTION 'The new meter''s present reading is required for a meter incident.';
        END IF;
        IF p_present_reading < v_incident.new_baseline THEN
            RAISE EXCEPTION 'Present reading cannot be lower than the new meter baseline.';
        END IF;
        -- A defective-meter report only flags the hardware. It becomes billable
        -- once the reader updates it with the replacement reading and baseline.
        IF v_incident.incident_type = 'defective' THEN
            RAISE EXCEPTION 'This incident only records a defective meter. Update it with the replacement details before applying it to a reading.';
        END IF;
        v_carried := v_incident.prior_usage;
        -- A carry from the system average is optional and follows the reader's
        -- explicit selection in the portal.
        IF v_force_minimum_charge THEN
            v_carried := 0;
            p_present_reading := v_incident.new_baseline;
            v_present := v_incident.new_baseline;
        ELSIF v_force_zero AND v_incident.prior_usage_basis = 'average' THEN
            v_carried := 0;
        ELSIF NOT v_force_zero AND v_incident.prior_usage_basis = 'average' THEN
            -- The reader explicitly selected the average carry in the portal.
            v_estimated := true;
        ELSIF NOT v_force_zero
           AND v_incident.prior_usage = 0
           AND v_average IS NOT NULL
           AND v_average > 0 THEN
            -- For a measured zero on the old meter, the selected average is
            -- carried in addition to whatever the new meter measured.
            v_carried := ROUND(v_average, 0);
            v_estimated := true;
        END IF;
        v_consumption := ROUND(
            v_carried + (p_present_reading - v_incident.new_baseline), 2);
    ELSIF p_reading_source = 'estimated' THEN
        IF v_latest.id IS NULL THEN
            RAISE EXCEPTION 'An estimated reading requires at least one prior actual reading.';
        END IF;
        IF p_estimate_value IS NULL OR p_estimate_value <= 0 THEN
            RAISE EXCEPTION 'An estimate value is required for an estimated reading.';
        END IF;
        v_present := v_previous + ROUND(p_estimate_value, 2);
        v_consumption := ROUND(p_estimate_value, 2);
    ELSE
        IF p_present_reading < v_previous THEN
            RAISE EXCEPTION 'Meter reading is below the previous baseline; a meter incident is required.'
                USING ERRCODE = '23514', HINT = 'METER_RESET_REQUIRED';
        END IF;
        v_consumption := ROUND(p_present_reading - v_previous, 2);
    END IF;

    IF v_consumption < 0 THEN
        RAISE EXCEPTION 'The computed consumption would be negative. Review the incident details.';
    END IF;

    PERFORM waterwise_require_whole_meter_value(v_previous, 'Previous reading');
    PERFORM waterwise_require_whole_meter_value(v_present, 'Present reading');
    PERFORM waterwise_require_whole_meter_value(v_consumption, 'Cubic used');
    PERFORM waterwise_require_whole_meter_value(v_carried, 'Carried consumption');

    -- The RPC creates billing itself. Keep the auto-billing trigger from inserting a duplicate.
    v_previous_auto_billing_setting := current_setting('waterwise.skip_auto_billing', true);
    PERFORM set_config('waterwise.skip_auto_billing', 'on', true);
    INSERT INTO consumption (
        consumer_id, reading_date, previous_reading, present_reading,
        consumption, reading_source, carried_consumption, prior_usage_basis,
        new_baseline, meter_incident_id, idempotency_key
    ) VALUES (
        p_consumer_id, v_reading_date, v_previous, v_present,
        v_consumption,
        CASE WHEN v_incident.id IS NOT NULL THEN 'incident' ELSE p_reading_source END,
        v_carried,
        CASE
          WHEN v_force_minimum_charge THEN 'minimum_charge'
          WHEN v_estimated THEN 'average'
          ELSE v_incident.prior_usage_basis
        END,
        v_incident.new_baseline,
        v_incident.id, p_idempotency_key
    )
    RETURNING * INTO v_reading;
    PERFORM set_config('waterwise.skip_auto_billing', COALESCE(v_previous_auto_billing_setting, ''), true);

    IF v_incident.id IS NOT NULL THEN
        UPDATE meter_incidents
           SET status = 'consumed',
               -- Review metadata stays approved for compatibility; estimates do
               -- not create a payment hold in the inventory workflow.
               review_status = 'approved',
               notes = CASE
                         WHEN v_estimated THEN CONCAT_WS(
                             E'\n', NULLIF(notes, ''),
                             'Billed ' || ROUND(v_consumption, 2)
                             || ' m3 with the system average carried from the old meter.')
                         WHEN v_force_minimum_charge THEN CONCAT_WS(
                             E'\n', NULLIF(notes, ''),
                             'The reader confirmed no usage; the minimum charge volume was applied.')
                         WHEN v_force_zero THEN CONCAT_WS(
                             E'\n', NULLIF(notes, ''),
                             'The reader chose not to apply the system average.')
                         ELSE notes
                       END,
               updated_at = now()
         WHERE id = v_incident.id
        RETURNING * INTO v_incident;
    END IF;

    v_total := compute_water_bill(v_reading.consumption);

    INSERT INTO billing (
        consumption_id, user_id, billing_date, due_date, total_bill,
        remaining_balance, status
    ) VALUES (
        v_reading.id, p_consumer_id, v_reading_date,
        (date_trunc('month', v_reading_date) + INTERVAL '1 month 9 days')::DATE,
        v_total, v_total, 'Unpaid'
    )
    RETURNING * INTO v_billing;

    RETURN jsonb_build_object(
        'id', v_reading.id,
        'consumer_id', v_reading.consumer_id,
        'reading_date', v_reading.reading_date,
        'previous_reading', v_reading.previous_reading,
        'present_reading', v_reading.present_reading,
        'consumption', v_reading.consumption,
        'reading_source', v_reading.reading_source,
        'carried_consumption', v_reading.carried_consumption,
        'meter_incident_id', v_reading.meter_incident_id,
        'created_at', v_reading.created_at,
        'billing', to_jsonb(v_billing),
        'incident', CASE WHEN v_incident.id IS NULL THEN NULL ELSE to_jsonb(v_incident) END
    );
END;
$$;

REVOKE ALL ON FUNCTION record_consumption_and_billing(INTEGER, NUMERIC, NUMERIC, TEXT, TEXT, NUMERIC, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION record_consumption_and_billing(INTEGER, NUMERIC, NUMERIC, TEXT, TEXT, NUMERIC, JSONB) FROM anon;
REVOKE ALL ON FUNCTION record_consumption_and_billing(INTEGER, NUMERIC, NUMERIC, TEXT, TEXT, NUMERIC, JSONB) FROM authenticated;
GRANT EXECUTE ON FUNCTION record_consumption_and_billing(INTEGER, NUMERIC, NUMERIC, TEXT, TEXT, NUMERIC, JSONB) TO service_role;

-- The inventory flow has no review-based payment hold. Drop it in case this
-- consolidated script is used to update an older database.
DROP TRIGGER IF EXISTS trg_prevent_payment_on_held_incident ON payments;
DROP FUNCTION IF EXISTS prevent_payment_on_held_meter_incident();

COMMIT;


-- BEGIN OTP CHALLENGE HARDENING (Risk 1)
-- Apply this section before the backend update. Legacy pending codes must be reissued.
CREATE TABLE IF NOT EXISTS public.otp_challenges (
 challenge_id TEXT PRIMARY KEY,
 scope_key TEXT NOT NULL CHECK (scope_key ~ '^[a-f0-9]{64}$'),
 token_hash TEXT NOT NULL CHECK (token_hash ~ '^[a-f0-9]{64}$'),
 account_id INTEGER NOT NULL CHECK (account_id > 0),
 account_role TEXT NOT NULL CHECK (account_role IN ('consumer','meter-reader','admin','super-admin')),
 purpose TEXT NOT NULL,
 otp_hash TEXT NOT NULL CHECK (otp_hash ~ '^[a-f0-9]{64}$'),
 max_attempts INTEGER NOT NULL CHECK (max_attempts BETWEEN 1 AND 10),
 attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0 AND attempts <= max_attempts),
 expires_at TIMESTAMPTZ NOT NULL,
 used_at TIMESTAMPTZ, revoked_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_otp_challenges_scope ON public.otp_challenges(scope_key)
 WHERE used_at IS NULL AND revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_otp_challenges_expiry ON public.otp_challenges(expires_at);
ALTER TABLE public.otp_challenges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.otp_challenges FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.otp_challenges TO service_role;
CREATE OR REPLACE FUNCTION public.issue_otp_challenge(
 p_challenge_id TEXT, p_scope_key TEXT, p_token_hash TEXT,
 p_account_id INTEGER, p_account_role TEXT, p_purpose TEXT,
 p_otp_hash TEXT, p_expires_at TIMESTAMPTZ, p_max_attempts INTEGER
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
 IF p_expires_at IS NULL OR p_expires_at <= clock_timestamp()
    OR p_challenge_id IS NULL OR length(p_challenge_id) NOT BETWEEN 1 AND 200
    OR p_scope_key IS NULL OR p_scope_key !~ '^[a-f0-9]{64}$'
    OR p_purpose IS NULL OR p_purpose NOT IN (
      'waterwise-admin-login-otp','waterwise-consumer-email-change-otp',
      'waterwise-password-reset-otp','waterwise-staff-action-otp','waterwise-consumer-password-otp') THEN
   RAISE EXCEPTION 'Invalid OTP challenge';
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('waterwise-otp:' || p_scope_key,0));
 UPDATE public.otp_challenges SET revoked_at = clock_timestamp()
 WHERE scope_key = p_scope_key AND used_at IS NULL AND revoked_at IS NULL;
 INSERT INTO public.otp_challenges(challenge_id,scope_key,token_hash,account_id,
   account_role,purpose,otp_hash,expires_at,max_attempts)
 VALUES(p_challenge_id,p_scope_key,p_token_hash,p_account_id,p_account_role,
   p_purpose,p_otp_hash,p_expires_at,p_max_attempts);
 RETURN jsonb_build_object('status','issued');
END;
$$;
CREATE OR REPLACE FUNCTION public.verify_otp_challenge(
 p_challenge_id TEXT, p_token_hash TEXT, p_otp_hash TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
 challenge public.otp_challenges%ROWTYPE;
 next_attempt INTEGER;
BEGIN
 SELECT * INTO challenge FROM public.otp_challenges
 WHERE challenge_id = p_challenge_id FOR UPDATE;
 IF NOT FOUND OR p_token_hash IS DISTINCT FROM challenge.token_hash THEN
   RETURN jsonb_build_object('status','invalid');
 END IF;
 IF challenge.revoked_at IS NOT NULL THEN RETURN jsonb_build_object('status','revoked'); END IF;
 IF challenge.used_at IS NOT NULL THEN RETURN jsonb_build_object('status','used'); END IF;
 IF challenge.expires_at <= clock_timestamp() THEN RETURN jsonb_build_object('status','expired'); END IF;
 IF challenge.attempts >= challenge.max_attempts THEN
   RETURN jsonb_build_object('status','exhausted','remaining_attempts',0);
 END IF;
 next_attempt := challenge.attempts + 1;
 UPDATE public.otp_challenges SET attempts = next_attempt,
   used_at = CASE WHEN p_otp_hash = challenge.otp_hash THEN clock_timestamp() ELSE NULL END
 WHERE challenge_id = challenge.challenge_id;
 -- Return failures: raising would roll back the increment.
 RETURN jsonb_build_object('status',CASE WHEN p_otp_hash = challenge.otp_hash
   THEN 'verified' ELSE 'incorrect' END,'remaining_attempts',challenge.max_attempts-next_attempt);
END;
$$;
REVOKE ALL ON FUNCTION public.issue_otp_challenge(TEXT,TEXT,TEXT,INTEGER,TEXT,TEXT,TEXT,TIMESTAMPTZ,INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.verify_otp_challenge(TEXT,TEXT,TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_otp_challenge(TEXT,TEXT,TEXT,INTEGER,TEXT,TEXT,TEXT,TIMESTAMPTZ,INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.verify_otp_challenge(TEXT,TEXT,TEXT) TO service_role;
-- END OTP CHALLENGE HARDENING


-- BEGIN LOGIN HARDENING (Risk 2)
-- Apply before deploying the matching backend. Existing lockout columns are reused.
CREATE TABLE IF NOT EXISTS public.auth_request_limits (
 key TEXT PRIMARY KEY,
 request_count INTEGER NOT NULL DEFAULT 0 CHECK(request_count >= 0),
 reset_at TIMESTAMPTZ NOT NULL,
 lease_token TEXT,
 lease_expires_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_auth_request_limits_reset ON public.auth_request_limits(reset_at);
ALTER TABLE public.auth_request_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.auth_request_limits FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON TABLE public.auth_request_limits TO service_role;

-- Fixed-window request accounting happens BEFORE dispatch, including in-flight requests.
CREATE OR REPLACE FUNCTION public.reserve_auth_request(p_key TEXT,p_max INTEGER,p_window_ms INTEGER)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE bucket public.auth_request_limits%ROWTYPE;
BEGIN
 IF p_key IS NULL OR p_key !~ '^request:[a-f0-9]{64}$' OR p_max IS NULL OR p_max<1
    OR p_window_ms IS NULL OR p_window_ms<1000 THEN RAISE EXCEPTION 'Invalid limiter parameters'; END IF;
 INSERT INTO public.auth_request_limits(key,reset_at) VALUES(p_key,clock_timestamp()) ON CONFLICT DO NOTHING;
 SELECT * INTO bucket FROM public.auth_request_limits WHERE key=p_key FOR UPDATE;
 IF bucket.reset_at<=clock_timestamp() THEN
   bucket.request_count:=0; bucket.reset_at:=clock_timestamp()+p_window_ms*interval '1 millisecond';
 END IF;
 IF bucket.request_count>=p_max THEN
   RETURN jsonb_build_object('allowed',false,'count',bucket.request_count,'retry_after_seconds',GREATEST(1,CEIL(EXTRACT(EPOCH FROM bucket.reset_at-clock_timestamp()))));
 END IF;
 UPDATE public.auth_request_limits SET request_count=bucket.request_count+1,reset_at=bucket.reset_at WHERE key=p_key;
 RETURN jsonb_build_object('allowed',true,'count',bucket.request_count+1,'retry_after_seconds',GREATEST(1,CEIL(EXTRACT(EPOCH FROM bucket.reset_at-clock_timestamp()))));
END;
$$;

-- Hold a short-lived logical lease across bcrypt's asynchronous work. An account
-- has at most one password check in flight per lockout context across all instances.
CREATE OR REPLACE FUNCTION public.begin_account_password_check(p_role TEXT,p_account_id INTEGER,p_context TEXT,p_lease_token TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE tab TEXT; fail_col TEXT; lock_col TEXT; account JSONB; bucket public.auth_request_limits%ROWTYPE;
 lock_time TIMESTAMPTZ; k TEXT;
BEGIN
 IF p_role IS NULL OR p_role NOT IN ('admin','super-admin','consumer','meter-reader')
    OR p_account_id IS NULL OR p_account_id<1 OR p_context IS NULL OR p_context NOT IN ('login','staff-action')
    OR (p_context='staff-action' AND p_role<>'super-admin') OR p_lease_token IS NULL OR length(p_lease_token) NOT BETWEEN 1 AND 100 THEN
   RAISE EXCEPTION 'Invalid password check'; END IF;
 tab:=CASE p_role WHEN 'consumer' THEN 'consumers' WHEN 'meter-reader' THEN 'meter_readers' ELSE 'admins' END;
 fail_col:=CASE p_context WHEN 'staff-action' THEN 'staff_action_failed_attempts' ELSE 'failed_login_attempts' END;
 lock_col:=CASE p_context WHEN 'staff-action' THEN 'staff_action_locked_until' ELSE 'locked_until' END;
 EXECUTE format('SELECT to_jsonb(t) FROM public.%I t WHERE id=$1 FOR UPDATE',tab) INTO account USING p_account_id;
 IF account IS NULL OR (p_role IN ('admin','super-admin') AND COALESCE(account->>'role','admin')<>p_role) THEN RETURN jsonb_build_object('status','invalid'); END IF;
 IF COALESCE(account->>'status','active')<>'active' AND NOT(p_role='consumer' AND account->>'status' IN ('inactive','disconnected')) THEN
   RETURN jsonb_build_object('status','inactive'); END IF;
 lock_time:=(account->>lock_col)::timestamptz;
 IF lock_time>clock_timestamp() THEN RETURN jsonb_build_object('status','locked','retry_after_seconds',GREATEST(1,CEIL(EXTRACT(EPOCH FROM lock_time-clock_timestamp())))); END IF;
 IF lock_time IS NOT NULL THEN
   EXECUTE format('UPDATE public.%I SET %I=0,%I=NULL WHERE id=$1',tab,fail_col,lock_col) USING p_account_id;
 END IF;
 k:='account:'||p_role||':'||p_account_id||':'||p_context;
 INSERT INTO public.auth_request_limits(key,reset_at) VALUES(k,clock_timestamp()) ON CONFLICT DO NOTHING;
 SELECT * INTO bucket FROM public.auth_request_limits WHERE key=k FOR UPDATE;
 IF bucket.lease_token IS NOT NULL AND bucket.lease_expires_at>clock_timestamp() THEN
   RETURN jsonb_build_object('status','busy','retry_after_seconds',2); END IF;
 UPDATE public.auth_request_limits SET lease_token=p_lease_token,lease_expires_at=clock_timestamp()+interval '60 seconds',reset_at=clock_timestamp()+interval '1 day' WHERE key=k;
 RETURN jsonb_build_object('status','reserved','password_hash',account->>'password');
END;
$$;

CREATE OR REPLACE FUNCTION public.finish_account_password_check(p_role TEXT,p_account_id INTEGER,p_context TEXT,p_lease_token TEXT,p_password_hash TEXT,p_matches BOOLEAN,p_max_attempts INTEGER,p_lockout_seconds INTEGER)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE tab TEXT; fail_col TEXT; lock_col TEXT; account JSONB; bucket public.auth_request_limits%ROWTYPE;
 k TEXT; attempts INTEGER; until_time TIMESTAMPTZ;
BEGIN
 IF p_role IS NULL OR p_role NOT IN ('admin','super-admin','consumer','meter-reader')
    OR p_account_id IS NULL OR p_account_id<1 OR p_context IS NULL OR p_context NOT IN ('login','staff-action')
    OR (p_context='staff-action' AND p_role<>'super-admin') OR p_max_attempts IS NULL OR p_max_attempts NOT BETWEEN 1 AND 10
    OR p_lockout_seconds IS NULL OR p_lockout_seconds NOT BETWEEN 60 AND 3600 OR p_matches IS NULL THEN RAISE EXCEPTION 'Invalid password result'; END IF;
 tab:=CASE p_role WHEN 'consumer' THEN 'consumers' WHEN 'meter-reader' THEN 'meter_readers' ELSE 'admins' END;
 fail_col:=CASE p_context WHEN 'staff-action' THEN 'staff_action_failed_attempts' ELSE 'failed_login_attempts' END;
 lock_col:=CASE p_context WHEN 'staff-action' THEN 'staff_action_locked_until' ELSE 'locked_until' END;
 EXECUTE format('SELECT to_jsonb(t) FROM public.%I t WHERE id=$1 FOR UPDATE',tab) INTO account USING p_account_id;
 k:='account:'||p_role||':'||p_account_id||':'||p_context;
 SELECT * INTO bucket FROM public.auth_request_limits WHERE key=k FOR UPDATE;
 IF NOT FOUND OR p_lease_token IS NULL OR bucket.lease_token IS DISTINCT FROM p_lease_token OR bucket.lease_expires_at<=clock_timestamp() THEN RETURN jsonb_build_object('status','stale'); END IF;
 UPDATE public.auth_request_limits SET lease_token=NULL,lease_expires_at=NULL WHERE key=k;
 IF account IS NULL OR account->>'password' IS DISTINCT FROM p_password_hash
    OR (p_role IN ('admin','super-admin') AND COALESCE(account->>'role','admin')<>p_role) THEN RETURN jsonb_build_object('status','stale'); END IF;
 IF COALESCE(account->>'status','active')<>'active' AND NOT(p_role='consumer' AND account->>'status' IN ('inactive','disconnected')) THEN RETURN jsonb_build_object('status','inactive'); END IF;
 until_time:=(account->>lock_col)::timestamptz;
 IF until_time>clock_timestamp() THEN RETURN jsonb_build_object('status','locked','retry_after_seconds',GREATEST(1,CEIL(EXTRACT(EPOCH FROM until_time-clock_timestamp())))); END IF;
 attempts:=CASE WHEN p_matches THEN 0 ELSE COALESCE((account->>fail_col)::integer,0)+1 END;
 until_time:=CASE WHEN attempts>=p_max_attempts THEN clock_timestamp()+p_lockout_seconds*interval '1 second' ELSE NULL END;
 EXECUTE format('UPDATE public.%I SET %I=$1,%I=$2,updated_at=clock_timestamp() WHERE id=$3',tab,fail_col,lock_col) USING attempts,until_time,p_account_id;
 IF p_matches THEN RETURN jsonb_build_object('status','verified','account',account); END IF;
 RETURN jsonb_build_object('status',CASE WHEN until_time IS NULL THEN 'incorrect' ELSE 'locked' END,
   'failed_attempts',attempts,'remaining_attempts',GREATEST(0,p_max_attempts-attempts),'retry_after_seconds',CASE WHEN until_time IS NULL THEN 0 ELSE p_lockout_seconds END);
END;
$$;
REVOKE ALL ON FUNCTION public.reserve_auth_request(TEXT,INTEGER,INTEGER) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.begin_account_password_check(TEXT,INTEGER,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.finish_account_password_check(TEXT,INTEGER,TEXT,TEXT,TEXT,BOOLEAN,INTEGER,INTEGER) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_auth_request(TEXT,INTEGER,INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.begin_account_password_check(TEXT,INTEGER,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.finish_account_password_check(TEXT,INTEGER,TEXT,TEXT,TEXT,BOOLEAN,INTEGER,INTEGER) TO service_role;
-- END LOGIN HARDENING

-- Enforce new writes without rounding or rewriting historical/paid records.
-- NOT VALID skips scanning existing rows, but still checks INSERTs/UPDATEs.
-- An old decimal row must be reviewed before it can be updated.
DO $whole_readings$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.consumption'::regclass
          AND conname = 'consumption_whole_meter_values'
    ) THEN
        ALTER TABLE public.consumption ADD CONSTRAINT consumption_whole_meter_values CHECK (
            previous_reading BETWEEN 0 AND 99999999 AND previous_reading = TRUNC(previous_reading)
            AND present_reading BETWEEN 0 AND 99999999 AND present_reading = TRUNC(present_reading)
            AND consumption BETWEEN 0 AND 99999999 AND consumption = TRUNC(consumption)
            AND carried_consumption BETWEEN 0 AND 99999999 AND carried_consumption = TRUNC(carried_consumption)
            AND (new_baseline IS NULL OR (new_baseline BETWEEN 0 AND 99999999 AND new_baseline = TRUNC(new_baseline)))
        ) NOT VALID;
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.meter_incidents'::regclass
          AND conname = 'meter_incidents_whole_meter_values'
    ) THEN
        ALTER TABLE public.meter_incidents ADD CONSTRAINT meter_incidents_whole_meter_values CHECK (
            (old_final_reading IS NULL OR (old_final_reading BETWEEN 0 AND 99999999 AND old_final_reading = TRUNC(old_final_reading)))
            AND prior_usage BETWEEN 0 AND 99999999 AND prior_usage = TRUNC(prior_usage)
            AND new_baseline BETWEEN 0 AND 99999999 AND new_baseline = TRUNC(new_baseline)
        ) NOT VALID;
    END IF;
END;
$whole_readings$;
