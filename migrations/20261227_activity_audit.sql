-- Activity audit trail for patient and appointment operations.
-- Separate from ai_audit_logs, which records AI request outcomes.

CREATE TABLE IF NOT EXISTS activity_audit_logs (
    audit_id BIGSERIAL PRIMARY KEY,
    actor_user_id INTEGER,
    actor_role VARCHAR(32) NOT NULL,
    action_type VARCHAR(64) NOT NULL,
    entity_type VARCHAR(32) NOT NULL,
    entity_id INTEGER,
    patient_id INTEGER,
    appointment_id INTEGER,
    summary VARCHAR(200) NOT NULL,
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_activity_audit_created_at
    ON activity_audit_logs (created_at DESC, audit_id DESC);

CREATE INDEX IF NOT EXISTS idx_activity_audit_patient
    ON activity_audit_logs (patient_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_activity_audit_appointment
    ON activity_audit_logs (appointment_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_activity_audit_actor
    ON activity_audit_logs (actor_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_activity_audit_action
    ON activity_audit_logs (action_type, created_at DESC);
