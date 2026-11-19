-- Allow an optional positive whole-number suffix in a resident's last name.
-- Examples: "Hernandez 2", "De Mesa 3", "O'Connor 10".
-- First and middle names remain alphabetic. This migration is idempotent and
-- does not rewrite existing residents or any linked operational records.

CREATE OR REPLACE FUNCTION public.enforce_consumer_name_letters()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
    name_field TEXT;
    name_value TEXT;    
BEGIN
    FOREACH name_field IN ARRAY ARRAY['first_name', 'middle_name', 'last_name'] LOOP
        IF TG_OP = 'INSERT' OR
           (name_field = 'first_name' AND NEW.first_name IS DISTINCT FROM OLD.first_name) OR
           (name_field = 'middle_name' AND NEW.middle_name IS DISTINCT FROM OLD.middle_name) OR
           (name_field = 'last_name' AND NEW.last_name IS DISTINCT FROM OLD.last_name) THEN
            name_value := regexp_replace(
                btrim(COALESCE(to_jsonb(NEW)->>name_field, '')),
                '\s+',
                ' ',
                'g'
            );

            IF name_field = 'last_name' THEN
                IF name_value <> ''
                   AND name_value !~ '^[[:alpha:]]+([ ''’‐-][[:alpha:]]+)*( [1-9][0-9]*)?$' THEN
                    RAISE EXCEPTION 'Last name may contain letters, spaces, hyphens, apostrophes, and an optional positive number at the end.'
                        USING ERRCODE = '23514';
                END IF;
            ELSIF name_value <> ''
                  AND name_value !~ '^[[:alpha:]]+([ ''’‐-][[:alpha:]]+)*$' THEN
                RAISE EXCEPTION 'First and middle names may contain letters, spaces, hyphens, and apostrophes only.'
                    USING ERRCODE = '23514';
            END IF;
        END IF;
    END LOOP;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_consumer_0_name_letters ON public.consumers;
CREATE TRIGGER trg_consumer_0_name_letters
BEFORE INSERT OR UPDATE OF first_name, middle_name, last_name
ON public.consumers
FOR EACH ROW
EXECUTE FUNCTION public.enforce_consumer_name_letters();
