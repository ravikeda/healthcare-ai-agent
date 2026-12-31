ALTER TABLE public.patient_insurance
ADD COLUMN IF NOT EXISTS insurance_company_id INTEGER;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'patient_insurance_insurance_company_id_fkey'
          AND conrelid = 'public.patient_insurance'::regclass
    ) THEN
        ALTER TABLE public.patient_insurance
        ADD CONSTRAINT patient_insurance_insurance_company_id_fkey
        FOREIGN KEY (insurance_company_id)
        REFERENCES public.insurance_companies (insurance_company_id)
        ON DELETE RESTRICT;
    END IF;
END
$$;
