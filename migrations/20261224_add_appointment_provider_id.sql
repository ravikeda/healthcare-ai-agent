-- Migration: Add provider ID support to appointments
-- Date: 2026-12-24
--
-- Existing appointments remain unchanged.
-- provider_id is nullable to preserve legacy appointments.
-- Existing provider-name overlap protection remains in place.

BEGIN;

ALTER TABLE public.appointments
    ADD COLUMN provider_id INTEGER;

ALTER TABLE public.appointments
    ADD CONSTRAINT appointments_provider_id_fkey
    FOREIGN KEY (provider_id)
    REFERENCES public.provider_master (provider_id);

ALTER TABLE public.appointments
    ADD CONSTRAINT appointments_no_provider_id_overlap
    EXCLUDE USING gist (
        provider_id WITH =,
        tsrange(appointment_date, appointment_end, '[)') WITH &&
    )
    WHERE (
        provider_id IS NOT NULL
        AND status IN ('SCHEDULED', 'CONFIRMED')
    );

COMMENT ON COLUMN public.appointments.provider_id IS
    'Provider master ID; NULL is permitted for legacy appointments.';

COMMIT;
