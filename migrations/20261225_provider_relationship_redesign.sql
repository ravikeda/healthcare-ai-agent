
BEGIN;

DO $$
BEGIN
    IF to_regclass('public.patient_providers_legacy_archive') IS NOT NULL THEN
        RAISE EXCEPTION 'Legacy archive already exists. Migration stopped.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'provider_master'
          AND column_name IN ('name_prefix', 'first_name', 'last_name')
    ) THEN
        RAISE EXCEPTION 'New provider name columns already exist.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM provider_master
        WHERE NULLIF(BTRIM(provider_name), '') IS NULL
    ) THEN
        RAISE EXCEPTION 'Blank provider name found. Migration stopped.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM appointments a
        LEFT JOIN provider_master pm
          ON pm.provider_id = a.provider_id
        WHERE a.provider_id IS NULL
           OR pm.provider_id IS NULL
    ) THEN
        RAISE EXCEPTION 'Missing or invalid appointment provider ID found.';
    END IF;
END
$$;

-- Add structured provider names while retaining the legacy name.
ALTER TABLE public.provider_master
    ADD COLUMN name_prefix VARCHAR(30),
    ADD COLUMN first_name VARCHAR(150),
    ADD COLUMN last_name VARCHAR(150);

-- Preserve the approved display-preserving name split.
WITH source_names AS (
    SELECT
        provider_id,
        BTRIM(provider_name) AS original_name,
        REGEXP_MATCH(
            BTRIM(provider_name),
            '^(Dr\.?|Nurse)\s+(.+)$',
            'i'
        ) AS parts
    FROM public.provider_master
),
normalized AS (
    SELECT
        provider_id,
        CASE WHEN parts IS NOT NULL THEN parts[1] ELSE NULL END AS name_prefix,
        CASE WHEN parts IS NOT NULL THEN parts[2] ELSE original_name END AS remainder
    FROM source_names
)
UPDATE public.provider_master pm
SET
    name_prefix = normalized.name_prefix,
    first_name = SPLIT_PART(normalized.remainder, ' ', 1),
    last_name = NULLIF(
        BTRIM(
            SUBSTRING(
                normalized.remainder
                FROM LENGTH(SPLIT_PART(normalized.remainder, ' ', 1)) + 1
            )
        ),
        ''
    )
FROM normalized
WHERE pm.provider_id = normalized.provider_id;

ALTER TABLE public.provider_master
    ALTER COLUMN first_name SET NOT NULL;

COMMENT ON COLUMN public.provider_master.name_prefix IS
    'Professional prefix such as Dr. or Nurse; nullable.';
COMMENT ON COLUMN public.provider_master.first_name IS
    'Structured first name or first token from the approved legacy-name split.';
COMMENT ON COLUMN public.provider_master.last_name IS
    'Remaining name tokens after first_name; nullable.';

-- Preserve all legacy patient-provider data unchanged.
ALTER TABLE public.patient_providers
    RENAME TO patient_providers_legacy_archive;

-- Avoid primary-key index and sequence name collisions.
ALTER TABLE public.patient_providers_legacy_archive
    RENAME CONSTRAINT patient_providers_pkey
    TO patient_providers_legacy_archive_pkey;

ALTER SEQUENCE public.patient_providers_patient_provider_id_seq
    RENAME TO patient_providers_legacy_archive_patient_provider_id_seq;

COMMENT ON TABLE public.patient_providers_legacy_archive IS
    'Preserved legacy patient-provider records. Relationship roles were not inferred.';

-- New one-row-per-patient provider relationship table.
CREATE TABLE public.patient_providers (
    patient_id INTEGER PRIMARY KEY,
    pcp_provider_id INTEGER,
    referring_provider_id INTEGER,
    rendering_provider_id INTEGER,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT patient_providers_patient_id_fkey
        FOREIGN KEY (patient_id)
        REFERENCES public.patients(patient_id)
        ON DELETE RESTRICT,

    CONSTRAINT patient_providers_pcp_provider_id_fkey
        FOREIGN KEY (pcp_provider_id)
        REFERENCES public.provider_master(provider_id)
        ON DELETE RESTRICT,

    CONSTRAINT patient_providers_referring_provider_id_fkey
        FOREIGN KEY (referring_provider_id)
        REFERENCES public.provider_master(provider_id)
        ON DELETE RESTRICT,

    CONSTRAINT patient_providers_rendering_provider_id_fkey
        FOREIGN KEY (rendering_provider_id)
        REFERENCES public.provider_master(provider_id)
        ON DELETE RESTRICT
);

CREATE INDEX patient_providers_pcp_provider_id_idx
    ON public.patient_providers(pcp_provider_id);

CREATE INDEX patient_providers_referring_provider_id_idx
    ON public.patient_providers(referring_provider_id);

CREATE INDEX patient_providers_rendering_provider_id_idx
    ON public.patient_providers(rendering_provider_id);

COMMENT ON TABLE public.patient_providers IS
    'One provider relationship row per patient, with optional PCP, referring, and rendering provider IDs.';

COMMENT ON COLUMN public.patient_providers.pcp_provider_id IS
    'Provider master ID for the patient primary care provider.';

COMMENT ON COLUMN public.patient_providers.referring_provider_id IS
    'Provider master ID for the patient referring provider.';

COMMENT ON COLUMN public.patient_providers.rendering_provider_id IS
    'Provider master ID for the patient rendering provider.';

COMMIT;
