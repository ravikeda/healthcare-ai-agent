// Nest steps in below script
// node server.js
// http://localhost:3000/api/ai/chat
// http://localhost:3000/auth/login
/////////////////////////////////////////////


// node --check server.js
// npm start


require('dotenv').config();

const express = require('express');
const { Pool } = require('pg');

const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const { body, param, validationResult } = require('express-validator');


const app = express();
app.use(express.json());

// Serve the Healthcare AI web application
app.use(express.static(require('path').join(__dirname, 'public')));


// ==========================================
// AI APPOINTMENT CREATION - PENDING CONFIRMATIONS
// ==========================================
const pendingAppointmentConfirmations = new Map();


// ==========================================
// AI APPOINTMENT CANCELLATION - PENDING CONFIRMATIONS
// ==========================================
const pendingAppointmentCancellations = new Map();


// ==========================================
// AI APPOINTMENT RESCHEDULING - PENDING CONFIRMATIONS
// ==========================================
const pendingAppointmentReschedulings = new Map();



// ==========================================
// AI APPOINTMENT STATUS UPDATE - PENDING CONFIRMATIONS
// ==========================================
const pendingAppointmentStatusUpdates = new Map();



// ==========================================
// AI AGENT - CONVERSATION HISTORY
// ==========================================

// ==========================================
// AI AGENT - CONVERSATION HISTORY HELPERS
// ==========================================

const AI_CONVERSATION_TIMEOUT_MS = 15 * 60 * 1000;
const AI_CONVERSATION_MAX_MESSAGES = 12;

// Retrieve previous conversation messages from PostgreSQL
async function getAIConversationContents(userId, conversationId) {
    if (!conversationId) {
        return [];
    }

    const result = await pool.query(
        `SELECT
            contents,
            (
                updated_at >= CURRENT_TIMESTAMP - INTERVAL '15 minutes'
            ) AS is_active
         FROM ai_conversation_history
         WHERE user_id = $1
           AND conversation_id = $2`,
        [userId, conversationId]
    );

    if (result.rows.length === 0) {
        return [];
    }

    const conversation = result.rows[0];

    // Expire inactive conversations
    if (!conversation.is_active) {
        await pool.query(
            `DELETE FROM ai_conversation_history
             WHERE user_id = $1
               AND conversation_id = $2`,
            [userId, conversationId]
        );

        return [];
    }

    // Update activity timestamp
    await pool.query(
        `UPDATE ai_conversation_history
         SET updated_at = CURRENT_TIMESTAMP
         WHERE user_id = $1
           AND conversation_id = $2`,
        [userId, conversationId]
    );

    return Array.isArray(conversation.contents)
        ? conversation.contents
        : [];
}


// Save the latest user message and assistant response
async function saveAIConversationTurn(
    userId,
    conversationId,
    userMessage,
    assistantReply
) {
    if (!conversationId) {
        return;
    }

    // Retrieve existing conversation
    const result = await pool.query(
        `SELECT
            contents,
            (
                updated_at >= CURRENT_TIMESTAMP - INTERVAL '15 minutes'
            ) AS is_active
         FROM ai_conversation_history
         WHERE user_id = $1
           AND conversation_id = $2`,
        [userId, conversationId]
    );

    let contents = [];

    if (
        result.rows.length > 0 &&
        result.rows[0].is_active &&
        Array.isArray(result.rows[0].contents)
    ) {
        contents = result.rows[0].contents;
    }

    contents.push(
        {
            role: 'user',
            parts: [{ text: userMessage }]
        },
        {
            role: 'model',
            parts: [{ text: assistantReply }]
        }
    );

    // Keep only the most recent 6 exchanges
    contents = contents.slice(-AI_CONVERSATION_MAX_MESSAGES);

    await pool.query(
        `INSERT INTO ai_conversation_history (
            user_id,
            conversation_id,
            contents,
            created_at,
            updated_at
        )
        VALUES ($1, $2, $3::jsonb, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
        ON CONFLICT (user_id, conversation_id)
        DO UPDATE SET
            contents = EXCLUDED.contents,
            updated_at = CURRENT_TIMESTAMP`,
        [userId, conversationId, JSON.stringify(contents)]
    );

    console.log('[AI HISTORY SAVE]', {
        conversationKey: `${userId}:${conversationId}`,
        messageCount: contents.length
    });
}


// Retrieve the most recent active patient from conversation history
async function getLastPatientFromAIConversation(userId, conversationId) {
    if (!conversationId) {
        return null;
    }

    const contents = await getAIConversationContents(
        userId,
        conversationId
    );

    console.log('[AI HISTORY READ]', {
        conversationKey: `${userId}:${conversationId}`,
        found: contents.length > 0,
        messageCount: contents.length
    });

    // Search previous assistant responses, newest first
    for (let i = contents.length - 1; i >= 0; i--) {
        const item = contents[i];

        if (item.role !== 'model' || !item.parts?.[0]?.text) {
            continue;
        }

        try {
            const response = JSON.parse(item.parts[0].text);

            console.log('[AI HISTORY PATIENT CHECK]', {
                hasPatient: Boolean(response.patient),
                hasPatientId: Number.isInteger(
                    Number(response.patient?.patient_id)
                ),
                isActive: response.patient?.is_active === true
            });

            if (
                response.patient &&
                Number.isInteger(Number(response.patient.patient_id)) &&
                response.patient.is_active === true
            ) {
                return response.patient;
            }
        } catch (error) {
            // Ignore assistant responses that are not JSON
        }
    }

    return null;
}

// ==========================================



//////////////////////////////////////////////////////////////////////////////////////////




//////////////////////////////////////////////////////////////////////////////////////////





const pool = new Pool({
    host: process.env.DB_HOST,
    port: process.env.DB_PORT,
    database: process.env.DB_NAME,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
	ssl: ['localhost', '127.0.0.1', '::1'].includes(process.env.DB_HOST)
		? false
		: { rejectUnauthorized: true }
});




// ==========================================
// ==========================================
// GENERAL ACTIVITY AUDIT WRITER
// Separate from AI conversation request auditing.
// Pass a transaction client when the audit must be atomic.
// ==========================================

async function recordActivityAudit({
    actor,
    actionType,
    entityType,
    entityId = null,
    patientId = null,
    appointmentId = null,
    summary,
    details = {}
}, db = pool) {
    if (
        !actor ||
        !Number.isSafeInteger(Number(actor.user_id)) ||
        !actor.role ||
        !actionType ||
        !entityType ||
        !summary
    ) {
        throw new Error('Valid actor and activity audit fields are required.');
    }

    const safeDetails =
        details && typeof details === 'object' && !Array.isArray(details)
            ? details
            : {};

    await db.query(
        `INSERT INTO activity_audit_logs (
            actor_user_id,
            actor_role,
            action_type,
            entity_type,
            entity_id,
            patient_id,
            appointment_id,
            summary,
            details
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
        [
            Number(actor.user_id),
            String(actor.role).slice(0, 32),
            String(actionType).slice(0, 64),
            String(entityType).slice(0, 32),
            entityId === null ? null : Number(entityId),
            patientId === null ? null : Number(patientId),
            appointmentId === null ? null : Number(appointmentId),
            String(summary).slice(0, 200),
            JSON.stringify(safeDetails)
        ]
    );
}


// ==========================================
// SHARED APPOINTMENT MUTATION + AUDIT TRANSACTION
// ==========================================

async function runAppointmentMutationWithAudit({
    actor,
    actionType,
    summary,
    query,
    values
}) {
    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        const result = await client.query(query, values);

        // No appointment was changed; do not create an audit event.
        if (!result.rows || result.rows.length === 0) {
            await client.query('ROLLBACK');
            return result;
        }

        const appointment = result.rows[0];

        await recordActivityAudit({
            actor,
            actionType,
            entityType: 'appointment',
            entityId: appointment.appointment_id,
            patientId: appointment.patient_id,
            appointmentId: appointment.appointment_id,
            summary,
            details: {
                appointment_date: appointment.appointment_date,
                appointment_type: appointment.appointment_type,
                provider_id: appointment.provider_id,
                status: appointment.status,
                duration_minutes: appointment.duration_minutes
            }
        }, client);

        await client.query('COMMIT');

        return result;

    } catch (error) {
        try {
            await client.query('ROLLBACK');
        } catch (rollbackError) {
            console.error(
                'Appointment audit transaction rollback error:',
                rollbackError
            );
        }

        throw error;

    } finally {
        client.release();
    }
}
// AI CONVERSATION HISTORY AUTOMATIC CLEANUP
// ==========================================

const AI_CONVERSATION_CLEANUP_INTERVAL_MS = 5 * 60 * 1000;




async function cleanupExpiredAIConversations() {
    try {
        const result = await pool.query(
            `DELETE FROM ai_conversation_history
             WHERE updated_at < CURRENT_TIMESTAMP - INTERVAL '15 minutes'`
        );

        if (result.rowCount > 0) {
            console.log('[AI HISTORY CLEANUP]', {
                deletedCount: result.rowCount
            });
        }
    } catch (error) {
        console.error('[AI HISTORY CLEANUP ERROR]', error.message);
    }

    // Automatically remove expired pending appointment sessions
    const now = Date.now();
    const inactivityLimit = AI_CONVERSATION_TIMEOUT_MS;

    const pendingMaps = [
        ['BOOKING', pendingAppointmentConfirmations],
        ['CANCELLATION', pendingAppointmentCancellations],
        ['RESCHEDULING', pendingAppointmentReschedulings],
        ['STATUS_UPDATE', pendingAppointmentStatusUpdates]
    ];

    for (const [sessionType, pendingMap] of pendingMaps) {
        let deletedCount = 0;

        for (const [userId, session] of pendingMap.entries()) {
            const lastActivity = session.last_activity_at;

            if (
                typeof lastActivity === 'number' &&
                now - lastActivity > inactivityLimit
            ) {
                pendingMap.delete(userId);
                deletedCount++;
            }
        }

        if (deletedCount > 0) {
            console.log('[AI PENDING SESSION CLEANUP]', {
                sessionType,
                deletedCount
            });
        }
    }
}




// Run once at startup, then every five minutes
cleanupExpiredAIConversations();

setInterval(
    cleanupExpiredAIConversations,
    AI_CONVERSATION_CLEANUP_INTERVAL_MS
);

// ==========================================



// ==========================================
// SHARED APPOINTMENT CREATION
// ==========================================

async function createAppointmentRecord({
    patient_id,
    appointment_date,
    appointment_type,
    provider_id,
    status = 'SCHEDULED',
    reason,
    duration_minutes,
    actor
}) {

    // Validate patient ID
    if (
        patient_id === undefined ||
        patient_id === null ||
        patient_id === ''
    ) {
        return {
            statusCode: 400,
            body: { error: 'patient_id is required' }
        };
    }

    const patientId = Number(patient_id);

    if (
        !Number.isSafeInteger(patientId) ||
        patientId <= 0 ||
        patientId > 2147483647
    ) {
        return {
            statusCode: 400,
            body: { error: 'Invalid patient ID' }
        };
    }

    // Validate provider ID
    if (
        provider_id === undefined ||
        provider_id === null ||
        provider_id === ''
    ) {
        return {
            statusCode: 400,
            body: { error: 'provider_id is required' }
        };
    }

    const providerId = Number(provider_id);

    if (
        !Number.isSafeInteger(providerId) ||
        providerId <= 0 ||
        providerId > 2147483647
    ) {
        return {
            statusCode: 400,
            body: { error: 'Invalid provider ID' }
        };
    }

    // Validate appointment date
    const dateError = validateAppointmentDate(appointment_date);

    if (dateError) {
        return {
            statusCode: 400,
            body: { error: dateError }
        };
    }

    // Validate appointment status
    const statusResult = validateAppointmentStatus(status);

    if (statusResult.error) {
        return {
            statusCode: 400,
            body: {
                error: statusResult.error,
                allowedStatuses: statusResult.allowedStatuses
            }
        };
    }

    // Require an appointment type
    if (
        typeof appointment_type !== 'string' ||
        !appointment_type.trim()
    ) {
        return {
            statusCode: 400,
            body: { error: 'Appointment type is required' }
        };
    }

    try {

        // Verify appointment type against active master records
        const typeResult = await pool.query(
            `SELECT appointment_type_name,
                    default_duration_minutes
             FROM appointment_type_master
             WHERE LOWER(TRIM(appointment_type_name)) =
                   LOWER(TRIM($1))
             AND is_active = TRUE`,
            [appointment_type]
        );

        if (typeResult.rows.length === 0) {
            return {
                statusCode: 400,
                body: {
                    error: 'Invalid or inactive appointment type'
                }
            };
        }

        // Verify provider by its stable master-data ID
        const providerResult = await pool.query(
            `SELECT provider_id, provider_name
             FROM provider_master
             WHERE provider_id = $1
             AND is_active = TRUE`,
            [providerId]
        );

        if (providerResult.rows.length === 0) {
            return {
                statusCode: 400,
                body: {
                    error: 'Invalid or inactive provider'
                }
            };
        }

        // Use official master-data values
        const officialAppointmentType =
            typeResult.rows[0].appointment_type_name;

        const officialProviderId =
            providerResult.rows[0].provider_id;

        const officialProviderName =
            providerResult.rows[0].provider_name;

        // Validate text using the official provider name
        const textError = validateAppointmentTextFields({
            appointment_type: officialAppointmentType,
            provider_name: officialProviderName,
            reason
        });

        if (textError) {
            return {
                statusCode: 400,
                body: { error: textError }
            };
        }

        // Use master-data default duration unless overridden
        const appointmentDuration =
            duration_minutes === undefined ||
            duration_minutes === null ||
            duration_minutes === ''
                ? Number(typeResult.rows[0].default_duration_minutes)
                : Number(duration_minutes);

        if (
            !Number.isInteger(appointmentDuration) ||
            appointmentDuration < 1 ||
            appointmentDuration > 1440
        ) {
            return {
                statusCode: 400,
                body: {
                    error: 'Duration must be a whole number between 1 and 1440 minutes'
                }
            };
        }

        const result = await runAppointmentMutationWithAudit({
            actor,
            actionType: 'APPOINTMENT_CREATED',
            summary: 'Appointment created',
            query: `WITH active_patient AS MATERIALIZED (
                 SELECT patient_id
                 FROM patients
                 WHERE patient_id = $1
                   AND is_active = TRUE
                 FOR UPDATE
             )
             INSERT INTO appointments
                (
                    patient_id,
                    appointment_date,
                    appointment_type,
                    duration_minutes,
                    provider_id,
                    provider_name,
                    status,
                    reason
                )
             SELECT
                    patient_id,
                    $2,
                    $3,
                    $4,
                    $5,
                    $6,
                    $7,
                    $8
             FROM active_patient
             RETURNING *`,
            values: [
                patientId,
                appointment_date,
                officialAppointmentType,
                appointmentDuration,
                officialProviderId,
                officialProviderName,
                statusResult.value,
                reason
            ]
        });

        if (result.rows.length === 0) {
            return {
                statusCode: 404,
                body: { error: 'Active patient not found' }
            };
        }

        return {
            statusCode: 201,
            body: {
                message: 'Appointment created successfully',
                appointment: result.rows[0]
            }
        };

    } catch (error) {

        if (error.code === '23P01') {
            return {
                statusCode: 409,
                body: {
                    error: 'Appointment conflicts with an existing appointment'
                }
            };
        }

        console.error('Shared appointment creation error:', error);

        return {
            statusCode: 500,
            body: {
                error: 'Appointment creation failed'
            }
        };
    }
}

// SHARED APPOINTMENT RESCHEDULING
// ==========================================

async function rescheduleAppointmentRecord({
    appointment_id,
    appointment_date,
    actor
}) {

    // Validate appointment ID
    const appointmentId = Number(appointment_id);

    if (
        !Number.isSafeInteger(appointmentId) ||
        appointmentId <= 0 ||
        appointmentId > 2147483647
    ) {
        return {
            statusCode: 400,
            body: { error: 'Invalid appointment ID' }
        };
    }

    // Validate appointment date
    if (
        typeof appointment_date !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}[T ](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(appointment_date)
    ) {
        return {
            statusCode: 400,
            body: {
                error: 'Appointment date and time must use YYYY-MM-DD HH:MM or YYYY-MM-DDTHH:MM format'
            }
        };
    }

    const dateError = validateAppointmentDate(appointment_date);

    if (dateError) {
        return {
            statusCode: 400,
            body: { error: dateError }
        };
    }

    try {

        const result = await runAppointmentMutationWithAudit({
            actor,
            actionType: 'APPOINTMENT_RESCHEDULED',
            summary: 'Appointment rescheduled',
            query: `UPDATE appointments AS a
             SET appointment_date = $1::timestamp
             WHERE a.appointment_id = $2
             AND a.status IN ('SCHEDULED', 'CONFIRMED')
             AND EXISTS (
                 SELECT 1
                 FROM patients p
                 WHERE p.patient_id = a.patient_id
                 AND p.is_active = TRUE
             )
             RETURNING *`,
            values: [
                appointment_date.replace('T', ' '),
                appointmentId
            ]
        });

        if (result.rows.length === 0) {

            const existingAppointment = await pool.query(
                `SELECT a.status
                 FROM appointments a
                 JOIN patients p
                   ON p.patient_id = a.patient_id
                 WHERE a.appointment_id = $1
                 AND p.is_active = TRUE`,
                [appointmentId]
            );

            if (existingAppointment.rows.length === 0) {
                return {
                    statusCode: 404,
                    body: { error: 'Active appointment not found' }
                };
            }

            return {
                statusCode: 409,
                body: {
                    error: 'Appointment cannot be rescheduled',
                    message: `Appointment status is ${existingAppointment.rows[0].status}, or another appointment already exists at that date and time`
                }
            };
        }

        return {
            statusCode: 200,
            body: {
                message: 'Appointment rescheduled successfully',
                appointment: result.rows[0]
            }
        };

    } catch (error) {

        if (error.code === '23P01') {
            return {
                statusCode: 409,
                body: {
                    error: 'Appointment conflicts with an existing appointment'
                }
            };
        }

        console.error('Shared appointment rescheduling error:', error);

        return {
            statusCode: 500,
            body: {
                error: 'Appointment rescheduling failed'
            }
        };
    }
}





// ==========================================
// SHARED APPOINTMENT CANCELLATION
// ==========================================

async function cancelAppointmentRecord({
    appointment_id,
    actor
}) {

    // Validate appointment ID
    const appointmentId = Number(appointment_id);

    if (
        !Number.isSafeInteger(appointmentId) ||
        appointmentId <= 0 ||
        appointmentId > 2147483647
    ) {
        return {
            statusCode: 400,
            body: { error: 'Invalid appointment ID' }
        };
    }

    try {

        const result = await runAppointmentMutationWithAudit({
            actor,
            actionType: 'APPOINTMENT_CANCELLED',
            summary: 'Appointment cancelled',
            query: `UPDATE appointments
             SET status = 'CANCELLED'
             WHERE appointment_id = $1
             AND status IN ('SCHEDULED', 'CONFIRMED')
             AND EXISTS (
                 SELECT 1
                 FROM patients p
                 WHERE p.patient_id = appointments.patient_id
                 AND p.is_active = TRUE
             )
             RETURNING *`,
            values: [appointmentId]
        });

        if (result.rows.length === 0) {

            const existingAppointment = await pool.query(
                `SELECT a.status
                 FROM appointments a
                 JOIN patients p
                   ON p.patient_id = a.patient_id
                 WHERE a.appointment_id = $1
                 AND p.is_active = TRUE`,
                [appointmentId]
            );

            if (existingAppointment.rows.length === 0) {
                return {
                    statusCode: 404,
                    body: { error: 'Appointment not found' }
                };
            }

            return {
                statusCode: 409,
                body: {
                    error: 'Appointment cannot be cancelled',
                    message: `This appointment has status ${existingAppointment.rows[0].status} and cannot be cancelled`
                }
            };
        }

        return {
            statusCode: 200,
            body: {
                message: 'Appointment cancelled successfully',
                appointment: result.rows[0]
            }
        };

    } catch (error) {

        console.error('Shared appointment cancellation error:', error);

        return {
            statusCode: 500,
            body: {
                error: 'Appointment cancellation failed'
            }
        };
    }
}





// ==========================================
// SHARED APPOINTMENT STATUS UPDATE
// ==========================================

async function updateAppointmentStatusRecord({
    appointment_id,
    status,
    actor
}) {

    // Validate appointment ID
    const appointmentId = Number(appointment_id);

    if (
        !Number.isSafeInteger(appointmentId) ||
        appointmentId <= 0 ||
        appointmentId > 2147483647
    ) {
        return {
            statusCode: 400,
            body: { error: 'Invalid appointment ID' }
        };
    }

    // Validate requested status
    const statusResult = validateAppointmentStatus(status, null);

    if (statusResult.error || statusResult.value === 'CANCELLED') {
        return {
            statusCode: 400,
            body: {
                error: 'Invalid status. Allowed values: CONFIRMED, COMPLETED, NO_SHOW'
            }
        };
    }

    const newStatus = statusResult.value;

    try {

        const result = await runAppointmentMutationWithAudit({
            actor,
            actionType: 'APPOINTMENT_STATUS_CHANGED',
            summary: 'Appointment status changed',
            query: `UPDATE appointments
             SET status = $1
             WHERE appointment_id = $2
             AND (
                 (status = 'SCHEDULED'
                    AND $1 IN ('CONFIRMED', 'COMPLETED', 'NO_SHOW'))
                 OR
                 (status = 'CONFIRMED'
                    AND $1 IN ('COMPLETED', 'NO_SHOW'))
             )
             AND EXISTS (
                 SELECT 1
                 FROM patients p
                 WHERE p.patient_id = appointments.patient_id
                 AND p.is_active = TRUE
             )
             RETURNING *`,
            values: [newStatus, appointmentId]
        });

        if (result.rows.length === 0) {

            const existingAppointment = await pool.query(
                `SELECT a.status
                 FROM appointments a
                 JOIN patients p
                   ON p.patient_id = a.patient_id
                 WHERE a.appointment_id = $1
                 AND p.is_active = TRUE`,
                [appointmentId]
            );

            if (existingAppointment.rows.length === 0) {
                return {
                    statusCode: 404,
                    body: { error: 'Appointment not found' }
                };
            }

            const currentStatus = existingAppointment.rows[0].status;

            if (['COMPLETED', 'NO_SHOW', 'CANCELLED'].includes(currentStatus)) {
                return {
                    statusCode: 409,
                    body: {
                        error: 'Appointment cannot be modified',
                        message: `This appointment has status ${currentStatus} and cannot be modified`
                    }
                };
            }

            return {
                statusCode: 409,
                body: {
                    error: 'Invalid appointment status transition',
                    message: `Cannot change appointment status from ${currentStatus} to ${newStatus}`
                }
            };
        }

        return {
            statusCode: 200,
            body: {
                message: 'Appointment status updated successfully',
                appointment: result.rows[0]
            }
        };

    } catch (error) {

        if (error.code === '23P01') {
            return {
                statusCode: 409,
                body: {
                    error: 'Appointment conflicts with an existing appointment'
                }
            };
        }

        console.error('Shared appointment status update error:', error);

        return {
            statusCode: 500,
            body: {
                error: 'Unable to update appointment status'
            }
        };
    }
}




// ==========================================
// AUTH API 1 - USER REGISTRATION
// ==========================================

app.post('/auth/register', async (req, res) => {
    try {
        const { full_name, email, password } = req.body;

        if (
            typeof full_name !== 'string' ||
            typeof email !== 'string' ||
            typeof password !== 'string' ||
            !full_name.trim() ||
            !email.trim() ||
            password.length < 8
        ) {
            return res.status(400).json({
                message: 'Name, valid email and password of at least 8 characters are required'
            });
        }

        const normalizedEmail = email.trim().toLowerCase();

        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
            return res.status(400).json({
                message: 'Invalid email address'
            });
        }

        // Check whether email already exists
        const existingUser = await pool.query(
            'SELECT user_id FROM app_users WHERE LOWER(email) = $1',
            [normalizedEmail]
        );

        if (existingUser.rows.length > 0) {
            return res.status(409).json({
                message: 'Email already registered'
            });
        }

        // Hash password
        const passwordHash = await bcrypt.hash(password, 12);

        // Create user
        // Role defaults to patient. Public registration
        // cannot choose an administrator or staff role.
        const result = await pool.query(
            `INSERT INTO app_users
             (full_name, email, password_hash)
             VALUES ($1, $2, $3)
             RETURNING user_id, full_name, email, role, is_active, created_at`,
            [full_name.trim(), normalizedEmail, passwordHash]
        );

        res.status(201).json({
            message: 'User registered successfully',
            user: result.rows[0]
        });

    } catch (error) {
        console.error('Registration error:', error);

        if (error.code === '23505') {
            return res.status(409).json({
                message: 'Email already registered'
            });
        }

        res.status(500).json({
            message: 'User registration failed'
        });
    }
});


// ==========================================
// AUTH API 2 - USER LOGIN
// ==========================================

app.post('/auth/login', async (req, res) => {
    try {
        const { email, password } = req.body;

        if (
            typeof email !== 'string' ||
            typeof password !== 'string' ||
            !email.trim() ||
            !password
        ) {
            return res.status(400).json({
                message: 'Email and password are required'
            });
        }

        if (!process.env.JWT_SECRET) {
            console.error('JWT_SECRET is not configured');

            return res.status(500).json({
                message: 'Authentication service is not configured'
            });
        }

        const normalizedEmail = email.trim().toLowerCase();

        // Find active user
        const result = await pool.query(
            `SELECT user_id, full_name, email, password_hash, role
             FROM app_users
             WHERE LOWER(email) = $1
             AND is_active = TRUE`,
            [normalizedEmail]
        );

        if (result.rows.length === 0) {
            return res.status(401).json({
                message: 'Invalid email or password'
            });
        }

        const user = result.rows[0];

        // Verify password
        const passwordMatch = await bcrypt.compare(
            password,
            user.password_hash
        );

        if (!passwordMatch) {
            return res.status(401).json({
                message: 'Invalid email or password'
            });
        }

        // Generate JWT token
        const token = jwt.sign(
            {
                user_id: user.user_id,
                role: user.role
            },
            process.env.JWT_SECRET,
            {
                expiresIn: '8h'
            }
        );

        res.status(200).json({
            message: 'Login successful',
            token: token,
            user: {
                user_id: user.user_id,
                full_name: user.full_name,
                email: user.email,
                role: user.role
            }
        });

    } catch (error) {
        console.error('Login error:', error);

        res.status(500).json({
            message: 'Login failed'
        });
    }
});



// ==========================================
// JWT AUTHENTICATION MIDDLEWARE
// ==========================================


async function authenticateToken(req, res, next) {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    if (!token) {
        return res.status(401).json({
            message: 'Access denied. Authentication token required.'
        });
    }

    if (!process.env.JWT_SECRET) {
        return res.status(500).json({
            message: 'JWT configuration error.'
        });
    }

    try {
        // Verify JWT signature and expiration
        const decoded = jwt.verify(token, process.env.JWT_SECRET);

        // Retrieve current user information from PostgreSQL
        const result = await pool.query(
            `SELECT user_id, full_name, email, role, patient_id, is_active
             FROM app_users
             WHERE user_id = $1`,
            [decoded.user_id]
        );

        if (result.rows.length === 0) {
            return res.status(401).json({
                message: 'User account not found.'
            });
        }

        const user = result.rows[0];

        if (!user.is_active) {
            return res.status(403).json({
                message: 'User account is inactive.'
            });
        }

        // Attach current database information to request
        req.user = {
            user_id: user.user_id,
            full_name: user.full_name,
            email: user.email,
            role: user.role,
            patient_id: user.patient_id
        };

        next();

    } catch (error) {
        if (error.name === 'JsonWebTokenError' ||
            error.name === 'TokenExpiredError' ||
            error.name === 'NotBeforeError') {
            return res.status(403).json({
                message: 'Invalid or expired authentication token.'
            });
        }

        console.error('Authentication error:', error);

        return res.status(500).json({
            message: 'Authentication failed.'
        });
    }
}



 // ==========================================
 // ROLE-BASED AUTHORIZATION MIDDLEWARE
 // ==========================================

function authorizeRoles(...allowedRoles) {

    return (req, res, next) => {

        // User must already be authenticated
        if (!req.user) {
            return res.status(401).json({
                message: 'Authentication required'
            });
        }

        // Check whether user's role is permitted
        if (!allowedRoles.includes(req.user.role)) {
            return res.status(403).json({
                message: 'Access denied. You do not have permission.'
            });
        }

        next();
    };
}






// ==========================================
// SHARED PATIENT LOOKUP BY ID
// ==========================================

async function getPatientById(patientId) {

    const id = Number(patientId);

    if (!Number.isSafeInteger(id) || id <= 0) {
        throw new Error('Invalid patient ID');
    }

    const result = await pool.query(
        `SELECT *
         FROM patients
         WHERE patient_id = $1
         AND is_active = TRUE`,
        [id]
    );

    if (result.rows.length === 0) {
        return null;
    }

    return result.rows[0];
}






async function hasPatientAccess(user, patientId) {

    const id = Number(patientId);
    const userId = Number(user?.user_id);
    const role = user?.role;

    if (
        !Number.isSafeInteger(id) || id <= 0 ||
        !Number.isSafeInteger(userId) || userId <= 0
    ) {
        return false;
    }

    if (!['admin', 'doctor', 'nurse'].includes(role)) {
        return false;
    }

    const result = await pool.query(
        `SELECT EXISTS (
            SELECT 1
            FROM patients p
            WHERE p.patient_id = $1
              AND p.is_active = TRUE
              AND (
                  $2 = 'admin'
                  OR EXISTS (
                      SELECT 1
                      FROM patient_user_assignments a
                      WHERE a.patient_id = p.patient_id
                        AND a.user_id = $3
                        AND a.assignment_role = $2
                        AND a.is_active = TRUE
                  )
              )
        ) AS has_access`,
        [id, role, userId]
    );

    return result.rows[0].has_access;
}





// ==========================================
// AI AGENT - PATIENT LOOKUP BY NAME
// ==========================================

async function getPatientByNameForAI(firstName, lastName) {

    if (
        typeof firstName !== 'string' ||
        typeof lastName !== 'string' ||
        !firstName.trim() ||
        !lastName.trim()
    ) {
        throw new Error('First name and last name are required');
    }

    const result = await pool.query(
        `SELECT
            patient_id,
            first_name,
            last_name,
            date_of_birth,
            gender,
            email,
            phone,
            is_active
         FROM patients
         WHERE LOWER(first_name) = LOWER($1)
         AND LOWER(last_name) = LOWER($2)
         AND is_active = TRUE
         ORDER BY patient_id`,
        [firstName.trim(), lastName.trim()]
    );

    return result.rows;
}



// ==========================================
// AI AGENT - PATIENT LOOKUP BY EMAIL
// ==========================================

async function getPatientByEmailForAI(email) {

    if (typeof email !== 'string' || !email.trim()) {
        throw new Error('Email is required');
    }

    const result = await pool.query(
        `SELECT
            patient_id,
            first_name,
            last_name,
            date_of_birth,
            gender,
            email,
            phone,
            is_active
         FROM patients
         WHERE LOWER(email) = LOWER($1)
         AND is_active = TRUE
         ORDER BY patient_id`,
        [email.trim()]
    );

    return result.rows;
}


// ==========================================
// AI AGENT - PATIENT LOOKUP BY PHONE
// ==========================================

async function getPatientByPhoneForAI(phone) {

    if (typeof phone !== 'string' || !phone.trim()) {
        throw new Error('Phone number is required');
    }

    const result = await pool.query(
        `SELECT
            patient_id,
            first_name,
            last_name,
            date_of_birth,
            gender,
            email,
            phone,
            is_active
         FROM patients
         WHERE regexp_replace(phone, '[^0-9]', '', 'g') =
               regexp_replace($1, '[^0-9]', '', 'g')
         AND is_active = TRUE
         ORDER BY patient_id`,
        [phone.trim()]
    );

    return result.rows;
}





// ==========================================
// AI AGENT - PATIENT LOOKUP BY DATE OF BIRTH
// ==========================================

async function getPatientByDOBForAI(dob) {

    if (
        typeof dob !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(dob)
    ) {
        throw new Error('Date of birth must use YYYY-MM-DD format');
    }

    const [year, month, day] = dob.split('-').map(Number);

    const date = new Date(Date.UTC(year, month - 1, day));

    if (
        date.getUTCFullYear() !== year ||
        date.getUTCMonth() !== month - 1 ||
        date.getUTCDate() !== day
    ) {
        throw new Error('Invalid date of birth');
    }

    const result = await pool.query(
        `SELECT
            patient_id,
            first_name,
            last_name,
            date_of_birth,
            gender,
            email,
            phone,
            is_active
         FROM patients
         WHERE date_of_birth::date = $1::date
         AND is_active = TRUE
         ORDER BY patient_id`,
        [dob]
    );

    return result.rows;
}





function getAppointmentDateRange(period) {

    const now = new Date();

    // Handle an exact date in YYYY-MM-DD format
    const exactDateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(
        String(period || '').trim()
    );

    if (exactDateMatch) {
        const year = Number(exactDateMatch[1]);
        const month = Number(exactDateMatch[2]);
        const day = Number(exactDateMatch[3]);

        const exactStart = new Date(year, month - 1, day);

        // Validate the calendar date
        if (
            exactStart.getFullYear() !== year ||
            exactStart.getMonth() !== month - 1 ||
            exactStart.getDate() !== day
        ) {
            return null;
        }

        const exactEnd = new Date(exactStart);
        exactEnd.setDate(exactEnd.getDate() + 1);

        const formatExactDate = (date) => {
            const pad = value => String(value).padStart(2, '0');

            return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} 00:00:00`;
        };

        return {
            startDate: formatExactDate(exactStart),
            endDate: formatExactDate(exactEnd)
        };
    }


    const start = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate()
    );

    let end;

    const months = [
        'january', 'february', 'march', 'april',
        'may', 'june', 'july', 'august',
        'september', 'october', 'november', 'december'
    ];

    const monthIndex = months.indexOf(
        String(period || '').toLowerCase()
    );

    if (monthIndex !== -1) {

        let year = now.getFullYear();

        if (monthIndex < now.getMonth()) {
            year++;
        }

        const monthStart = new Date(year, monthIndex, 1);
        const monthEnd = new Date(year, monthIndex + 1, 1);

        const formatLocalDateTime = (date) => {
            const pad = value => String(value).padStart(2, '0');

            return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} 00:00:00`;
        };

        return {
            startDate: formatLocalDateTime(monthStart),
            endDate: formatLocalDateTime(monthEnd)
        };
    }

    switch (period) {

        case 'today':
            end = new Date(start);
            end.setDate(end.getDate() + 1);
            break;

        case 'tomorrow':
            start.setDate(start.getDate() + 1);
            end = new Date(start);
            end.setDate(end.getDate() + 1);
            break;

        case 'this week': {
            const day = start.getDay();
            start.setDate(start.getDate() - ((day + 6) % 7));
            end = new Date(start);
            end.setDate(end.getDate() + 7);
            break;
        }

        case 'next week': {
            const day = start.getDay();
            start.setDate(start.getDate() - ((day + 6) % 7) + 7);
            end = new Date(start);
            end.setDate(end.getDate() + 7);
            break;
        }

        case 'this month':
            start.setDate(1);
            end = new Date(
                start.getFullYear(),
                start.getMonth() + 1,
                1
            );
            break;

        default:
            return null;
    }

    const formatLocalDateTime = (date) => {
        const pad = value => String(value).padStart(2, '0');

        return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} 00:00:00`;
    };

    return {
        startDate: formatLocalDateTime(start),
        endDate: formatLocalDateTime(end)
    };
}











////////////////////////////////////////////////////////////////////////////////////////////////////////////

// ==========================================
// AI AGENT TOOL REGISTRY - READ ONLY
// ==========================================

// These are the only tools Gemini can request.
// All database access remains inside this backend.

const AI_AGENT_TOOL_DECLARATIONS = [
    {
        name: 'search_patient_by_name',
        description: 'Find active patients using their first and last names.',
        parametersJsonSchema: {
            type: 'object',
            properties: {
                first_name: {
                    type: 'string',
                    description: 'Patient first name'
                },
                last_name: {
                    type: 'string',
                    description: 'Patient last name'
                }
            },
            required: ['first_name', 'last_name']
        }
    },
    {
        name: 'list_patient_appointments',
        description: 'Retrieve appointments for a patient using the patient ID. Optionally filter by appointment status.',
        parametersJsonSchema: {
            type: 'object',
            properties: {
                patient_id: {
                    type: 'integer',
                    description: 'Patient database ID'
                },
                status: {
                    type: 'string',
                    enum: [
                        'SCHEDULED',
                        'CONFIRMED',
                        'COMPLETED',
                        'NO_SHOW',
                        'CANCELLED'
                    ],
                    description: 'Optional appointment status filter'
                }
            },
            required: ['patient_id']
        }
    },
	
	
    {
        name: 'search_inactive_patient_by_name',
        description: 'ADMIN ONLY: Search inactive patients by exact first and last name for read-only historical record review.',
        parametersJsonSchema: {
            type: 'object',
            properties: {
                first_name: {
                    type: 'string',
                    description: 'Patient first name'
                },
                last_name: {
                    type: 'string',
                    description: 'Patient last name'
                }
            },
            required: ['first_name', 'last_name']
        }
    },
    {
        name: 'list_inactive_patient_appointments',
        description: 'ADMIN ONLY: Retrieve historical appointments for an inactive patient by patient ID. Read-only; cannot be used to book or modify appointments.',
        parametersJsonSchema: {
            type: 'object',
            properties: {
                patient_id: {
                    type: 'integer',
                    description: 'Inactive patient database ID'
                }
            },
            required: ['patient_id']
        }
    },
    {
        name: 'get_patient_by_id',
        description: 'Find an active patient using the patient database ID.',
        parametersJsonSchema: {
            type: 'object',
            properties: {
                patient_id: {
                    type: 'integer',
                    description: 'Patient database ID'
                }
            },
            required: ['patient_id']
        }
    },
    {
        name: 'get_appointment_by_id',
        description: 'Retrieve an appointment and its patient name using the appointment ID.',
        parametersJsonSchema: {
            type: 'object',
            properties: {
                appointment_id: {
                    type: 'integer',
                    description: 'Appointment database ID'
                }
            },
            required: ['appointment_id']
        }
    },
    {
        name: 'list_providers',
        description: 'List active healthcare providers and their specialties. Admin users may optionally include inactive providers.',
        parametersJsonSchema: {
            type: 'object',
            properties: {
                include_inactive: {
                    type: 'boolean',
                    description: 'Admin only: include inactive providers when true.'
                }
            }
        }
    },
    {
        name: 'get_patient_summary',
        description: 'Summarize active patients the authenticated user is authorized to access, including gender breakdown and, when dates are supplied, new active registrations. Admins may also see the inactive patient count.',
        parametersJsonSchema: {
            type: 'object',
            properties: {
                from_date: {
                    type: 'string',
                    description: 'Optional start date in YYYY-MM-DD format; must be supplied with to_date.'
                },
                to_date: {
                    type: 'string',
                    description: 'Optional end date in YYYY-MM-DD format; must be supplied with from_date.'
                }
            }
        }
    },
    {
        name: 'get_appointment_summary',
        description: 'Summarize appointments visible to the authenticated user within an inclusive date range, grouped by status, provider, and appointment type. An optional status filter may be applied.',
        parametersJsonSchema: {
            type: 'object',
            properties: {
                from_date: {
                    type: 'string',
                    description: 'Start date in YYYY-MM-DD format'
                },
                to_date: {
                    type: 'string',
                    description: 'End date in YYYY-MM-DD format'
                },
                status: {
                    type: 'string',
                    enum: ['SCHEDULED', 'CONFIRMED', 'COMPLETED', 'NO_SHOW', 'CANCELLED'],
                    description: 'Optional appointment status filter'
                }
            },
            required: ['from_date', 'to_date']
        }
    },
    {
        name: 'get_master_data_summary',
        description: 'Summarize active providers by specialty and list appointment types with their active or inactive status, default durations, and descriptions. Admins can see both active and inactive appointment types; other authorized roles see active appointment types only.',
        parametersJsonSchema: {
            type: 'object',
            properties: {}
        }
    },
    {
        name: 'get_practice_overview',
        description: 'Provide a combined practice overview with authorized patient totals, appointment summaries for a date range, and provider and appointment-type master data.',
        parametersJsonSchema: {
            type: 'object',
            properties: {
                from_date: {
                    type: 'string',
                    description: 'Appointment summary start date in YYYY-MM-DD format'
                },
                to_date: {
                    type: 'string',
                    description: 'Appointment summary end date in YYYY-MM-DD format'
                }
            },
            required: ['from_date', 'to_date']
        }
    }	
	
	
];


// ==========================================
// AI AGENT TOOL EXECUTION ROUTER
// ==========================================

const AI_AGENT_TOOL_HANDLERS = {

    // Tool 1: Search patient by name
    // Tool 1: Search patient by name
    async search_patient_by_name(args, user) {

        if (
            typeof args.first_name !== 'string' ||
            typeof args.last_name !== 'string' ||
            !args.first_name.trim() ||
            !args.last_name.trim()
        ) {
            throw new Error('Valid first name and last name are required');
        }

        const patients = await getPatientByNameForAI(
            args.first_name.trim(),
            args.last_name.trim()
        );

        // Return only patients the authenticated user can access.
        const accessiblePatients = [];

        for (const patient of patients) {
            if (await hasPatientAccess(user, patient.patient_id)) {
                accessiblePatients.push(patient);
            }
        }

        return {
            count: accessiblePatients.length,
            patients: accessiblePatients.map(patient => ({
                patient_id: patient.patient_id,
                first_name: patient.first_name,
                last_name: patient.last_name
            }))
        };
    },


    // Tool 2: List appointments for a patient
    async list_patient_appointments(args, user) {

        const patientId = Number(args.patient_id);

        if (
            !Number.isSafeInteger(patientId) ||
            patientId <= 0 ||
            patientId > 2147483647
        ) {
            throw new Error('Invalid patient ID');
        }

        const patient = await getPatientById(patientId);

        if (!patient || !(await hasPatientAccess(user, patientId))) {
            return {
                message: 'No active patient found',
                appointments: []
            };
        }

        const allowedStatuses = [
            'SCHEDULED',
            'CONFIRMED',
            'COMPLETED',
            'NO_SHOW',
            'CANCELLED'
        ];

        const status = args.status === undefined
            ? null
            : String(args.status).toUpperCase();

        if (status && !allowedStatuses.includes(status)) {
            throw new Error('Invalid appointment status');
        }

        const result = await pool.query(
            `SELECT
                appointment_id,
                appointment_date,
                appointment_type,
                provider_name,
                status
             FROM appointments
             WHERE patient_id = $1
             AND ($2::text IS NULL OR status = $2)
             ORDER BY appointment_date DESC
             LIMIT 10`,
            [patientId, status]
        );

        return {
            patient_id: patient.patient_id,
            patient_name:
                `${patient.first_name} ${patient.last_name}`,
            count: result.rows.length,
            appointments: result.rows
        };
    },
	
	
	

// Tool 3A: Search inactive patients (ADMIN ONLY)
    async search_inactive_patient_by_name(args, user) {

        if (!user || user.role !== 'admin') {
            throw new Error('Access denied. Admin role required.');
        }

        if (
            typeof args.first_name !== 'string' ||
            typeof args.last_name !== 'string' ||
            !args.first_name.trim() ||
            !args.last_name.trim()
        ) {
            throw new Error('Valid first name and last name are required');
        }

        const result = await pool.query(
            `SELECT
                patient_id,
                first_name,
                last_name,
                date_of_birth,
                is_active
             FROM patients
             WHERE LOWER(first_name) = LOWER($1)
               AND LOWER(last_name) = LOWER($2)
               AND is_active = FALSE
             ORDER BY patient_id`,
            [
                args.first_name.trim(),
                args.last_name.trim()
            ]
        );

        return {
            count: result.rows.length,
            patients: result.rows
        };
    },


    // Tool 3B: List historical appointments for inactive patients (ADMIN ONLY)
    async list_inactive_patient_appointments(args, user) {

        if (!user || user.role !== 'admin') {
            throw new Error('Access denied. Admin role required.');
        }

        const patientId = Number(args.patient_id);

        if (
            !Number.isSafeInteger(patientId) ||
            patientId <= 0 ||
            patientId > 2147483647
        ) {
            throw new Error('Invalid patient ID');
        }

        const patientResult = await pool.query(
            `SELECT
                patient_id,
                first_name,
                last_name
             FROM patients
             WHERE patient_id = $1
               AND is_active = FALSE`,
            [patientId]
        );

        if (patientResult.rows.length === 0) {
            return {
                found: false,
                message: 'No inactive patient found with that ID.',
                appointments: []
            };
        }

        const patient = patientResult.rows[0];

        const appointmentResult = await pool.query(
            `SELECT
                appointment_id,
                appointment_date,
                appointment_type,
                provider_name,
                status,
                reason,
                duration_minutes,
                appointment_end
             FROM appointments
             WHERE patient_id = $1
             ORDER BY appointment_date DESC
             LIMIT 100`,
            [patientId]
        );

        return {
            found: true,
            patient_id: patient.patient_id,
            patient_name: `${patient.first_name} ${patient.last_name}`,
            count: appointmentResult.rows.length,
            appointments: appointmentResult.rows
        };
    },

    // Tool 3: Get patient by ID
	async get_patient_by_id(args, user) {

        const patientId = Number(args.patient_id);

        if (
            !Number.isSafeInteger(patientId) ||
            patientId <= 0 ||
            patientId > 2147483647
        ) {
            throw new Error('Invalid patient ID');
        }

        const patient = await getPatientById(patientId);

        if (!patient || !(await hasPatientAccess(user, patientId))) {
            return {
                found: false,
                message: `No active patient found with ID ${patientId}.`
            };
        }


        return {
            found: true,
            patient_id: patient.patient_id,
            first_name: patient.first_name,
            last_name: patient.last_name
        };
    },


    // Tool: List providers (READ ONLY)
    async list_providers(args, user) {

        if (!user || !['admin', 'doctor', 'nurse'].includes(user.role)) {
            throw new Error('Access denied. Authorized healthcare role required.');
        }

        if (
            args.include_inactive !== undefined &&
            typeof args.include_inactive !== 'boolean'
        ) {
            throw new Error('include_inactive must be true or false.');
        }

        const includeInactive =
            user.role === 'admin' && args.include_inactive === true;

        const result = await pool.query(
            `SELECT
                provider_id,
                provider_name,
                specialty,
                email,
                phone,
                is_active
             FROM provider_master
             WHERE ($1::boolean = TRUE OR is_active = TRUE)
             ORDER BY provider_name ASC`,
            [includeInactive]
        );

        return {
            count: result.rows.length,
            providers: result.rows
        };
    },

    // Aggregate patient summary; respects the existing patient assignment rules.
    async get_patient_summary(args, user) {

        if (!user || !['admin', 'doctor', 'nurse'].includes(user.role)) {
            throw new Error('Access denied. Authorized healthcare role required.');
        }

        args = args || {};

        const hasFromDate = args.from_date !== undefined && args.from_date !== null;
        const hasToDate = args.to_date !== undefined && args.to_date !== null;

        if (hasFromDate !== hasToDate) {
            throw new Error('Both from_date and to_date must be supplied together.');
        }

        let fromDate = null;
        let toDate = null;

        if (hasFromDate) {
            fromDate = args.from_date;
            toDate = args.to_date;

            function isValidISODate(value) {
                if (
                    typeof value !== 'string' ||
                    !/^\d{4}-\d{2}-\d{2}$/.test(value)
                ) {
                    return false;
                }

                const parsed = new Date(`${value}T00:00:00.000Z`);

                return (
                    !Number.isNaN(parsed.getTime()) &&
                    parsed.toISOString().slice(0, 10) === value
                );
            }

            if (!isValidISODate(fromDate) || !isValidISODate(toDate)) {
                throw new Error('Dates must be valid YYYY-MM-DD values.');
            }

            if (fromDate > toDate) {
                throw new Error('The start date cannot be after the end date.');
            }

            const rangeDays =
                (Date.parse(`${toDate}T00:00:00.000Z`) -
                 Date.parse(`${fromDate}T00:00:00.000Z`)) / 86400000 + 1;

            if (rangeDays > 366) {
                throw new Error('Patient summary date range cannot exceed 366 days.');
            }
        }

        const userId = Number(user.user_id);

        if (!Number.isSafeInteger(userId) || userId <= 0) {
            throw new Error('A valid authenticated user is required.');
        }

        const accessFilter = `
            (
                $1::text = 'admin'
                OR EXISTS (
                    SELECT 1
                    FROM patient_user_assignments a
                    WHERE a.patient_id = p.patient_id
                      AND a.user_id = $2
                      AND a.assignment_role = $1
                      AND a.is_active = TRUE
                )
            )
        `;

        const params = [user.role, userId, fromDate, toDate];

        const [genderResult, totalsResult] = await Promise.all([
            pool.query(
                `SELECT
                    COALESCE(NULLIF(BTRIM(p.gender), ''), 'Unknown / not recorded') AS gender,
                    COUNT(*)::int AS count
                 FROM patients p
                 WHERE p.is_active = TRUE
                   AND ${accessFilter}
                 GROUP BY COALESCE(NULLIF(BTRIM(p.gender), ''), 'Unknown / not recorded')
                 ORDER BY gender`,
                params.slice(0, 2)
            ),
            pool.query(
                `SELECT
                    COUNT(*) FILTER (
                        WHERE p.is_active = TRUE
                    )::int AS active_patient_count,
                    COUNT(*) FILTER (
                        WHERE p.is_active = TRUE
                          AND $3::date IS NOT NULL
                          AND p.created_at >= $3::date
                          AND p.created_at < ($4::date + INTERVAL '1 day')
                    )::int AS new_active_patient_count,
                    CASE
                        WHEN $1::text = 'admin'
                        THEN COUNT(*) FILTER (
                            WHERE p.is_active = FALSE
                        )::int
                        ELSE NULL
                    END AS inactive_patient_count
                 FROM patients p
                 WHERE ${accessFilter}`,
                params
            )
        ]);

        const result = {
            active_patient_count: Number(
                totalsResult.rows[0]?.active_patient_count || 0
            ),
            gender_breakdown: genderResult.rows.map(row => ({
                gender: row.gender,
                count: Number(row.count)
            })),
            new_active_patient_count: hasFromDate
                ? Number(totalsResult.rows[0]?.new_active_patient_count || 0)
                : null,
            from_date: fromDate,
            to_date: toDate
        };

        if (user.role === 'admin') {
            result.inactive_patient_count =
                Number(totalsResult.rows[0]?.inactive_patient_count || 0);
        }

        return result;
    },
    // Aggregate appointment summary; no patient-identifying information is returned.
    async get_appointment_summary(args, user) {

        if (!user || !['admin', 'doctor', 'nurse'].includes(user.role)) {
            throw new Error('Access denied. Authorized healthcare role required.');
        }

        const userId = Number(user.user_id);
        if (!Number.isSafeInteger(userId) || userId <= 0) {
            throw new Error('A valid authenticated user is required.');
        }

        const fromDate = args.from_date;
        const toDate = args.to_date;

        function parseSummaryDate(value) {
            if (
                typeof value !== 'string' ||
                !/^\d{4}-\d{2}-\d{2}$/.test(value)
            ) {
                return null;
            }

            const parsed = new Date(`${value}T00:00:00.000Z`);
            if (
                Number.isNaN(parsed.getTime()) ||
                parsed.toISOString().slice(0, 10) !== value
            ) {
                return null;
            }

            return parsed;
        }

        const from = parseSummaryDate(fromDate);
        const to = parseSummaryDate(toDate);

        if (!from || !to) {
            throw new Error('Valid from_date and to_date values in YYYY-MM-DD format are required.');
        }

        const daySpan = (to.getTime() - from.getTime()) / 86400000;

        if (daySpan < 0 || daySpan > 365) {
            throw new Error('The appointment date range must be chronological and no longer than 366 days.');
        }

        const allowedStatuses = [
            'SCHEDULED',
            'CONFIRMED',
            'COMPLETED',
            'NO_SHOW',
            'CANCELLED'
        ];

        const status = args.status === undefined || args.status === null
            ? null
            : String(args.status).toUpperCase();

        if (status && !allowedStatuses.includes(status)) {
            throw new Error('Invalid appointment status.');
        }

        const params = [
            fromDate,
            toDate,
            status,
            user.role,
            userId
        ];

        const accessFilter = `
            FROM appointments a
            INNER JOIN patients p
                ON p.patient_id = a.patient_id
               AND p.is_active = TRUE
            WHERE a.appointment_date >= $1::date
              AND a.appointment_date < ($2::date + INTERVAL '1 day')
              AND ($3::text IS NULL OR a.status = $3)
              AND (
                    $4::text = 'admin'
                    OR EXISTS (
                        SELECT 1
                        FROM patient_user_assignments assignment
                        WHERE assignment.patient_id = p.patient_id
                          AND assignment.user_id = $5
                          AND assignment.assignment_role = $4
                          AND assignment.is_active = TRUE
                    )
              )
        `;

        const [statusResult, providerResult, typeResult] = await Promise.all([
            pool.query(
                `SELECT a.status, COUNT(*)::int AS count
                 ${accessFilter}
                 GROUP BY a.status
                 ORDER BY a.status`,
                params
            ),
            pool.query(
                `SELECT
                    COALESCE(NULLIF(BTRIM(a.provider_name), ''), 'Unassigned') AS provider,
                    COUNT(*)::int AS count
                 ${accessFilter}
                 GROUP BY COALESCE(NULLIF(BTRIM(a.provider_name), ''), 'Unassigned')
                 ORDER BY provider`,
                params
            ),
            pool.query(
                `SELECT
                    COALESCE(NULLIF(BTRIM(a.appointment_type), ''), 'Unspecified') AS appointment_type,
                    COUNT(*)::int AS count
                 ${accessFilter}
                 GROUP BY COALESCE(NULLIF(BTRIM(a.appointment_type), ''), 'Unspecified')
                 ORDER BY appointment_type`,
                params
            )
        ]);

        const byStatus = statusResult.rows.map(row => ({
            status: row.status,
            count: Number(row.count)
        }));

        return {
            from_date: fromDate,
            to_date: toDate,
            status_filter: status,
            total_appointments: byStatus.reduce(
                (total, row) => total + row.count, 0
            ),
            by_status: byStatus,
            by_provider: providerResult.rows.map(row => ({
                provider: row.provider,
                count: Number(row.count)
            })),
            by_appointment_type: typeResult.rows.map(row => ({
                appointment_type: row.appointment_type,
                count: Number(row.count)
            }))
        };
    },

    // Read-only provider and appointment-type master data summary.
    async get_master_data_summary(args, user) {

        if (!user || !['admin', 'doctor', 'nurse'].includes(user.role)) {
            throw new Error('Access denied. Authorized healthcare role required.');
        }

        const [providerResult, typeResult] = await Promise.all([
            pool.query(
                `SELECT
                    COALESCE(NULLIF(BTRIM(specialty), ''), 'Not specified') AS specialty,
                    COUNT(*)::int AS count
                 FROM provider_master
                 WHERE is_active = TRUE
                 GROUP BY COALESCE(NULLIF(BTRIM(specialty), ''), 'Not specified')
                 ORDER BY specialty`
            ),
            pool.query(
                `SELECT
                    appointment_type_name,
                    is_active,
                    default_duration_minutes,
                    description
                 FROM appointment_type_master
                 WHERE is_active = TRUE OR $1 = 'admin'
                 ORDER BY appointment_type_name ASC`,
                [user.role]
            )
        ]);

        const result = {
            active_provider_count: providerResult.rows.reduce(
                (total, row) => total + Number(row.count), 0
            ),
            providers_by_specialty: providerResult.rows.map(row => ({
                specialty: row.specialty,
                count: Number(row.count)
            })),
            active_appointment_type_count: typeResult.rows.filter(row => row.is_active).length,
            appointment_types: typeResult.rows.map(row => ({
                appointment_type_name: row.appointment_type_name,
                is_active: row.is_active,
                default_duration_minutes: row.default_duration_minutes,
                description: row.description
            }))
        };

        if (user.role === 'admin') {
            const [inactiveProviders, inactiveTypes] = await Promise.all([
                pool.query(
                    `SELECT COUNT(*)::int AS count
                     FROM provider_master
                     WHERE is_active = FALSE`
                ),
                pool.query(
                    `SELECT COUNT(*)::int AS count
                     FROM appointment_type_master
                     WHERE is_active = FALSE`
                )
            ]);

            result.inactive_provider_count =
                Number(inactiveProviders.rows[0]?.count || 0);
            result.inactive_appointment_type_count =
                Number(inactiveTypes.rows[0]?.count || 0);
        }

        return result;
    },

    // Combined read-only overview using the same authorization-aware summaries.
    async get_practice_overview(args, user) {

        if (!user || !['admin', 'doctor', 'nurse'].includes(user.role)) {
            throw new Error('Access denied. Authorized healthcare role required.');
        }

        const [patients, appointments, masterData] = await Promise.all([
            AI_AGENT_TOOL_HANDLERS.get_patient_summary({
                from_date: args.from_date,
                to_date: args.to_date
            }, user),
            AI_AGENT_TOOL_HANDLERS.get_appointment_summary({
                from_date: args.from_date,
                to_date: args.to_date
            }, user),
            AI_AGENT_TOOL_HANDLERS.get_master_data_summary({}, user)
        ]);

        return {
            patients,
            appointments,
            master_data: masterData
        };
    },
    // Tool 4: Get appointment by ID
	async get_appointment_by_id(args, user) {

        const appointmentId = Number(args.appointment_id);

        if (
            !Number.isSafeInteger(appointmentId) ||
            appointmentId <= 0 ||
            appointmentId > 2147483647
        ) {
            throw new Error('Invalid appointment ID');
        }

        const result = await pool.query(
            `SELECT
                a.appointment_id,
                a.patient_id,
                p.first_name,
                p.last_name,
                a.appointment_date,
                a.appointment_type,
                a.provider_name,
                a.status
             FROM appointments a
             INNER JOIN patients p
                ON p.patient_id = a.patient_id
             WHERE a.appointment_id = $1
             AND p.is_active = TRUE`,
            [appointmentId]
        );

        if (result.rows.length === 0) {
            return {
                found: false,
                message: `No appointment found with ID ${appointmentId}.`
            };
        }

        const appointment = result.rows[0];

        // Verify access to the patient linked to this appointment.
        if (!(await hasPatientAccess(user, appointment.patient_id))) {
            return {
                found: false,
                message: `No appointment found with ID ${appointmentId}.`
            };
        }

        return {
            found: true,
            ...appointment
        };
    
	
	}	


	
};


// ==========================================
// AI AGENT - SAFE TOOL ROUTER
// ==========================================

async function executeAIAgentTool(functionCall, user) {

    if (
        !functionCall ||
        typeof functionCall.name !== 'string'
    ) {
        throw new Error('Invalid AI tool request');
    }

    const handler = AI_AGENT_TOOL_HANDLERS[functionCall.name];

    if (!handler) {
        throw new Error('Requested AI tool is not authorized');
    }

    const args = functionCall.args || {};

    if (
        typeof args !== 'object' ||
        Array.isArray(args)
    ) {
        throw new Error('Invalid AI tool arguments');
    }

    return await handler(args, user);
}


////////////////////////////////////////////////////////////////////////////////////////////////////////////








////////////////////////////////////////////////////////////////////////////////////////////////////////////
// ==========================================
// GEMINI AI AGENT
// ==========================================

// Initialize Gemini client only once
let geminiClientPromise;

async function getGeminiClient() {

    if (!process.env.GEMINI_API_KEY) {
        throw new Error('GEMINI_API_KEY is not configured');
    }

    if (!geminiClientPromise) {
        geminiClientPromise = import('@google/genai')
            .then(({ GoogleGenAI }) => {
                return new GoogleGenAI({
                    apiKey: process.env.GEMINI_API_KEY
                });
            });
    }

    return geminiClientPromise;
}

////////////////////////////////////////////////////////////////////////////////////////////////////////////









////////////////////////////////////////////////////////////////////////////////////////////////////////////

// ==========================================
// GEMINI AI AGENT - OPTIMIZED SINGLE CALL
// ==========================================

// Deterministically route clear aggregate patient-summary requests.
function resolveAggregatePatientSummaryIntent(message) {
    const text = String(message || '').trim();

    const isIndividualPatientRequest =
        /\bpatient\s+(?:id|#)\s*#?\s*\d+\b/i.test(text) ||
        /\b(?:for|of)\s+(?:the\s+)?patient\s+[A-Za-z][A-Za-z'-]*(?:\s+[A-Za-z][A-Za-z'-]*)+\s*[?.!]*$/i.test(text) ||
        /\bpatient\s+(?:named\s+)?[A-Za-z][A-Za-z'-]*(?:\s+[A-Za-z][A-Za-z'-]*)+\s*[?.!]*$/i.test(text);

    const isAggregateRequest =
        /\b(?:aggregate|summary|statistics|stats|totals|counts)\b[\s\S]{0,60}\bpatients?\b/i.test(text) ||
        /\bpatients?\b[\s\S]{0,60}\b(?:summary|statistics|stats|totals|counts)\b/i.test(text) ||
        /\btotal\s+(?:number\s+of\s+)?active\s+patients\b/i.test(text) ||
        /\bnew\s+active\s+registrations\b/i.test(text);

    if (!isAggregateRequest || isIndividualPatientRequest) {
        return null;
    }

    const explicitDateRange = text.match(
        /\b(?:from\s+)?(\d{4}-\d{2}-\d{2})\s+(?:to|through|until)\s+(\d{4}-\d{2}-\d{2})\b/i
    );

    const yearMatch = text.match(/\b(?:19|20|21)\d{2}\b/);

    const args = {};

    if (explicitDateRange) {
        args.from_date = explicitDateRange[1];
        args.to_date = explicitDateRange[2];
    } else if (yearMatch) {
        const year = Number(yearMatch[0]);
        args.from_date = `${year}-01-01`;
        args.to_date = `${year}-12-31`;
    }

    return {
        functionCall: {
            name: 'get_patient_summary',
            args
        }
    };
}

async function runGeminiAIAgent(message, previousContents = [], user) {

    const aggregatePatientSummary =
        resolveAggregatePatientSummaryIntent(message);

    let functionCall = null

    const practiceWideRequest =
        /\bpractice[- ]wide\b|\bpractice\s+(?:overview|summary)\b/i.test(message);

    if (!functionCall && practiceWideRequest) {
        const explicitDateRange = message.match(
            /\b(?:from\s+)?(\d{4}-\d{2}-\d{2})\s+(?:to|through|until)\s+(\d{4}-\d{2}-\d{2})\b/i
        );

        const reportYear = new Date().getFullYear();

        functionCall = {
            name: 'get_practice_overview',
            args: explicitDateRange
                ? {
                    from_date: explicitDateRange[1],
                    to_date: explicitDateRange[2]
                }
                : {
                    from_date: reportYear + '-01-01',
                    to_date: reportYear + '-12-31'
                }
        };
    }

    if (!functionCall && aggregatePatientSummary) {
        functionCall = aggregatePatientSummary.functionCall;
    }

    let response = null;

    // Use Gemini only when deterministic routing does not apply.
    if (!functionCall) {
    const ai = await getGeminiClient();

    const model =
        process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';

    // Only one Gemini API call is made here.
    response = await ai.models.generateContent({

        model,

		contents: [
			...previousContents,
			{
				role: 'user',
				parts: [{ text: message }]
			}
		],


        config: {
            systemInstruction:
                'You are a healthcare application assistant. ' +
                'Use the available functions whenever patient, appointment, provider, ' +
                'appointment type, or practice-wide database information is requested. ' +
                'Use get_patient_summary for authorized patient totals and gender breakdowns. ' +
                'Use get_appointment_summary for appointment totals and breakdowns by status, ' +
                'provider, and appointment type within a requested date range. ' +
                'Use get_master_data_summary for active providers by specialty and appointment ' +
                'types with their active or inactive status and default durations. Use get_practice_overview for ' +
                'a combined practice-wide summary. Use list_providers when individual provider ' +
                'records are requested. Respect the authenticated user access restrictions ' +
                'enforced by each function. Never invent patient, appointment, provider, ' +
                'or practice statistics. Do not provide medical diagnoses or treatment ' +
                'instructions. Request only the minimum information needed to perform a lookup. ' +
                'For lists of records, use one line per record and separate fields with " | ". ' +
                'Include all relevant requested fields on each line, using concise labels where needed. ' +
                'Do not put each field on a separate line. Use a short heading followed by compact records. ' +
                'Use paragraphs only for explanations or guidance where paragraph formatting improves readability. ' +
                'For database questions, do not guess or manually invent records; use the appropriate function.',
            tools: [
                {
                    functionDeclarations:
                        AI_AGENT_TOOL_DECLARATIONS
                }
            ]
        }
    });

        functionCall = response.functionCalls?.[0];
    }

    // No tool requested: use Gemini's normal text response.
    if (!functionCall) {
        return response?.text || 'I could not generate a response.';
    }
    // Execute the authorized backend tool.
    const toolResult = await executeAIAgentTool(functionCall, user);

    // Format the result locally. No second Gemini call.
    switch (functionCall.name) {

        case 'list_providers': {

            if (toolResult.count === 0) {
                return 'No providers were found.';
            }

            return (
                `Found ${toolResult.count} provider(s):\n\n` +
                toolResult.providers.map(provider =>
                    `ID: ${provider.provider_id} | ${provider.provider_name} | ` +
                    `${provider.specialty || 'Not specified'} | ` +
                    `${provider.email || 'Not available'} | ` +
                    `${provider.phone || 'Not available'} | ` +
                    `${provider.is_active ? 'Active' : 'Inactive'}`
                ).join('\n')
            );
        }

        case 'search_inactive_patient_by_name': {

            if (toolResult.count === 0) {
                return 'No inactive patient found with that name.';
            }

            return (
                `Found ${toolResult.count} inactive patient(s):\n\n` +
                toolResult.patients.map(patient =>
                    `Patient ID: ${patient.patient_id}\n` +
                    `Name: ${patient.first_name} ${patient.last_name}\n` +
                    `Date of Birth: ${patient.date_of_birth || 'Not available'}\n` +
                    `Status: Inactive`
                ).join('\n\n')
            );
        }


        case 'list_inactive_patient_appointments': {

            if (!toolResult.found) {
                return toolResult.message;
            }

            if (toolResult.appointments.length === 0) {
                return (
                    `No historical appointments found for ` +
                    `${toolResult.patient_name} ` +
                    `(Patient ID: ${toolResult.patient_id}).`
                );
            }

            return (
                `Historical appointments for ${toolResult.patient_name} ` +
                `(Patient ID: ${toolResult.patient_id})\n` +
                `Total appointments: ${toolResult.count}\n\n` +

                toolResult.appointments.map(appointment =>
                    `Appointment ID: ${appointment.appointment_id}\n` +
                    `Date: ${appointment.appointment_date}\n` +
                    `Type: ${appointment.appointment_type}\n` +
                    `Provider: ${appointment.provider_name}\n` +
                    `Status: ${appointment.status}\n` +
                    `Reason: ${appointment.reason || 'Not specified'}\n` +
                    `Duration: ${appointment.duration_minutes || 'Not available'} minutes`
                ).join('\n\n')
            );
        }

        case 'search_patient_by_name': {

            if (toolResult.count === 0) {
                return 'No active patient found with that name.';
            }

            if (toolResult.count > 1) {
                return (
                    'Multiple active patients were found. ' +
                    'Please use a patient ID to identify the correct patient.\n\n' +
                    toolResult.patients.map(patient =>
                        `Patient ID: ${patient.patient_id} | ` +
                        `Name: ${patient.first_name} ${patient.last_name}`
                    ).join('\n')
                );
            }

            const patient = toolResult.patients[0];

            return (
                'Patient found successfully.\n\n' +
                `Patient ID: ${patient.patient_id}\n` +
                `Name: ${patient.first_name} ${patient.last_name}`
            );
        }


        case 'list_patient_appointments': {

            if (toolResult.appointments.length === 0) {
                return (
                    `No appointments found for ` +
                    `${toolResult.patient_name || 'this patient'}.`
                );
            }

            return (
                `Appointments for ${toolResult.patient_name} ` +
                `(Patient ID: ${toolResult.patient_id})\n\n` +

                toolResult.appointments.map(appointment =>
                    `Appointment ID: ${appointment.appointment_id}\n` +
                    `Date: ${appointment.appointment_date}\n` +
                    `Type: ${appointment.appointment_type}\n` +
                    `Provider: ${appointment.provider_name}\n` +
                    `Status: ${appointment.status}`
                ).join('\n\n')
            );
        }


        case 'get_patient_by_id': {

            if (!toolResult.found) {
                return toolResult.message;
            }

            return (
                'Patient found successfully.\n\n' +
                `Patient ID: ${toolResult.patient_id}\n` +
                `Name: ${toolResult.first_name} ${toolResult.last_name}`
            );
        }


        case 'get_appointment_by_id': {

            if (!toolResult.found) {
                return toolResult.message;
            }

            return (
                'Appointment found successfully.\n\n' +
                `Appointment ID: ${toolResult.appointment_id}\n` +
                `Patient ID: ${toolResult.patient_id}\n` +
                `Patient: ${toolResult.first_name} ${toolResult.last_name}\n` +
                `Date: ${toolResult.appointment_date}\n` +
                `Type: ${toolResult.appointment_type}\n` +
                `Provider: ${toolResult.provider_name}\n` +
                `Status: ${toolResult.status}`
            );
        }


        case 'get_patient_summary': {
            const breakdown = Array.isArray(toolResult.gender_breakdown)
                ? toolResult.gender_breakdown
                : [];

            const hasNewRegistrationCount =
                toolResult.new_active_patient_count !== null &&
                toolResult.new_active_patient_count !== undefined;

            const hasInactivePatientCount =
                toolResult.inactive_patient_count !== null &&
                toolResult.inactive_patient_count !== undefined &&
                Number.isFinite(Number(toolResult.inactive_patient_count));

            return (
                `Active patients: ${Number(toolResult.active_patient_count || 0)}\n` +
                (hasNewRegistrationCount
                    ? `New active registrations: ${Number(toolResult.new_active_patient_count)}\n`
                    : '') +
                `\nGender breakdown:\n` +
                (breakdown.length
                    ? breakdown.map(item =>
                        `- ${item.gender}: ${Number(item.count || 0)}`
                    ).join('\n')
                    : '- No active patients found.') +
                (hasInactivePatientCount
                    ? `\n\nInactive patients: ${Number(toolResult.inactive_patient_count)}`
                    : '')
            );
        }

        case 'get_appointment_summary': {
            const byStatus = Array.isArray(toolResult.by_status)
                ? toolResult.by_status
                : [];
            const byProvider = Array.isArray(toolResult.by_provider)
                ? toolResult.by_provider
                : [];
            const byType = Array.isArray(toolResult.by_appointment_type)
                ? toolResult.by_appointment_type
                : [];

            return (
                `Appointment summary: ${toolResult.from_date} through ${toolResult.to_date}\n` +
                `Status filter: ${toolResult.status_filter || 'All statuses'}\n` +
                `Total appointments: ${Number(toolResult.total_appointments || 0)}\n\n` +
                `By status:\n` +
                (byStatus.length
                    ? byStatus.map(item =>
                        `- ${item.status || 'Unknown'}: ${Number(item.count || 0)}`
                    ).join(' | ')
                    : '- No appointments found.') +
                `\n\nBy provider:\n` +
                (byProvider.length
                    ? byProvider.map(item =>
                        `- ${item.provider}: ${Number(item.count || 0)}`
                    ).join(' | ')
                    : '- No provider activity.') +
                `\n\nBy appointment type:\n` +
                (byType.length
                    ? byType.map(item =>
                        `- ${item.appointment_type}: ${Number(item.count || 0)}`
                    ).join(' | ')
                    : '- No appointment types found.')
            );
        }

        case 'get_master_data_summary': {
            const specialties = Array.isArray(toolResult.providers_by_specialty)
                ? toolResult.providers_by_specialty
                : [];
            const types = Array.isArray(toolResult.appointment_types)
                ? toolResult.appointment_types
                : [];

            const asksAppointmentTypes = /\bappointment\s+types?\b/i.test(message);
            const asksProviders = /\bproviders?\b|\bphysicians?\b|\bdoctors?\b|\bnurses?\b|\bspecialt(?:y|ies)\b/i.test(message);
            const isPracticeWide = /\bpractice[- ]wide\b|\bpractice\s+(?:overview|summary)\b/i.test(message);

            const showProviders = isPracticeWide || !asksAppointmentTypes || asksProviders;
            const showAppointmentTypes = isPracticeWide || !asksProviders || asksAppointmentTypes;

            const providerSummary =
                'Active providers: ' + Number(toolResult.active_provider_count || 0) + '\n\n' +
                'Providers by specialty:\n' +
                (specialties.length
                    ? specialties.map(item =>
                        '- ' + item.specialty + ': ' + Number(item.count || 0)
                    ).join(' | ')
                    : '- No active providers found.') +
                (Number.isFinite(Number(toolResult.inactive_provider_count))
                    ? '\nInactive providers: ' + Number(toolResult.inactive_provider_count)
                    : '');

            const appointmentTypeSummary =
                'Appointment types (' + types.length + '):\n' +
                (types.length
                    ? types.map(item =>
                        '- ' + (item.is_active ? 'Active' : 'Inactive') + ' | ' +
                        item.appointment_type_name + ' | ' +
                        (item.default_duration_minutes ?? 'Default duration not set') + ' minutes' +
                        (item.description ? ' | ' + item.description : '')
                    ).join('\n')
                    : '- No appointment types found.') +
                (Number.isFinite(Number(toolResult.inactive_appointment_type_count))
                    ? '\nInactive appointment types: ' + Number(toolResult.inactive_appointment_type_count)
                    : '');

            return [
                showProviders ? providerSummary : '',
                showAppointmentTypes ? appointmentTypeSummary : ''
            ].filter(Boolean).join('\n\n');
        }

        case 'get_practice_overview': {
            const patients = toolResult.patients || {};
            const appointments = toolResult.appointments || {};
            const master = toolResult.master_data || {};

            const patientBreakdown = Array.isArray(patients.gender_breakdown)
                ? patients.gender_breakdown
                : [];
            const appointmentStatuses = Array.isArray(appointments.by_status)
                ? appointments.by_status
                : [];
            const specialties = Array.isArray(master.providers_by_specialty)
                ? master.providers_by_specialty
                : [];
            const types = Array.isArray(master.appointment_types)
                ? master.appointment_types
                : [];

            const hasNewRegistrationCount =
                patients.new_active_patient_count !== null &&
                patients.new_active_patient_count !== undefined;

            const hasInactiveTotals =
                patients.inactive_patient_count !== null &&
                patients.inactive_patient_count !== undefined &&
                master.inactive_provider_count !== null &&
                master.inactive_provider_count !== undefined &&
                master.inactive_appointment_type_count !== null &&
                master.inactive_appointment_type_count !== undefined;

            return (
                `Practice overview\n` +
                `Appointment period: ${appointments.from_date || 'Not specified'} through ${appointments.to_date || 'Not specified'}\n\n` +
                `PATIENTS\n` +
                `Active patients: ${Number(patients.active_patient_count || 0)}\n` +
                (hasNewRegistrationCount
                    ? `New active registrations: ${Number(patients.new_active_patient_count)}\n`
                    : '') +
                (patientBreakdown.length
                    ? patientBreakdown.map(item =>
                        `- ${item.gender}: ${Number(item.count || 0)}`
                    ).join(' | ')
                    : '- No active patients found.') +
                (patients.inactive_patient_count !== null &&
                 patients.inactive_patient_count !== undefined
                    ? `\nInactive patients: ${Number(patients.inactive_patient_count)}`
                    : '') +
                `\n\nAPPOINTMENTS\n` +
                `Total appointments: ${Number(appointments.total_appointments || 0)}\n` +
                (appointmentStatuses.length
                    ? appointmentStatuses.map(item =>
                        `- ${item.status || 'Unknown'}: ${Number(item.count || 0)}`
                    ).join(' | ')
                    : '- No appointments found.') +
                `\n\nPROVIDERS\n` +
                `Active providers: ${Number(master.active_provider_count || 0)}\n` +
                (specialties.length
                    ? specialties.map(item =>
                        `- ${item.specialty}: ${Number(item.count || 0)}`
                    ).join(' | ')
                    : '- No active providers found.') +
                `\n\nAPPOINTMENT TYPES (${Number(master.active_appointment_type_count || 0)} active` +
                (master.inactive_appointment_type_count !== null &&
                 master.inactive_appointment_type_count !== undefined
                    ? `; ${Number(master.inactive_appointment_type_count)} inactive`
                    : '') +
                `)\n` +
                (types.length
                    ? types.map(item =>
                        `- ${item.is_active ? 'Active' : 'Inactive'} | ${item.appointment_type_name} | ` +
                        `${item.default_duration_minutes ?? 'Default duration not set'} minutes` +
                        (item.description ? ` | ${item.description}` : '')
                    ).join('\n')
                    : '- No appointment types found.') +
                (hasInactiveTotals
                    ? `\n\nADMINISTRATIVE INACTIVE TOTALS\n` +
                      `Patients: ${Number(patients.inactive_patient_count)} | Providers: ${Number(master.inactive_provider_count)} | Appointment types: ${Number(master.inactive_appointment_type_count)}`
                    : '')
            );
        }
        default:
            return 'The requested information was retrieved.';
    }
}


////////////////////////////////////////////////////////////////////////////////////////////////////////////




















// ==========================================
// AI CHAT API
// ==========================================


// ==========================================
// AI CONVERSATION CONCURRENCY PROTECTION
// ==========================================

const activeAIConversationRequests = new Set();

function preventConcurrentAIConversationRequests(req, res, next) {

    const conversationId = req.body?.conversation_id;

    // Requests without a conversation ID are not locked
    if (!conversationId || typeof conversationId !== 'string') {
        return next();
    }

    const conversationKey =
        `${req.user.user_id}:${conversationId}`;

    // Reject another active request for this conversation
    if (activeAIConversationRequests.has(conversationKey)) {
        return res.status(409).json({
            reply: 'Another request is currently processing this conversation. Please try again shortly.'
        });
    }

    activeAIConversationRequests.add(conversationKey);

    let released = false;

    function releaseConversationLock() {
        if (released) {
            return;
        }

        released = true;
        activeAIConversationRequests.delete(conversationKey);
    }

    // Release the lock when the response finishes or closes
    res.on('finish', releaseConversationLock);
    res.on('close', releaseConversationLock);

    next();
	//setTimeout(next, 10000);
}

// ==========================================



// ==========================================
// AI CONVERSATION AUDIT LOGGING
// ==========================================

function classifyAIAction(message) {
    const text = (message || '').toLowerCase();

    if (/\b(cancel|delete)\b.*\bappointment\b|\bappointment\b.*\b(cancel|delete)\b/.test(text)) {
        return 'APPOINTMENT_CANCELLATION';
    }

    if (
        /\b(reschedule|change|move|moved)\b.*\bappointment\b|\bappointment\b.*\b(reschedule|change|move|moved)\b/.test(text)
    ) {
        return 'APPOINTMENT_RESCHEDULE';
    }

    if (/\b(book|schedule|create)\b.*\bappointment\b/.test(text)) {
        return 'APPOINTMENT_BOOKING';
    }

    if (
        /\b(confirm|confirmed|complete|completed|no[\s-]?show|mark)\b.*\bappointment\b|\bappointment\b.*\b(confirm|confirmed|complete|completed|no[\s-]?show)\b/.test(text)
    ) {
        return 'APPOINTMENT_STATUS_UPDATE';
    }

    if (/\bappointments?\b/.test(text)) {
        return 'APPOINTMENT_LOOKUP';
    }

    if (/\bpatients?\b/.test(text)) {
        return 'PATIENT_LOOKUP';
    }

    return 'AI_CHAT';
}


function auditAIChatRequest(req, res, next) {
    req.aiAuditOutcome = null;






	const actionType = pendingAppointmentConfirmations.has(req.user.user_id)
		? 'APPOINTMENT_BOOKING'
		: pendingAppointmentCancellations.has(req.user.user_id)
			? 'APPOINTMENT_CANCELLATION'
			: pendingAppointmentReschedulings.has(req.user.user_id)
				? 'APPOINTMENT_RESCHEDULE'
				: pendingAppointmentStatusUpdates.has(req.user.user_id)
					? 'APPOINTMENT_STATUS_UPDATE'
					: classifyAIAction(req.body?.message);
				
				


    res.on('finish', () => {

        const statusCode = res.statusCode;

        let auditStatus = 'RESPONSE_2XX';

		if (statusCode >= 500) {
			auditStatus = 'ERROR_5XX';

			if (req.aiAuditOutcome === null) {
				req.aiAuditOutcome = 'FAILED';
			}

		} else if (statusCode >= 400) {
			auditStatus = 'REJECTED_4XX';

			if (req.aiAuditOutcome === null) {
				req.aiAuditOutcome = 'FAILED';
			}
		}

        const conversationId =
            typeof req.body?.conversation_id === 'string' &&
            /^[a-zA-Z0-9_-]{1,100}$/.test(req.body.conversation_id)
                ? req.body.conversation_id
                : null;


		console.log('[AI AUDIT DEBUG - FINISH]', {
			conversation_id: conversationId,
			action_type: actionType,
			outcome: req.aiAuditOutcome
		});

        pool.query(
            `INSERT INTO ai_audit_logs
                (
                    user_id,
                    user_role,
                    action_type,
                    conversation_id,
                    status,
                    business_outcome,
                    details
                )
              VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
            [
                req.user.user_id,
                req.user.role,
                actionType,
                conversationId,
                auditStatus,
                req.aiAuditOutcome,
                JSON.stringify({
                    http_status: statusCode
                })
            ]
        ).catch(error => {
            console.error('[AI AUDIT LOG ERROR]', error.message);
        });
    });

    next();
}

// ==========================================


app.post(
    '/api/ai/chat',
    authenticateToken,
    authorizeRoles('admin', 'doctor', 'nurse'),
    auditAIChatRequest,
    preventConcurrentAIConversationRequests,
    async (req, res) => {

        try {            
			
			const { message, conversation_id } = req.body;

			// Validate optional conversation ID
			if (
				conversation_id !== undefined &&
				(
					typeof conversation_id !== 'string' ||
					!/^[a-zA-Z0-9_-]{1,100}$/.test(conversation_id)
				)
			) {
				return res.status(400).json({
					error: 'Invalid conversation_id'
				});
			}

            // Validate message
            if (typeof message !== 'string' || !message.trim()) {
                return res.status(400).json({
                    error: 'Message is required'
                });
            }

            if (message.length > 2000) {
                return res.status(400).json({
                    error: 'Message cannot exceed 2000 characters'
                });
            }



			// ==========================================
			// AI APPOINTMENT CREATION - 15 MINUTE TIMEOUT
			// ==========================================

			const existingPendingBooking =
				pendingAppointmentConfirmations.get(req.user.user_id);

			if (existingPendingBooking) {

				const now = Date.now();

				const lastActivity =
					existingPendingBooking.last_activity_at || now;

				const inactivityLimit = AI_CONVERSATION_TIMEOUT_MS;
				//const inactivityLimit = 30 * 1000;

				if (now - lastActivity > inactivityLimit) {

					req.aiAuditOutcome = 'FAILED';

					pendingAppointmentConfirmations.delete(req.user.user_id);

					return res.status(410).json({
						reply: 'Your appointment booking session expired due to inactivity. Please start a new booking.'
					});
				}

				// Refresh inactivity timer
				existingPendingBooking.last_activity_at = now;
			}





			// ==========================================
			// MUTUAL EXCLUSION - BOOKING PENDING -> RESCHEDULING
			// ==========================================

			const pendingBookingRescheduleAttempt = message.match(
				/^\s*(?:reschedule|change|move)\s+appointment\s+(?:id\s*)?#?(\d+)\b/i
			);

			if (
				pendingBookingRescheduleAttempt &&
				pendingAppointmentConfirmations.has(req.user.user_id)
			) {
				return res.json({
					reply: 'You already have an appointment booking in progress. Please complete or decline that confirmation before starting a rescheduling.'
				});
			}

 

			// ==========================================
			// AI APPOINTMENT STATUS UPDATE - START
			// ==========================================

			const pendingStatusUpdate =
				pendingAppointmentStatusUpdates.get(req.user.user_id);

			// Handle an existing pending status update
			if (pendingStatusUpdate) {

				const now = Date.now();
				const inactivityLimit = AI_CONVERSATION_TIMEOUT_MS;

				if (now - pendingStatusUpdate.last_activity_at > inactivityLimit) {

					req.aiAuditOutcome = 'FAILED';

					pendingAppointmentStatusUpdates.delete(req.user.user_id);

					return res.status(410).json({
						reply: 'Your appointment status update session expired. No changes were made. Please start again.'
					});
				}

				pendingStatusUpdate.last_activity_at = now;

				const confirmation = message.trim().toLowerCase();


				if (/^no[!.]*$/.test(confirmation)) {

					req.aiAuditOutcome = 'DECLINED';

					pendingAppointmentStatusUpdates.delete(req.user.user_id);

					return res.json({
						reply: 'Appointment status update declined. The appointment remains unchanged.'
					});
				}
				
				if (/^yes[!.]*$/.test(confirmation)) {

					req.aiAuditOutcome = 'FAILED';

					// Verify appointment still has its original status

					const currentAppointment = await pool.query(
						`SELECT a.status, a.patient_id
						 FROM appointments a
						 INNER JOIN patients p
							ON p.patient_id = a.patient_id
						 WHERE a.appointment_id = $1
						 AND p.is_active = TRUE`,
						[pendingStatusUpdate.appointment_id]
					);

					if (
						currentAppointment.rows.length === 0 ||
						currentAppointment.rows[0].status !== pendingStatusUpdate.original_status
					) {

						req.aiAuditOutcome = 'FAILED';

						pendingAppointmentStatusUpdates.delete(req.user.user_id);

						return res.status(409).json({
							reply: 'The appointment was not updated because it is no longer available or its status has changed. Please check the appointment again.'
						});
					}


					// Recheck patient access immediately before updating appointment status
					if (
						!(await hasPatientAccess(
							req.user,
							currentAppointment.rows[0].patient_id
						))
					) {
						req.aiAuditOutcome = 'FAILED';

						pendingAppointmentStatusUpdates.delete(req.user.user_id);

						return res.status(404).json({
							reply: 'The appointment could not be found or is no longer accessible.'
						});
					}


					const result = await updateAppointmentStatusRecord({
    appointment_id: pendingStatusUpdate.appointment_id,
    status: pendingStatusUpdate.new_status,
    actor: req.user
});

					pendingAppointmentStatusUpdates.delete(req.user.user_id);

					if (result.statusCode !== 200) {
						
						req.aiAuditOutcome = 'FAILED';

						return res.status(result.statusCode).json({
							reply: result.body.message ||
								result.body.error ||
								'The appointment status could not be updated.'
						});
					}

					req.aiAuditOutcome = 'COMPLETED';

					return res.json({
						reply: `Appointment ${result.body.appointment.appointment_id} status has been successfully updated to ${result.body.appointment.status}.`,
						appointment: result.body.appointment
					});
				}

				return res.json({
					reply: 'Please reply YES to confirm the appointment status update or NO to decline it.'
				});
			}


			// Recognize appointment status update requests

			let statusUpdateMatch = message.match(
				/^\s*(confirm|complete)\s+appointment\s+(?:id\s*)?#?(\d+)\s*[?.!]*$/i
			);

			let requestedStatus = null;
			let appointmentIdText = null;

			if (statusUpdateMatch) {

				appointmentIdText = statusUpdateMatch[2];

				requestedStatus =
					statusUpdateMatch[1].toLowerCase() === 'confirm'
						? 'CONFIRMED'
						: 'COMPLETED';

			} else {

				statusUpdateMatch = message.match(
					/^\s*mark\s+appointment\s+(?:id\s*)?#?(\d+)\s+as\s+(confirmed|completed|no[\s-]?show)\s*[?.!]*$/i
				);

				if (statusUpdateMatch) {

					appointmentIdText = statusUpdateMatch[1];
					
					const requestedText = statusUpdateMatch[2]
						.toLowerCase()
						.replace(/[\s-]/g, '');

					requestedStatus =
						requestedText === 'noshow'
							? 'NO_SHOW'
							: requestedText.toUpperCase();
										
				}
			}


			if (statusUpdateMatch) {

				// Prevent overlapping pending operations

				if (
					pendingAppointmentConfirmations.has(req.user.user_id) ||
					pendingAppointmentCancellations.has(req.user.user_id) ||
					pendingAppointmentReschedulings.has(req.user.user_id)
				) {
					return res.json({
						reply: 'You already have another appointment operation awaiting confirmation. Please complete or decline that operation before starting a status update.'
					});
				}

				const appointmentId = Number(appointmentIdText);

				if (
					!Number.isSafeInteger(appointmentId) ||
					appointmentId <= 0 ||
					appointmentId > 2147483647
				) {
					req.aiAuditOutcome = 'FAILED';

					return res.status(400).json({
						reply: 'Please provide a valid appointment ID.'
					});
				}

				const result = await pool.query(
					`SELECT
						a.appointment_id,
						a.patient_id,
						p.first_name,
						p.last_name,
						a.provider_name,
						a.appointment_date,
						a.appointment_type,
						a.status
					 FROM appointments a
					 INNER JOIN patients p
						ON p.patient_id = a.patient_id
					 WHERE a.appointment_id = $1
					 AND p.is_active = TRUE`,
					[appointmentId]
				);

				if (result.rows.length === 0) {
					req.aiAuditOutcome = 'FAILED';

					return res.status(404).json({
						reply: `No appointment found with ID ${appointmentId}.`
					});
				}

				const appointment = result.rows[0];

				// Verify the user has access to the patient linked to this appointment
				if (!(await hasPatientAccess(req.user, appointment.patient_id))) {
					req.aiAuditOutcome = 'FAILED';

					return res.status(404).json({
						reply: `No appointment found with ID ${appointmentId}.`
					});
				}

				const allowedTransitions = {
					SCHEDULED: ['CONFIRMED', 'COMPLETED', 'NO_SHOW'],
					CONFIRMED: ['COMPLETED', 'NO_SHOW']
				};

				



				if (
					!allowedTransitions[appointment.status] ||
					!allowedTransitions[appointment.status].includes(requestedStatus)
				) {
					req.aiAuditOutcome = 'FAILED';

					return res.status(409).json({
						reply: `Appointment ${appointmentId} cannot be changed from ${appointment.status} to ${requestedStatus}.`
					});
				}


				pendingAppointmentStatusUpdates.set(req.user.user_id, {
					appointment_id: appointment.appointment_id,
					original_status: appointment.status,
					new_status: requestedStatus,
					last_activity_at: Date.now()
				});

				req.aiAuditOutcome = 'PENDING';

				return res.json({
					reply:
						'Please review the requested appointment status update:\n\n' +
						`Appointment ID: ${appointment.appointment_id}\n` +
						`Patient: ${appointment.first_name} ${appointment.last_name}\n` +
						`Provider: ${appointment.provider_name}\n` +
						`Date and time: ${appointment.appointment_date}\n` +
						`Appointment type: ${appointment.appointment_type}\n` +
						`Current status: ${appointment.status}\n` +
						`Requested status: ${requestedStatus}\n\n` +
						'Do you want to confirm this status update? Reply YES to confirm or NO to decline.'
				});
			}

			// ==========================================
			// AI APPOINTMENT STATUS UPDATE - END
			// ==========================================
 

			// ==========================================
			// AI APPOINTMENT CANCELLATION - START
			// ==========================================

			const cancelAppointmentMatch = message.match(
				/^\s*(?:cancel|cancellation\s+request\s+for)\s+appointment\s+(?:id\s*)?#?(\d+)\s*[?.!]*$/i
			);



			if (cancelAppointmentMatch) {
				
				// Prevent a second cancellation while cancellation is pending
				if (pendingAppointmentCancellations.has(req.user.user_id)) {
					return res.json({
						reply: 'You already have an appointment cancellation awaiting confirmation. Please complete or decline that confirmation before starting another cancellation.'
					});
				}
								
				

				// Prevent cancellation while appointment rescheduling is pending
				if (pendingAppointmentReschedulings.has(req.user.user_id)) {
					return res.json({
						reply: 'You already have an appointment rescheduling in progress. Please complete or decline that confirmation before starting a cancellation.'
					});
				}


				// Prevent cancellation while appointment status update is pending
				if (pendingAppointmentStatusUpdates.has(req.user.user_id)) {
						return res.json({
								reply: 'You already have an appointment status update awaiting confirmation. Please complete or decline that update before starting a cancellation.'
						});
				}


				// Prevent cancellation while appointment booking is pending
				if (pendingAppointmentConfirmations.has(req.user.user_id)) {
						return res.json({
								reply: 'You already have an appointment booking in progress. Please complete or decline that confirmation before starting a cancellation.'
						});
				}
				
				
				
				
				

				const appointmentId = Number(cancelAppointmentMatch[1]);


				if (
					!Number.isSafeInteger(appointmentId) ||
					appointmentId <= 0 ||
					appointmentId > 2147483647
				) {
					return res.json({
						reply: 'Please provide a valid appointment ID.'
					});
				}

				const result = await pool.query(
					`SELECT
						a.appointment_id,
						a.patient_id,
						p.first_name,
						p.last_name,
						a.provider_name,
						a.appointment_date,
						a.appointment_type,
						a.status
					 FROM appointments a
					 INNER JOIN patients p
						ON p.patient_id = a.patient_id
					 WHERE a.appointment_id = $1
					 AND p.is_active = TRUE`,
					[appointmentId]
				);

				if (result.rows.length === 0) {
					return res.json({
						reply: `No appointment found with ID ${appointmentId}.`
					});
				}

				const appointment = result.rows[0];

				// Verify the user has access to the patient linked to this appointment
				if (!(await hasPatientAccess(req.user, appointment.patient_id))) {
					req.aiAuditOutcome = 'FAILED';

					return res.status(404).json({
						reply: `No appointment found with ID ${appointmentId}.`
					});
				}

				if (!['SCHEDULED', 'CONFIRMED'].includes(appointment.status)) {
					return res.json({
						reply: `Appointment ${appointmentId} cannot be cancelled because its current status is ${appointment.status}.`
					});
				}

				pendingAppointmentCancellations.set(req.user.user_id, {
					appointment_id: appointment.appointment_id,
					last_activity_at: Date.now()
				});

				return res.json({
					reply:
						'Please review the appointment before cancellation:\n\n' +
						`Appointment ID: ${appointment.appointment_id}\n` +
						`Patient: ${appointment.first_name} ${appointment.last_name}\n` +
						`Provider: ${appointment.provider_name}\n` +
						`Date and time: ${appointment.appointment_date}\n` +
						`Appointment type: ${appointment.appointment_type}\n` +
						`Current status: ${appointment.status}\n\n` +
						'Are you sure you want to cancel this appointment? Reply YES to confirm or NO to keep it.'
				});
			}



			// ==========================================
			// AI APPOINTMENT CANCELLATION - CONFIRMATION
			// ==========================================

			const pendingCancellation =
					pendingAppointmentCancellations.get(req.user.user_id);

			if (pendingCancellation) {

					const now = Date.now();
					const inactivityLimit = AI_CONVERSATION_TIMEOUT_MS;
					//const inactivityLimit = 1 * 60 * 1000;

					if (
						now - pendingCancellation.last_activity_at >
						inactivityLimit
					) {
						req.aiAuditOutcome = 'FAILED';

						pendingAppointmentCancellations.delete(
							req.user.user_id
						);

						return res.status(410).json({
							reply: 'Your appointment cancellation session expired. No appointment was cancelled. Please start again.'
						});
					}

					pendingCancellation.last_activity_at = now;

					const confirmation = message.trim().toLowerCase();

					// User confirms cancellation
					if (/^yes[!.]*$/.test(confirmation)) {

							// Recheck patient access immediately before cancelling the appointment
							const currentAppointment = await pool.query(
								`SELECT patient_id
								 FROM appointments
								 WHERE appointment_id = $1`,
								[pendingCancellation.appointment_id]
							);

							if (
								currentAppointment.rows.length === 0 ||
								!(await hasPatientAccess(
									req.user,
									currentAppointment.rows[0].patient_id
								))
							) {
								req.aiAuditOutcome = 'FAILED';

								pendingAppointmentCancellations.delete(req.user.user_id);

								return res.status(404).json({
									reply: 'The appointment could not be found or is no longer accessible.'
								});
							}


							req.aiAuditOutcome = 'FAILED';
							const result = await cancelAppointmentRecord({
    appointment_id: pendingCancellation.appointment_id,
    actor: req.user
});

							pendingAppointmentCancellations.delete(req.user.user_id);

							if (result.statusCode !== 200) {
								req.aiAuditOutcome = 'FAILED';

								return res.status(result.statusCode).json({
									reply: result.body.message ||
										result.body.error ||
										'The appointment could not be cancelled. Please try again.'
								});
							}

							req.aiAuditOutcome = 'COMPLETED';
							return res.json({
								reply: `Appointment ${result.body.appointment.appointment_id} has been cancelled successfully. The appointment record has been preserved for audit history.`,
								appointment: result.body.appointment
							});

					}

					// User declines cancellation
					if (/^no[!.]*$/.test(confirmation)) {
							req.aiAuditOutcome = 'DECLINED';
							pendingAppointmentCancellations.delete(
									req.user.user_id
							);

							return res.json({
									reply: 'Appointment cancellation declined. The appointment remains unchanged.'
							});
					}

					


					// Block new rescheduling requests while cancellation is pending
					const rescheduleRequestWhileCancellationPending = message.match(
						/^\s*(?:reschedule|change|move)\s+appointment\s+(?:id\s*)?#?(\d+)\s*[?.!]*$/i
					);

					if (rescheduleRequestWhileCancellationPending) {
						return res.json({
							reply: 'You already have an appointment cancellation awaiting confirmation. Please complete or decline that confirmation before starting a rescheduling.'
						});
					}
					
					
					// Block new booking requests while cancellation is pending
					const bookingRequestWhileCancellationPending = message.match(
							/^\s*(?:book|schedule|create)\s+(?:an?\s+)?appointment\s+for\s+([A-Za-z][A-Za-z'-]*)\s+([A-Za-z][A-Za-z'-]*)\s*[?.!]*$/i
					);

					if (bookingRequestWhileCancellationPending) {
							return res.json({
									reply: 'You already have an appointment cancellation awaiting confirmation. Please complete or decline that confirmation before starting a new booking.'
							});
					}

					// Any other response
					return res.json({
							reply: 'Please reply YES to confirm cancellation or NO to keep the appointment.'
					});
						
					
			}




			// ==========================================
			// AI APPOINTMENT RESCHEDULING - START
			// ==========================================

			const rescheduleAppointmentMatch = message.match(
				/^\s*(?:reschedule|change|move)\s+appointment\s+(?:id\s*)?#?(\d+)\b/i
			);


			if (rescheduleAppointmentMatch) {

				// Prevent rescheduling while booking is pending
				if (pendingAppointmentConfirmations.has(req.user.user_id)) {
					return res.json({
						reply: 'You already have an appointment booking in progress. Please complete or decline that booking before starting a rescheduling.'
					});
				}

				// Prevent multiple simultaneous rescheduling sessions
				if (pendingAppointmentReschedulings.has(req.user.user_id)) {
					return res.json({
						reply: 'You already have an appointment rescheduling in progress. Please complete or decline it first.'
					});
				}


				// Prevent rescheduling while appointment status update is pending
				if (pendingAppointmentStatusUpdates.has(req.user.user_id)) {
						return res.json({
								reply: 'You already have an appointment status update awaiting confirmation. Please complete or decline that update before starting a rescheduling.'
						});
				}


				const appointmentId = Number(rescheduleAppointmentMatch[1]);

				if (
					!Number.isSafeInteger(appointmentId) ||
					appointmentId <= 0 ||
					appointmentId > 2147483647
				) {
					return res.json({
						reply: 'Please provide a valid appointment ID.'
					});
				}

				const result = await pool.query(
					`SELECT
						a.appointment_id,
						a.patient_id,
                                            a.provider_id,
						p.first_name,
						p.last_name,
						a.provider_name,
						a.appointment_date,
						a.appointment_type,
						a.status
					 FROM appointments a
					 INNER JOIN patients p
						ON p.patient_id = a.patient_id
					 WHERE a.appointment_id = $1
					 AND p.is_active = TRUE`,
					[appointmentId]
				);

				if (result.rows.length === 0) {
					return res.json({
						reply: `No appointment found with ID ${appointmentId}.`
					});
				}

				const appointment = result.rows[0];
				
				// Verify the user has access to the patient linked to this appointment
				if (!(await hasPatientAccess(req.user, appointment.patient_id))) {
					req.aiAuditOutcome = 'FAILED';

					return res.status(404).json({
						reply: `No appointment found with ID ${appointmentId}.`
					});
				}

				if (!['SCHEDULED', 'CONFIRMED'].includes(appointment.status)) {
					return res.json({
						reply: `Appointment ${appointmentId} cannot be rescheduled because its current status is ${appointment.status}.`
					});
				}

				pendingAppointmentReschedulings.set(req.user.user_id, {
					appointment_id: appointment.appointment_id,
					patient_id: appointment.patient_id,
					provider_id: appointment.provider_id,
					patient_name: `${appointment.first_name} ${appointment.last_name}`,
					provider_name: appointment.provider_name,
					appointment_type: appointment.appointment_type,
					old_appointment_date: appointment.appointment_date,
					new_appointment_date: null,
					last_activity_at: Date.now()
				});

				//console.log('RESCHEDULE START PID:', process.pid);

				return res.json({
					reply:
						'I found the appointment:\n\n' +
						`Appointment ID: ${appointment.appointment_id}\n` +
						`Patient: ${appointment.first_name} ${appointment.last_name}\n` +
						`Provider: ${appointment.provider_name}\n` +
						`Current date and time: ${appointment.appointment_date}\n` +
						`Appointment type: ${appointment.appointment_type}\n\n` +
						'What new date and time would you like? Please use YYYY-MM-DD HH:MM format.'
				});
			}







			// ==========================================
			// AI APPOINTMENT RESCHEDULING - DATE INPUT
			// ==========================================

			const pendingRescheduling =
				pendingAppointmentReschedulings.get(req.user.user_id);


			//console.log('RESCHEDULE DEBUG:', {
			//	process_id: process.pid,
			//	user_id: req.user.user_id,
			//	hasPendingRescheduling: pendingAppointmentReschedulings.has(req.user.user_id),
			//	pendingUserIds: [...pendingAppointmentReschedulings.keys()]
			//});


			if (pendingRescheduling) {

				const now = Date.now();
				const inactivityLimit = AI_CONVERSATION_TIMEOUT_MS;
				//const inactivityLimit = 1 * 60 * 1000;

				if (now - pendingRescheduling.last_activity_at > inactivityLimit) {

					req.aiAuditOutcome = 'FAILED';

					pendingAppointmentReschedulings.delete(req.user.user_id);

					return res.status(410).json({
						reply: 'Your appointment rescheduling session expired. The original appointment remains unchanged. Please start again.'
					});
				}

				pendingRescheduling.last_activity_at = now;

				const rescheduleResponse = message.trim().toLowerCase();
				



				// Prevent starting a new booking while rescheduling is pending
				const bookingRequestDuringRescheduling = message.match(
						/^\s*(?:book|schedule|create)\s+(?:an?\s+)?appointment\s+for\s+([A-Za-z][A-Za-z'-]*)\s+([A-Za-z][A-Za-z'-]*)\s*[?.!]*$/i
				);

				if (bookingRequestDuringRescheduling) {
						return res.json({
								reply: 'You already have an appointment rescheduling in progress. Please complete or decline that confirmation before starting a new booking.'
						});
				}


				// User declines rescheduling
				if (/^no[!.]*$/.test(rescheduleResponse)) {

					req.aiAuditOutcome = 'DECLINED';

					pendingAppointmentReschedulings.delete(req.user.user_id);

					return res.json({
						reply: 'Appointment rescheduling cancelled. The original appointment remains unchanged.'
					});
				}




				// User confirms rescheduling
				if (/^yes[!.]*$/.test(rescheduleResponse)) {

					req.aiAuditOutcome = 'FAILED';

					if (!pendingRescheduling.new_appointment_date) {
						return res.json({
							reply: 'Please provide the new appointment date and time first, using YYYY-MM-DD HH:MM format.'
						});
					}

					// Recheck that the proposed appointment is still in the future
					const proposedTimestamp = new Date(
						pendingRescheduling.new_appointment_date.replace(' ', 'T')
					).getTime();

					if (
						!Number.isFinite(proposedTimestamp) ||
						proposedTimestamp <= Date.now()
					) {
						pendingRescheduling.new_appointment_date = null;

						return res.json({
							reply: 'The proposed appointment date and time must still be in the future. Please provide another date and time.'
						});
					}

					// Check for an existing appointment at the proposed date and time
					const duplicateAppointment = await pool.query(
						`SELECT appointment_id
						 FROM appointments
						 WHERE patient_id = $1
						 AND provider_id = $2
						 AND appointment_date = $3::timestamp
						 AND status <> 'CANCELLED'
						 AND appointment_id <> $4
						 LIMIT 1`,
						[
							pendingRescheduling.patient_id,
							pendingRescheduling.provider_id,
							pendingRescheduling.new_appointment_date,
							pendingRescheduling.appointment_id
						]
					);

					if (duplicateAppointment.rows.length > 0) {

						pendingRescheduling.new_appointment_date = null;

						return res.json({
							reply:
								`Another appointment (ID ${duplicateAppointment.rows[0].appointment_id}) already exists for this patient with the same provider at that date and time.\n\n` +
								'Please provide a different date and time.'
						});
					}



					// Reschedule appointment using shared helper

					// Recheck patient access immediately before rescheduling
					const currentAppointment = await pool.query(
						`SELECT patient_id
						 FROM appointments
						 WHERE appointment_id = $1`,
						[pendingRescheduling.appointment_id]
					);

					if (
						currentAppointment.rows.length === 0 ||
						!(await hasPatientAccess(
							req.user,
							currentAppointment.rows[0].patient_id
						))
					) {
						req.aiAuditOutcome = 'FAILED';

						pendingAppointmentReschedulings.delete(req.user.user_id);

						return res.status(404).json({
							reply: 'The appointment could not be found or is no longer accessible.'
						});
					}

					const rescheduleResult =
						await rescheduleAppointmentRecord({
    appointment_id: pendingRescheduling.appointment_id,
    appointment_date: pendingRescheduling.new_appointment_date,
    actor: req.user
});

					pendingAppointmentReschedulings.delete(
						req.user.user_id
					);

					if (rescheduleResult.statusCode !== 200) {

						req.aiAuditOutcome = 'FAILED';

						return res.status(rescheduleResult.statusCode).json({
							reply:
								rescheduleResult.body.message ||
								rescheduleResult.body.error ||
								'The appointment could not be rescheduled. The original appointment was not changed.'
						});
					}

					const updatedAppointment =
						rescheduleResult.body.appointment;


					req.aiAuditOutcome = 'COMPLETED';

					return res.json({
						reply:
							`Appointment ${updatedAppointment.appointment_id} has been successfully rescheduled.\n\n` +
							`New date and time: ${updatedAppointment.appointment_date}\n` +
							`Provider: ${updatedAppointment.provider_name}\n` +
							`Appointment type: ${updatedAppointment.appointment_type}\n` +
							`Status: ${updatedAppointment.status}`,
						appointment: updatedAppointment
					});



				}




				// Handle invalid confirmation responses after a proposed date is entered
				if (
					pendingRescheduling.new_appointment_date &&
					!/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}$/.test(message.trim())
				) {
					return res.json({
						reply: 'Invalid confirmation. Please reply YES to confirm rescheduling or NO to keep the original appointment.'
					});
				}



				// Validate replacement date and time
				const rescheduleDateTimeMatch = message.trim().match(
					/^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})$/
				);

				if (!rescheduleDateTimeMatch) {
					return res.json({
						reply: 'Invalid format. Please use YYYY-MM-DD HH:MM, for example 2026-12-22 11:00. Reply NO to cancel rescheduling.'
					});
				}

				const year = Number(rescheduleDateTimeMatch[1]);
				const month = Number(rescheduleDateTimeMatch[2]);
				const day = Number(rescheduleDateTimeMatch[3]);
				const hour = Number(rescheduleDateTimeMatch[4]);
				const minute = Number(rescheduleDateTimeMatch[5]);

				const newAppointmentDate = new Date(
					year,
					month - 1,
					day,
					hour,
					minute
				);

				if (
					newAppointmentDate.getFullYear() !== year ||
					newAppointmentDate.getMonth() !== month - 1 ||
					newAppointmentDate.getDate() !== day ||
					newAppointmentDate.getHours() !== hour ||
					newAppointmentDate.getMinutes() !== minute
				) {
					return res.json({
						reply: 'That is not a valid calendar date or time. Please try again.'
					});
				}

				if (newAppointmentDate.getTime() <= Date.now()) {
					return res.json({
						reply: 'The new appointment date and time must be in the future. Please provide another date and time.'
					});
				}




				// Check for duplicate appointment before asking for confirmation
				const proposedAppointmentDate =
					`${rescheduleDateTimeMatch[1]}-${rescheduleDateTimeMatch[2]}-${rescheduleDateTimeMatch[3]} ${rescheduleDateTimeMatch[4]}:${rescheduleDateTimeMatch[5]}:00`;

				const duplicateAppointment = await pool.query(
					`SELECT appointment_id
					 FROM appointments
					 WHERE patient_id = $1
					 AND provider_id = $2
					 AND appointment_date = $3::timestamp
					 AND status <> 'CANCELLED'
					 AND appointment_id <> $4
					 LIMIT 1`,
					[
						pendingRescheduling.patient_id,
						pendingRescheduling.provider_id,
						proposedAppointmentDate,
						pendingRescheduling.appointment_id
					]
				);

				if (duplicateAppointment.rows.length > 0) {
					pendingRescheduling.new_appointment_date = null;

					return res.json({
						reply:
							`Another appointment (ID ${duplicateAppointment.rows[0].appointment_id}) already exists for this patient with the same provider at that date and time.\n\n` +
							'Please provide a different date and time.'
					});
				}



				pendingRescheduling.new_appointment_date =
					`${rescheduleDateTimeMatch[1]}-${rescheduleDateTimeMatch[2]}-${rescheduleDateTimeMatch[3]} ${rescheduleDateTimeMatch[4]}:${rescheduleDateTimeMatch[5]}:00`;

				req.aiAuditOutcome = 'PENDING';

				return res.json({
					reply:
						'Please review the proposed appointment change:\n\n' +
						`Appointment ID: ${pendingRescheduling.appointment_id}\n` +
						`Patient: ${pendingRescheduling.patient_name}\n` +
						`Provider: ${pendingRescheduling.provider_name}\n` +
						`Current date and time: ${pendingRescheduling.old_appointment_date}\n` +
						`New date and time: ${pendingRescheduling.new_appointment_date}\n\n` +
						'Do you want to confirm this rescheduling? Reply YES to confirm or NO to keep the original appointment.'
				});
			}



			// ==========================================
			// AI APPOINTMENT CREATION - START BOOKING
			// ==========================================

			const startAppointmentMatch = message.match(
				/^\s*(?:book|schedule|create)\s+(?:an?\s+)?appointment\s+for\s+([A-Za-z][A-Za-z'-]*)\s+([A-Za-z][A-Za-z'-]*)\s*[?.!]*$/i
			);


			if (startAppointmentMatch) {

				// Prevent booking while appointment rescheduling is pending
				if (pendingAppointmentReschedulings.has(req.user.user_id)) {
					return res.json({
						reply: 'You already have an appointment rescheduling in progress. Please complete or decline that confirmation before starting a new booking.'
					});
				}


				// Prevent booking while appointment cancellation is pending
				if (pendingAppointmentCancellations.has(req.user.user_id)) {
						return res.json({
								reply: 'You already have an appointment cancellation awaiting confirmation. Please complete or decline that confirmation before starting a new booking.'
						});
				}



				// Prevent booking while appointment status update is pending
				if (pendingAppointmentStatusUpdates.has(req.user.user_id)) {
						return res.json({
								reply: 'You already have an appointment status update awaiting confirmation. Please complete or decline that update before starting a new booking.'
						});
				}


				const firstName = startAppointmentMatch[1];
				const lastName = startAppointmentMatch[2];


				let patients = await getPatientByNameForAI(
					firstName,
					lastName
				);

				// Filter patients based on the user's access permissions
				const accessiblePatients = [];

				for (const patient of patients) {
					if (await hasPatientAccess(req.user, patient.patient_id)) {
						accessiblePatients.push(patient);
					}
				}

				patients = accessiblePatients;

				if (patients.length === 0) {
					req.aiAuditOutcome = 'FAILED';

					return res.json({
						reply: `No active patient found with name ${firstName} ${lastName}.`
					});
				}

				if (patients.length > 1) {
					return res.json({
						reply: 'Multiple active patients found with that name. Please provide the patient ID.'
					});
				}

				const patient = patients[0];

				pendingAppointmentConfirmations.set(
					req.user.user_id,					
					{
						patient_id: patient.patient_id,
						patient_name: `${patient.first_name} ${patient.last_name}`,
						appointment_type: null,
						provider_id: null,
                                                provider_name: null,
						appointment_date: null,
						reason: null,
						last_activity_at: Date.now()
					}
										
				);

				return res.json({
					reply: `I found ${patient.first_name} ${patient.last_name}. What type of appointment would you like to schedule?`
				});
			}


			// ==========================================
			// AI APPOINTMENT CREATION - CANCEL PENDING BOOKING
			// ==========================================

			const pendingBookingCancellation =
					pendingAppointmentConfirmations.get(req.user.user_id);






			if (
				pendingBookingCancellation &&
				/^no[!.]*$/i.test(message.trim())
			) {

				req.aiAuditOutcome = 'DECLINED';

				console.log('[AI AUDIT DEBUG - BOOKING DECLINED]', {
					user_id: req.user.user_id,
					conversation_id: req.body?.conversation_id,
					outcome: req.aiAuditOutcome
				});

				pendingAppointmentConfirmations.delete(req.user.user_id);

				return res.json({
					reply: 'Appointment booking cancelled. No appointment was created.'
				});
			}


			// ==========================================
			// AI APPOINTMENT CREATION - APPOINTMENT TYPE
			// ==========================================

			const pendingAppointment =
					pendingAppointmentConfirmations.get(req.user.user_id);

			if (
					pendingAppointment &&
					pendingAppointment.appointment_type === null &&
					!startAppointmentMatch
			) {

					const appointmentType = message.trim();

					if (
							appointmentType.length > 100 ||
							!/^[A-Za-z][A-Za-z\s'-]*$/.test(appointmentType)
					) {
							return res.json({
									reply: 'Please provide a valid appointment type, such as Consultation or Follow-up.'
							});
					}

					pendingAppointment.appointment_type = appointmentType;

                                        const providersResult = await pool.query(
                                                "SELECT provider_id, provider_name, specialty " +
                                                "FROM provider_master " +
                                                "WHERE is_active = TRUE " +
                                                "ORDER BY provider_name ASC"
                                        );

                                        if (providersResult.rows.length === 0) {
                                                pendingAppointmentConfirmations.delete(req.user.user_id);
                                                return res.json({
                                                        reply: 'There are currently no active providers available for scheduling. Please contact the administrator.'
                                                });
                                        }

                                        const providerOptions = providersResult.rows.map(provider =>
                                                'ID: ' + provider.provider_id + ' - ' + provider.provider_name +
                                                (provider.specialty ? ' (' + provider.specialty + ')' : '')
                                        ).join('\n');

                                        return res.json({
                                                reply: 'Please select a provider by entering its numeric Provider ID:\n\n' + providerOptions
                                        });
			}





			// ==========================================
			// AI APPOINTMENT CREATION - PROVIDER

                        const pendingProviderAppointment =
                                        pendingAppointmentConfirmations.get(req.user.user_id);

                        if (
                                        pendingProviderAppointment &&
                                        pendingProviderAppointment.appointment_type !== null &&
                                        pendingProviderAppointment.provider_id === null
                        ) {
                                        const providersResult = await pool.query(
                                                `SELECT provider_id, provider_name, specialty
                                                 FROM provider_master
                                                 WHERE is_active = TRUE
                                                 ORDER BY provider_name ASC`
                                        );

                                        if (providersResult.rows.length === 0) {
                                                pendingAppointmentConfirmations.delete(req.user.user_id);
                                                return res.json({
                                                        reply: 'There are currently no active providers available for scheduling. Please contact the administrator.'
                                                });
                                        }

                                        const providerOptions = providersResult.rows.map(provider =>
                                                `ID: ${provider.provider_id} - ${provider.provider_name}${provider.specialty ? ` (${provider.specialty})` : ''}`
                                        ).join('\n');

                                        const selectedProviderIdText = message.trim();

                                        if (!/^\d+$/.test(selectedProviderIdText)) {
                                                return res.json({
                                                        reply: 'Please enter the numeric Provider ID from this active provider list:\n\n' + providerOptions
                                                });
                                        }

                                        const selectedProviderId = Number(selectedProviderIdText);

                                        if (
                                                !Number.isSafeInteger(selectedProviderId) ||
                                                selectedProviderId <= 0 ||
                                                selectedProviderId > 2147483647
                                        ) {
                                                return res.json({
                                                        reply: 'That Provider ID is invalid. Please enter an ID from this list:\n\n' + providerOptions
                                                });
                                        }

                                        const selectedProvider = await pool.query(
                                                `SELECT provider_id, provider_name
                                                 FROM provider_master
                                                 WHERE provider_id = $1
                                                 AND is_active = TRUE`,
                                                [selectedProviderId]
                                        );

                                        if (selectedProvider.rows.length === 0) {
                                                return res.json({
                                                        reply: 'That Provider ID is not active or does not exist. Please select an ID from this list:\n\n' + providerOptions
                                                });
                                        }

                                        pendingProviderAppointment.provider_id =
                                                selectedProvider.rows[0].provider_id;
                                        pendingProviderAppointment.provider_name =
                                                selectedProvider.rows[0].provider_name;

                                        return res.json({
                                                reply: 'What date and time would you like for the appointment? Please use YYYY-MM-DD HH:MM format.'
                                        });
                        }

// AI APPOINTMENT CREATION - DATE AND TIME
			// ==========================================

			const pendingDateAppointment =
					pendingAppointmentConfirmations.get(req.user.user_id);

			if (
					pendingDateAppointment &&
					pendingDateAppointment.provider_id !== null &&
					pendingDateAppointment.appointment_date === null
			) {

					const dateTimeMatch = message.trim().match(
							/^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})$/
					);

					if (!dateTimeMatch) {
							return res.json({
									reply: 'Invalid format. Please use YYYY-MM-DD HH:MM, for example 2026-12-15 14:30.'
							});
					}

					const year = Number(dateTimeMatch[1]);
					const month = Number(dateTimeMatch[2]);
					const day = Number(dateTimeMatch[3]);
					const hour = Number(dateTimeMatch[4]);
					const minute = Number(dateTimeMatch[5]);

					const appointmentDate = new Date(
							year,
							month - 1,
							day,
							hour,
							minute
					);

					if (
							appointmentDate.getFullYear() !== year ||
							appointmentDate.getMonth() !== month - 1 ||
							appointmentDate.getDate() !== day ||
							appointmentDate.getHours() !== hour ||
							appointmentDate.getMinutes() !== minute
					) {
							return res.json({
									reply: 'That is not a valid calendar date or time. Please try again.'
							});
					}

					if (appointmentDate.getTime() <= Date.now()) {
							return res.json({
									reply: 'The appointment must be scheduled for a future date and time. Please provide another date and time.'
							});
					}

					pendingDateAppointment.appointment_date =
							`${dateTimeMatch[1]}-${dateTimeMatch[2]}-${dateTimeMatch[3]} ${dateTimeMatch[4]}:${dateTimeMatch[5]}:00`;

					return res.json({
							reply: 'What is the reason for this appointment?'
					});
			}





			// ==========================================
			// AI APPOINTMENT CREATION - REASON
			// ==========================================

			const pendingReasonAppointment =
					pendingAppointmentConfirmations.get(req.user.user_id);

			if (
					pendingReasonAppointment &&
					pendingReasonAppointment.appointment_date !== null &&
					pendingReasonAppointment.reason === null
			) {

					const appointmentReason = message.trim();

					if (
							!appointmentReason ||
							appointmentReason.length > 500
					) {
							return res.json({
									reply: 'Please provide a reason for the appointment (maximum 500 characters).'
							});
					}

					pendingReasonAppointment.reason = appointmentReason;

					return res.json({
							reply:
									'Please review the appointment details:\n\n' +
									`Patient: ${pendingReasonAppointment.patient_name}\n` +
									`Appointment type: ${pendingReasonAppointment.appointment_type}\n` +
									`Provider: ${pendingReasonAppointment.provider_name}\n` +
									`Date and time: ${pendingReasonAppointment.appointment_date}\n` +
									`Reason: ${pendingReasonAppointment.reason}\n\n` +
									'Would you like me to create this appointment? Reply YES to confirm or NO to cancel.'
					});
			}




			// ==========================================
			// AI APPOINTMENT CREATION - CONFIRMATION
			// ==========================================

			const pendingConfirmationAppointment =
					pendingAppointmentConfirmations.get(req.user.user_id);

			if (
					pendingConfirmationAppointment &&
					pendingConfirmationAppointment.reason !== null
			) {

					const confirmation = message.trim().toLowerCase();

					// User confirms appointment creation
					if (/^yes[!.]*$/.test(confirmation)) {

							req.aiAuditOutcome = 'FAILED';
							const draft = pendingConfirmationAppointment;

							// Recheck that the patient is active
							const patient = await getPatientById(
									draft.patient_id
							);

							if (!patient) {
									pendingAppointmentConfirmations.delete(
											req.user.user_id
									);

									return res.json({
											reply: 'The patient is no longer active. Please start a new appointment booking.'
									});
							}

							// Recheck patient access immediately before creating the appointment
							if (!(await hasPatientAccess(req.user, draft.patient_id))) {
								req.aiAuditOutcome = 'FAILED';

								pendingAppointmentConfirmations.delete(req.user.user_id);

								return res.status(404).json({
									reply: 'The patient could not be found or is no longer accessible. No appointment was created.'
								});
							}

							// Validate appointment details again
							const dateError = validateAppointmentDate(
									draft.appointment_date
							);

							if (dateError) {
									return res.json({
											reply: dateError
									});
							}

							const textError = validateAppointmentTextFields({
									appointment_type: draft.appointment_type,
									provider_name: draft.provider_name,
									reason: draft.reason
							});

							if (textError) {
									return res.json({
											reply: textError
									});
							}

							// Recheck that appointment is still in the future
							const appointmentTimestamp = new Date(
									draft.appointment_date.replace(' ', 'T')
							).getTime();

							if (
									!Number.isFinite(appointmentTimestamp) ||
									appointmentTimestamp <= Date.now()
							) {
									return res.json({
											reply: 'The appointment date and time must still be in the future. Please start a new booking.'
									});
							}


							// Check for an existing appointment at the same date/time
							const duplicateAppointment = await pool.query(
                                                                `SELECT appointment_id, status
                                                                 FROM appointments
                                                                 WHERE patient_id = $1
                                                                 AND provider_id = $2
                                                                 AND appointment_date = $3::timestamp
                                                                 AND status <> 'CANCELLED'
                                                                 LIMIT 1`,
                                                                [
                                                                        draft.patient_id,
                                                                        draft.provider_id,
                                                                        draft.appointment_date
                                                                ]
                                                        );

							if (duplicateAppointment.rows.length > 0) {

								pendingAppointmentConfirmations.delete(req.user.user_id);

								return res.status(409).json({
									reply: 'A non-cancelled appointment already exists for this patient with the same provider at that date and time. No duplicate appointment was created.',
									existing_appointment_id:
										duplicateAppointment.rows[0].appointment_id
								});
							}



 
							// Create appointment using shared helper

							const creationResult = await createAppointmentRecord({
    patient_id: draft.patient_id,
    appointment_date: draft.appointment_date,
    appointment_type: draft.appointment_type,
    provider_id: draft.provider_id,
    status: 'SCHEDULED',
    reason: draft.reason,
    actor: req.user
});

							//req.aiAuditOutcome = 'FAILED';

							if (creationResult.statusCode !== 201) {

									if (creationResult.statusCode === 404) {
										return res.status(404).json({
											reply: 'The active patient could not be found. The appointment was not created.'
										});
									}

									return res.status(creationResult.statusCode).json({
											reply: creationResult.body.error ||
													'Appointment creation failed. No appointment was created.'
									});
							}

							req.aiAuditOutcome = 'COMPLETED';

							// Clear pending draft after successful insertion
							pendingAppointmentConfirmations.delete(
									req.user.user_id
							);

							return res.status(201).json({
									reply: 'Appointment created successfully.',
									appointment: creationResult.body.appointment
							});
					}

					// User cancels appointment creation
					if (/^no[!.]*$/.test(confirmation)) {

							req.aiAuditOutcome = 'DECLINED';
							
							
							console.log('[AI AUDIT DEBUG - BOOKING DECLINED]', {
								user_id: req.user.user_id,
								conversation_id: req.body?.conversation_id,
								outcome: req.aiAuditOutcome
							});
							
							pendingAppointmentConfirmations.delete(
									req.user.user_id
							);

							return res.json({
									reply: 'Appointment booking cancelled. No appointment was created.'
							});
					}

					req.aiAuditOutcome = 'PENDING';
					// Any other response requires explicit confirmation
					return res.json({
							reply: 'Please reply YES to create the appointment or NO to cancel it.'
					});
			}




			// ==========================================
			// PATIENT INFORMATION QUERY
			// ==========================================

			const patientInfoMatch = message.match(
				/^\s*(?:what\s+is|tell\s+me|show)\s+([A-Za-z][A-Za-z'-]*\s+[A-Za-z][A-Za-z'-]*)['\u2019]s\s+(date of birth|dob|gender|email|phone number|phone|contact information|contact details)\s*[?.!]*$/i
			);

			//if (patientInfoMatch) {

			if (
				patientInfoMatch &&
				!/^\s*(?:what\s+is|tell\s+me|show)\s+patient\s+(?:number\s+)?(?:zero|one|two|three|four|five|six|seven|eight|nine|ten)(?:['\u2019]s)?\s+(?:date of birth|dob|gender|email|phone number|phone|contact information|contact details)\s*[?.!]*$/i.test(message)
			) {
	
				const nameParts = patientInfoMatch[1].trim().split(/\s+/);
				const firstName = nameParts[0];
				const lastName = nameParts[1];

				const requestedField = patientInfoMatch[2].toLowerCase();

				let patients = await getPatientByNameForAI(
					firstName,
					lastName
				);

				// Return only patients this user is authorized to access
				const accessiblePatients = [];

				for (const patient of patients) {
					if (await hasPatientAccess(req.user, patient.patient_id)) {
						accessiblePatients.push(patient);
					}
				}

				patients = accessiblePatients;



				if (patients.length === 0) {
					return res.json({
						reply: `No active patient found with name ${firstName} ${lastName}.`
					});
				}

				if (patients.length > 1) {
					return res.json({
						reply: 'Multiple patients found with this name. Please use a patient ID.',
						patients: patients.map(patient => ({
							patient_id: patient.patient_id,
							first_name: patient.first_name,
							last_name: patient.last_name
						}))
					});
				}

				const patient = patients[0];

				const fieldMap = {
					'date of birth': 'date_of_birth',
					'dob': 'date_of_birth',
					'gender': 'gender',
					'email': 'email',
					'phone': 'phone',
					'phone number': 'phone',
					'contact information': 'contact',
					'contact details': 'contact'
				};

				const field = fieldMap[requestedField];

				let information;

				if (field === 'contact') {
					information = {
						email: patient.email,
						phone: patient.phone
					};
				} else {
					information = {
						[field]: patient[field]
					};
				}

				return res.json({
					reply: 'Patient information retrieved successfully.',
					patient_id: patient.patient_id,
					patient_name: `${patient.first_name} ${patient.last_name}`,
					information: information
				});
			}





			// ==========================================
			// PATIENT INFORMATION QUERY BY ID
			// ==========================================


			const patientInfoByIdMatch = message.match(
				/^\s*(?:what\s+is|tell\s+me|show)\s+(?:the\s+)?patient\s+(?:with\s+)?(?:id\s*)?#?(\d+|zero|one|two|three|four|five|six|seven|eight|nine|ten)(?:['\u2019]s)?\s+(date of birth|dob|gender|email|phone number|phone|contact information|contact details)\s*[?.!]*$/i
			);

			//console.log('DEBUG AI message:', JSON.stringify(message));
			//console.log('DEBUG patientInfoByIdMatch:', patientInfoByIdMatch);

			if (patientInfoByIdMatch) {

				//const patientId = patientInfoByIdMatch[1];
				
				const numberWords = {
					zero: 0,
					one: 1,
					two: 2,
					three: 3,
					four: 4,
					five: 5,
					six: 6,
					seven: 7,
					eight: 8,
					nine: 9,
					ten: 10
				};

				const rawPatientId = patientInfoByIdMatch[1].toLowerCase();

				const patientId = numberWords[rawPatientId] !== undefined
					? numberWords[rawPatientId]
					: Number(rawPatientId);

				if (!Number.isSafeInteger(patientId) || patientId <= 0) {
					return res.json({
						reply: 'Invalid patient ID.'
					});
				}
				
				
				const requestedField = patientInfoByIdMatch[2].toLowerCase();

				const patient = await getPatientById(patientId);

				if (!patient || !(await hasPatientAccess(req.user, patientId))) {
					return res.json({
						reply: `No active patient found with ID ${patientId}.`
					});
				}

				const fieldMap = {
					'date of birth': 'date_of_birth',
					'dob': 'date_of_birth',
					'gender': 'gender',
					'email': 'email',
					'phone': 'phone',
					'phone number': 'phone',
					'contact information': 'contact',
					'contact details': 'contact'
				};

				const field = fieldMap[requestedField];

				let information;

				if (field === 'contact') {
					information = {
						email: patient.email,
						phone: patient.phone
					};
				} else {
					information = {
						[field]: patient[field]
					};
				}

				return res.json({
					reply: 'Patient information retrieved successfully.',
					patient_id: patient.patient_id,
					patient_name: `${patient.first_name} ${patient.last_name}`,
					information: information
				});
			}




			// ==========================================
			// PATIENT LOOKUP INTENT
			// ==========================================

			const patientMatch = message.match(
				/^\s*(?:find|get|show|retrieve|look\s+up|check)\s+(?:the\s+)?patient(?:\s+with)?(?:\s+number)?(?:\s+id)?\s*#?(\d+|zero|one|two|three|four|five|six|seven|eight|nine|ten)\s*[?.!]*$|^\s*patient\s+(?:with\s+)?(?:number\s+)?(?:id\s*)?#?(\d+|zero|one|two|three|four|five|six|seven|eight|nine|ten)\s*[?.!]*$/i
			);

			if (patientMatch) {

				//const patientId = patientMatch[1] || patientMatch[2];				

				const numberWords = {
					zero: 0,
					one: 1,
					two: 2,
					three: 3,
					four: 4,
					five: 5,
					six: 6,
					seven: 7,
					eight: 8,
					nine: 9,
					ten: 10
				};

				const rawPatientId = (patientMatch[1] || patientMatch[2]).toLowerCase();

				const patientId = numberWords[rawPatientId] !== undefined
					? numberWords[rawPatientId]
					: Number(rawPatientId);

				if (!Number.isSafeInteger(patientId) || patientId <= 0) {
					return res.json({
						reply: 'Invalid patient ID.'
					});
				}



				const patient = await getPatientById(patientId);

				if (!patient || !(await hasPatientAccess(req.user, patientId))) {
					return res.json({
						reply: `No active patient found with ID ${patientId}.`
					});
				}
								
				const patientReply = {
					reply: 'Patient record retrieved successfully.',
					patient: {
						patient_id: patient.patient_id,
						first_name: patient.first_name,
						last_name: patient.last_name,
						date_of_birth: patient.date_of_birth,
						gender: patient.gender,
						email: patient.email,
						phone: patient.phone,
						is_active: patient.is_active
					}
				};

				// Save patient context for follow-up questions
				await saveAIConversationTurn(
					req.user.user_id,
					conversation_id,
					message.trim(),
					JSON.stringify(patientReply)
				);

				return res.json(patientReply);


			}




			// ==========================================
			// AI APPOINTMENT LOOKUP - CONVERSATION FOLLOW-UP
			// ==========================================

			const appointmentPronounMatch = message.match(
				/^\s*(?:(?:show|find|get|retrieve|look\s+up|check)\s+)?(his|her|their)\s+appointments?\s*[?.!]*$/i
			);


			if (appointmentPronounMatch) {
				const previousPatient = await getLastPatientFromAIConversation(
					req.user.user_id,
					conversation_id
				);

				if (!previousPatient) {
					return res.json({
						reply: "I couldn't identify which patient you mean. Please provide the patient's full name."
					});
				}

				const patient = await getPatientById(previousPatient.patient_id);

				if (
					!patient ||
					patient.is_active !== true ||
					!(await hasPatientAccess(req.user, previousPatient.patient_id))
				) {
					return res.json({
						reply: "The patient from the previous conversation could not be found or is inaccessible."
					});
				}

				const requestedPronoun = appointmentPronounMatch[1].toLowerCase();
				const patientGender = String(patient.gender || '').toLowerCase();

				if (
						(requestedPronoun === 'his' && patientGender !== 'male') ||
						(requestedPronoun === 'her' && patientGender !== 'female')
				) {
						return res.json({
								reply: "The pronoun does not match the patient's recorded gender. Please clarify which patient you mean, or use 'their' if appropriate."
						});
				}


				const appointmentResult = await pool.query(
					`SELECT appointment_id, appointment_date, appointment_type,
							provider_name, status, reason, duration_minutes, appointment_end
					 FROM appointments
					 WHERE patient_id = $1
					 ORDER BY appointment_date DESC`,
					[patient.patient_id]
				);

				const appointmentReply = {
					reply: appointmentResult.rows.length
						? `Found ${appointmentResult.rows.length} appointment(s) for ${patient.first_name} ${patient.last_name}.`
						: `No appointments found for ${patient.first_name} ${patient.last_name}.`,
					patient: {
						patient_id: patient.patient_id,
						first_name: patient.first_name,
						last_name: patient.last_name
					},
					appointments: appointmentResult.rows
				};

				await saveAIConversationTurn(
					req.user.user_id,
					conversation_id,
					message.trim(),
					JSON.stringify(appointmentReply)
				);

				return res.json(appointmentReply);
			}





			// ==========================================
			// AI APPOINTMENT LOOKUP BY APPOINTMENT ID
			// ==========================================

			const appointmentIdMatch = message.match(
					/^\s*(?:show|find|get|retrieve|look\s+up|check)\s+(?:(?:details|information)\s+for\s+)?appointment\s+(?:number\s+|id\s*#?\s*)?#?(-?\d+)\s*[?.!]*$/i
			);

			if (appointmentIdMatch) {

					const appointmentId = Number(appointmentIdMatch[1]);

					if (
							!Number.isSafeInteger(appointmentId) ||
							appointmentId <= 0
					) {
							return res.json({
									reply: 'Invalid appointment ID.'
							});
					}

					const result = await pool.query(
							`SELECT
									a.appointment_id,
									a.patient_id,
									p.first_name,
									p.last_name,
									a.appointment_date,
									CASE
											WHEN LENGTH(a.appointment_type) > 100
											THEN LEFT(a.appointment_type, 100) || '...'
											ELSE a.appointment_type
									END AS appointment_type,
									CASE
											WHEN LENGTH(a.provider_name) > 100
											THEN LEFT(a.provider_name, 100) || '...'
											ELSE a.provider_name
									END AS provider_name,
									a.status,
									CASE
											WHEN LENGTH(a.reason) > 250
											THEN LEFT(a.reason, 250) || '...'
											ELSE a.reason
									END AS reason
							 FROM appointments a
							 INNER JOIN patients p
								ON p.patient_id = a.patient_id
								AND p.is_active = TRUE
							 WHERE a.appointment_id = $1`,
							[appointmentId]
					);

					if (result.rows.length === 0) {
							return res.json({
									reply: `No appointment found with ID ${appointmentId}.`
							});
					}

					const appointment = result.rows[0];

					// Verify the user has access to the patient linked to this appointment
					if (!(await hasPatientAccess(req.user, appointment.patient_id))) {
						return res.json({
							reply: `No appointment found with ID ${appointmentId}.`
						});
					}

					return res.json({
							reply: 'Appointment retrieved successfully.',
							patient_id: appointment.patient_id,
							patient_name: `${appointment.first_name} ${appointment.last_name}`,
							appointment: {
									appointment_id: appointment.appointment_id,
									appointment_date: appointment.appointment_date,
									appointment_type: appointment.appointment_type,
									provider_name: appointment.provider_name,
									status: appointment.status,
									reason: appointment.reason
							}
					});
			}




			// ==========================================
			// AI APPOINTMENT LOOKUP BY DATE RANGE - ALL PATIENTS
			// ==========================================

			const appointmentDateRangeMatch = message.match(
					/^\s*(?:show|find|get|retrieve|look\s+up|check)\s+(?:(scheduled|confirmed|cancelled)\s+)?appointments?\s+from\s+(\d{4}-\d{2}-\d{2})\s+to\s+(\d{4}-\d{2}-\d{2})\s*[?.!]*$/i
			);

			if (appointmentDateRangeMatch) {

					const status = appointmentDateRangeMatch[1]
							? appointmentDateRangeMatch[1].toUpperCase()
							: null;

					const startDate = appointmentDateRangeMatch[2];
					const endDate = appointmentDateRangeMatch[3];

					const startRange = getAppointmentDateRange(startDate);
					const endRange = getAppointmentDateRange(endDate);

					if (!startRange || !endRange || endDate < startDate) {
							return res.json({
									reply: 'Invalid date range. Please provide valid dates in YYYY-MM-DD format, with the end date on or after the start date.'
							});
					}

					const result = await pool.query(
							`SELECT
									a.appointment_id,
									a.patient_id,
									p.first_name,
									p.last_name,
									a.appointment_date,
									a.appointment_type,
									a.provider_name,
									a.status,
									a.reason
							 FROM appointments a
							 INNER JOIN patients p
									ON p.patient_id = a.patient_id
									AND p.is_active = TRUE
							 WHERE a.appointment_date >= $1
									AND a.appointment_date < $2
									AND ($3::text IS NULL OR a.status = $3)
							 ORDER BY a.appointment_date ASC,
									  a.appointment_id ASC
							 LIMIT 50`,
							[
									startRange.startDate,
									endRange.endDate,
									status
							]
					);

				   // Filter appointments to patients this user can access
				   const accessibleAppointments = [];

				   for (const appointment of result.rows) {
					   if (await hasPatientAccess(req.user, appointment.patient_id)) {
						   accessibleAppointments.push(appointment);
					   }
				   }

				   result.rows = accessibleAppointments;

					if (result.rows.length === 0) {
							return res.json({
									reply: `No appointments found from ${startDate} to ${endDate}${status ? ` with status ${status}` : ''}.`
							});
					}

					return res.json({
							reply: 'Appointments retrieved successfully.',
							start_date: startDate,
							end_date: endDate,
							status: status,
							appointment_count: result.rows.length,
							appointments: result.rows
					});
			}




			// ==========================================
			// AI APPOINTMENT LOOKUP BY DATE - ALL PATIENTS
			// ==========================================

			const appointmentDateMatch = message.match(
					/^\s*(?:show|find|get|retrieve|look\s+up|check)\s+(?:(scheduled|confirmed|cancelled)\s+)?appointments?\s+(?:(?:on|for|in)\s+)?(today|tomorrow|this\s+week|next\s+week|this\s+month|january|february|march|april|may|june|july|august|september|october|november|december|\d{4}-\d{2}-\d{2})\s*[?.!]*$/i
			);

			if (appointmentDateMatch) {

					const status = appointmentDateMatch[1]
							? appointmentDateMatch[1].toUpperCase()
							: null;

					const datePeriod = appointmentDateMatch[2];

					const dateRange = getAppointmentDateRange(datePeriod);

					if (!dateRange) {
							return res.json({
									reply: `Invalid appointment date or date range: ${datePeriod}.`
							});
					}

					const result = await pool.query(
							`SELECT
									a.appointment_id,
									a.patient_id,
									p.first_name,
									p.last_name,
									a.appointment_date,
									a.appointment_type,
									a.provider_name,
									a.status,
									a.reason
							 FROM appointments a
							 INNER JOIN patients p
									ON p.patient_id = a.patient_id
									AND p.is_active = TRUE
							 WHERE a.appointment_date >= $1
									AND a.appointment_date < $2
									AND ($3::text IS NULL OR a.status = $3)
							 ORDER BY a.appointment_date ASC,
									  a.appointment_id ASC
							 LIMIT 50`,
							[
									dateRange.startDate,
									dateRange.endDate,
									status
							]
					);


				   // Filter appointments to patients this user can access
				   const accessibleAppointments = [];

				   for (const appointment of result.rows) {
					   if (await hasPatientAccess(req.user, appointment.patient_id)) {
						   accessibleAppointments.push(appointment);
					   }
				   }

				   result.rows = accessibleAppointments;


					if (result.rows.length === 0) {
							return res.json({
									reply: `No appointments found for ${datePeriod}${status ? ` with status ${status}` : ''}.`
							});
					}

					return res.json({
							reply: 'Appointments retrieved successfully.',
							date_period: datePeriod,
							status: status,
							appointment_count: result.rows.length,
							appointments: result.rows
					});
			}



			// ==========================================
			// AI APPOINTMENT LOOKUP BY PATIENT, PROVIDER AND TYPE
			// ==========================================

			const appointmentPatientProviderTypeMatch = message.match(
					/^\s*(?:show|find|get|retrieve|look\s+up|check)\s+(?:(scheduled|confirmed|cancelled)\s+)?([A-Za-z][A-Za-z'-]*(?:\s+[A-Za-z][A-Za-z'-]*){0,2})\s+appointments?\s+for\s+([A-Za-z][A-Za-z'-]*)\s+([A-Za-z][A-Za-z'-]*)\s+with\s+(?:provider\s+)?(?:Dr\.?\s+)?([A-Za-z][A-Za-z'-]*(?:\s+[A-Za-z][A-Za-z'-]*){0,3})\s*[?.!]*$/i
			);

			if (appointmentPatientProviderTypeMatch) {

					const status = appointmentPatientProviderTypeMatch[1]
							? appointmentPatientProviderTypeMatch[1].toUpperCase()
							: null;

					const appointmentType = appointmentPatientProviderTypeMatch[2].trim();
					const firstName = appointmentPatientProviderTypeMatch[3];
					const lastName = appointmentPatientProviderTypeMatch[4];
					const providerName = appointmentPatientProviderTypeMatch[5].trim();

					let patients = await getPatientByNameForAI(
						firstName,
						lastName
					);

					// Filter patients based on the user's access permissions
					const accessiblePatients = [];

					for (const patient of patients) {
						if (await hasPatientAccess(req.user, patient.patient_id)) {
							accessiblePatients.push(patient);
						}
					}

					patients = accessiblePatients;

					if (patients.length === 0) {
						return res.json({
							reply: `No active patient found with name ${firstName} ${lastName}.`
						});
					}

					if (patients.length > 1) {
						return res.json({
							reply: 'Multiple patients found with this name. Please use a patient ID to select the correct record.',
							patients: patients.map(patient => ({
								patient_id: patient.patient_id,
								first_name: patient.first_name,
								last_name: patient.last_name
							}))
						});
					}

					const patient = patients[0];


					// Verify access to the patient before searching appointments
					if (!(await hasPatientAccess(req.user, patient.patient_id))) {
						return res.json({
							reply: `No active patient found with name ${firstName} ${lastName}.`
						});
					}


					const result = await pool.query(
							`SELECT
									appointment_id,
									patient_id,
									appointment_date,
									appointment_type,
									provider_name,
									status,
									reason
							 FROM appointments
							 WHERE patient_id = $1
									AND appointment_type ILIKE '%' || $2 || '%'
									AND provider_name ILIKE '%' || $3 || '%'
									AND ($4::text IS NULL OR status = $4)
							 ORDER BY appointment_date ASC,
									  appointment_id ASC
							 LIMIT 50`,
							[
									patient.patient_id,
									appointmentType,
									providerName,
									status
							]
					);

					if (result.rows.length === 0) {
							return res.json({
									reply: `No ${appointmentType} appointments found for ${firstName} ${lastName} with provider ${providerName}${status ? ` with status ${status}` : ''}.`
							});
					}

					return res.json({
							reply: 'Appointments retrieved successfully.',
							patient_id: patient.patient_id,
							patient_name: `${patient.first_name} ${patient.last_name}`,
							appointment_type: appointmentType,
							provider_name: providerName,
							status: status,
							appointment_count: result.rows.length,
							appointments: result.rows
					});
			}



			// ==========================================
			// AI APPOINTMENT LOOKUP BY PROVIDER ONLY
			// ==========================================

			const appointmentProviderOnlyMatch = message.match(
					/^\s*(?:show|find|get|retrieve|look\s+up|check)\s+(?:(scheduled|confirmed|cancelled)\s+)?appointments?\s+(?:for|with)\s+(?:provider\s+)?(?:Dr\.?\s+)?([A-Za-z][A-Za-z'-]*(?:\s+[A-Za-z][A-Za-z'-]*){0,3})\s*[?.!]*$/i
			);

			if (appointmentProviderOnlyMatch) {

					const status = appointmentProviderOnlyMatch[1]
							? appointmentProviderOnlyMatch[1].toUpperCase()
							: null;

					const providerName = appointmentProviderOnlyMatch[2].trim();

					const result = await pool.query(
							`SELECT
									a.appointment_id,
									a.patient_id,
									p.first_name,
									p.last_name,
									a.appointment_date,
									a.appointment_type,
									a.provider_name,
									a.status,
									a.reason
							 FROM appointments a
							 JOIN patients p
									ON p.patient_id = a.patient_id
							 WHERE p.is_active = TRUE
									AND a.provider_name ILIKE '%' || $1 || '%'
									AND ($2::text IS NULL OR a.status = $2)
							 ORDER BY a.appointment_date ASC,
									  a.appointment_id ASC
							 LIMIT 50`,
							[providerName, status]
					);

					const accessibleAppointments = [];

					for (const appointment of result.rows) {
							if (await hasPatientAccess(req.user, appointment.patient_id)) {
									accessibleAppointments.push(appointment);
							}
					}

					if (accessibleAppointments.length === 0) {
							return res.json({
									reply: `No appointments found for provider ${providerName}${status ? ` with status ${status}` : ''}.`
							});
					}

					return res.json({
							reply: 'Appointments retrieved successfully.',
							provider_name: providerName,
							status,
							appointment_count: accessibleAppointments.length,
							appointments: accessibleAppointments
					});
			}



			// ==========================================
			// AI APPOINTMENT LOOKUP BY PROVIDER AND TYPE
			// ==========================================

			const appointmentProviderTypeMatch = message.match(
					/^\s*(?:show|find|get|retrieve|look\s+up|check)\s+(?:(scheduled|confirmed|cancelled)\s+)?([A-Za-z][A-Za-z'-]*(?:\s+[A-Za-z][A-Za-z'-]*){0,2})\s+appointments?\s+with\s+(?:provider\s+)?(?:Dr\.?\s+)?([A-Za-z][A-Za-z'-]*(?:\s+[A-Za-z][A-Za-z'-]*){1,3})\s*[?.!]*$/i
			);

			if (appointmentProviderTypeMatch) {

					const status = appointmentProviderTypeMatch[1]
							? appointmentProviderTypeMatch[1].toUpperCase()
							: null;

					const appointmentType = appointmentProviderTypeMatch[2].trim();
					const providerName = appointmentProviderTypeMatch[3].trim();

					const result = await pool.query(
							`SELECT
									a.appointment_id,
									a.patient_id,
									p.first_name,
									p.last_name,
									a.appointment_date,
									a.appointment_type,
									a.provider_name,
									a.status,
									a.reason
							 FROM appointments a
							 JOIN patients p
									ON p.patient_id = a.patient_id
							 WHERE p.is_active = TRUE
									AND a.appointment_type ILIKE '%' || $1 || '%'
									AND a.provider_name ILIKE '%' || $2 || '%'
									AND ($3::text IS NULL OR a.status = $3)
							 ORDER BY a.appointment_date ASC,
									  a.appointment_id ASC
							 LIMIT 50`,
							[
									appointmentType,
									providerName,
									status
							]
					);
					
					
					// Filter appointments to patients this user can access
					const accessibleAppointments = [];

					for (const appointment of result.rows) {
						if (await hasPatientAccess(req.user, appointment.patient_id)) {
							accessibleAppointments.push(appointment);
						}
					}

					result.rows = accessibleAppointments;
					

					if (result.rows.length === 0) {
							return res.json({
									reply: `No ${appointmentType} appointments found with provider ${providerName}${status ? ` with status ${status}` : ''}.`
							});
					}

					return res.json({
							reply: 'Appointments retrieved successfully.',
							appointment_type: appointmentType,
							provider_name: providerName,
							status: status,
							appointment_count: result.rows.length,
							appointments: result.rows
					});
			}


			// ==========================================
			// AI APPOINTMENT LOOKUP BY PATIENT AND TYPE
			// ==========================================

			const patientAppointmentTypeMatch = message.match(
					/^\s*(?:show|find|get|retrieve|look\s+up|check)\s+(?!me\s+all\s+)(?:(scheduled|confirmed|cancelled)\s+)?([A-Za-z][A-Za-z'-]*(?:\s+[A-Za-z][A-Za-z'-]*){0,2})\s+appointments?\s+for\s+([A-Za-z][A-Za-z'-]*)\s+([A-Za-z][A-Za-z'-]*)\s*[?.!]*$/i
			);

			if (patientAppointmentTypeMatch) {

					const status = patientAppointmentTypeMatch[1]
							? patientAppointmentTypeMatch[1].toUpperCase()
							: null;

					const appointmentType = patientAppointmentTypeMatch[2].trim();
					const firstName = patientAppointmentTypeMatch[3];
					const lastName = patientAppointmentTypeMatch[4];


					let patients = await getPatientByNameForAI(
						firstName,
						lastName
					);

					// Filter patients based on the user's access permissions
					const accessiblePatients = [];

					for (const patient of patients) {
						if (await hasPatientAccess(req.user, patient.patient_id)) {
							accessiblePatients.push(patient);
						}
					}

					patients = accessiblePatients;

					if (patients.length === 0) {
						return res.json({
							reply: `No active patient found with name ${firstName} ${lastName}.`
						});
					}

					if (patients.length > 1) {
						return res.json({
							reply: 'Multiple patients found with this name. Please use a patient ID to select the correct record.',
							patients: patients.map(patient => ({
								patient_id: patient.patient_id,
								first_name: patient.first_name,
								last_name: patient.last_name
							}))
						});
					}

					const patient = patients[0];

					// Verify access to the patient before searching appointments
					if (!(await hasPatientAccess(req.user, patient.patient_id))) {
						return res.json({
							reply: `No active patient found with name ${firstName} ${lastName}.`
						});
					}

					const result = await pool.query(
							`SELECT
									appointment_id,
									patient_id,
									appointment_date,
									appointment_type,
									provider_name,
									status,
									reason
							 FROM appointments
							 WHERE patient_id = $1
									AND appointment_type ILIKE '%' || $2 || '%'
									AND ($3::text IS NULL OR status = $3)
							 ORDER BY appointment_date ASC,
									  appointment_id ASC
							 LIMIT 50`,
							[
									patient.patient_id,
									appointmentType,
									status
							]
					);

					if (result.rows.length === 0) {
							return res.json({
									reply: `No ${appointmentType} appointments found for ${firstName} ${lastName}${status ? ` with status ${status}` : ''}.`
							});
					}

					return res.json({
							reply: 'Appointments retrieved successfully.',
							patient_id: patient.patient_id,
							patient_name: `${patient.first_name} ${patient.last_name}`,
							appointment_type: appointmentType,
							status: status,
							appointment_count: result.rows.length,
							appointments: result.rows
					});
			}



			// ==========================================
			// AI APPOINTMENT LOOKUP BY APPOINTMENT TYPE
			// ==========================================

			const appointmentTypeMatch = message.match(
					/^\s*(?:show|find|get|retrieve|look\s+up|check)\s+(?:me\s+)?(?:all\s+)?(?:(scheduled|confirmed|cancelled)\s+)?([A-Za-z][A-Za-z'-]*(?:\s+[A-Za-z][A-Za-z'-]*){0,2})\s+appointments?\s*[?.!]*$/i
			);

			if (appointmentTypeMatch) {

					const status = appointmentTypeMatch[1]
							? appointmentTypeMatch[1].toUpperCase()
							: null;

					const appointmentType = appointmentTypeMatch[2].trim();

					const result = await pool.query(
							`SELECT
									a.appointment_id,
									a.patient_id,
									p.first_name,
									p.last_name,
									a.appointment_date,
									CASE
											WHEN LENGTH(a.appointment_type) > 100
											THEN LEFT(a.appointment_type, 100) || '...'
											ELSE a.appointment_type
									END AS appointment_type,
									a.provider_name,
									a.status,
									CASE
											WHEN LENGTH(a.reason) > 250
											THEN LEFT(a.reason, 250) || '...'
											ELSE a.reason
									END AS reason
							 FROM appointments a
							 JOIN patients p
									ON p.patient_id = a.patient_id
							 WHERE p.is_active = TRUE
									AND a.appointment_type ILIKE '%' || $1 || '%'
									AND ($2::text IS NULL OR a.status = $2)
							 ORDER BY a.appointment_date ASC,
									  a.appointment_id ASC
							 LIMIT 50`,
							[
									appointmentType,
									status
							]
					);
					
					// Filter appointments to patients this user can access
					const accessibleAppointments = [];

					for (const appointment of result.rows) {
						if (await hasPatientAccess(req.user, appointment.patient_id)) {
							accessibleAppointments.push(appointment);
						}
					}

					result.rows = accessibleAppointments;

					if (result.rows.length === 0) {
							return res.json({
									reply: `No ${appointmentType} appointments found${status ? ` with status ${status}` : ''}.`
							});
					}

					return res.json({
							reply: 'Appointments retrieved successfully.',
							appointment_type: appointmentType,
							status: status,
							appointment_count: result.rows.length,
							appointments: result.rows
					});
			}


			// ==========================================
			// AI APPOINTMENT LOOKUP BY PATIENT AND PROVIDER
			// ==========================================

			const appointmentPatientProviderMatch = message.match(
					/^\s*(?:show|find|get|retrieve|look\s+up|check)\s+(?:(scheduled|confirmed|cancelled)\s+)?appointments?\s+(?:for|of)\s+([A-Za-z][A-Za-z'-]*)\s+([A-Za-z][A-Za-z'-]*)\s+with\s+(?:provider\s+)?(?:Dr\.?\s+)?([A-Za-z][A-Za-z'-]*(?:\s+[A-Za-z][A-Za-z'-]*){0,3})\s*[?.!]*$/i
			);

			if (appointmentPatientProviderMatch) {

					const status = appointmentPatientProviderMatch[1]
							? appointmentPatientProviderMatch[1].toUpperCase()
							: null;

					const firstName = appointmentPatientProviderMatch[2];
					const lastName = appointmentPatientProviderMatch[3];
					const providerName = appointmentPatientProviderMatch[4].trim();

					let patients = await getPatientByNameForAI(
						firstName,
						lastName
					);

					// Filter patients based on the user's access permissions
					const accessiblePatients = [];

					for (const patient of patients) {
						if (await hasPatientAccess(req.user, patient.patient_id)) {
							accessiblePatients.push(patient);
						}
					}

					patients = accessiblePatients;

					if (patients.length === 0) {
						return res.json({
							reply: `No active patient found with name ${firstName} ${lastName}.`
						});
					}

					if (patients.length > 1) {
						return res.json({
							reply: 'Multiple patients found with this name. Please use a patient ID to select the correct record.',
							patients: patients.map(patient => ({
								patient_id: patient.patient_id,
								first_name: patient.first_name,
								last_name: patient.last_name
							}))
						});
					}

					const patient = patients[0];


					// Verify access to the patient before searching appointments
					if (!(await hasPatientAccess(req.user, patient.patient_id))) {
						return res.json({
							reply: `No active patient found with name ${firstName} ${lastName}.`
						});
					}

					const result = await pool.query(
							`SELECT
									appointment_id,
									patient_id,
									appointment_date,
									CASE
											WHEN LENGTH(appointment_type) > 100
											THEN LEFT(appointment_type, 100) || '...'
											ELSE appointment_type
									END AS appointment_type,
									CASE
											WHEN LENGTH(provider_name) > 100
											THEN LEFT(provider_name, 100) || '...'
											ELSE provider_name
									END AS provider_name,
									status,
									CASE
											WHEN LENGTH(reason) > 250
											THEN LEFT(reason, 250) || '...'
											ELSE reason
									END AS reason
							 FROM appointments
							 WHERE patient_id = $1
									AND provider_name ILIKE '%' || $2 || '%'
									AND ($3::text IS NULL OR status = $3)
							 ORDER BY appointment_date ASC,
									  appointment_id ASC
							 LIMIT 10`,
							[
									patient.patient_id,
									providerName,
									status
							]
					);

					if (result.rows.length === 0) {
							return res.json({
									reply: `No appointments found for ${firstName} ${lastName} with provider ${providerName}${status ? ` with status ${status}` : ''}.`
							});
					}

					return res.json({
							reply: 'Appointments retrieved successfully.',
							patient_id: patient.patient_id,
							patient_name: `${patient.first_name} ${patient.last_name}`,
							provider_name: providerName,
							appointments: result.rows
					});
			}



			// ==========================================
			// AI APPOINTMENT LOOKUP BY PROVIDER NAME
			// ==========================================

			const appointmentProviderMatch = message.match(
					/^\s*(?:show|find|get|retrieve|look\s+up|check)\s+(?:(scheduled|confirmed|cancelled)\s+)?appointments?\s+(?:for|of)\s+(?:(?:provider\s+)(?:Dr\.?\s+)?|Dr\.?\s+)([A-Za-z][A-Za-z'-]*(?:\s+[A-Za-z][A-Za-z'-]*){1,3})\s*[?.!]*$/i
			);

			if (appointmentProviderMatch) {

					const status = appointmentProviderMatch[1]
							? appointmentProviderMatch[1].toUpperCase()
							: null;

					const providerName = appointmentProviderMatch[2].trim();

					const result = await pool.query(
							`SELECT
									a.appointment_id,
									a.patient_id,
									p.first_name,
									p.last_name,
									a.appointment_date,
									CASE
											WHEN LENGTH(a.appointment_type) > 100
											THEN LEFT(a.appointment_type, 100) || '...'
											ELSE a.appointment_type
									END AS appointment_type,
									CASE
											WHEN LENGTH(a.provider_name) > 100
											THEN LEFT(a.provider_name, 100) || '...'
											ELSE a.provider_name
									END AS provider_name,
									a.status,
									CASE
											WHEN LENGTH(a.reason) > 250
											THEN LEFT(a.reason, 250) || '...'
											ELSE a.reason
									END AS reason
							 FROM appointments a
							 INNER JOIN patients p
									ON p.patient_id = a.patient_id
									AND p.is_active = TRUE
							 WHERE a.provider_name ILIKE '%' || $1 || '%'
									AND ($2::text IS NULL OR a.status = $2)
							 ORDER BY a.appointment_date ASC,
									  a.appointment_id ASC
							 LIMIT 10`,
							[
									providerName,
									status
							]
					);
					
					// Filter appointments to patients this user can access
					const accessibleAppointments = [];

					for (const appointment of result.rows) {
						if (await hasPatientAccess(req.user, appointment.patient_id)) {
							accessibleAppointments.push(appointment);
						}
					}

					result.rows = accessibleAppointments;

					if (result.rows.length === 0) {
							return res.json({
									reply: `No appointments found for provider ${providerName}.`
							});
					}

					return res.json({
							reply: 'Appointments retrieved successfully.',
							provider_name: providerName,
							appointments: result.rows
					});
			}






			// ==========================================
			// AI APPOINTMENT LOOKUP - INCOMPLETE PATIENT NAME
			// ==========================================





			const incompleteAppointmentNameMatch = message.match(
				/^\s*(?:show|find|get|retrieve|look\s+up|check)\s+(?:(?:scheduled|confirmed|cancelled)\s+)?appointments?\s+(?:for|of)\s+(?:patient\s+)?([A-Za-z][A-Za-z'-]*)\s*[?.!]*$|^\s*(?:show|find|get)\s+([A-Za-z][A-Za-z'-]*)'s\s+appointments?\s*[?.!]*$/i
			);

				
			if (
				incompleteAppointmentNameMatch &&
				!/^\s*(?:show|find|get|retrieve|look\s+up|check)\s+(?:(?:scheduled|confirmed|cancelled)\s+)?appointments?\s+(?:for|of)\s+patient\s+(?:zero|one|two|three|four|five|six|seven|eight|nine|ten)\s*[?.!]*$/i.test(message)
			) {
				
				return res.json({
					reply: "Please provide the patient's full name or patient ID to look up appointments."
				});
			}











			// ==========================================
			// AI APPOINTMENT LOOKUP BY PATIENT NAME
			// ==========================================

			const appointmentNameMatch = message.match(
					/^\s*(?:(?:show|find|get|retrieve|look\s+up|check)\s+(?:me\s+)?(?:(scheduled|confirmed|cancelled)\s+)?(?:all\s+)?appointments?\s+(?:for|of)\s+(?:patient\s+)?([A-Za-z][A-Za-z'-]*)\s+([A-Za-z][A-Za-z'-]*)|(?:what|which)\s+appointments?\s+(?:does|do)\s+([A-Za-z][A-Za-z'-]*)\s+([A-Za-z][A-Za-z'-]*)\s+have|(?:show|find|get)\s+([A-Za-z][A-Za-z'-]*)\s+([A-Za-z][A-Za-z'-]*)'s\s+appointments?)(?:\s+from\s+(\d{4}-\d{2}-\d{2})\s+to\s+(\d{4}-\d{2}-\d{2})|\s+(?:in\s+)?(today|tomorrow|this\s+week|next\s+week|this\s+month|january|february|march|april|may|june|july|august|september|october|november|december))?\s*[?.!]*$/i
			);


			if (
				appointmentNameMatch &&
				!/^\s*(?:show|find|get|retrieve|look\s+up|check)\s+(?:(?:scheduled|confirmed|cancelled)\s+)?appointments?\s+(?:for|of)\s+patient\s+(?:number\s+)?(?:zero|one|two|three|four|five|six|seven|eight|nine|ten)\s*[?.!]*$/i.test(message)
			) {

				const firstName =
						appointmentNameMatch[2] ||
						appointmentNameMatch[4] ||
						appointmentNameMatch[6];

				const lastName =
						appointmentNameMatch[3] ||
						appointmentNameMatch[5] ||
						appointmentNameMatch[7];

				let patients = await getPatientByNameForAI(
					firstName,
					lastName
				);

				// Filter patients to records this user can access
				const accessiblePatients = [];

				for (const patient of patients) {
					if (await hasPatientAccess(req.user, patient.patient_id)) {
						accessiblePatients.push(patient);
					}
				}

				patients = accessiblePatients;





				if (patients.length === 0) {

					// Only administrators may search inactive patients.
					if (!req.user || req.user.role !== 'admin') {
						return res.json({
							reply: `No active patient found with name ${firstName} ${lastName}.`
						});
					}

					const inactiveResult =
						await AI_AGENT_TOOL_HANDLERS.search_inactive_patient_by_name(
							{
								first_name: firstName,
								last_name: lastName
							},
							req.user
						);

					if (!inactiveResult || inactiveResult.count === 0) {
						return res.json({
							reply: `No patient found with name ${firstName} ${lastName}.`
						});
					}

					if (inactiveResult.count > 1) {
						return res.json({
							reply: 'Multiple inactive patients found with this name. Please use a patient ID to select the correct record.',
							patients: inactiveResult.patients.map(patient => ({
								patient_id: patient.patient_id,
								first_name: patient.first_name,
								last_name: patient.last_name,
								is_active: false
							}))
						});
					}

					const historicalResult =
						await AI_AGENT_TOOL_HANDLERS.list_inactive_patient_appointments(
							{
								patient_id: inactiveResult.patients[0].patient_id
							},
							req.user
						);

					let historicalAppointments = historicalResult.appointments || [];

					const inactiveStatus = appointmentNameMatch[1]
						? appointmentNameMatch[1].toUpperCase()
						: null;

					if (inactiveStatus) {
						historicalAppointments = historicalAppointments.filter(
							appointment => appointment.status === inactiveStatus
						);
					}

					let inactiveDateRange = null;

					if (appointmentNameMatch[8] && appointmentNameMatch[9]) {
						const startDate = appointmentNameMatch[8];
						const endDate = appointmentNameMatch[9];

						const startRange = getAppointmentDateRange(startDate);
						const endRange = getAppointmentDateRange(endDate);

						if (!startRange || !endRange || endDate < startDate) {
							return res.json({
								reply: 'Invalid date range. Please provide valid dates in YYYY-MM-DD format, with the end date on or after the start date.'
							});
						}

						inactiveDateRange = {
							startDate: startRange.startDate,
							endDate: endRange.endDate
						};
					} else {
						inactiveDateRange = getAppointmentDateRange(
							appointmentNameMatch[10]
						);
					}

					if (inactiveDateRange) {
						const startTime = new Date(inactiveDateRange.startDate).getTime();
						const endTime = new Date(inactiveDateRange.endDate).getTime();

						historicalAppointments = historicalAppointments.filter(appointment => {
							const appointmentTime = new Date(
								appointment.appointment_date
							).getTime();

							return appointmentTime >= startTime &&
								appointmentTime < endTime;
						});
					}

					return res.json({
						reply: historicalAppointments.length > 0
							? 'Historical appointments retrieved successfully. Read-only review.'
							: 'No matching historical appointments found. Read-only review.',
						...historicalResult,
						count: historicalAppointments.length,
						appointments: historicalAppointments
					});
				}




				if (patients.length > 1) {
					return res.json({
						reply: 'Multiple patients found with this name. Please use a patient ID to select the correct record.',
						patients: patients.map(patient => ({
							patient_id: patient.patient_id,
							first_name: patient.first_name,
							last_name: patient.last_name
						}))
					});
				}

				const patient = patients[0];

				const status = appointmentNameMatch[1]
						? appointmentNameMatch[1].toUpperCase()
						: null;




				let dateRange = null;

				// Handle an explicit date range
				if (
						appointmentNameMatch[8] &&
						appointmentNameMatch[9]
				) {

						const startDate = appointmentNameMatch[8];
						const endDate = appointmentNameMatch[9];

						const startRange = getAppointmentDateRange(startDate);
						const endRange = getAppointmentDateRange(endDate);

						if (
								!startRange ||
								!endRange ||
								endDate < startDate
						) {
								return res.json({
										reply: 'Invalid date range. Please provide valid dates in YYYY-MM-DD format, with the end date on or after the start date.'
								});
						}

						dateRange = {
								startDate: startRange.startDate,
								endDate: endRange.endDate
						};

				} else {

						// Preserve existing relative-date behavior
						const datePeriod = appointmentNameMatch[10];

						dateRange = getAppointmentDateRange(datePeriod);
				}



				const result = await pool.query(
					`SELECT
						appointment_id,
						appointment_date,
						CASE
							WHEN LENGTH(appointment_type) > 100
							THEN LEFT(appointment_type, 100) || '...'
							ELSE appointment_type
						END AS appointment_type,
						CASE
							WHEN LENGTH(provider_name) > 100
							THEN LEFT(provider_name, 100) || '...'
							ELSE provider_name
						END AS provider_name,
						status,
						CASE
							WHEN LENGTH(reason) > 250
							THEN LEFT(reason, 250) || '...'
							ELSE reason
						END AS reason
					 FROM appointments
					 WHERE patient_id = $1
						AND ($2::text IS NULL OR status = $2)
						AND ($3::timestamp IS NULL OR appointment_date >= $3)
						AND ($4::timestamp IS NULL OR appointment_date < $4)
						ORDER BY appointment_date ASC,
								 appointment_id ASC
						LIMIT 10`,
						[
							patient.patient_id,
							status,
							dateRange ? dateRange.startDate : null,
							dateRange ? dateRange.endDate : null
						]
				);

				if (result.rows.length === 0) {
					return res.json({
						reply: 'No appointments found for this patient.'
					});
				}

				return res.json({
					reply: 'Appointments retrieved successfully.',
					patient_id: patient.patient_id,
					patient_name: `${patient.first_name} ${patient.last_name}`,
					appointments: result.rows
				});
			}







			// ==========================================
			// PATIENT LOOKUP BY EMAIL
			// ==========================================

			const patientEmailMatch = message.match(
					/^\s*(?:find|get|show|retrieve|look\s+up|check)\s+(?:the\s+)?patient\s+(?:(?:by|with)\s+)?email\s*[:=]?\s*([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})\s*[?.!]*$/i
			);

			if (patientEmailMatch) {

					const email = patientEmailMatch[1].trim();

					let patients = await getPatientByEmailForAI(email);

					// Filter patients to records this user can access
					const accessiblePatients = [];

					for (const patient of patients) {
						if (await hasPatientAccess(req.user, patient.patient_id)) {
							accessiblePatients.push(patient);
						}
					}

					patients = accessiblePatients;

					if (patients.length === 0) {
							return res.json({
									reply: `No active patient found with email ${email}.`
							});
					}

					if (patients.length === 1) {
							return res.json({
									reply: 'Patient record retrieved successfully.',
									patient: patients[0]
							});
					}

					return res.json({
							reply: 'Multiple patients found with this email.',
							patients: patients
					});
			}


			// ==========================================
			// PATIENT LOOKUP BY PHONE
			// ==========================================

			const patientPhoneMatch = message.match(
					/^\s*(?:find|get|show|retrieve|look\s+up|check)\s+(?:the\s+)?patient\s+(?:(?:by|with)\s+)?phone(?:\s+number)?\s*[:=]?\s*(\+?\d[\d\s().-]{5,}\d)\s*[?.!]*$/i
			);

			if (patientPhoneMatch) {

					const phone = patientPhoneMatch[1].trim();

					let patients = await getPatientByPhoneForAI(phone);

					// Filter patients to records this user can access
					const accessiblePatients = [];

					for (const patient of patients) {
						if (await hasPatientAccess(req.user, patient.patient_id)) {
							accessiblePatients.push(patient);
						}
					}

					patients = accessiblePatients;

					if (patients.length === 0) {
							return res.json({
									reply: `No active patient found with phone number ${phone}.`
							});
					}

					if (patients.length === 1) {
							return res.json({
									reply: 'Patient record retrieved successfully.',
									patient: patients[0]
							});
					}

					return res.json({
							reply: 'Multiple patients found with this phone number.',
							patients: patients
					});
			}






			// ==========================================
			// PATIENT LOOKUP BY DATE OF BIRTH
			// ==========================================

			const patientDOBMatch = message.match(
					/^\s*(?:find|get|show|retrieve|look\s+up|check)\s+(?:the\s+)?patient\s+(?:(?:by|with)\s+)?(?:date\s+of\s+birth|dob)\s*[:=]?\s*(\d{4}-\d{2}-\d{2})\s*[?.!]*$/i
			);

			if (patientDOBMatch) {

					const dob = patientDOBMatch[1];

					let patients = await getPatientByDOBForAI(dob);

					// Filter patients to records this user can access
					const accessiblePatients = [];

					for (const patient of patients) {
						if (await hasPatientAccess(req.user, patient.patient_id)) {
							accessiblePatients.push(patient);
						}
					}

					patients = accessiblePatients;

					if (patients.length === 0) {
							return res.json({
									reply: `No active patient found with date of birth ${dob}.`
							});
					}

					if (patients.length === 1) {
							return res.json({
									reply: 'Patient record retrieved successfully.',
									patient: patients[0]
							});
					}

					return res.json({
							reply: 'Multiple patients found with this date of birth. Please use a patient ID to select the correct record.',
							patients: patients
					});
			}






			// ==========================================
                        // ADMIN-ONLY INACTIVE PATIENT HISTORICAL LOOKUP
                        const inactivePatientMatch = message.match(
                            /\b(?:find|search|show|get|retrieve|look\s+up|check)\s+(?:for\s+)?(?:the\s+)?(?:historical\s+)?(?:inactive|old|deactivated)\s+patient\s+(?:named\s+)?([A-Za-z][A-Za-z'-]*)\s+([A-Za-z][A-Za-z'-]*)\b/i
                        );

                        if (inactivePatientMatch) {
                            if (!req.user || req.user.role !== 'admin') {
                                return res.status(403).json({
                                    reply: 'Access denied. Only administrators can review inactive patient records.'
                                });
                            }

                            const inactiveResult =
                                await AI_AGENT_TOOL_HANDLERS.search_inactive_patient_by_name(
                                    {
                                        first_name: inactivePatientMatch[1],
                                        last_name: inactivePatientMatch[2]
                                    },
                                    req.user
                                );

                            if (!inactiveResult || inactiveResult.count === 0) {
                                return res.json({
                                    reply: `No inactive patient found with name ${inactivePatientMatch[1]} ${inactivePatientMatch[2]}.`
                                });
                            }

                            const inactivePatients = inactiveResult.patients;

                            return res.json({
                                reply: inactivePatients.map(patient =>
                                    `Inactive patient found: ID ${patient.patient_id}, ${patient.first_name} ${patient.last_name}, DOB: ${patient.date_of_birth || 'Not available'}. Historical records are available for read-only review.`
                                ).join('\n'),
                                patients: inactivePatients
                            });
                        }
			
			
			


			
			
			
			// PATIENT NAME LOOKUP INTENT
			// ==========================================

			const patientNameMatch = message.match(
				/\b(?:find|get|show|retrieve|look\s+up|check)\s+(?:the\s+)?patient\s+(?:named\s+)?([A-Za-z][A-Za-z'-]*)\s+([A-Za-z][A-Za-z'-]*)\b|\bpatient\s+(?:named\s+)?([A-Za-z][A-Za-z'-]*)\s+([A-Za-z][A-Za-z'-]*)\b/i
			);
						
 
			//const patientNameMatch = message.match(
			//	/\b(?:find|get|show|retrieve|look\s+up|check)\s+(?:the\s+)?(?:patient\s+)?(?!patient\b|id\b)([A-Za-z][A-Za-z'-]*)\s+(?!id\b)([A-Za-z][A-Za-z'-]*)\b/i
			//);

			//if (
			//	patientNameMatch &&
			//	!/^\s*(?:show|find|get|retrieve|look\s+up|check)\s+(?:(?:scheduled|confirmed|cancelled)\s+)?appointments?\s+(?:for|of)\s+patient\s+number\s+(?:zero|one|two|three|four|five|six|seven|eight|nine|ten)\s*[?.!]*$/i.test(message)
			//) {


			if (
				!resolveAggregatePatientSummaryIntent(message) &&
				patientNameMatch &&
				!/^\s*(?:show|find|get|retrieve|look\s+up|check)\s+(?:(?:scheduled|confirmed|cancelled)\s+)?appointments?\s+(?:for|of)\s+patient\s+(?:number\s+)?(?:zero|one|two|three|four|five|six|seven|eight|nine|ten)\s*[?.!]*$/i.test(message)
			) {



				const firstName = patientNameMatch[1] || patientNameMatch[3];
				const lastName = patientNameMatch[2] || patientNameMatch[4];



				let patients = await getPatientByNameForAI(
					firstName,
					lastName
				);

				// Filter patients to records this user can access
				const accessiblePatients = [];

				for (const patient of patients) {
					if (await hasPatientAccess(req.user, patient.patient_id)) {
						accessiblePatients.push(patient);
					}
				}

				patients = accessiblePatients;

				if (patients.length === 0) {
					return res.json({
						reply: `No active patient found with name ${firstName} ${lastName}.`
					});
				}

				
				
				if (patients.length === 1) {
						const patientReply = {
								reply: 'Patient record retrieved successfully.',
								patient: patients[0]
						};

						await saveAIConversationTurn(
								req.user.user_id,
								conversation_id,
								message.trim(),
								JSON.stringify(patientReply)
						);

						return res.json(patientReply);
				}

				
				return res.json({
					reply: 'Multiple patients found with this name. Please use a patient ID to select the correct record.',
					patients: patients.map(patient => ({
						patient_id: patient.patient_id,
						first_name: patient.first_name,
						last_name: patient.last_name
					}))
				});
				
				
			}





            // ==========================================
            // AI APPOINTMENT LOOKUP INTENT
            // ==========================================


			// Handle appointment requests with a missing patient ID
			const missingAppointmentIdMatch = message.match(
				/^\s*(?:show|find|get|retrieve|look\s+up|check)\s+(?:(?:scheduled|confirmed|cancelled)\s+)?appointments?\s+(?:for|of)\s+patient\s*[?.!]*$/i
			);

			if (missingAppointmentIdMatch) {
				return res.json({
					reply: 'Please provide a patient ID.'
				});
			}



			// Handle appointment requests with a non-numeric patient ID
			const invalidAppointmentIdMatch = message.match(
				/^\s*(?:show|find|get|retrieve|look\s+up|check)\s+(?:(?:scheduled|confirmed|cancelled)\s+)?appointments?\s+(?:for|of)\s+patient\s+(?:with\s+)?(?:id\s*)?#?([A-Za-z][A-Za-z0-9_-]*)\s*[?.!]*$/i
			);


			if (
				invalidAppointmentIdMatch &&
				!/^(?:zero|one|two|three|four|five|six|seven|eight|nine|ten)$/i.test(
					invalidAppointmentIdMatch[1]
				)
			) {
				return res.json({
					reply: 'Invalid patient ID. Please provide a numeric patient ID.'
				});
			}


			const appointmentMatch = message.match(
				/^\s*(?:show|find|get|retrieve|look\s+up|check)\s+(?:(scheduled|confirmed|cancelled)\s+)?appointments?\s+(?:for|of)\s+patient\s+(?:number\s+)?(?:with\s+)?(?:id\s*)?#?(-?\d+|zero|one|two|three|four|five|six|seven|eight|nine|ten)(?:\s+(?:(?:in|on)\s+)?(today|tomorrow|this\s+week|next\s+week|this\s+month|january|february|march|april|may|june|july|august|september|october|november|december|\d{4}-\d{2}-\d{2}))?\s*[?.!]*$/i
			);
			

			if (appointmentMatch) {

				const numberWords = {
					zero: 0,
					one: 1,
					two: 2,
					three: 3,
					four: 4,
					five: 5,
					six: 6,
					seven: 7,
					eight: 8,
					nine: 9,
					ten: 10
				};

				const rawPatientId = appointmentMatch[2].toLowerCase();

				const patientId = numberWords[rawPatientId] !== undefined
					? numberWords[rawPatientId]
					: Number(rawPatientId);

				// Validate patient ID
				if (
					!Number.isSafeInteger(patientId) ||
					patientId <= 0
				) {
					return res.json({
						reply: 'Invalid patient ID.'
					});
				}

				// Check whether patient exists and is active
				const patient = await getPatientById(patientId);

				if (!patient) {
					return res.json({
						reply: `No active patient found with ID ${patientId}.`
					});
				}


				// Verify the user has access to this patient
				if (!(await hasPatientAccess(req.user, patientId))) {
					return res.json({
						reply: `No active patient found with ID ${patientId}.`
					});
				}


				// Optional appointment status filter
				 

				 	 
                const status = appointmentMatch[1]
                    ? appointmentMatch[1].toUpperCase()
                    : null;


				const dateRange = getAppointmentDateRange(
					appointmentMatch[3]
				);


                // Retrieve appointments
                const result = await pool.query(
                    `SELECT
						appointment_id,
						appointment_date,
						CASE
							WHEN LENGTH(appointment_type) > 100
							THEN LEFT(appointment_type, 100) || '...'
							ELSE appointment_type
						END AS appointment_type,
						CASE
							WHEN LENGTH(provider_name) > 100
							THEN LEFT(provider_name, 100) || '...'
							ELSE provider_name
						END AS provider_name,
						status,
						CASE
							WHEN LENGTH(reason) > 250
							THEN LEFT(reason, 250) || '...'
							ELSE reason
						END AS reason
					FROM appointments
					WHERE patient_id = $1
						AND ($2::text IS NULL OR status = $2)
						AND ($3::timestamp IS NULL OR appointment_date >= $3)
						AND ($4::timestamp IS NULL OR appointment_date < $4)
						ORDER BY appointment_date ASC,
								 appointment_id ASC
					LIMIT 10`,
						[
							patientId,
							status,
							dateRange ? dateRange.startDate : null,
							dateRange ? dateRange.endDate : null
						]
                );

                if (result.rows.length === 0) {
                    return res.json({
                        reply: 'No appointments found for this patient.'
                    });
                }

                return res.json({
                    reply: 'Appointments retrieved successfully.',
                    patient_id: patient.patient_id,
                    patient_name: `${patient.first_name} ${patient.last_name}`,
                    appointments: result.rows
                });
            }








			// ==========================================
			// GEMINI AI AGENT
			// ==========================================

			if (process.env.ENABLE_GEMINI_AGENT !== 'true') {
				return res.json({
					reply:
						'The AI Agent is currently disabled. ' +
						'Existing patient and appointment operations remain available.'
				});
			}

			const previousContents = await getAIConversationContents(
				req.user.user_id,
				conversation_id
			);

			const agentReply = await runGeminiAIAgent(
				message.trim(),
				previousContents,
				req.user
			);

			await saveAIConversationTurn(
				req.user.user_id,
				conversation_id,
				message.trim(),
				agentReply
			);

			return res.json({
				reply: agentReply
			});


        } catch (error) {

            console.error('AI chat error:', error);

            res.status(502).json({
                error: 'Unable to generate AI response'
            });

        }
    }
);





const validateRequest = (req, res, next) => {
    const errors = validationResult(req);

    if (!errors.isEmpty()) {
        return res.status(400).json({
            success: false,
            message: 'Validation failed',
            errors: errors.array()
        });
    }

    next();
};



// ==========================================
// MASTER DATA API - PROVIDERS
// ==========================================

app.get(
    '/api/master-data/providers',
    authenticateToken,
    authorizeRoles('admin', 'doctor', 'nurse'),
    async (req, res) => {
        try {
            const includeInactive =
                req.user.role === 'admin' &&
                req.query.include_inactive === 'true';

            const result = await pool.query(
				`SELECT provider_id, provider_name, name_prefix,
						first_name, last_name, specialty,
						npi_number, email, phone, is_active
				 FROM provider_master
				 WHERE ($1::boolean = TRUE OR is_active = TRUE)
				 ORDER BY last_name ASC NULLS LAST, first_name ASC`,
                [includeInactive]
            );

            res.status(200).json({
                success: true,
                providers: result.rows
            });
        } catch (error) {
            console.error('Get providers error:', error);
            res.status(500).json({
                success: false,
                message: 'Unable to retrieve providers'
            });
        }
    }
);


// ==========================================
// MASTER DATA API - APPOINTMENT TYPES
// ==========================================

app.get(
    '/api/master-data/appointment-types',
    authenticateToken,
    authorizeRoles('admin', 'doctor', 'nurse'),
    async (req, res) => {
        try {
            const includeInactive =
                req.user.role === 'admin' &&
                req.query.include_inactive === 'true';

            const result = await pool.query(
                `SELECT appointment_type_id, appointment_type_name,
                        default_duration_minutes, description, is_active
                 FROM appointment_type_master
                 WHERE ($1::boolean = TRUE OR is_active = TRUE)
                 ORDER BY appointment_type_name ASC`,
                [includeInactive]
            );

            res.status(200).json({
                success: true,
                appointment_types: result.rows
            });
        } catch (error) {
            console.error('Get appointment types error:', error);
            res.status(500).json({
                success: false,
                message: 'Unable to retrieve appointment types'
            });
        }
    }
);



// ==========================================
// MASTER DATA API - CREATE PROVIDER (ADMIN)
// ==========================================

app.post(
    '/api/master-data/providers',
    authenticateToken,
    authorizeRoles('admin'),
    async (req, res) => {
        try {
            const {
                name_prefix,
                first_name,
                last_name,
                specialty,
                npi_number,
                email,
                phone
            } = req.body;

            if (
                name_prefix !== undefined &&
                name_prefix !== null &&
                typeof name_prefix !== 'string'
            ) {
                return res.status(400).json({
                    success: false,
                    message: 'Name prefix must be a string.'
                });
            }

            const prefixInput =
                typeof name_prefix === 'string'
                    ? name_prefix.trim().toLowerCase()
                    : '';

            const prefixMap = {
                'dr.': 'Dr.',
                'dr': 'Dr.',
                'nurse': 'Nurse'
            };

            const normalizedPrefix =
                prefixMap[prefixInput.toLowerCase()] || null;

            if (prefixInput && !normalizedPrefix) {
                return res.status(400).json({
                    success: false,
                    message: 'Name prefix must be Dr. or Nurse'
                });
            }

            if (
                typeof first_name !== 'string' ||
                !first_name.trim() ||
                first_name.trim().length > 150
            ) {
                return res.status(400).json({
                    success: false,
                    message: 'A valid first name is required (maximum 150 characters)'
                });
            }

            if (
                last_name !== undefined &&
                last_name !== null &&
                (typeof last_name !== 'string' ||
                 last_name.trim().length > 150)
            ) {
                return res.status(400).json({
                    success: false,
                    message: 'Last name must be a string of maximum 150 characters'
                });
            }

            const firstName = first_name.trim();
            const lastName = last_name?.trim() || null;

            const providerName = [
                normalizedPrefix,
                firstName,
                lastName
            ].filter(Boolean).join(' ');

            if (providerName.length > 150) {
                return res.status(400).json({
                    success: false,
                    message: 'Combined provider name cannot exceed 150 characters'
                });
            }

            const optionalFields = [
                { value: specialty, name: 'Specialty', max: 150 },
                { value: npi_number, name: 'NPI number', max: 20 },
                { value: email, name: 'Email', max: 255 },
                { value: phone, name: 'Phone', max: 30 }
            ];

            for (const field of optionalFields) {
                if (
                    field.value !== undefined &&
                    field.value !== null &&
                    (typeof field.value !== 'string' ||
                     field.value.trim().length > field.max)
                ) {
                    return res.status(400).json({
                        success: false,
                        message: `${field.name} must be a string of maximum ${field.max} characters`
                    });
                }
            }

            const result = await pool.query(
                `INSERT INTO provider_master
                    (provider_name, name_prefix, first_name, last_name,
                     specialty, npi_number, email, phone)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
                 RETURNING provider_id, provider_name, name_prefix,
                           first_name, last_name, specialty,
                           npi_number, email, phone, is_active`,
                [
                    providerName,
                    normalizedPrefix,
                    firstName,
                    lastName,
                    specialty?.trim() || null,
                    npi_number?.trim() || null,
                    email?.trim() || null,
                    phone?.trim() || null
                ]
            );

            res.status(201).json({
                success: true,
                message: 'Provider created successfully',
                provider: result.rows[0]
            });
        } catch (error) {
            if (error.code === '23505') {
                return res.status(409).json({
                    success: false,
                    message: 'A provider with this name already exists'
                });
            }

            console.error('Create provider error:', error);
            res.status(500).json({
                success: false,
                message: 'Unable to create provider'
            });
        }
    }
);



// ==========================================
// MASTER DATA API - UPDATE PROVIDER (ADMIN)
// ==========================================

app.put(
    '/api/master-data/providers/:id',
    authenticateToken,
    authorizeRoles('admin'),
    async (req, res) => {
        try {
            const providerId = Number(req.params.id);

            if (!Number.isInteger(providerId) || providerId <= 0) {
                return res.status(400).json({
                    success: false,
                    message: 'Invalid provider ID'
                });
            }

            const {
                name_prefix,
                first_name,
                last_name,
                specialty,
                npi_number,
                email,
                phone,
                is_active
            } = req.body;


            if (
                name_prefix !== undefined &&
                name_prefix !== null &&
                typeof name_prefix !== 'string'
            ) {
                return res.status(400).json({
                    success: false,
                    message: 'Name prefix must be a string.'
                });
            }

			const prefixInput =
				typeof name_prefix === 'string'
					? name_prefix.trim().toLowerCase()
					: '';

            const prefixMap = {
                'dr.': 'Dr.',
                'dr': 'Dr.',
                'nurse': 'Nurse'
            };

            const normalizedPrefix =
                prefixMap[prefixInput.toLowerCase()] || null;

            if (prefixInput && !normalizedPrefix) {
                return res.status(400).json({
                    success: false,
                    message: 'Name prefix must be Dr. or Nurse'
                });
            }

            if (
                typeof first_name !== 'string' ||
                !first_name.trim() ||
                first_name.trim().length > 150
            ) {
                return res.status(400).json({
                    success: false,
                    message: 'A valid first name is required (maximum 150 characters)'
                });
            }

            if (
                last_name !== undefined &&
                last_name !== null &&
                (typeof last_name !== 'string' ||
                 last_name.trim().length > 150)
            ) {
                return res.status(400).json({
                    success: false,
                    message: 'Last name must be a string of maximum 150 characters'
                });
            }

            const firstName = first_name.trim();
            const lastName = last_name?.trim() || null;

            const providerName = [
                normalizedPrefix,
                firstName,
                lastName
            ].filter(Boolean).join(' ');

            if (providerName.length > 150) {
                return res.status(400).json({
                    success: false,
                    message: 'Combined provider name cannot exceed 150 characters'
                });
            }

            const optionalFields = [
                ['specialty', specialty, 150],
                ['npi_number', npi_number, 20],
                ['email', email, 255],
                ['phone', phone, 30]
            ];

            for (const [field, value, maxLength] of optionalFields) {
                if (
                    value !== undefined &&
                    value !== null &&
                    (typeof value !== 'string' ||
                     value.trim().length > maxLength)
                ) {
                    return res.status(400).json({
                        success: false,
                        message: `Invalid ${field}; maximum length is ${maxLength} characters`
                    });
                }
            }

            if (
                is_active !== undefined &&
                typeof is_active !== 'boolean'
            ) {
                return res.status(400).json({
                    success: false,
                    message: 'is_active must be true or false'
                });
            }

            const result = await pool.query(
                `UPDATE provider_master
                 SET provider_name = $1,
                     name_prefix = $2,
                     first_name = $3,
                     last_name = $4,
                     specialty = $5,
                     npi_number = $6,
                     email = $7,
                     phone = $8,
                     is_active = COALESCE($9, is_active),
                     updated_at = CURRENT_TIMESTAMP
                 WHERE provider_id = $10
                 RETURNING provider_id, provider_name, name_prefix,
                           first_name, last_name, specialty,
                           npi_number, email, phone, is_active`,
                [
                    providerName,
                    normalizedPrefix,
                    firstName,
                    lastName,
                    specialty?.trim() || null,
                    npi_number?.trim() || null,
                    email?.trim() || null,
                    phone?.trim() || null,
                    is_active ?? null,
                    providerId
                ]
            );

            if (result.rows.length === 0) {
                return res.status(404).json({
                    success: false,
                    message: 'Provider not found'
                });
            }

            res.status(200).json({
                success: true,
                message: 'Provider updated successfully',
                provider: result.rows[0]
            });

        } catch (error) {
            if (error.code === '23505') {
                return res.status(409).json({
                    success: false,
                    message: 'A provider with this name already exists'
                });
            }

            console.error('Update provider error:', error);

            res.status(500).json({
                success: false,
                message: 'Unable to update provider'
            });
        }
    }
);



// ==========================================
// MASTER DATA API - UPDATE APPOINTMENT TYPE (ADMIN)
// ==========================================

app.put(
    '/api/master-data/appointment-types/:id',
    authenticateToken,
    authorizeRoles('admin'),
    async (req, res) => {
        try {
            const appointmentTypeId = Number(req.params.id);

            if (
                !Number.isInteger(appointmentTypeId) ||
                appointmentTypeId <= 0
            ) {
                return res.status(400).json({
                    success: false,
                    message: 'Invalid appointment type ID'
                });
            }

            const {
                appointment_type_name,
                default_duration_minutes,
                description,
                is_active
            } = req.body;

            const duration = Number(default_duration_minutes);

            if (
                typeof appointment_type_name !== 'string' ||
                !appointment_type_name.trim() ||
                appointment_type_name.trim().length > 100
            ) {
                return res.status(400).json({
                    success: false,
                    message: 'A valid appointment type name is required (maximum 100 characters)'
                });
            }

            if (
                !Number.isInteger(duration) ||
                duration < 1 ||
                duration > 1440
            ) {
                return res.status(400).json({
                    success: false,
                    message: 'Default duration must be between 1 and 1440 minutes'
                });
            }

            if (
                description !== undefined &&
                description !== null &&
                (typeof description !== 'string' || description.length > 2000)
            ) {
                return res.status(400).json({
                    success: false,
                    message: 'Description must be a string of no more than 2000 characters'
                });
            }

            if (
                is_active !== undefined &&
                typeof is_active !== 'boolean'
            ) {
                return res.status(400).json({
                    success: false,
                    message: 'is_active must be true or false'
                });
            }

            const result = await pool.query(
                `UPDATE appointment_type_master
                 SET appointment_type_name = $1,
                     default_duration_minutes = $2,
                     description = $3,
                     is_active = COALESCE($4, is_active),
                     updated_at = CURRENT_TIMESTAMP
                 WHERE appointment_type_id = $5
                 RETURNING appointment_type_id, appointment_type_name,
                           default_duration_minutes, description, is_active`,
                [
                    appointment_type_name.trim(),
                    duration,
                    description?.trim() || null,
                    is_active ?? null,
                    appointmentTypeId
                ]
            );

            if (result.rows.length === 0) {
                return res.status(404).json({
                    success: false,
                    message: 'Appointment type not found'
                });
            }

            res.status(200).json({
                success: true,
                message: 'Appointment type updated successfully',
                appointment_type: result.rows[0]
            });

        } catch (error) {
            if (error.code === '23505') {
                return res.status(409).json({
                    success: false,
                    message: 'This appointment type already exists'
                });
            }

            console.error('Update appointment type error:', error);

            res.status(500).json({
                success: false,
                message: 'Unable to update appointment type'
            });
        }
    }
);


// ==========================================
// MASTER DATA API - CREATE APPOINTMENT TYPE (ADMIN)
// ==========================================

app.post(
    '/api/master-data/appointment-types',
    authenticateToken,
    authorizeRoles('admin'),
    async (req, res) => {
        try {
            const {
                appointment_type_name,
                default_duration_minutes,
                description
            } = req.body;

            const duration = Number(default_duration_minutes ?? 30);

            if (
                typeof appointment_type_name !== 'string' ||
                !appointment_type_name.trim() ||
                appointment_type_name.trim().length > 100
            ) {
                return res.status(400).json({
                    success: false,
                    message: 'A valid appointment type name is required (maximum 100 characters)'
                });
            }

            if (
                !Number.isInteger(duration) ||
                duration < 1 ||
                duration > 1440
            ) {
                return res.status(400).json({
                    success: false,
                    message: 'Default duration must be between 1 and 1440 minutes'
                });
            }

            const result = await pool.query(
                `INSERT INTO appointment_type_master
                    (appointment_type_name, default_duration_minutes, description)
                 VALUES ($1, $2, $3)
                 RETURNING appointment_type_id, appointment_type_name,
                           default_duration_minutes, description, is_active`,
                [
                    appointment_type_name.trim(),
                    duration,
                    description?.trim() || null
                ]
            );

            res.status(201).json({
                success: true,
                message: 'Appointment type created successfully',
                appointment_type: result.rows[0]
            });
        } catch (error) {
            if (error.code === '23505') {
                return res.status(409).json({
                    success: false,
                    message: 'This appointment type already exists'
                });
            }

            console.error('Create appointment type error:', error);
            res.status(500).json({
                success: false,
                message: 'Unable to create appointment type'
            });
        }
    }
);


// ==========================================
// RBAC TEST API 1 - ADMIN ONLY
// ==========================================

// MASTER DATA API - INSURANCE COMPANIES
// ==========================================

app.get(
    '/api/master-data/insurance-companies',
    authenticateToken,
    authorizeRoles('admin'),
    async (req, res) => {
        try {
            const includeInactive = req.query.include_inactive === 'true';

            const result = await pool.query(
                `SELECT insurance_company_id, company_name, phone,
                        website, address, is_active
                 FROM public.insurance_companies
                 WHERE ($1::boolean = TRUE OR is_active = TRUE)
                 ORDER BY company_name ASC`,
                [includeInactive]
            );

            res.status(200).json({
                success: true,
                insurance_companies: result.rows
            });
        } catch (error) {
            console.error('Get insurance companies error:', error);
            res.status(500).json({
                success: false,
                message: 'Unable to retrieve insurance companies'
            });
        }
    }
);

app.post(
    '/api/master-data/insurance-companies',
    authenticateToken,
    authorizeRoles('admin'),
    async (req, res) => {
        try {
            const { company_name, phone, website, address } = req.body || {};

            if (
                typeof company_name !== 'string' ||
                !company_name.trim() ||
                company_name.trim().length > 150
            ) {
                return res.status(400).json({
                    success: false,
                    message: 'Company name is required and must not exceed 150 characters.'
                });
            }

            const optionalFields = [
                ['phone', phone, 30],
                ['website', website, 255],
                ['address', address, 2000]
            ];

            for (const [field, value, maxLength] of optionalFields) {
                if (
                    value !== undefined &&
                    value !== null &&
                    typeof value !== 'string'
                ) {
                    return res.status(400).json({
                        success: false,
                        message: `${field} must be text.`
                    });
                }

                if (typeof value === 'string' && value.trim().length > maxLength) {
                    return res.status(400).json({
                        success: false,
                        message: `${field} must not exceed ${maxLength} characters.`
                    });
                }
            }

            const result = await pool.query(
                `INSERT INTO public.insurance_companies
                    (company_name, phone, website, address)
                 VALUES ($1, $2, $3, $4)
                 RETURNING insurance_company_id, company_name,
                           phone, website, address, is_active`,
                [
                    company_name.trim(),
                    phone?.trim() || null,
                    website?.trim() || null,
                    address?.trim() || null
                ]
            );

            res.status(201).json({
                success: true,
                message: 'Insurance company created successfully.',
                insurance_company: result.rows[0]
            });
        } catch (error) {
            if (error.code === '23505') {
                return res.status(409).json({
                    success: false,
                    message: 'An insurance company with this name already exists.'
                });
            }

            console.error('Create insurance company error:', error);
            res.status(500).json({
                success: false,
                message: 'Unable to create insurance company.'
            });
        }
    }
);

app.put(
    '/api/master-data/insurance-companies/:id',
    authenticateToken,
    authorizeRoles('admin'),
    async (req, res) => {
        try {
            const companyId = Number(req.params.id);

            if (!Number.isSafeInteger(companyId) || companyId <= 0) {
                return res.status(400).json({
                    success: false,
                    message: 'Invalid insurance company ID.'
                });
            }

            const { company_name, phone, website, address, is_active } =
                req.body || {};

            if (
                typeof company_name !== 'string' ||
                !company_name.trim() ||
                company_name.trim().length > 150
            ) {
                return res.status(400).json({
                    success: false,
                    message: 'Company name is required and must not exceed 150 characters.'
                });
            }

            const optionalFields = [
                ['phone', phone, 30],
                ['website', website, 255],
                ['address', address, 2000]
            ];

            for (const [field, value, maxLength] of optionalFields) {
                if (
                    value !== undefined &&
                    value !== null &&
                    typeof value !== 'string'
                ) {
                    return res.status(400).json({
                        success: false,
                        message: `${field} must be text.`
                    });
                }

                if (typeof value === 'string' && value.trim().length > maxLength) {
                    return res.status(400).json({
                        success: false,
                        message: `${field} must not exceed ${maxLength} characters.`
                    });
                }
            }

            if (is_active !== undefined && typeof is_active !== 'boolean') {
                return res.status(400).json({
                    success: false,
                    message: 'is_active must be true or false.'
                });
            }

            const result = await pool.query(
                `UPDATE public.insurance_companies
                 SET company_name = $1,
                     phone = $2,
                     website = $3,
                     address = $4,
                     is_active = COALESCE($5, is_active),
                     updated_at = CURRENT_TIMESTAMP
                 WHERE insurance_company_id = $6
                 RETURNING insurance_company_id, company_name,
                           phone, website, address, is_active`,
                [
                    company_name.trim(),
                    phone?.trim() || null,
                    website?.trim() || null,
                    address?.trim() || null,
                    is_active ?? null,
                    companyId
                ]
            );

            if (result.rows.length === 0) {
                return res.status(404).json({
                    success: false,
                    message: 'Insurance company not found.'
                });
            }

            res.status(200).json({
                success: true,
                message: 'Insurance company updated successfully.',
                insurance_company: result.rows[0]
            });
        } catch (error) {
            if (error.code === '23505') {
                return res.status(409).json({
                    success: false,
                    message: 'An insurance company with this name already exists.'
                });
            }

            console.error('Update insurance company error:', error);
            res.status(500).json({
                success: false,
                message: 'Unable to update insurance company.'
            });
        }
    }
);


app.get(
    '/auth/admin-test',
    authenticateToken,
    authorizeRoles('admin'),
    (req, res) => {
        res.status(200).json({
            message: 'Admin access granted',
            user: req.user
        });
    }
);


// ==========================================
// RBAC TEST API 2 - DOCTOR OR NURSE
// ==========================================

app.get(
    '/auth/clinical-test',
    authenticateToken,
    authorizeRoles('doctor', 'nurse'),
    (req, res) => {
        res.status(200).json({
            message: 'Clinical access granted',
            user: req.user
        });
    }
);



// ==========================================
// AUTH API 3 - GET LOGGED-IN USER PROFILE
// ==========================================

app.get('/auth/me', authenticateToken, async (req, res) => {

    try {

        const result = await pool.query(
            `SELECT user_id, full_name, email, role, is_active, created_at
             FROM app_users
             WHERE user_id = $1
             AND is_active = TRUE`,
            [req.user.user_id]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                message: 'User not found or inactive'
            });
        }

        res.status(200).json({
            message: 'Authenticated successfully',
            user: result.rows[0]
        });

    } catch (error) {

        console.error('Profile error:', error);

        res.status(500).json({
            message: 'Unable to retrieve user profile'
        });
    }
});




// Test database connection
app.get('/health', async (req, res) => {
    try {
        const result = await pool.query(
            'SELECT NOW() AS database_time'
        );

        res.json({
            status: 'Connected',
            database_time: result.rows[0].database_time
        });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});



// ======================================
// patients
// ======================================
// Get all patients
app.get(
    '/api/patients',
    authenticateToken,
    authorizeRoles('admin', 'doctor', 'nurse'),
    async (req, res) => {
        try {
            const result = await pool.query(
				`SELECT p.*
				 FROM patients p
				 WHERE p.is_active = TRUE
				   AND (
					   $1 = 'admin'
					   OR EXISTS (
						   SELECT 1
						   FROM patient_user_assignments a
						   WHERE a.patient_id = p.patient_id
							 AND a.user_id = $2
							 AND a.assignment_role = $1
							 AND a.is_active = TRUE
					   )
				   )
				 ORDER BY p.patient_id`,
				[req.user.role, req.user.user_id]
			);

            res.json(result.rows);

        } catch (error) {
            console.error('Get all patients error:', error);

            res.status(500).json({
                success: false,
                message: 'Unable to retrieve patients'
            });
        }
    }
);



// Get ONE patient
app.get(
    '/api/patients/:id',
    authenticateToken,
    authorizeRoles('admin', 'doctor', 'nurse'),
    async (req, res) => {
        try {
			
			if (!(await hasPatientAccess(req.user, req.params.id))) {
				return res.status(404).json({
					success: false,
					message: 'Patient not found'
				});
			}
			
			
			const patient = await getPatientById(req.params.id);

			if (!patient) {
				return res.status(404).json({
					success: false,
					message: 'Patient not found'
				});
			}

			res.json({
				success: true,
				patient: patient
			});			





        } catch (error) {
            console.error('Get patient error:', error);

            res.status(500).json({
                success: false,
                message: 'Unable to retrieve patient'
            });
        }
    }
);



// Add patient
app.post(
    '/api/patients',
	authenticateToken,
    authorizeRoles('admin', 'doctor', 'nurse'),
	
    [
        body('first_name')
            .trim()
            .notEmpty()
            .withMessage('First name is required'),

        body('last_name')
            .trim()
            .notEmpty()
            .withMessage('Last name is required'),

        body('date_of_birth')
            .notEmpty()
            .withMessage('Date of birth is required')
            .isISO8601()
            .withMessage('Enter a valid date (YYYY-MM-DD)'),

        body('gender')
            .optional({ checkFalsy: true })
            .trim(),

        body('email')
            .optional({ checkFalsy: true })
            .isEmail()
            .withMessage('Enter a valid email address'),

        body('phone')
            .optional({ checkFalsy: true })
            .trim()
    ],

    validateRequest,
    async (req, res) => {
        let client;
        let transactionStarted = false;

        try {
            client = await pool.connect();

            await client.query('BEGIN');
            transactionStarted = true;

            const {
                first_name,
                last_name,
                date_of_birth,
                gender,
                email,
                phone
            } = req.body;

            // Create the patient
            const result = await client.query(
                `INSERT INTO patients
                (first_name, last_name, date_of_birth,
                 gender, email, phone)
                VALUES ($1, $2, $3, $4, $5, $6)
                RETURNING *`,
                [
                    first_name,
                    last_name,
                    date_of_birth,
                    gender,
                    email,
                    phone
                ]
            );

            const newPatient = result.rows[0];

            // Automatically assign the patient to the
            // doctor or nurse who created the patient.
            if (['doctor', 'nurse'].includes(req.user.role)) {

                await client.query(
                    `INSERT INTO patient_user_assignments
                    (patient_id, user_id, assignment_role)
                    VALUES ($1, $2, $3)`,
                    [
                        newPatient.patient_id,
                        req.user.user_id,
                        req.user.role
                    ]
                );
            }

            await recordActivityAudit({
                actor: req.user,
                actionType: 'PATIENT_CREATED',
                entityType: 'patient',
                entityId: newPatient.patient_id,
                patientId: newPatient.patient_id,
                summary: 'Patient record created',
                details: {
                    source: 'patient_registration'
                }
            }, client);

            await client.query('COMMIT');
            transactionStarted = false;

            res.status(201).json({
                message: 'Patient registered successfully',
                patient: newPatient
            });

        } catch (error) {

            if (client && transactionStarted) {
                try {
                    await client.query('ROLLBACK');
                } catch (rollbackError) {
                    console.error(
                        'Patient registration rollback error:',
                        rollbackError
                    );
                }
            }

            console.error('Patient registration error:', error);

            if (error.code === '23505') {
                return res.status(409).json({
                    success: false,
                    message: 'A patient with this email already exists'
                });
            }

            res.status(500).json({
                success: false,
                message: 'Patient registration failed'
            });

        } finally {
            if (client) {
                client.release();
            }
        }
    }
);




// Update patient
app.put(
    '/api/patients/:id',
    authenticateToken,
    authorizeRoles('admin', 'doctor', 'nurse'),
    [
        param('id')
            .isInt({ min: 1 })
            .withMessage('Valid patient ID is required'),

        body('first_name')
            .trim()
            .notEmpty()
            .withMessage('First name is required'),

        body('last_name')
            .trim()
            .notEmpty()
            .withMessage('Last name is required'),

        body('date_of_birth')
            .notEmpty()
            .withMessage('Date of birth is required')
            .isISO8601()
            .withMessage('Enter a valid date (YYYY-MM-DD)'),

        body('gender')
            .optional({ checkFalsy: true })
            .trim(),

        body('email')
            .optional({ checkFalsy: true })
            .isEmail()
            .withMessage('Enter a valid email address'),

        body('phone')
            .optional({ checkFalsy: true })
            .trim()
    ],
    validateRequest,
    async (req, res) => {
        let client;
        let transactionStarted = false;

        try {
            if (!(await hasPatientAccess(req.user, req.params.id))) {
                return res.status(404).json({
                    success: false,
                    message: 'Patient not found'
                });
            }

            const {
                first_name,
                last_name,
                date_of_birth,
                gender,
                email,
                phone
            } = req.body;

            client = await pool.connect();
            await client.query('BEGIN');
            transactionStarted = true;

            const result = await client.query(
                `UPDATE patients
                 SET first_name = $1,
                     last_name = $2,
                     date_of_birth = $3,
                     gender = $4,
                     email = $5,
                     phone = $6
                 WHERE patient_id = $7
                   AND is_active = TRUE
                 RETURNING *`,
                [
                    first_name,
                    last_name,
                    date_of_birth,
                    gender || null,
                    email || null,
                    phone || null,
                    req.params.id
                ]
            );

            if (result.rows.length === 0) {
                await client.query('ROLLBACK');
                transactionStarted = false;

                return res.status(404).json({
                    success: false,
                    message: 'Patient not found'
                });
            }

            await recordActivityAudit({
                actor: req.user,
                actionType: 'PATIENT_UPDATED',
                entityType: 'patient',
                entityId: Number(req.params.id),
                patientId: Number(req.params.id),
                summary: 'Patient record updated',
                details: {
                    updated_fields: [
                        'first_name',
                        'last_name',
                        'date_of_birth',
                        'gender',
                        'email',
                        'phone'
                    ]
                }
            }, client);

            await client.query('COMMIT');
            transactionStarted = false;

            res.json({
                success: true,
                message: 'Patient updated successfully',
                patient: result.rows[0]
            });

        } catch (error) {
            if (client && transactionStarted) {
                try {
                    await client.query('ROLLBACK');
                } catch (rollbackError) {
                    console.error('Patient update rollback error:', rollbackError);
                }
            }

            console.error('Patient update error:', error);

            if (error.code === '23505') {
                return res.status(409).json({
                    success: false,
                    message: 'A patient with this email already exists'
                });
            }

            res.status(500).json({
                success: false,
                message: 'Patient update failed'
            });

        } finally {
            if (client) {
                client.release();
            }
        }
    }
);



// Review future appointments before deactivating a patient.
app.get(
    '/api/patients/:id/deactivation-review',
    authenticateToken,
    authorizeRoles('admin', 'doctor', 'nurse'),
    async (req, res) => {
        try {
            const patientId = Number(req.params.id);

            if (!Number.isSafeInteger(patientId) || patientId < 1) {
                return res.status(400).json({
                    success: false,
                    message: 'Valid patient ID is required'
                });
            }

            if (!(await hasPatientAccess(req.user, patientId))) {
                return res.status(404).json({
                    success: false,
                    message: 'Patient not found'
                });
            }

            const patientResult = await pool.query(
                `SELECT patient_id, first_name, last_name
                 FROM patients
                 WHERE patient_id = $1
                   AND is_active = TRUE`,
                [patientId]
            );

            if (patientResult.rows.length === 0) {
                return res.status(404).json({
                    success: false,
                    message: 'Active patient not found'
                });
            }

            const appointmentsResult = await pool.query(
                `SELECT
                    appointment_id,
                    TO_CHAR(
                        appointment_date,
                        'YYYY-MM-DD"T"HH24:MI:SS'
                    ) AS appointment_date,
                    appointment_type,
                    provider_name,
                    status
                 FROM appointments
                 WHERE patient_id = $1
                   AND appointment_date > (CURRENT_TIMESTAMP AT TIME ZONE 'America/New_York')
                   AND status IN ('SCHEDULED', 'CONFIRMED')
                 ORDER BY appointment_date ASC, appointment_id ASC`,
                [patientId]
            );

            res.json({
                success: true,
                patient: patientResult.rows[0],
                appointments: appointmentsResult.rows
            });
        } catch (error) {
            console.error('Patient deactivation review error:', error);
            res.status(500).json({
                success: false,
                message: 'Unable to review future appointments'
            });
        }
    }
);


// Soft delete patient after every future appointment has been reviewed.
app.delete(
    '/api/patients/:id',
    authenticateToken,
    authorizeRoles('admin', 'doctor', 'nurse'),
    [
        param('id')
            .isInt({ min: 1 })
            .withMessage('Valid patient ID is required')
    ],
    validateRequest,
    async (req, res) => {
        const patientId = Number(req.params.id);

        if (!Number.isSafeInteger(patientId) || patientId < 1) {
            return res.status(400).json({
                success: false,
                message: 'Valid patient ID is required'
            });
        }

        if (!(await hasPatientAccess(req.user, patientId))) {
            return res.status(404).json({
                success: false,
                message: 'Patient not found'
            });
        }

        const appointmentActions = req.body?.appointment_actions;

        if (!Array.isArray(appointmentActions)) {
            return res.status(400).json({
                success: false,
                message: 'Future appointment decisions are required'
            });
        }

        const client = await pool.connect();
        let transactionStarted = false;

        try {
            await client.query('BEGIN');
            transactionStarted = true;

            const patientResult = await client.query(
                `SELECT patient_id
                 FROM patients
                 WHERE patient_id = $1
                   AND is_active = TRUE
                 FOR UPDATE`,
                [patientId]
            );

            if (patientResult.rows.length === 0) {
                await client.query('ROLLBACK');
                transactionStarted = false;

                return res.status(404).json({
                    success: false,
                    message: 'Active patient not found'
                });
            }

            const upcomingResult = await client.query(
                `SELECT appointment_id
                 FROM appointments
                 WHERE patient_id = $1
                   AND appointment_date > (CURRENT_TIMESTAMP AT TIME ZONE 'America/New_York')
                   AND status IN ('SCHEDULED', 'CONFIRMED')
                 ORDER BY appointment_date ASC, appointment_id ASC
                 FOR UPDATE`,
                [patientId]
            );

            const actionsById = new Map();

            for (const item of appointmentActions) {
                const appointmentId = Number(item?.appointment_id);
                const action = String(item?.action || '').toUpperCase();

                if (
                    !Number.isSafeInteger(appointmentId) ||
                    appointmentId < 1 ||
                    !['CANCEL', 'KEEP'].includes(action) ||
                    actionsById.has(appointmentId)
                ) {
                    await client.query('ROLLBACK');
                    transactionStarted = false;

                    return res.status(400).json({
                        success: false,
                        message: 'One or more future appointment decisions are invalid'
                    });
                }

                actionsById.set(appointmentId, action);
            }

            const currentUpcomingIds = upcomingResult.rows.map(
                row => Number(row.appointment_id)
            );

            const decisionsMatch =
                actionsById.size === currentUpcomingIds.length &&
                currentUpcomingIds.every(id => actionsById.has(id));

            if (!decisionsMatch) {
                await client.query('ROLLBACK');
                transactionStarted = false;

                return res.status(409).json({
                    success: false,
                    message: 'Future appointments have changed. Refresh the review and try again.'
                });
            }

            let cancelledCount = 0;
            let retainedCount = 0;

            for (const appointmentId of currentUpcomingIds) {
                const action = actionsById.get(appointmentId);

                if (action === 'CANCEL') {
                    const updateResult = await client.query(
                        `UPDATE appointments
                         SET status = 'CANCELLED'
                         WHERE appointment_id = $1
                           AND patient_id = $2
                           AND status IN ('SCHEDULED', 'CONFIRMED')
                         RETURNING *`,
                        [appointmentId, patientId]
                    );

                    if (updateResult.rows.length !== 1) {
                        throw new Error(
                            `Unable to cancel appointment ${appointmentId}`
                        );
                    }

                    const cancelledAppointment = updateResult.rows[0];

                    await recordActivityAudit({
                        actor: req.user,
                        actionType: 'APPOINTMENT_CANCELLED',
                        entityType: 'appointment',
                        entityId: cancelledAppointment.appointment_id,
                        patientId: cancelledAppointment.patient_id,
                        appointmentId: cancelledAppointment.appointment_id,
                        summary: 'Appointment cancelled during patient inactivation',
                        details: {
                            appointment_date: cancelledAppointment.appointment_date,
                            appointment_type: cancelledAppointment.appointment_type,
                            provider_id: cancelledAppointment.provider_id,
                            status: cancelledAppointment.status,
                            duration_minutes: cancelledAppointment.duration_minutes,
                            cancellation_reason: 'Patient inactivation'
                        }
                    }, client);

                    cancelledCount++;
                } else {
                    retainedCount++;
                }
            }

            const deactivateResult = await client.query(
                `UPDATE patients
                 SET is_active = FALSE
                 WHERE patient_id = $1
                   AND is_active = TRUE
                 RETURNING patient_id, first_name, last_name`,
                [patientId]
            );

            if (deactivateResult.rows.length !== 1) {
                throw new Error('Patient could not be deactivated');
            }

            await recordActivityAudit({
                actor: req.user,
                actionType: 'PATIENT_INACTIVATED',
                entityType: 'patient',
                entityId: deactivateResult.rows[0].patient_id,
                patientId: deactivateResult.rows[0].patient_id,
                summary: 'Patient record inactivated',
                details: {
                    cancelledAppointments: cancelledCount,
                    retainedAppointments: retainedCount
                }
            }, client);

            await client.query('COMMIT');
            transactionStarted = false;

            res.json({
                success: true,
                message: 'Patient deactivated successfully',
                patient: deactivateResult.rows[0],
                cancelled_appointments: cancelledCount,
                retained_appointments: retainedCount
            });
        } catch (error) {
            if (transactionStarted) {
                await client.query('ROLLBACK').catch(() => {});
                transactionStarted = false;
            }

            console.error('Patient deactivation error:', error);

            res.status(500).json({
                success: false,
                message: 'Patient deactivation failed. No partial changes were saved.'
            });
        } finally {
            client.release();
        }
    }
);

app.post(
    '/api/admin/inactive-patients/:id/reactivate',
    authenticateToken,
    authorizeRoles('admin'),
    [
        param('id')
            .isInt({ min: 1 })
            .withMessage('Valid patient ID is required')
    ],
    validateRequest,
    async (req, res) => {
        let client;
        let transactionStarted = false;

        try {
            client = await pool.connect();
            await client.query('BEGIN');
            transactionStarted = true;

            const result = await client.query(
                `UPDATE patients
                 SET is_active = TRUE
                 WHERE patient_id = $1
                   AND is_active = FALSE
                 RETURNING patient_id, first_name, last_name`,
                [req.params.id]
            );

            if (result.rows.length === 0) {
                await client.query('ROLLBACK');
                transactionStarted = false;

                return res.status(404).json({
                    success: false,
                    message: 'Inactive patient not found'
                });
            }

            const patient = result.rows[0];

            await recordActivityAudit({
                actor: req.user,
                actionType: 'PATIENT_REACTIVATED',
                entityType: 'patient',
                entityId: patient.patient_id,
                patientId: patient.patient_id,
                summary: 'Patient record reactivated',
                details: {
                    source: 'inactive_patient_reactivation'
                }
            }, client);

            await client.query('COMMIT');
            transactionStarted = false;

            res.json({
                success: true,
                message: 'Patient reactivated successfully',
                patient
            });
        } catch (error) {
            if (transactionStarted) {
                await client.query('ROLLBACK').catch(() => {});
                transactionStarted = false;
            }

            console.error('Patient reactivation error:', error);

            res.status(500).json({
                success: false,
                message: 'Patient reactivation failed'
            });
        } finally {
            if (client) {
                client.release();
            }
        }
    }
);


// ======================================
// ======================================
// Admin - Activity Audit History
// ======================================

app.get(
    '/api/admin/activity-audit',
    authenticateToken,
    authorizeRoles('admin'),
    async (req, res) => {
        try {
            const limitValue = Number(req.query.limit ?? 50);
            const offsetValue = Number(req.query.offset ?? 0);

            if (
                !Number.isSafeInteger(limitValue) ||
                limitValue < 1 ||
                limitValue > 100 ||
                !Number.isSafeInteger(offsetValue) ||
                offsetValue < 0
            ) {
                return res.status(400).json({
                    success: false,
                    message: 'Invalid pagination values.'
                });
            }

            const actionType =
                typeof req.query.action_type === 'string'
                    ? req.query.action_type.trim()
                    : '';

            if (actionType.length > 64) {
                return res.status(400).json({
                    success: false,
                    message: 'Action filter is too long.'
                });
            }

            const validDate = value => {
                if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
                    return false;
                }

                const parsed = new Date(`${value}T00:00:00.000Z`);
                return !Number.isNaN(parsed.getTime()) &&
                    parsed.toISOString().slice(0, 10) === value;
            };

            const fromDate = req.query.from_date || '';
            const toDate = req.query.to_date || '';

            if (
                (fromDate && !validDate(fromDate)) ||
                (toDate && !validDate(toDate))
            ) {
                return res.status(400).json({
                    success: false,
                    message: 'Dates must use the YYYY-MM-DD format.'
                });
            }

            if (fromDate && toDate && fromDate > toDate) {
                return res.status(400).json({
                    success: false,
                    message: 'Start date cannot be after end date.'
                });
            }

            const conditions = [];
            const values = [];

            if (actionType) {
                values.push(actionType);
                conditions.push(`a.action_type = $${values.length}`);
            }

            if (fromDate) {
                values.push(fromDate);
                conditions.push(`a.created_at >= $${values.length}::date`);
            }

            if (toDate) {
                values.push(toDate);
                conditions.push(
                    `a.created_at < ($${values.length}::date + INTERVAL '1 day')`
                );
            }

            const whereClause = conditions.length
                ? `WHERE ${conditions.join(' AND ')}`
                : '';

            const countResult = await pool.query(
                `SELECT COUNT(*)::int AS total
                 FROM activity_audit_logs a
                 ${whereClause}`,
                values
            );

            const pageValues = [...values, limitValue, offsetValue];

            const result = await pool.query(
                `SELECT
                    a.audit_id,
                    a.actor_user_id,
                    COALESCE(u.full_name, 'User #' || a.actor_user_id::text, 'System') AS actor_name,
                    a.actor_role,
                    a.action_type,
                    a.entity_type,
                    a.entity_id,
                    a.patient_id,
                    a.appointment_id,
                    a.summary,
                    a.details,
                    a.created_at
                 FROM activity_audit_logs a
                 LEFT JOIN app_users u
                    ON u.user_id = a.actor_user_id
                 ${whereClause}
                 ORDER BY a.created_at DESC, a.audit_id DESC
                 LIMIT $${pageValues.length - 1}
                 OFFSET $${pageValues.length}`,
                pageValues
            );

            return res.json({
                success: true,
                entries: result.rows,
                pagination: {
                    total: countResult.rows[0].total,
                    limit: limitValue,
                    offset: offsetValue
                }
            });
        } catch (error) {
            console.error('Activity audit history error:', error);

            return res.status(500).json({
                success: false,
                message: 'Unable to load activity audit history.'
            });
        }
    }
);

// Admin - Inactive Patient Archive
// ======================================

app.get(
    '/api/admin/inactive-patients',
    authenticateToken,
    authorizeRoles('admin'),
    async (req, res) => {
        try {
            const result = await pool.query(
                `SELECT
                    patient_id,
                    first_name,
                    last_name,
                    date_of_birth,
                    gender,
                    email,
                    phone
                 FROM patients
                 WHERE is_active = FALSE
                 ORDER BY last_name ASC, first_name ASC, patient_id ASC`
            );

            res.json({
                success: true,
                patients: result.rows
            });
        } catch (error) {
            console.error('Inactive patient list error:', error);
            res.status(500).json({
                success: false,
                message: 'Unable to load inactive patients'
            });
        }
    }
);

app.get(
    '/api/admin/inactive-patients/:id/appointments',
    authenticateToken,
    authorizeRoles('admin'),
    async (req, res) => {
        try {
            const patientId = Number(req.params.id);

            if (!Number.isSafeInteger(patientId) || patientId < 1) {
                return res.status(400).json({
                    success: false,
                    message: 'Valid patient ID is required'
                });
            }

            const patientResult = await pool.query(
                `SELECT
                    patient_id,
                    first_name,
                    last_name,
                    date_of_birth,
                    gender,
                    email,
                    phone
                 FROM patients
                 WHERE patient_id = $1
                   AND is_active = FALSE`,
                [patientId]
            );

            if (patientResult.rows.length === 0) {
                return res.status(404).json({
                    success: false,
                    message: 'Inactive patient not found'
                });
            }

            const appointmentsResult = await pool.query(
                `SELECT
                    a.appointment_id,
                    TO_CHAR(a.appointment_date, 'YYYY-MM-DD"T"HH24:MI:SS') AS appointment_date,
                    a.appointment_type,
                    a.provider_name,
                    a.status,
                    a.reason,
                    a.duration_minutes,
                    a.appointment_end,
                    CASE
                        WHEN a.appointment_date >
                             (CURRENT_TIMESTAMP AT TIME ZONE 'America/New_York')
                         AND a.status IN ('SCHEDULED', 'CONFIRMED')
                            THEN 'Retained Upcoming'
                        WHEN a.appointment_date >
                             (CURRENT_TIMESTAMP AT TIME ZONE 'America/New_York')
                            THEN 'Future - ' || COALESCE(a.status, 'UNKNOWN')
                        ELSE 'Historical'
                    END AS appointment_category
                 FROM appointments a
                 WHERE a.patient_id = $1
                 ORDER BY a.appointment_date DESC
                 `,
                [patientId]
            );

            res.json({
                success: true,
                patient: patientResult.rows[0],
                appointments: appointmentsResult.rows
            });
        } catch (error) {
            console.error('Inactive patient history error:', error);
            res.status(500).json({
                success: false,
                message: 'Unable to load inactive patient history'
            });
        }
    }
);

// ======================================

// Start - Appointments
// ======================================



// ======================================
// APPOINTMENT DURATION DEFAULTS
// ======================================

const APPOINTMENT_DURATION_DEFAULTS = {
    'consultation': 30,
    'follow-up': 20,
    'nurse follow-up': 20
};

function getDefaultAppointmentDuration(appointmentType) {
    if (typeof appointmentType !== 'string') {
        return 30;
    }

    const normalizedType = appointmentType.trim().toLowerCase();

    return APPOINTMENT_DURATION_DEFAULTS[normalizedType] ?? 30;
}



function validateAppointmentTextFields({
    appointment_type,
    provider_name,
    reason
}) {
    const fields = [
        { name: 'appointment_type', value: appointment_type, maxLength: 100 },
        { name: 'provider_name', value: provider_name, maxLength: 150 },
        { name: 'reason', value: reason, maxLength: 500 }
    ];

    for (const field of fields) {
        if (field.value === undefined || field.value === null) {
            continue;
        }

        if (typeof field.value !== 'string') {
            return `${field.name} must be a string`;
        }

        if (field.value.length > field.maxLength) {
            return `${field.name} cannot exceed ${field.maxLength} characters`;
        }
    }

    return null;
}


function validateAppointmentDate(appointment_date) {
    if (!appointment_date) {
        return 'appointment_date is required';
    }

    if (typeof appointment_date !== 'string') {
        return 'A valid appointment date is required';
    }

    const timestamp = Date.parse(appointment_date);

    if (isNaN(timestamp)) {
        return 'A valid appointment date is required';
    }

    const dateParts = appointment_date.match(/^(\d{4})-(\d{2})-(\d{2})/);

    if (dateParts) {
        const year = Number(dateParts[1]);
        const month = Number(dateParts[2]);
        const day = Number(dateParts[3]);

        const daysInMonth = new Date(year, month, 0).getDate();

        if (month < 1 || month > 12 || day < 1 || day > daysInMonth) {
            return 'Invalid calendar date';
        }
    }

    return null;
}


function validateAppointmentStatus(status, defaultStatus = 'SCHEDULED') {

    const allowedStatuses = [
        'SCHEDULED',
        'CONFIRMED',
        'CANCELLED',
        'COMPLETED',
        'NO_SHOW'
    ];

    const appointmentStatus = status
        ? String(status).trim().toUpperCase()
        : defaultStatus;

    if (!allowedStatuses.includes(appointmentStatus)) {
        return {
            error: 'Invalid appointment status',
            allowedStatuses
        };
    }


    return {
        error: null,
        value: appointmentStatus
    };
}



//Create Appointment Registration API
// Postman
// POST  ::  http://localhost:3000/api/appointments
// {
//    "patient_id": 1,
//    "appointment_date": "2026-12-17T11:20:00",
//    "appointment_type": "Overlap Test",
//    "provider_name": "Dr. John Smith",
//    "duration_minutes": 20,
//    "reason": "Temporary overlap protection test"
//}

app.post(
    '/api/appointments',
    authenticateToken,
    authorizeRoles('admin', 'doctor', 'nurse'),
    async (req, res) => {
		
		
    try {

        // Verify that the requesting user has access to this patient
        if (
            !(await hasPatientAccess(
                req.user,
                req.body.patient_id
            ))
        ) {
            return res.status(404).json({
                success: false,
                message: 'Patient not found'
            });
        }

        const result = await createAppointmentRecord({ ...req.body, actor: req.user });

        return res.status(result.statusCode).json(result.body);

    } catch (error) {

        console.error('Create appointment endpoint error:', error);

        return res.status(500).json({
            error: 'Appointment creation failed'
        });
    }

	 
});



//GET all appointments API

app.get(
    '/api/appointments',
    authenticateToken,
    authorizeRoles('admin', 'doctor', 'nurse'),
    async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT
				a.appointment_id,
				a.patient_id,
				p.first_name,
				p.last_name,
				TO_CHAR(a.appointment_date, 'YYYY-MM-DD"T"HH24:MI:SS') AS appointment_date,
				a.appointment_type,
				a.duration_minutes,
				a.appointment_end,
				a.provider_id,
				a.provider_name,
				a.status,
				a.reason
             FROM appointments a
             JOIN patients p
                ON a.patient_id = p.patient_id
             WHERE p.is_active = TRUE
               AND (
                    $1 = 'admin'
                    OR EXISTS (
                        SELECT 1
                        FROM patient_user_assignments assignment
                        WHERE assignment.patient_id = p.patient_id
                          AND assignment.user_id = $2
                          AND assignment.assignment_role = $1
                          AND assignment.is_active = TRUE
                    )
               )
             ORDER BY a.appointment_date ASC, a.appointment_id ASC`,
            [req.user.role, req.user.user_id]
        );

        res.json(result.rows);

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Unable to retrieve appointments'
        });
    }
});



// GET ONE PATIENT'S APPOINTMENTS API
// POSTMAN
// GET ::  http://localhost:3000/api/patients/1/appointments?limit=10&offset=10
// GET ::  http://localhost:3000/api/patients/1/appointments?status=CONFIRMED
// GET ::  http://localhost:3000/api/patients/1/appointments?status=CANCELLED&limit=2&offset=0
// GET ::  http://localhost:3000/api/patients/1/appointments?limit=5&offset=0&sortOrder=DESC

app.get(
    '/api/patients/:id/appointments',
    authenticateToken,
    authorizeRoles('admin', 'doctor', 'nurse'),
    async (req, res) => {
        try {

            const patientId_tmp = req.params.id;

            // Validate patient ID
            if (!/^[1-9]\d*$/.test(patientId_tmp)) {
                return res.status(400).json({
                    error: 'Invalid patient ID'
                });
            }

            const patientId = Number(patientId_tmp);

            // Validate safe integer
            if (!Number.isSafeInteger(patientId)) {
                return res.status(400).json({
                    error: 'Invalid patient ID'
                });
            }
			
			
			
			// Check whether patient exists and is active
			const patient = await getPatientById(patientId);

			if (!patient) {
				return res.status(404).json({
					error: 'Patient not found'
				});
			}
				
			
            // Verify assignment-based patient access
            if (
                !(await hasPatientAccess(
                    req.user,
                    patientId
                ))
            ) {
                return res.status(404).json({
                    error: 'Patient not found'
                });
            }			


            // Pagination and sorting
            const limit = Number(req.query.limit ?? 10);
            const offset = Number(req.query.offset ?? 0);
            const sortOrder = (req.query.sortOrder ?? 'ASC').toUpperCase();

            const status = req.query.status?.toUpperCase();

            // Validate limit
            if (
                !Number.isInteger(limit) ||
                limit <= 0 ||
                limit > 100
            ) {
                return res.status(400).json({
                    error: 'Limit must be between 1 and 100'
                });
            }

            // Validate offset
            if (!Number.isInteger(offset) || offset < 0) {
                return res.status(400).json({
                    error: 'Offset must be a non-negative integer'
                });
            }

            // Validate sort order
            if (!['ASC', 'DESC'].includes(sortOrder)) {
                return res.status(400).json({
                    error: 'sortOrder must be ASC or DESC'
                });
            }

            // Validate appointment status
			if (
				status &&
				!['SCHEDULED', 'CONFIRMED', 'CANCELLED', 'COMPLETED', 'NO_SHOW'].includes(status)
			) {
				return res.status(400).json({
					error: 'Invalid appointment status'
				});
			}


            // Retrieve patient appointments
            const result = await pool.query(
                `SELECT *
                 FROM appointments
                 WHERE patient_id = $1
                 AND ($2::text IS NULL OR status = $2)
                 ORDER BY appointment_date ${sortOrder},
                          appointment_id ${sortOrder}
                 LIMIT $3 OFFSET $4`,
                [patientId, status || null, limit, offset]
            );

            res.json(result.rows);

        } catch (error) {
            console.error(error);
            res.status(500).json({
                error: 'Unable to retrieve patient appointments'
            });
        }
    }
);





// ==========================================
// GET APPOINTMENT BY ID API
// ==========================================
// POSTMAN
// GET :: http://localhost:3000/api/appointments/29

app.get(
    '/api/appointments/:id',
    authenticateToken,
    authorizeRoles('admin', 'doctor', 'nurse'),
    async (req, res) => {

        const appointmentId = Number(req.params.id);

        if (!Number.isSafeInteger(appointmentId) || appointmentId <= 0) {
            return res.status(400).json({
                error: 'Invalid appointment ID'
            });
        }

        try {
            const result = await pool.query(
                `SELECT
                    a.appointment_id,
                    a.patient_id,
                    p.first_name,
                    p.last_name,
                    a.appointment_date,
                    a.appointment_type,
                    a.duration_minutes,
                    a.appointment_end,
                    a.provider_id,
                    a.provider_name,
                    a.status,
                    a.reason
                 FROM appointments a
                 JOIN patients p
                    ON a.patient_id = p.patient_id
                    AND p.is_active = TRUE
                 WHERE a.appointment_id = $1`,
                [appointmentId]
            );


			
            if (result.rows.length === 0) {
                return res.status(404).json({
                    error: 'Appointment not found'
                });
            }

            // Verify assignment-based patient access
            if (
                !(await hasPatientAccess(
                    req.user,
                    result.rows[0].patient_id
                ))
            ) {
                return res.status(404).json({
                    error: 'Appointment not found'
                });
            }

            res.status(200).json(result.rows[0]);
			

        } catch (error) {
            console.error('Get appointment by ID error:', error);

            res.status(500).json({
                error: 'Unable to retrieve appointment'
            });
        }
    }
);






// ==========================================
// API for - UPDATE APPOINTMENT DURATION for specified AppointmentID
// ==========================================
//PATCH :: http://localhost:3000/api/appointments/24/duration
//{
//    "duration_minutes": 40
//}


app.patch(
    '/api/appointments/:id/duration',
    authenticateToken,
    authorizeRoles('admin', 'doctor', 'nurse'),
    async (req, res) => {

        const appointmentId = Number(req.params.id);
        const { duration_minutes } = req.body;

        // Validate appointment ID
        if (!Number.isSafeInteger(appointmentId) || appointmentId <= 0) {
            return res.status(400).json({
                error: 'Invalid appointment ID'
            });
        }

        // Validate duration
        if (
            !Number.isInteger(duration_minutes) ||
            duration_minutes < 1 ||
            duration_minutes > 1440
        ) {
            return res.status(400).json({
                error: 'Duration must be a whole number between 1 and 1440 minutes'
            });
        }



        try {

            // Verify that the appointment exists and its patient is active
            const appointmentAccessResult = await pool.query(
                `SELECT a.patient_id
                 FROM appointments a
                 JOIN patients p
                    ON a.patient_id = p.patient_id
                 WHERE a.appointment_id = $1
                   AND p.is_active = TRUE`,
                [appointmentId]
            );

            if (appointmentAccessResult.rows.length === 0) {
                return res.status(404).json({
                    error: 'Appointment not found'
                });
            }

            // Verify assignment-based patient access
            if (
                !(await hasPatientAccess(
                    req.user,
                    appointmentAccessResult.rows[0].patient_id
                ))
            ) {
                return res.status(404).json({
                    error: 'Appointment not found'
                });
            }

            const result = await runAppointmentMutationWithAudit({
                actor: req.user,
                actionType: 'APPOINTMENT_DURATION_CHANGED',
                summary: 'Appointment duration changed',
                query: `UPDATE appointments
                 SET duration_minutes = $1
                 WHERE appointment_id = $2
                   AND status NOT IN ('COMPLETED', 'NO_SHOW', 'CANCELLED')
                   AND EXISTS (
                       SELECT 1
                       FROM patients p
                       WHERE p.patient_id = appointments.patient_id
                         AND p.is_active = TRUE
                   )
                 RETURNING *`,
                values: [duration_minutes, appointmentId]
            });


			if (result.rows.length === 0) {

				const existingAppointment = await pool.query(
					`SELECT a.status
					 FROM appointments a
					 JOIN patients p
						ON a.patient_id = p.patient_id
					 WHERE a.appointment_id = $1
					   AND p.is_active = TRUE`,
					[appointmentId]
				);

				if (existingAppointment.rows.length === 0) {
					return res.status(404).json({
						error: 'Appointment not found'
					});
				}

				return res.status(409).json({
					error: 'Appointment cannot be modified',
					message: `This appointment has status ${existingAppointment.rows[0].status} and cannot be modified`
				});
			}


            res.status(200).json({
                message: 'Appointment duration updated successfully',
                appointment: result.rows[0]
            });

        } catch (error) {

            // Handle appointment overlap conflicts
            if (error.code === '23P01') {
                return res.status(409).json({
                    error: 'Appointment conflicts with an existing appointment'
                });
            }

            console.error('Update appointment duration error:', error);

            res.status(500).json({
                error: 'Unable to update appointment duration'
            });
        }
    }
);






// ==========================================
// API for - UPDATE APPOINTMENT DATE AND TIME for specified AppointmentID
// ==========================================


// Postman
//PATCH  :: http://localhost:3000/api/appointments/24/datetime
//{
//    "appointment_date": "2026-12-17T11:00:00"
//}


app.patch(
    '/api/appointments/:id/datetime',
    authenticateToken,
    authorizeRoles('admin', 'doctor', 'nurse'),
    async (req, res) => {

        const appointmentId = Number(req.params.id);

        if (
            !Number.isSafeInteger(appointmentId) ||
            appointmentId <= 0 ||
            appointmentId > 2147483647
        ) {
            return res.status(400).json({ error: 'Invalid appointment ID' });
        }


        const { appointment_date } = req.body;

        // Preserve the API's required date format
        const dateTimePattern =
            /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/;

        if (
            typeof appointment_date !== 'string' ||
            !dateTimePattern.test(appointment_date)
        ) {
            return res.status(400).json({
                error: 'Appointment date and time must use YYYY-MM-DDTHH:MM format'
            });
        }


        // Verify that the appointment exists and its patient is active
        const appointmentAccessResult = await pool.query(
            `SELECT a.patient_id
             FROM appointments a
             JOIN patients p
                ON a.patient_id = p.patient_id
             WHERE a.appointment_id = $1
               AND p.is_active = TRUE`,
            [appointmentId]
        );

        if (appointmentAccessResult.rows.length === 0) {
            return res.status(404).json({
                error: 'Appointment not found'
            });
        }

        // Verify assignment-based patient access
        if (
            !(await hasPatientAccess(
                req.user,
                appointmentAccessResult.rows[0].patient_id
            ))
        ) {
            return res.status(404).json({
                error: 'Appointment not found'
            });
        }

        // Use shared appointment rescheduling helper
        const result = await rescheduleAppointmentRecord({
            appointment_id: appointmentId,
            appointment_date,
            actor: req.user
        });


        return res.status(result.statusCode).json(result.body);
    }


);






 // ==========================================
 // APIF for - UPDATE APPOINTMENT STATUS for specified AppointmentID
 // ==========================================
 // POSTMAN ::
 // PATCH :: http://localhost:3000/api/appointments/24/status
 // {
 //   "status": "CONFIRMED"
 //}
 // PATCH :: http://localhost:3000/api/appointments/25/datetime
 //
 // PATCH :: http://localhost:3000/api/appointments/25/duration
 //{
 //  "duration_minutes": 300
 //}



app.patch(
    '/api/appointments/:id/status',
    authenticateToken,
    authorizeRoles('admin', 'doctor', 'nurse'),
    async (req, res) => {

        // Verify that the appointment exists and its patient is active
        const appointmentAccessResult = await pool.query(
            `SELECT a.patient_id
             FROM appointments a
             JOIN patients p
                ON a.patient_id = p.patient_id
             WHERE a.appointment_id = $1
               AND p.is_active = TRUE`,
            [req.params.id]
        );

        if (appointmentAccessResult.rows.length === 0) {
            return res.status(404).json({
                error: 'Appointment not found'
            });
        }

        // Verify assignment-based patient access
        if (
            !(await hasPatientAccess(
                req.user,
                appointmentAccessResult.rows[0].patient_id
            ))
        ) {
            return res.status(404).json({
                error: 'Appointment not found'
            });
        }

        const result = await updateAppointmentStatusRecord({
            appointment_id: req.params.id,
            status: req.body.status,
            actor: req.user
        });



        return res.status(result.statusCode).json(result.body);
    }
);









// Appointment Update API (PUT)
// POSTMAN
//http://localhost:3000/api/appointments/29
//{
//    "appointment_date": "2026-12-17T12:00:00",
//    "appointment_type": "Consultation",
//    "provider_id": 1,
//    "status": "SCHEDULED",
//    "reason": "PUT duration preservation test"
//}

app.put(
    '/api/appointments/:id',
    authenticateToken,
    authorizeRoles('admin', 'doctor', 'nurse'),
    async (req, res) => {

        const appointmentId = Number(req.params.id);

		if (!Number.isSafeInteger(appointmentId) || appointmentId <= 0 || appointmentId > 2147483647) {
            return res.status(400).json({
                error: 'Invalid appointment ID'
            });
        }

        try {

            // Verify that the appointment exists and its patient is active
            const appointmentAccessResult = await pool.query(
                `SELECT a.patient_id, a.appointment_type, a.provider_id, a.provider_name
                 FROM appointments a
                 JOIN patients p
                    ON a.patient_id = p.patient_id
                 WHERE a.appointment_id = $1
                   AND p.is_active = TRUE`,
                [appointmentId]
            );

            if (appointmentAccessResult.rows.length === 0) {
                return res.status(404).json({
                    success: false,
                    message: 'Appointment not found'
                });
            }

            // Verify assignment-based patient access
            if (
                !(await hasPatientAccess(
                    req.user,
                    appointmentAccessResult.rows[0].patient_id
                ))
            ) {
                return res.status(404).json({
                    success: false,
                    message: 'Appointment not found'
                });
            }

            const {
                appointment_date,
                appointment_type,
                provider_id,
                status,
                reason,
                duration_minutes
            } = req.body;


			// Validate duration only when supplied
			if (
				duration_minutes !== undefined &&
				(
					!Number.isInteger(duration_minutes) ||
					duration_minutes < 1 ||
					duration_minutes > 1440
				)
			) {
				return res.status(400).json({
					error: 'Duration must be a whole number between 1 and 1440 minutes'
				});
			}


            // Validate appointment date
            const dateError = validateAppointmentDate(appointment_date);

            if (dateError) {
                return res.status(400).json({
                    error: dateError
                });
            }

            // Validate appointment status
            const statusResult = validateAppointmentStatus(status, null);

            if (statusResult.error) {
                return res.status(400).json({
                    error: statusResult.error,
                    allowedStatuses: statusResult.allowedStatuses
                });
            }

            const appointmentStatus = statusResult.value;

			if (appointmentStatus === 'CANCELLED') {
				return res.status(400).json({
					error: 'Cancellation must use the dedicated cancellation endpoint',
					message: 'Use PATCH /api/appointments/:id/cancel to cancel an appointment'
				});
			}

            // Require appointment type and provider
            if (
                typeof appointment_type !== 'string' ||
                !appointment_type.trim()
            ) {
                return res.status(400).json({
                    error: 'Appointment type is required'
                });
            }

            if (
                !Number.isSafeInteger(provider_id) ||
                provider_id <= 0 ||
                provider_id > 2147483647
            ) {
                return res.status(400).json({
                    error: 'A valid provider ID is required'
                });
            }

            // Validate appointment type; allow the existing inactive value
            const typeMasterResult = await pool.query(
                `SELECT appointment_type_name
                 FROM appointment_type_master
                 WHERE LOWER(TRIM(appointment_type_name)) =
                       LOWER(TRIM($1))
                   AND is_active = TRUE`,
                [appointment_type]
            );

            const existingAppointment =
                appointmentAccessResult.rows[0];

            const keepsExistingInactiveType =
                typeMasterResult.rows.length === 0 &&
                String(existingAppointment.appointment_type || '').trim().toLowerCase() ===
                appointment_type.trim().toLowerCase();

            if (
                typeMasterResult.rows.length === 0 &&
                !keepsExistingInactiveType
            ) {
                return res.status(400).json({
                    error: 'Invalid or inactive appointment type'
                });
            }

            // Validate provider; allow the existing inactive provider
            const providerMasterResult = await pool.query(
                `SELECT provider_id, provider_name
                 FROM provider_master
                 WHERE provider_id = $1
                   AND is_active = TRUE`,
                [provider_id]
            );

            const keepsExistingInactiveProvider =
                providerMasterResult.rows.length === 0 &&
                Number(existingAppointment.provider_id) === provider_id;

            if (
                providerMasterResult.rows.length === 0 &&
                !keepsExistingInactiveProvider
            ) {
                return res.status(400).json({
                    error: 'Invalid or inactive provider'
                });
            }

            // Use official master-data values when active;
            // preserve existing values when inactive.
            const officialAppointmentType =
                typeMasterResult.rows.length > 0
                    ? typeMasterResult.rows[0].appointment_type_name
                    : existingAppointment.appointment_type;

            const officialProviderId =
                providerMasterResult.rows.length > 0
                    ? providerMasterResult.rows[0].provider_id
                    : existingAppointment.provider_id;

            const officialProviderName =
                providerMasterResult.rows.length > 0
                    ? providerMasterResult.rows[0].provider_name
                    : existingAppointment.provider_name;

            const textError = validateAppointmentTextFields({
                appointment_type,
                provider_name: officialProviderName,
                reason
            });

            if (textError) {
                return res.status(400).json({
                    error: textError
                });
            }


			const result = await runAppointmentMutationWithAudit({
                         actor: req.user,
                         actionType: 'APPOINTMENT_UPDATED',
                         summary: 'Appointment updated',
                         query: `UPDATE appointments
				 SET appointment_date = $1,
                                     appointment_type = $2,
                                     provider_id = $3,
                                     provider_name = $4,
                                     status = $5,
                                     reason = $6,
                                     duration_minutes = COALESCE($7, duration_minutes)
                             WHERE appointment_id = $8
					AND (
						(status = 'SCHEDULED'
						 AND $5 IN ('SCHEDULED', 'CONFIRMED', 'COMPLETED', 'NO_SHOW'))

						OR

						(status = 'CONFIRMED'
						 AND $5 IN ('CONFIRMED', 'COMPLETED', 'NO_SHOW'))
					)
					AND EXISTS (
						SELECT 1
						FROM patients p
						WHERE p.patient_id = appointments.patient_id
						AND p.is_active = TRUE
					)
				 RETURNING *`,
                         values: [
                             appointment_date,
                             officialAppointmentType,
                             officialProviderId,
                             officialProviderName,
                             appointmentStatus,
                             reason,
                             duration_minutes ?? null,
                             appointmentId
                         ]
                     });


			if (result.rows.length === 0) {

				const existingAppointment = await pool.query(
					`SELECT a.status
					 FROM appointments a
					 JOIN patients p
						ON a.patient_id = p.patient_id
					 WHERE a.appointment_id = $1
					   AND p.is_active = TRUE`,
					[appointmentId]
				);

				if (existingAppointment.rows.length === 0) {
					return res.status(404).json({
						message: 'Appointment not found'
					});
				}

				const currentStatus = existingAppointment.rows[0].status;

				if (['COMPLETED', 'NO_SHOW', 'CANCELLED'].includes(currentStatus)) {
					return res.status(409).json({
						error: 'Appointment cannot be modified',
						message: `This appointment has status ${currentStatus} and cannot be modified`
					});
				}

				return res.status(409).json({
					error: 'Invalid appointment status transition',
					message: `Cannot change appointment status from ${currentStatus} to ${appointmentStatus}`
				});
			}






            res.json({
                message: 'Appointment updated successfully',
                appointment: result.rows[0]
            });

			} catch (error) {

				// Handle appointment overlap conflicts
				if (error.code === '23P01') {
					return res.status(409).json({
						error: 'Appointment conflicts with an existing appointment'
					});
				}

				console.error(error);

				res.status(500).json({
					error: 'Appointment update failed'
				});
			}	
    }
);


// Appointment Cancellation API
app.patch(
    '/api/appointments/:id/cancel',
    authenticateToken,
    authorizeRoles('admin', 'doctor', 'nurse'),
    async (req, res) => {

        const appointmentId = Number(req.params.id);

        if (
            !Number.isSafeInteger(appointmentId) ||
            appointmentId <= 0 ||
            appointmentId > 2147483647
        ) {
            return res.status(400).json({ error: 'Invalid appointment ID' });
        }

        // Verify that the appointment exists and its patient is active
        const appointmentAccessResult = await pool.query(
            `SELECT a.patient_id
             FROM appointments a
             JOIN patients p
                ON a.patient_id = p.patient_id
             WHERE a.appointment_id = $1
               AND p.is_active = TRUE`,
            [appointmentId]
        );

        if (appointmentAccessResult.rows.length === 0) {
            return res.status(404).json({
                error: 'Appointment not found'
            });
        }

        // Verify assignment-based patient access
        if (
            !(await hasPatientAccess(
                req.user,
                appointmentAccessResult.rows[0].patient_id
            ))
        ) {
            return res.status(404).json({
                error: 'Appointment not found'
            });
        }

        const result = await cancelAppointmentRecord({
            appointment_id: appointmentId,
            actor: req.user
        });

        return res.status(result.statusCode).json(result.body);
    }
);


 



//

// ======================================
// PATIENT INSURANCE APIs
// ======================================

// Active insurance company lookup for authorized clinical users.
// Keep this route before /:id.
app.get(
    '/api/patient-insurance/companies',
    authenticateToken,
    authorizeRoles('admin', 'doctor', 'nurse'),
    async (req, res) => {
        try {
            const result = await pool.query(
                `SELECT insurance_company_id, company_name
                 FROM public.insurance_companies
                 WHERE is_active = TRUE
                 ORDER BY company_name ASC`
            );

            return res.json(result.rows);
        } catch (error) {
            console.error('Patient insurance company lookup error:', error);
            return res.status(500).json({
                error: 'Unable to retrieve insurance companies'
            });
        }
    }
);

// Register insurance for an accessible active patient.
// New records must reference an active Insurance Master company.
app.post(
    '/api/patient-insurance',
    authenticateToken,
    authorizeRoles('admin', 'doctor', 'nurse'),
    async (req, res) => {
        try {
            const {
                patient_id,
                insurance_company_id,
                plan_name,
                member_id,
                group_number,
                coverage_start,
                coverage_end,
                is_primary,
                status
            } = req.body;

            const patientId = Number(patient_id);
            const companyId = Number(insurance_company_id);
            const normalizedStatus = status || 'ACTIVE';

            if (
                !Number.isSafeInteger(patientId) ||
                patientId <= 0 ||
                !Number.isSafeInteger(companyId) ||
                companyId <= 0 ||
                typeof member_id !== 'string' ||
                !member_id.trim()
            ) {
                return res.status(400).json({
                    error: 'A valid patient_id, insurance_company_id and member_id are required'
                });
            }

            if (
                member_id.trim().length > 100 ||
                (plan_name != null &&
                    (typeof plan_name !== 'string' || plan_name.length > 150)) ||
                (group_number != null &&
                    (typeof group_number !== 'string' || group_number.length > 100)) ||
                (is_primary !== undefined && typeof is_primary !== 'boolean') ||
                !['ACTIVE', 'INACTIVE'].includes(normalizedStatus)
            ) {
                return res.status(400).json({
                    error: 'One or more insurance fields have invalid values'
                });
            }

            const validDate = (value) => {
                if (value == null || value === '') {
                    return true;
                }

                if (
                    typeof value !== 'string' ||
                    !/^\d{4}-\d{2}-\d{2}$/.test(value)
                ) {
                    return false;
                }

                const date = new Date(`${value}T00:00:00.000Z`);
                return !Number.isNaN(date.getTime()) &&
                    date.toISOString().slice(0, 10) === value;
            };

            if (
                !validDate(coverage_start) ||
                !validDate(coverage_end) ||
                (coverage_start && coverage_end &&
                    coverage_end < coverage_start)
            ) {
                return res.status(400).json({
                    error: 'Coverage dates are invalid or the end date precedes the start date'
                });
            }

            const result = await pool.query(
                `INSERT INTO patient_insurance
                (
                    patient_id,
                    insurance_company_id,
                    insurance_company,
                    plan_name,
                    member_id,
                    group_number,
                    coverage_start,
                    coverage_end,
                    is_primary,
                    status
                )
                SELECT
                    p.patient_id,
                    c.insurance_company_id,
                    c.company_name,
                    $3,
                    $4,
                    $5,
                    $6,
                    $7,
                    $8,
                    $9
                FROM patients p
                CROSS JOIN public.insurance_companies c
                WHERE p.patient_id = $1
                  AND c.insurance_company_id = $2
                  AND c.is_active = TRUE
                  AND p.is_active = TRUE
                  AND (
                      $10 = 'admin'
                      OR EXISTS (
                          SELECT 1
                          FROM patient_user_assignments a
                          WHERE a.patient_id = p.patient_id
                            AND a.user_id = $11
                            AND a.assignment_role = $10
                            AND a.is_active = TRUE
                      )
                  )
                RETURNING *`,
                [
                    patientId,
                    companyId,
                    plan_name || null,
                    member_id.trim(),
                    group_number || null,
                    coverage_start || null,
                    coverage_end || null,
                    is_primary ?? false,
                    normalizedStatus,
                    req.user.role,
                    req.user.user_id
                ]
            );

            if (result.rows.length === 0) {
                return res.status(404).json({
                    error: 'Active patient or active insurance company not found'
                });
            }

            return res.status(201).json({
                message: 'Patient insurance registered successfully',
                insurance: result.rows[0]
            });
        } catch (error) {
            console.error('Patient insurance registration error:', error);
            return res.status(500).json({
                error: 'Patient insurance registration failed'
            });
        }
    }
);// Retrieve only insurance records for patients the current user can access.
app.get(
    '/api/patient-insurance',
    authenticateToken,
    authorizeRoles('admin', 'doctor', 'nurse'),
    async (req, res) => {
        try {
            const result = await pool.query(
                `SELECT
                    i.insurance_id,
                    i.patient_id,
                    p.first_name,
                    p.last_name,
                    i.insurance_company_id,
                    i.insurance_company,
                    i.plan_name,
                    i.member_id,
                    i.group_number,
                    i.coverage_start,
                    i.coverage_end,
                    i.is_primary,
                    i.status,
                    i.created_at
                 FROM patient_insurance i
                 JOIN patients p
                   ON i.patient_id = p.patient_id
                 WHERE p.is_active = TRUE
                   AND (
                       $1 = 'admin'
                       OR EXISTS (
                           SELECT 1
                           FROM patient_user_assignments a
                           WHERE a.patient_id = p.patient_id
                             AND a.user_id = $2
                             AND a.assignment_role = $1
                             AND a.is_active = TRUE
                       )
                   )
                 ORDER BY i.insurance_id`,
                [req.user.role, req.user.user_id]
            );

            return res.json(result.rows);
        } catch (error) {
            console.error('Patient insurance list error:', error);
            return res.status(500).json({
                error: 'Unable to retrieve patient insurance'
            });
        }
    }
);

// Retrieve one insurance record only when its patient is accessible.
app.get(
    '/api/patient-insurance/:id',
    authenticateToken,
    authorizeRoles('admin', 'doctor', 'nurse'),
    async (req, res) => {
        try {
            const insuranceId = Number(req.params.id);

            if (!Number.isSafeInteger(insuranceId) || insuranceId <= 0) {
                return res.status(404).json({
                    message: 'Patient insurance record not found'
                });
            }

            const result = await pool.query(
                `SELECT i.*
                 FROM patient_insurance i
                 JOIN patients p
                   ON p.patient_id = i.patient_id
                 WHERE i.insurance_id = $1
                   AND p.is_active = TRUE
                   AND (
                       $2 = 'admin'
                       OR EXISTS (
                           SELECT 1
                           FROM patient_user_assignments a
                           WHERE a.patient_id = p.patient_id
                             AND a.user_id = $3
                             AND a.assignment_role = $2
                             AND a.is_active = TRUE
                       )
                   )`,
                [insuranceId, req.user.role, req.user.user_id]
            );

            if (result.rows.length === 0) {
                return res.status(404).json({
                    message: 'Patient insurance record not found'
                });
            }

            return res.json(result.rows[0]);
        } catch (error) {
            console.error('Patient insurance detail error:', error);
            return res.status(500).json({
                error: 'Unable to retrieve patient insurance'
            });
        }
    }
);

// Update an insurance record only if the linked patient remains accessible.
app.put(
    '/api/patient-insurance/:id',
    authenticateToken,
    authorizeRoles('admin', 'doctor', 'nurse'),
    async (req, res) => {
        try {
            const insuranceId = Number(req.params.id);

            if (!Number.isSafeInteger(insuranceId) || insuranceId <= 0) {
                return res.status(404).json({
                    message: 'Patient insurance record not found'
                });
            }

            const {
                patient_id,
                insurance_company_id,
                insurance_company,
                plan_name,
                member_id,
                group_number,
                coverage_start,
                coverage_end,
                is_primary,
                status
            } = req.body;

            const patientId = Number(patient_id);
            const companyId =
                insurance_company_id === null ||
                insurance_company_id === undefined
                    ? null
                    : Number(insurance_company_id);

            if (!Number.isSafeInteger(patientId) || patientId <= 0) {
                return res.status(400).json({
                    error: 'A valid patient_id is required'
                });
            }

            if (
                companyId !== null &&
                (!Number.isSafeInteger(companyId) || companyId <= 0)
            ) {
                return res.status(400).json({
                    error: 'A valid insurance_company_id is required'
                });
            }

            if (typeof member_id !== 'string' || !member_id.trim()) {
                return res.status(400).json({
                    error: 'member_id is required'
                });
            }

            const normalizedStatus = status || 'ACTIVE';

            if (
                member_id.trim().length > 100 ||
                (plan_name != null &&
                    (typeof plan_name !== 'string' || plan_name.length > 150)) ||
                (group_number != null &&
                    (typeof group_number !== 'string' || group_number.length > 100)) ||
                (is_primary !== undefined && typeof is_primary !== 'boolean') ||
                !['ACTIVE', 'INACTIVE'].includes(normalizedStatus)
            ) {
                return res.status(400).json({
                    error: 'Invalid patient insurance field values'
                });
            }

            const validDate = (value) => {
                if (value == null || value === '') return true;
                if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
                const date = new Date(`${value}T00:00:00.000Z`);
                return !Number.isNaN(date.getTime()) &&
                    date.toISOString().slice(0, 10) === value;
            };

            if (
                !validDate(coverage_start) ||
                !validDate(coverage_end) ||
                (coverage_start && coverage_end &&
                    coverage_end < coverage_start)
            ) {
                return res.status(400).json({
                    error: 'Invalid coverage dates'
                });
            }

            let companyName;

            if (companyId !== null) {
                const companyResult = await pool.query(
                    `SELECT company_name
                     FROM public.insurance_companies
                     WHERE insurance_company_id = $1`,
                    [companyId]
                );

                if (companyResult.rows.length === 0) {
                    return res.status(400).json({
                        error: 'An active insurance company is required'
                    });
                }

                companyName = companyResult.rows[0].company_name;
            } else {
                if (
                    typeof insurance_company !== 'string' ||
                    !insurance_company.trim()
                ) {
                    return res.status(400).json({
                        error: 'insurance_company is required for legacy records'
                    });
                }

                companyName = insurance_company.trim();
            }

            const result = await pool.query(
                `UPDATE patient_insurance i
                 SET patient_id = $1,
                     insurance_company_id =
                         CASE WHEN $2::INTEGER IS NULL
                              THEN i.insurance_company_id ELSE $2 END,
                     insurance_company =
                         CASE WHEN $2::INTEGER IS NULL
                              THEN i.insurance_company ELSE $3 END,
                     plan_name = $4,
                     member_id = $5,
                     group_number = $6,
                     coverage_start = $7,
                     coverage_end = $8,
                     is_primary = $9,
                     status = $10
                 FROM patients p
                 WHERE i.insurance_id = $11
                   AND p.patient_id = $1
                   AND p.is_active = TRUE
                   AND (
                       ($2::INTEGER IS NOT NULL AND EXISTS (
                           SELECT 1
                           FROM public.insurance_companies c
                           WHERE c.insurance_company_id = $2
                             AND (
                                 c.is_active = TRUE
                                 OR i.insurance_company_id = $2
                             )
                       ))
                       OR (
                           $2::INTEGER IS NULL
                           AND i.insurance_company_id IS NULL
                           AND i.insurance_company = $3
                       )
                   )
                   AND EXISTS (
                       SELECT 1
                       FROM patients old_patient
                       WHERE old_patient.patient_id = i.patient_id
                         AND old_patient.is_active = TRUE
                         AND (
                             $12 = 'admin'
                             OR EXISTS (
                                 SELECT 1
                                 FROM patient_user_assignments current_access
                                 WHERE current_access.patient_id = old_patient.patient_id
                                   AND current_access.user_id = $13
                                   AND current_access.assignment_role = $12
                                   AND current_access.is_active = TRUE
                             )
                         )
                   )
                   AND (
                       $12 = 'admin'
                       OR EXISTS (
                           SELECT 1
                           FROM patient_user_assignments new_access
                           WHERE new_access.patient_id = p.patient_id
                             AND new_access.user_id = $13
                             AND new_access.assignment_role = $12
                             AND new_access.is_active = TRUE
                       )
                   )
                 RETURNING i.*`,
                [
                    patientId,
                    companyId,
                    companyName,
                    plan_name || null,
                    member_id.trim(),
                    group_number || null,
                    coverage_start || null,
                    coverage_end || null,
                    is_primary ?? false,
                    status || 'ACTIVE',
                    insuranceId,
                    req.user.role,
                    req.user.user_id
                ]
            );

            if (result.rows.length === 0) {
                return res.status(404).json({
                    message: 'Patient insurance record not found'
                });
            }

            return res.json({
                message: 'Patient insurance updated successfully',
                insurance: result.rows[0]
            });
        } catch (error) {
            console.error('Patient insurance update error:', error);
            return res.status(500).json({
                error: 'Patient insurance update failed'
            });
        }
    }
);
// Deactivate an insurance record only if the linked patient is accessible.
app.delete(
    '/api/patient-insurance/:id',
    authenticateToken,
    authorizeRoles('admin', 'doctor', 'nurse'),
    async (req, res) => {
        try {
            const insuranceId = Number(req.params.id);

            if (!Number.isSafeInteger(insuranceId) || insuranceId <= 0) {
                return res.status(404).json({
                    message: 'Active patient insurance record not found'
                });
            }

            const result = await pool.query(
                `UPDATE patient_insurance i
                 SET status = 'INACTIVE'
                 FROM patients p
                 WHERE i.insurance_id = $1
                   AND i.patient_id = p.patient_id
                   AND p.is_active = TRUE
                   AND i.status <> 'INACTIVE'
                   AND (
                       $2 = 'admin'
                       OR EXISTS (
                           SELECT 1
                           FROM patient_user_assignments a
                           WHERE a.patient_id = p.patient_id
                             AND a.user_id = $3
                             AND a.assignment_role = $2
                             AND a.is_active = TRUE
                       )
                   )
                 RETURNING i.*`,
                [insuranceId, req.user.role, req.user.user_id]
            );

            if (result.rows.length === 0) {
                return res.status(404).json({
                    message: 'Active patient insurance record not found'
                });
            }

            return res.json({
                message: 'Patient insurance deactivated successfully',
                insurance: result.rows[0]
            });
        } catch (error) {
            console.error('Patient insurance deactivation error:', error);
            return res.status(500).json({
                error: 'Patient insurance deactivation failed'
            });
        }
    }
);

// PATIENT MEDICATION APIs
// ======================================

// Register patient medication
app.post('/api/patient-medications', async (req, res) => {
    try {
        const {
            patient_id,
            medication_name,
            dosage,
            frequency,
            route,
            start_date,
            end_date,
            prescribed_by,
            instructions,
            status
        } = req.body;

        // Validate required fields
        if (!patient_id || !medication_name) {
            return res.status(400).json({
                error: 'patient_id and medication_name are required'
            });
        }

        const result = await pool.query(
            `INSERT INTO patient_medications
            (
                patient_id,
                medication_name,
                dosage,
                frequency,
                route,
                start_date,
                end_date,
                prescribed_by,
                instructions,
                status
            )
            SELECT
                patient_id, $2, $3, $4, $5,
                $6, $7, $8, $9, $10
            FROM patients
            WHERE patient_id = $1
            AND is_active = TRUE
            RETURNING *`,
            [
                patient_id,
                medication_name,
                dosage,
                frequency,
                route,
                start_date,
                end_date,
                prescribed_by,
                instructions,
                status || 'ACTIVE'
            ]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                error: 'Active patient not found'
            });
        }

        res.status(201).json({
            message: 'Patient medication registered successfully',
            medication: result.rows[0]
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Patient medication registration failed'
        });
    }
});





// GET all patient medications
app.get('/api/patient-medications', async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT
                m.medication_id,
                m.patient_id,
                p.first_name,
                p.last_name,
                m.medication_name,
                m.dosage,
                m.frequency,
                m.route,
                m.start_date,
                m.end_date,
                m.prescribed_by,
                m.instructions,
                m.status,
                m.created_at
             FROM patient_medications m
             JOIN patients p
                ON m.patient_id = p.patient_id
             ORDER BY m.medication_id`
        );

        res.json(result.rows);

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Unable to retrieve patient medications'
        });
    }
});



// GET one patient medication
app.get('/api/patient-medications/:id', async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT *
             FROM patient_medications
             WHERE medication_id = $1`,
            [req.params.id]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                message: 'Patient medication record not found'
            });
        }

        res.json(result.rows[0]);

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Unable to retrieve patient medication'
        });
    }
});




// Update patient medication
app.put('/api/patient-medications/:id', async (req, res) => {
    try {
        const {
            medication_name,
            dosage,
            frequency,
            route,
            start_date,
            end_date,
            prescribed_by,
            instructions,
            status
        } = req.body;

        const result = await pool.query(
            `UPDATE patient_medications
             SET medication_name = $1,
                 dosage = $2,
                 frequency = $3,
                 route = $4,
                 start_date = $5,
                 end_date = $6,
                 prescribed_by = $7,
                 instructions = $8,
                 status = $9
             WHERE medication_id = $10
             RETURNING *`,
            [
                medication_name,
                dosage,
                frequency,
                route,
                start_date,
                end_date,
                prescribed_by,
                instructions,
                status,
                req.params.id
            ]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                message: 'Patient medication record not found'
            });
        }

        res.json({
            message: 'Patient medication updated successfully',
            medication: result.rows[0]
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Patient medication update failed'
        });
    }
});



// Deactivate patient medication
app.delete('/api/patient-medications/:id', async (req, res) => {
    try {
        const result = await pool.query(
            `UPDATE patient_medications
             SET status = 'INACTIVE'
             WHERE medication_id = $1
             AND status <> 'INACTIVE'
             RETURNING *`,
            [req.params.id]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                message: 'Active patient medication not found'
            });
        }

        res.json({
            message: 'Patient medication deactivated successfully',
            medication: result.rows[0]
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Patient medication deactivation failed'
        });
    }
});






// ======================================
// PATIENT ALLERGIES APIs
// ======================================

// Register patient allergy
app.post('/api/patient-allergies', async (req, res) => {
    try {
        const {
            patient_id,
            allergen,
            allergy_type,
            reaction,
            severity,
            onset_date,
            status,
            notes
        } = req.body;

        // Validate required fields
        if (!patient_id || !allergen) {
            return res.status(400).json({
                error: 'patient_id and allergen are required'
            });
        }

        const result = await pool.query(
            `INSERT INTO patient_allergies
            (
                patient_id,
                allergen,
                allergy_type,
                reaction,
                severity,
                onset_date,
                status,
                notes
            )
            SELECT
                patient_id, $2, $3, $4, $5, $6, $7, $8
            FROM patients
            WHERE patient_id = $1
            AND is_active = TRUE
            RETURNING *`,
            [
                patient_id,
                allergen,
                allergy_type,
                reaction,
                severity,
                onset_date,
                status || 'ACTIVE',
                notes
            ]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                error: 'Active patient not found'
            });
        }

        res.status(201).json({
            message: 'Patient allergy registered successfully',
            allergy: result.rows[0]
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Patient allergy registration failed'
        });
    }
});





// GET all patient allergies
app.get('/api/patient-allergies', async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT
                a.allergy_id,
                a.patient_id,
                p.first_name,
                p.last_name,
                a.allergen,
                a.allergy_type,
                a.reaction,
                a.severity,
                a.onset_date,
                a.status,
                a.notes,
                a.created_at
             FROM patient_allergies a
             JOIN patients p
                ON a.patient_id = p.patient_id
             ORDER BY a.allergy_id`
        );

        res.json(result.rows);

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Unable to retrieve patient allergies'
        });
    }
});





// GET one patient allergy
app.get('/api/patient-allergies/:id', async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT *
             FROM patient_allergies
             WHERE allergy_id = $1`,
            [req.params.id]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                message: 'Patient allergy record not found'
            });
        }

        res.json(result.rows[0]);

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Unable to retrieve patient allergy'
        });
    }
});





// Update patient allergy
app.put('/api/patient-allergies/:id', async (req, res) => {
    try {
        const {
            allergen,
            allergy_type,
            reaction,
            severity,
            onset_date,
            status,
            notes
        } = req.body;

        const result = await pool.query(
            `UPDATE patient_allergies
             SET allergen = $1,
                 allergy_type = $2,
                 reaction = $3,
                 severity = $4,
                 onset_date = $5,
                 status = $6,
                 notes = $7
             WHERE allergy_id = $8
             RETURNING *`,
            [
                allergen,
                allergy_type,
                reaction,
                severity,
                onset_date,
                status,
                notes,
                req.params.id
            ]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                message: 'Patient allergy record not found'
            });
        }

        res.json({
            message: 'Patient allergy updated successfully',
            allergy: result.rows[0]
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Patient allergy update failed'
        });
    }
});





app.post('/patient-diagnoses', async (req, res) => {
    try {
        const {
            patient_id,
            diagnosis_code,
            diagnosis_description,
            diagnosis_type,
            diagnosed_date,
            status,
            notes
        } = req.body;

        const result = await pool.query(
            `INSERT INTO patient_diagnoses
            (patient_id, diagnosis_code, diagnosis_description,
             diagnosis_type, diagnosed_date, status, notes)
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            RETURNING *`,
            [
                patient_id,
                diagnosis_code,
                diagnosis_description,
                diagnosis_type || 'Primary',
                diagnosed_date,
                status || 'Active',
                notes
            ]
        );

        res.status(201).json(result.rows[0]);

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to create patient diagnosis'
        });
    }
});



//GET all patient diagnoses
app.get('/patient-diagnoses', async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT * FROM patient_diagnoses
             ORDER BY diagnosis_id`
        );

        res.status(200).json(result.rows);

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to retrieve patient diagnoses'
        });
    }
});


//GET diagnoses for one patient
app.get('/patient-diagnoses/patient/:patient_id', async (req, res) => {
    try {
        const { patient_id } = req.params;

        const result = await pool.query(
            `SELECT * FROM patient_diagnoses
             WHERE patient_id = $1
             ORDER BY diagnosis_id`,
            [patient_id]
        );

        res.status(200).json(result.rows);

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to retrieve patient diagnoses'
        });
    }
});



//PUT - Update Patient Diagnosis.
app.put('/patient-diagnoses/:diagnosis_id', async (req, res) => {
    try {
        const { diagnosis_id } = req.params;

        const {
            diagnosis_code,
            diagnosis_description,
            diagnosis_type,
            diagnosed_date,
            status,
            notes
        } = req.body;

        const result = await pool.query(
            `UPDATE patient_diagnoses
             SET diagnosis_code = $1,
                 diagnosis_description = $2,
                 diagnosis_type = $3,
                 diagnosed_date = $4,
                 status = $5,
                 notes = $6
             WHERE diagnosis_id = $7
             RETURNING *`,
            [
                diagnosis_code,
                diagnosis_description,
                diagnosis_type,
                diagnosed_date,
                status,
                notes,
                diagnosis_id
            ]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                error: 'Diagnosis not found'
            });
        }

        res.status(200).json(result.rows[0]);

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to update patient diagnosis'
        });
    }
});



//DELETE - Deactivate Patient Diagnosis
app.delete('/patient-diagnoses/:diagnosis_id', async (req, res) => {
    try {
        const { diagnosis_id } = req.params;

        const result = await pool.query(
            `UPDATE patient_diagnoses
             SET status = 'Inactive'
             WHERE diagnosis_id = $1
             RETURNING *`,
            [diagnosis_id]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                error: 'Diagnosis not found'
            });
        }

        res.status(200).json({
            message: 'Patient diagnosis deactivated successfully',
            diagnosis: result.rows[0]
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to deactivate patient diagnosis'
        });
    }
});










//POST API (Create Treatment Plan)
app.post('/patient-treatment-plans', async (req, res) => {
    try {
        const {
            patient_id,
            plan_name,
            treatment_goals,
            procedures,
            instructions,
            start_date,
            end_date,
            status
        } = req.body;

        const result = await pool.query(
            `INSERT INTO patient_treatment_plans
            (patient_id, plan_name, treatment_goals,
             procedures, instructions, start_date,
             end_date, status)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
            RETURNING *`,
            [
                patient_id,
                plan_name,
                treatment_goals,
                procedures,
                instructions,
                start_date,
                end_date,
                status || 'Active'
            ]
        );

        res.status(201).json(result.rows[0]);

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to create patient treatment plan'
        });
    }
});



//GET all treatment plans
app.get('/patient-treatment-plans', async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT * FROM patient_treatment_plans
             ORDER BY treatment_plan_id`
        );

        res.status(200).json(result.rows);

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to retrieve patient treatment plans'
        });
    }
});


//GET treatment plans by patient ID
app.get('/patient-treatment-plans/patient/:patient_id', async (req, res) => {
    try {
        const { patient_id } = req.params;

        const result = await pool.query(
            `SELECT * FROM patient_treatment_plans
             WHERE patient_id = $1
             ORDER BY treatment_plan_id`,
            [patient_id]
        );

        res.status(200).json(result.rows);

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to retrieve patient treatment plans'
        });
    }
});



//PUT (Update Patient Treatment Plan)

app.put('/patient-treatment-plans/:treatment_plan_id', async (req, res) => {
    try {
        const { treatment_plan_id } = req.params;

        const {
            plan_name,
            treatment_goals,
            procedures,
            instructions,
            start_date,
            end_date,
            status
        } = req.body;

        const result = await pool.query(
            `UPDATE patient_treatment_plans
             SET plan_name = $1,
                 treatment_goals = $2,
                 procedures = $3,
                 instructions = $4,
                 start_date = $5,
                 end_date = $6,
                 status = $7
             WHERE treatment_plan_id = $8
             RETURNING *`,
            [
                plan_name,
                treatment_goals,
                procedures,
                instructions,
                start_date,
                end_date,
                status,
                treatment_plan_id
            ]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                error: 'Treatment plan not found'
            });
        }

        res.status(200).json(result.rows[0]);

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to update patient treatment plan'
        });
    }
});


//DELETE - Deactivate Patient Treatment Plan
app.delete('/patient-treatment-plans/:treatment_plan_id', async (req, res) => {
    try {
        const { treatment_plan_id } = req.params;

        const result = await pool.query(
            `UPDATE patient_treatment_plans
             SET status = 'Cancelled'
             WHERE treatment_plan_id = $1
             RETURNING *`,
            [treatment_plan_id]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                error: 'Treatment plan not found'
            });
        }

        res.status(200).json({
            message: 'Treatment plan cancelled successfully',
            treatment_plan: result.rows[0]
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to cancel treatment plan'
        });
    }
});




//POST API (Record Patient Vitals)
app.post('/patient-vitals', async (req, res) => {
    try {
        const {
            patient_id,
            recorded_at,
            blood_pressure_systolic,
            blood_pressure_diastolic,
            heart_rate,
            temperature_celsius,
            respiratory_rate,
            oxygen_saturation,
            height_cm,
            weight_kg,
            bmi,
            notes
        } = req.body;

        const result = await pool.query(
            `INSERT INTO patient_vitals
            (
                patient_id,
                recorded_at,
                blood_pressure_systolic,
                blood_pressure_diastolic,
                heart_rate,
                temperature_celsius,
                respiratory_rate,
                oxygen_saturation,
                height_cm,
                weight_kg,
                bmi,
                notes
            )
            VALUES
            ($1, $2, $3, $4, $5, $6,
             $7, $8, $9, $10, $11, $12)
            RETURNING *`,
            [
                patient_id,
                recorded_at || null,
                blood_pressure_systolic,
                blood_pressure_diastolic,
                heart_rate,
                temperature_celsius,
                respiratory_rate,
                oxygen_saturation,
                height_cm,
                weight_kg,
                bmi,
                notes
            ]
        );

        res.status(201).json(result.rows[0]);

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to create patient vitals'
        });
    }
});




//GET all patient vitals
app.get('/patient-vitals', async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT * FROM patient_vitals
             ORDER BY recorded_at DESC`
        );

        res.status(200).json(result.rows);

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to retrieve patient vitals'
        });
    }
});



//GET vitals by patient ID
app.get('/patient-vitals/patient/:patient_id', async (req, res) => {
    try {
        const { patient_id } = req.params;

        const result = await pool.query(
            `SELECT * FROM patient_vitals
             WHERE patient_id = $1
             ORDER BY recorded_at DESC`,
            [patient_id]
        );

        res.status(200).json(result.rows);

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to retrieve patient vitals'
        });
    }
});



//PUT (Update Patient Vitals)
app.put('/patient-vitals/:vital_id', async (req, res) => {
    try {
        const { vital_id } = req.params;

        const {
            recorded_at,
            blood_pressure_systolic,
            blood_pressure_diastolic,
            heart_rate,
            temperature_celsius,
            respiratory_rate,
            oxygen_saturation,
            height_cm,
            weight_kg,
            bmi,
            notes
        } = req.body;

        const result = await pool.query(
            `UPDATE patient_vitals
             SET recorded_at = $1,
                 blood_pressure_systolic = $2,
                 blood_pressure_diastolic = $3,
                 heart_rate = $4,
                 temperature_celsius = $5,
                 respiratory_rate = $6,
                 oxygen_saturation = $7,
                 height_cm = $8,
                 weight_kg = $9,
                 bmi = $10,
                 notes = $11
             WHERE vital_id = $12
             RETURNING *`,
            [
                recorded_at,
                blood_pressure_systolic,
                blood_pressure_diastolic,
                heart_rate,
                temperature_celsius,
                respiratory_rate,
                oxygen_saturation,
                height_cm,
                weight_kg,
                bmi,
                notes,
                vital_id
            ]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                error: 'Vital record not found'
            });
        }

        res.status(200).json(result.rows[0]);

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to update patient vitals'
        });
    }
});


//DELETE - Deactivate Patient Vital Record
app.delete('/patient-vitals/:vital_id', async (req, res) => {
    try {
        const { vital_id } = req.params;

        const result = await pool.query(
            `UPDATE patient_vitals
             SET is_active = FALSE
             WHERE vital_id = $1
             RETURNING *`,
            [vital_id]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                error: 'Vital record not found'
            });
        }

        res.status(200).json({
            message: 'Patient vital record deactivated successfully',
            vital: result.rows[0]
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to deactivate patient vital record'
        });
    }
});







//POST - Create Lab Result
app.post('/patient-lab-results', async (req, res) => {
    try {
        const {
            patient_id,
            test_name,
            loinc_code,
            test_category,
            result_value,
            result_unit,
            reference_range,
            abnormal_flag,
            status,
            ordered_date,
            collected_at,
            resulted_at,
            notes
        } = req.body;

        const result = await pool.query(
            `INSERT INTO patient_lab_results (
                patient_id, test_name, loinc_code,
                test_category, result_value, result_unit,
                reference_range, abnormal_flag, status,
                ordered_date, collected_at, resulted_at, notes
            )
            VALUES (
                $1, $2, $3, $4, $5, $6, $7,
                $8, $9, $10, $11, $12, $13
            )
            RETURNING *`,
            [
                patient_id, test_name, loinc_code,
                test_category, result_value, result_unit,
                reference_range, abnormal_flag || 'Normal',
                status || 'Pending', ordered_date,
                collected_at, resulted_at, notes
            ]
        );

        res.status(201).json(result.rows[0]);

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to create patient lab result'
        });
    }
});


//2 GET - Retrieve All Lab Results

app.get('/patient-lab-results', async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT * FROM patient_lab_results
             ORDER BY lab_result_id DESC`
        );

        res.status(200).json(result.rows);

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to retrieve patient lab results'
        });
    }
});



//3. GET - Retrieve Lab Results by Patient ID
app.get('/patient-lab-results/patient/:patient_id', async (req, res) => {
    try {
        const { patient_id } = req.params;

        const result = await pool.query(
            `SELECT * FROM patient_lab_results
             WHERE patient_id = $1
             ORDER BY lab_result_id DESC`,
            [patient_id]
        );

        res.status(200).json(result.rows);

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to retrieve patient lab results'
        });
    }
});



//4. PUT - Update Lab Result
app.put('/patient-lab-results/:lab_result_id', async (req, res) => {
    try {
        const { lab_result_id } = req.params;

        const {
            test_name,
            loinc_code,
            test_category,
            result_value,
            result_unit,
            reference_range,
            abnormal_flag,
            status,
            ordered_date,
            collected_at,
            resulted_at,
            notes
        } = req.body;

        const result = await pool.query(
            `UPDATE patient_lab_results
             SET test_name = $1,
                 loinc_code = $2,
                 test_category = $3,
                 result_value = $4,
                 result_unit = $5,
                 reference_range = $6,
                 abnormal_flag = $7,
                 status = $8,
                 ordered_date = $9,
                 collected_at = $10,
                 resulted_at = $11,
                 notes = $12
             WHERE lab_result_id = $13
             RETURNING *`,
            [
                test_name, loinc_code, test_category,
                result_value, result_unit, reference_range,
                abnormal_flag, status, ordered_date,
                collected_at, resulted_at, notes,
                lab_result_id
            ]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                error: 'Lab result not found'
            });
        }

        res.status(200).json(result.rows[0]);

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to update patient lab result'
        });
    }
});



//5 DELETE - Deactivate Lab Result
app.delete('/patient-lab-results/:lab_result_id', async (req, res) => {
    try {
        const { lab_result_id } = req.params;

        const result = await pool.query(
            `UPDATE patient_lab_results
             SET is_active = FALSE
             WHERE lab_result_id = $1
             RETURNING *`,
            [lab_result_id]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                error: 'Lab result not found'
            });
        }

        res.status(200).json({
            message: 'Lab result deactivated successfully',
            lab_result: result.rows[0]
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to deactivate patient lab result'
        });
    }
});






//1 POST - Create Patient Procedure
app.post('/patient-procedures', async (req, res) => {
    try {
        const {
            patient_id,
            procedure_name,
            procedure_code,
            procedure_category,
            procedure_description,
            ordered_date,
            scheduled_date,
            performed_date,
            provider_name,
            facility_name,
            status,
            findings,
            notes
        } = req.body;

        const result = await pool.query(
            `INSERT INTO patient_procedures (
                patient_id, procedure_name, procedure_code,
                procedure_category, procedure_description,
                ordered_date, scheduled_date, performed_date,
                provider_name, facility_name, status,
                findings, notes
            )
            VALUES (
                $1, $2, $3, $4, $5, $6, $7,
                $8, $9, $10, $11, $12, $13
            )
            RETURNING *`,
            [
                patient_id, procedure_name, procedure_code,
                procedure_category, procedure_description,
                ordered_date, scheduled_date, performed_date,
                provider_name, facility_name,
                status || 'Ordered', findings, notes
            ]
        );

        res.status(201).json(result.rows[0]);

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to create patient procedure'
        });
    }
});



//2. GET - Retrieve All Procedures
app.get('/patient-procedures', async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT * FROM patient_procedures
             ORDER BY procedure_id DESC`
        );

        res.status(200).json(result.rows);

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to retrieve patient procedures'
        });
    }
});



//3. GET - Retrieve Procedures by Patient ID
app.get('/patient-procedures/patient/:patient_id', async (req, res) => {
    try {
        const { patient_id } = req.params;

        const result = await pool.query(
            `SELECT * FROM patient_procedures
             WHERE patient_id = $1
             ORDER BY procedure_id DESC`,
            [patient_id]
        );

        res.status(200).json(result.rows);

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to retrieve patient procedures'
        });
    }
});



//4. PUT - Update Patient Procedure
app.put('/patient-procedures/:procedure_id', async (req, res) => {
    try {
        const { procedure_id } = req.params;

        const {
            procedure_name,
            procedure_code,
            procedure_category,
            procedure_description,
            ordered_date,
            scheduled_date,
            performed_date,
            provider_name,
            facility_name,
            status,
            findings,
            notes
        } = req.body;

        const result = await pool.query(
            `UPDATE patient_procedures
             SET procedure_name = $1,
                 procedure_code = $2,
                 procedure_category = $3,
                 procedure_description = $4,
                 ordered_date = $5,
                 scheduled_date = $6,
                 performed_date = $7,
                 provider_name = $8,
                 facility_name = $9,
                 status = $10,
                 findings = $11,
                 notes = $12
             WHERE procedure_id = $13
             RETURNING *`,
            [
                procedure_name, procedure_code,
                procedure_category, procedure_description,
                ordered_date, scheduled_date, performed_date,
                provider_name, facility_name, status,
                findings, notes, procedure_id
            ]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                error: 'Patient procedure not found'
            });
        }

        res.status(200).json(result.rows[0]);

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to update patient procedure'
        });
    }
});



//5. DELETE - Deactivate Patient Procedure

app.delete('/patient-procedures/:procedure_id', async (req, res) => {
    try {
        const { procedure_id } = req.params;

        const result = await pool.query(
            `UPDATE patient_procedures
             SET is_active = FALSE
             WHERE procedure_id = $1
             RETURNING *`,
            [procedure_id]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                error: 'Patient procedure not found'
            });
        }

        res.status(200).json({
            message: 'Patient procedure deactivated successfully',
            procedure: result.rows[0]
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to deactivate patient procedure'
        });
    }
});




 


//API 1 - POST: Create a patient encounter
app.post('/patient-encounters', async (req, res) => {
    try {
        const {
            patient_id,
            provider_name,
            facility_name,
            encounter_type,
            encounter_date,
            chief_complaint,
            history_of_present_illness,
            physical_examination,
            assessment,
            clinical_plan,
            notes,
            status
        } = req.body;

        const result = await pool.query(
            `INSERT INTO patient_encounters (
                patient_id, provider_name, facility_name,
                encounter_type, encounter_date, chief_complaint,
                history_of_present_illness, physical_examination,
                assessment, clinical_plan, notes, status
            )
            VALUES (
                $1, $2, $3, COALESCE($4, 'Office Visit'),
                COALESCE($5, CURRENT_TIMESTAMP), $6, $7, $8,
                $9, $10, $11, COALESCE($12, 'Open')
            )
            RETURNING *`,
            [
                patient_id, provider_name, facility_name,
                encounter_type, encounter_date, chief_complaint,
                history_of_present_illness, physical_examination,
                assessment, clinical_plan, notes, status
            ]
        );

        res.status(201).json(result.rows[0]);

    } catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Failed to create patient encounter' });
    }
});



//API 2 - GET: Retrieve all active encounters
app.get('/patient-encounters', async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT *
             FROM patient_encounters
             WHERE is_active = TRUE
             ORDER BY encounter_date DESC, encounter_id DESC`
        );

        res.json(result.rows);

    } catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Failed to retrieve encounters' });
    }
});


//API 3 - GET encounters by patient ID
app.get('/patient-encounters/patient/:patient_id', async (req, res) => {
    try {
        const { patient_id } = req.params;

        const result = await pool.query(
            `SELECT *
             FROM patient_encounters
             WHERE patient_id = $1
             AND is_active = TRUE
             ORDER BY encounter_date DESC`,
            [patient_id]
        );

        res.json(result.rows);

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to retrieve patient encounters'
        });
    }
});



//API 4 - PUT update encounter
app.put('/patient-encounters/:encounter_id', async (req, res) => {
    try {
        const { encounter_id } = req.params;

        const {
            patient_id,
            provider_name,
            facility_name,
            encounter_type,
            encounter_date,
            chief_complaint,
            history_of_present_illness,
            physical_examination,
            assessment,
            clinical_plan,
            notes,
            status
        } = req.body;

        const result = await pool.query(
            `UPDATE patient_encounters
             SET patient_id = $1,
                 provider_name = $2,
                 facility_name = $3,
                 encounter_type = $4,
                 encounter_date = $5,
                 chief_complaint = $6,
                 history_of_present_illness = $7,
                 physical_examination = $8,
                 assessment = $9,
                 clinical_plan = $10,
                 notes = $11,
                 status = $12
             WHERE encounter_id = $13
             AND is_active = TRUE
             RETURNING *`,
            [
                patient_id,
                provider_name,
                facility_name,
                encounter_type,
                encounter_date,
                chief_complaint,
                history_of_present_illness,
                physical_examination,
                assessment,
                clinical_plan,
                notes,
                status,
                encounter_id
            ]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                error: 'Encounter not found'
            });
        }

        res.json(result.rows[0]);

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to update encounter'
        });
    }
});

//API 5 - DELETE deactivate encounter
app.delete('/patient-encounters/:encounter_id', async (req, res) => {
    try {
        const { encounter_id } = req.params;

        const result = await pool.query(
            `UPDATE patient_encounters
             SET is_active = FALSE
             WHERE encounter_id = $1
             AND is_active = TRUE
             RETURNING *`,
            [encounter_id]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                error: 'Encounter not found'
            });
        }

        res.json({
            message: 'Patient encounter deactivated successfully',
            encounter: result.rows[0]
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to deactivate encounter'
        });
    }
});

 


 



// PATIENT PROVIDER RELATIONSHIP API
// Uses one relationship row per patient.
// ==========================================

function normalizePatientProviderId(value, fieldName) {
    if (value === null || value === undefined) {
        return null;
    }

    if (
        typeof value !== 'number' &&
        !(typeof value === 'string' && /^\d+$/.test(value.trim()))
    ) {
        const error = new Error(
            `${fieldName} must be a positive provider ID or null.`
        );
        error.statusCode = 400;
        throw error;
    }

    const id = Number(value);

    if (
        !Number.isSafeInteger(id) ||
        id <= 0 ||
        id > 2147483647
    ) {
        const error = new Error(`${fieldName} must be a positive provider ID or null.`);
        error.statusCode = 400;
        throw error;
    }

    return id;
}

async function validateActivePatientProviderIds(assignments, db = pool) {
    const ids = [...new Set(Object.values(assignments).filter(id => id !== null))];

    if (ids.length === 0) {
        return;
    }

    const result = await db.query(
        `SELECT provider_id
         FROM provider_master
         WHERE provider_id = ANY($1::integer[])
           AND is_active = TRUE`,
        [ids]
    );

    if (result.rows.length !== ids.length) {
        const error = new Error('One or more provider IDs are invalid or inactive.');
        error.statusCode = 400;
        throw error;
    }
}

const patientProviderRelationshipSelect = `
    SELECT
        pp.patient_id,
        p.first_name AS patient_first_name,
        p.last_name AS patient_last_name,
        pp.pcp_provider_id,
        COALESCE(
            NULLIF(CONCAT_WS(' ',
                NULLIF(pcp.name_prefix, ''),
                NULLIF(pcp.first_name, ''),
                NULLIF(pcp.last_name, '')
            ), ''),
            NULLIF(pcp.provider_name, '')
        ) AS pcp_provider_name,
        pcp.specialty AS pcp_specialty,
        pp.referring_provider_id,
        COALESCE(
            NULLIF(CONCAT_WS(' ',
                NULLIF(refp.name_prefix, ''),
                NULLIF(refp.first_name, ''),
                NULLIF(refp.last_name, '')
            ), ''),
            NULLIF(refp.provider_name, '')
        ) AS referring_provider_name,
        refp.specialty AS referring_specialty,
        pp.rendering_provider_id,
        COALESCE(
            NULLIF(CONCAT_WS(' ',
                NULLIF(rend.name_prefix, ''),
                NULLIF(rend.first_name, ''),
                NULLIF(rend.last_name, '')
            ), ''),
            NULLIF(rend.provider_name, '')
        ) AS rendering_provider_name,
        rend.specialty AS rendering_specialty,
        pp.is_active,
        pp.created_at,
        pp.updated_at
    FROM patient_providers pp
    INNER JOIN patients p
        ON p.patient_id = pp.patient_id
    LEFT JOIN provider_master pcp
        ON pcp.provider_id = pp.pcp_provider_id
    LEFT JOIN provider_master refp
        ON refp.provider_id = pp.referring_provider_id
    LEFT JOIN provider_master rend
        ON rend.provider_id = pp.rendering_provider_id
`;


// POST: Create or reactivate a patient's provider relationships
app.post('/patient-providers', authenticateToken, async (req, res) => {
    try {
        if (
            !Object.prototype.hasOwnProperty.call(req.body || {}, 'patient_id') ||
            req.body.patient_id === null ||
            req.body.patient_id === undefined ||
            req.body.patient_id === ''
        ) {
            return res.status(400).json({
                error: 'patient_id is required.'
            });
        }

        const patientId = normalizePatientProviderId(
            req.body.patient_id,
            'patient_id'
        );

        if (!(await hasPatientAccess(req.user, patientId))) {
            return res.status(403).json({
                error: 'You do not have access to this patient.'
            });
        }

        const assignments = {
            pcp_provider_id: normalizePatientProviderId(
                req.body.pcp_provider_id,
                'pcp_provider_id'
            ),
            referring_provider_id: normalizePatientProviderId(
                req.body.referring_provider_id,
                'referring_provider_id'
            ),
            rendering_provider_id: normalizePatientProviderId(
                req.body.rendering_provider_id,
                'rendering_provider_id'
            )
        };

        if (Object.values(assignments).every(id => id === null)) {
            return res.status(400).json({
                error: 'At least one provider assignment is required.'
            });
        }

        await validateActivePatientProviderIds(assignments);

        const result = await pool.query(
            `INSERT INTO patient_providers (
                patient_id,
                pcp_provider_id,
                referring_provider_id,
                rendering_provider_id,
                is_active,
                created_at,
                updated_at
            )
            VALUES ($1, $2, $3, $4, TRUE, NOW(), NOW())
            ON CONFLICT (patient_id)
            DO UPDATE SET
                pcp_provider_id = EXCLUDED.pcp_provider_id,
                referring_provider_id = EXCLUDED.referring_provider_id,
                rendering_provider_id = EXCLUDED.rendering_provider_id,
                is_active = TRUE,
                updated_at = NOW()
            WHERE patient_providers.is_active = FALSE
            RETURNING *`,
            [
                patientId,
                assignments.pcp_provider_id,
                assignments.referring_provider_id,
                assignments.rendering_provider_id
            ]
        );

        if (result.rows.length === 0) {
            return res.status(409).json({
                error: 'An active provider relationship already exists for this patient.'
            });
        }

        res.status(201).json(result.rows[0]);

    } catch (error) {
        if (error.statusCode) {
            return res.status(error.statusCode).json({ error: error.message });
        }

        console.error('Create patient provider relationship error:', error);
        res.status(500).json({
            error: 'Failed to create patient provider relationship.'
        });
    }
});


// GET: Retrieve relationships for patients the user can access
app.get('/patient-providers', authenticateToken, async (req, res) => {
    try {
        if (!['admin', 'doctor', 'nurse'].includes(req.user.role)) {
            return res.status(403).json({
                error: 'You do not have permission to retrieve provider relationships.'
            });
        }

        const result = await pool.query(
            `${patientProviderRelationshipSelect}
             WHERE pp.is_active = TRUE
               AND p.is_active = TRUE
               AND (
                   $1 = 'admin'
                   OR EXISTS (
                       SELECT 1
                       FROM patient_user_assignments a
                       WHERE a.patient_id = pp.patient_id
                         AND a.user_id = $2
                         AND a.assignment_role = $1
                         AND a.is_active = TRUE
                   )
               )
             ORDER BY p.last_name, p.first_name`,
            [req.user.role, req.user.user_id]
        );

        res.json(result.rows);

    } catch (error) {
        console.error('Retrieve patient provider relationships error:', error);
        res.status(500).json({
            error: 'Failed to retrieve provider relationships.'
        });
    }
});


// GET: Retrieve provider relationships for one patient
app.get(
    '/patient-providers/patient/:patient_id',
    authenticateToken,
    async (req, res) => {
        try {
            const patientId = normalizePatientProviderId(
                req.params.patient_id,
                'patient_id'
            );

            if (!(await hasPatientAccess(req.user, patientId))) {
                return res.status(403).json({
                    error: 'You do not have access to this patient.'
                });
            }

            const result = await pool.query(
                `${patientProviderRelationshipSelect}
                 WHERE pp.patient_id = $1
                   AND pp.is_active = TRUE
                   AND p.is_active = TRUE`,
                [patientId]
            );

            if (result.rows.length === 0) {
                return res.status(404).json({
                    error: 'No active provider relationship found for this patient.'
                });
            }

            res.json(result.rows[0]);

        } catch (error) {
            if (error.statusCode) {
                return res.status(error.statusCode).json({ error: error.message });
            }

            console.error('Retrieve patient provider relationship error:', error);
            res.status(500).json({
                error: 'Failed to retrieve patient provider relationship.'
            });
        }
    }
);


// PUT: Update selected provider roles for one patient
app.put(
    '/patient-providers/:patient_id',
    authenticateToken,
    async (req, res) => {
        let client = null;
        let transactionStarted = false;

        try {
            client = await pool.connect();

            const patientId = normalizePatientProviderId(
                req.params.patient_id,
                'patient_id'
            );

            if (!(await hasPatientAccess(req.user, patientId))) {
                return res.status(403).json({
                    error: 'You do not have access to this patient.'
                });
            }

            const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
                ? req.body
                : {};

            const allowedFields = [
                'pcp_provider_id',
                'referring_provider_id',
                'rendering_provider_id'
            ];

            const suppliedFields = allowedFields.filter(field =>
                Object.prototype.hasOwnProperty.call(body, field)
            );

            if (suppliedFields.length === 0) {
                return res.status(400).json({
                    error: 'At least one provider role field must be supplied.'
                });
            }

            await client.query('BEGIN');
            transactionStarted = true;

            const current = await client.query(
                `SELECT pcp_provider_id,
                        referring_provider_id,
                        rendering_provider_id
                 FROM patient_providers
                 WHERE patient_id = $1
                   AND is_active = TRUE
                 FOR UPDATE`,
                [patientId]
            );

            if (current.rows.length === 0) {
                await client.query('ROLLBACK');
                transactionStarted = false;
                return res.status(404).json({
                    error: 'Active patient provider relationship not found.'
                });
            }

            const assignments = {
                pcp_provider_id: current.rows[0].pcp_provider_id,
                referring_provider_id: current.rows[0].referring_provider_id,
                rendering_provider_id: current.rows[0].rendering_provider_id
            };

            for (const field of suppliedFields) {
                assignments[field] = normalizePatientProviderId(
                    body[field],
                    field
                );
            }

            if (Object.values(assignments).every(id => id === null)) {
                await client.query('ROLLBACK');
                transactionStarted = false;
                return res.status(400).json({
                    error: 'At least one provider assignment is required.'
                });
            }

            await validateActivePatientProviderIds(assignments, client);

            const result = await client.query(
                `UPDATE patient_providers
                 SET pcp_provider_id = $2,
                     referring_provider_id = $3,
                     rendering_provider_id = $4,
                     updated_at = NOW()
                 WHERE patient_id = $1
                   AND is_active = TRUE
                 RETURNING *`,
                [
                    patientId,
                    assignments.pcp_provider_id,
                    assignments.referring_provider_id,
                    assignments.rendering_provider_id
                ]
            );

            await client.query('COMMIT');
            transactionStarted = false;

            res.json(result.rows[0]);

        } catch (error) {
            if (client && transactionStarted) {
                await client.query('ROLLBACK').catch(() => {});
                transactionStarted = false;
            }

            if (error.statusCode) {
                return res.status(error.statusCode).json({ error: error.message });
            }

            console.error('Update patient provider relationship error:', error);
            res.status(500).json({
                error: 'Failed to update patient provider relationship.'
            });

        } finally {
            if (client) {
                client.release();
            }
        }
    }
);


// DELETE: Soft-deactivate one patient's provider relationship
app.delete(
    '/patient-providers/:patient_id',
    authenticateToken,
    async (req, res) => {
        try {
            const patientId = normalizePatientProviderId(
                req.params.patient_id,
                'patient_id'
            );

            if (!(await hasPatientAccess(req.user, patientId))) {
                return res.status(403).json({
                    error: 'You do not have access to this patient.'
                });
            }

            const result = await pool.query(
                `UPDATE patient_providers
                 SET is_active = FALSE,
                     updated_at = NOW()
                 WHERE patient_id = $1
                   AND is_active = TRUE
                 RETURNING *`,
                [patientId]
            );

            if (result.rows.length === 0) {
                return res.status(404).json({
                    error: 'Active patient provider relationship not found.'
                });
            }

            res.json({
                message: 'Patient provider relationship deactivated successfully.',
                relationship: result.rows[0]
            });

        } catch (error) {
            if (error.statusCode) {
                return res.status(error.statusCode).json({ error: error.message });
            }

            console.error('Deactivate patient provider relationship error:', error);
            res.status(500).json({
                error: 'Failed to deactivate patient provider relationship.'
            });
        }
    }
);

app.post('/patient-pharmacy', async (req, res) => {
    try {
        const {
            patient_id,
            pharmacy_name,
            pharmacy_type,
            phone,
            fax,
            email,
            address_line1,
            address_line2,
            city,
            state,
            zip_code,
            pharmacy_npi,
            preferred_pharmacy,
            status,
            notes
        } = req.body;

        const result = await pool.query(
            `INSERT INTO patient_pharmacy (
                patient_id, pharmacy_name, pharmacy_type,
                phone, fax, email, address_line1,
                address_line2, city, state, zip_code,
                pharmacy_npi, preferred_pharmacy, status, notes
            )
            VALUES (
                $1, $2, $3, $4, $5, $6, $7, $8,
                $9, $10, $11, $12, COALESCE($13, FALSE),
                COALESCE($14, 'Active'), $15
            )
            RETURNING *`,
            [
                patient_id, pharmacy_name, pharmacy_type,
                phone, fax, email, address_line1,
                address_line2, city, state, zip_code,
                pharmacy_npi, preferred_pharmacy, status, notes
            ]
        );

        res.status(201).json(result.rows[0]);

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to create patient pharmacy'
        });
    }
});



//API 2 - GET: Retrieve all active pharmacies
app.get('/patient-pharmacy', async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT *
             FROM patient_pharmacy
             WHERE is_active = TRUE
             ORDER BY pharmacy_name`
        );

        res.json(result.rows);

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to retrieve pharmacies'
        });
    }
});


//API 3 - GET: Retrieve pharmacies by patient ID
app.get('/patient-pharmacy/patient/:patient_id', async (req, res) => {
    try {
        const { patient_id } = req.params;

        const result = await pool.query(
            `SELECT *
             FROM patient_pharmacy
             WHERE patient_id = $1
             AND is_active = TRUE
             ORDER BY preferred_pharmacy DESC, pharmacy_name`,
            [patient_id]
        );

        res.json(result.rows);

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to retrieve patient pharmacies'
        });
    }
});


//API 4 - PUT: Update patient pharmacy
app.put('/patient-pharmacy/:patient_pharmacy_id', async (req, res) => {
    try {
        const { patient_pharmacy_id } = req.params;

        const {
            patient_id,
            pharmacy_name,
            pharmacy_type,
            phone,
            fax,
            email,
            address_line1,
            address_line2,
            city,
            state,
            zip_code,
            pharmacy_npi,
            preferred_pharmacy,
            status,
            notes
        } = req.body;

        const result = await pool.query(
            `UPDATE patient_pharmacy
             SET patient_id = $1,
                 pharmacy_name = $2,
                 pharmacy_type = $3,
                 phone = $4,
                 fax = $5,
                 email = $6,
                 address_line1 = $7,
                 address_line2 = $8,
                 city = $9,
                 state = $10,
                 zip_code = $11,
                 pharmacy_npi = $12,
                 preferred_pharmacy = $13,
                 status = $14,
                 notes = $15
             WHERE patient_pharmacy_id = $16
             AND is_active = TRUE
             RETURNING *`,
            [
                patient_id, pharmacy_name, pharmacy_type,
                phone, fax, email, address_line1,
                address_line2, city, state, zip_code,
                pharmacy_npi, preferred_pharmacy, status,
                notes, patient_pharmacy_id
            ]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                error: 'Patient pharmacy not found'
            });
        }

        res.json(result.rows[0]);

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to update patient pharmacy'
        });
    }
});


//API 5 - DELETE: Soft-delete patient pharmacy
app.delete('/patient-pharmacy/:patient_pharmacy_id', async (req, res) => {
    try {
        const { patient_pharmacy_id } = req.params;

        const result = await pool.query(
            `UPDATE patient_pharmacy
             SET is_active = FALSE
             WHERE patient_pharmacy_id = $1
             AND is_active = TRUE
             RETURNING *`,
            [patient_pharmacy_id]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                error: 'Patient pharmacy not found'
            });
        }

        res.json({
            message: 'Patient pharmacy deactivated successfully',
            pharmacy: result.rows[0]
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to deactivate patient pharmacy'
        });
    }
});








//API 1 - POST: Create immunization
app.post('/patient-immunizations', async (req, res) => {
    try {
        const {
            patient_id,
            vaccine_name,
            cvx_code,
            vaccine_category,
            manufacturer,
            lot_number,
            dose_number,
            dose_quantity,
            administration_date,
            next_dose_date,
            administering_provider,
            facility_name,
            administration_site,
            route,
            status,
            notes
        } = req.body;

        const result = await pool.query(
            `INSERT INTO patient_immunizations (
                patient_id, vaccine_name, cvx_code,
                vaccine_category, manufacturer, lot_number,
                dose_number, dose_quantity, administration_date,
                next_dose_date, administering_provider,
                facility_name, administration_site, route,
                status, notes
            )
            VALUES (
                $1, $2, $3, $4, $5, $6, $7, $8,
                $9, $10, $11, $12, $13, $14,
                COALESCE($15, 'Completed'), $16
            )
            RETURNING *`,
            [
                patient_id, vaccine_name, cvx_code,
                vaccine_category, manufacturer, lot_number,
                dose_number, dose_quantity, administration_date,
                next_dose_date, administering_provider,
                facility_name, administration_site, route,
                status, notes
            ]
        );

        res.status(201).json(result.rows[0]);

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to create patient immunization'
        });
    }
});


//API 2 - GET: Retrieve all active immunizations
app.get('/patient-immunizations', async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT *
             FROM patient_immunizations
             WHERE is_active = TRUE
             ORDER BY administration_date DESC`
        );

        res.json(result.rows);

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to retrieve immunizations'
        });
    }
});




//API 3 - GET: Retrieve immunizations by patient ID
app.get('/patient-immunizations/patient/:patient_id', async (req, res) => {
    try {
        const { patient_id } = req.params;

        const result = await pool.query(
            `SELECT *
             FROM patient_immunizations
             WHERE patient_id = $1
             AND is_active = TRUE
             ORDER BY administration_date DESC`,
            [patient_id]
        );

        res.json(result.rows);

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to retrieve patient immunizations'
        });
    }
});


//API 4 - PUT: Update immunization
app.put('/patient-immunizations/:immunization_id', async (req, res) => {
    try {
        const { immunization_id } = req.params;

        const {
            patient_id,
            vaccine_name,
            cvx_code,
            vaccine_category,
            manufacturer,
            lot_number,
            dose_number,
            dose_quantity,
            administration_date,
            next_dose_date,
            administering_provider,
            facility_name,
            administration_site,
            route,
            status,
            notes
        } = req.body;

        const result = await pool.query(
            `UPDATE patient_immunizations
             SET patient_id = $1,
                 vaccine_name = $2,
                 cvx_code = $3,
                 vaccine_category = $4,
                 manufacturer = $5,
                 lot_number = $6,
                 dose_number = $7,
                 dose_quantity = $8,
                 administration_date = $9,
                 next_dose_date = $10,
                 administering_provider = $11,
                 facility_name = $12,
                 administration_site = $13,
                 route = $14,
                 status = $15,
                 notes = $16
             WHERE immunization_id = $17
             AND is_active = TRUE
             RETURNING *`,
            [
                patient_id, vaccine_name, cvx_code,
                vaccine_category, manufacturer, lot_number,
                dose_number, dose_quantity, administration_date,
                next_dose_date, administering_provider,
                facility_name, administration_site, route,
                status, notes, immunization_id
            ]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                error: 'Immunization not found'
            });
        }

        res.json(result.rows[0]);

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to update immunization'
        });
    }
});



//API 5 - DELETE: Soft-delete immunization
app.delete('/patient-immunizations/:immunization_id', async (req, res) => {
    try {
        const { immunization_id } = req.params;

        const result = await pool.query(
            `UPDATE patient_immunizations
             SET is_active = FALSE
             WHERE immunization_id = $1
             AND is_active = TRUE
             RETURNING *`,
            [immunization_id]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                error: 'Immunization not found'
            });
        }

        res.json({
            message: 'Patient immunization deactivated successfully',
            immunization: result.rows[0]
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to deactivate immunization'
        });
    }
});







//API 1 - POST: Create patient document record
app.post('/patient-documents', async (req, res) => {
    try {
        const {
            patient_id,
            document_title,
            document_type,
            document_description,
            file_name,
            file_type,
            file_size_bytes,
            storage_provider,
            storage_key,
            document_date,
            uploaded_by,
            status,
            notes
        } = req.body;

        const result = await pool.query(
            `INSERT INTO patient_documents (
                patient_id, document_title, document_type,
                document_description, file_name, file_type,
                file_size_bytes, storage_provider, storage_key,
                document_date, uploaded_by, status, notes
            )
            VALUES (
                $1, $2, $3, $4, $5, $6, $7,
                $8, $9, $10, $11, COALESCE($12, 'Active'), $13
            )
            RETURNING *`,
            [
                patient_id, document_title, document_type,
                document_description, file_name, file_type,
                file_size_bytes, storage_provider, storage_key,
                document_date, uploaded_by, status, notes
            ]
        );

        res.status(201).json(result.rows[0]);

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to create patient document'
        });
    }
});




//API 2 - GET: Retrieve all active documents
app.get('/patient-documents', async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT *
             FROM patient_documents
             WHERE is_active = TRUE
             ORDER BY created_at DESC`
        );

        res.json(result.rows);

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to retrieve patient documents'
        });
    }
});


//API 3 - GET: Retrieve documents by patient ID
app.get('/patient-documents/patient/:patient_id', async (req, res) => {
    try {
        const { patient_id } = req.params;

        const result = await pool.query(
            `SELECT *
             FROM patient_documents
             WHERE patient_id = $1
             AND is_active = TRUE
             ORDER BY created_at DESC`,
            [patient_id]
        );

        res.json(result.rows);

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to retrieve patient documents'
        });
    }
});



//API 4 - PUT: Update patient document
app.put('/patient-documents/:document_id', async (req, res) => {
    try {
        const { document_id } = req.params;

        const {
            patient_id,
            document_title,
            document_type,
            document_description,
            file_name,
            file_type,
            file_size_bytes,
            storage_provider,
            storage_key,
            document_date,
            uploaded_by,
            status,
            notes
        } = req.body;

        const result = await pool.query(
            `UPDATE patient_documents
             SET patient_id = $1,
                 document_title = $2,
                 document_type = $3,
                 document_description = $4,
                 file_name = $5,
                 file_type = $6,
                 file_size_bytes = $7,
                 storage_provider = $8,
                 storage_key = $9,
                 document_date = $10,
                 uploaded_by = $11,
                 status = $12,
                 notes = $13
             WHERE document_id = $14
             AND is_active = TRUE
             RETURNING *`,
            [
                patient_id, document_title, document_type,
                document_description, file_name, file_type,
                file_size_bytes, storage_provider, storage_key,
                document_date, uploaded_by, status, notes,
                document_id
            ]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                error: 'Patient document not found'
            });
        }

        res.json(result.rows[0]);

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to update patient document'
        });
    }
});


//API 5 - DELETE: Soft-delete patient document
app.delete('/patient-documents/:document_id', async (req, res) => {
    try {
        const { document_id } = req.params;

        const result = await pool.query(
            `UPDATE patient_documents
             SET is_active = FALSE
             WHERE document_id = $1
             AND is_active = TRUE
             RETURNING *`,
            [document_id]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                error: 'Patient document not found'
            });
        }

        res.json({
            message: 'Patient document deactivated successfully',
            document: result.rows[0]
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({
            error: 'Failed to deactivate patient document'
        });
    }
});










//

// ==========================================
// PATIENT REFERRALS APIs
// ==========================================

// 1. CREATE PATIENT REFERRAL
app.post('/patient-referrals', async (req, res) => {
    try {
        const {
            patient_id,
            referring_provider,
            referred_to_provider,
            referred_to_specialty,
            organization_name,
            referral_reason,
            priority,
            referral_date,
            appointment_date,
            status,
            notes
        } = req.body;

        const result = await pool.query(
            `INSERT INTO patient_referrals (
                patient_id, referring_provider, referred_to_provider,
                referred_to_specialty, organization_name, referral_reason,
                priority, referral_date, appointment_date, status, notes
            )
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
            RETURNING *`,
            [
                patient_id, referring_provider, referred_to_provider,
                referred_to_specialty, organization_name, referral_reason,
                priority || 'Routine', referral_date, appointment_date,
                status || 'Pending', notes
            ]
        );

        res.status(201).json(result.rows[0]);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});


// 2. GET ALL PATIENT REFERRALS
app.get('/patient-referrals', async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT * FROM patient_referrals
             WHERE is_active = TRUE
             ORDER BY referral_id DESC`
        );

        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});


// 3. GET REFERRALS BY PATIENT ID
app.get('/patient-referrals/patient/:patient_id', async (req, res) => {
    try {
        const { patient_id } = req.params;

        const result = await pool.query(
            `SELECT * FROM patient_referrals
             WHERE patient_id = $1 AND is_active = TRUE
             ORDER BY referral_id DESC`,
            [patient_id]
        );

        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});


// 4. UPDATE PATIENT REFERRAL
app.put('/patient-referrals/:referral_id', async (req, res) => {
    try {
        const { referral_id } = req.params;

        const {
            referring_provider,
            referred_to_provider,
            referred_to_specialty,
            organization_name,
            referral_reason,
            priority,
            referral_date,
            appointment_date,
            status,
            notes
        } = req.body;

        const result = await pool.query(
            `UPDATE patient_referrals
             SET referring_provider = $1,
                 referred_to_provider = $2,
                 referred_to_specialty = $3,
                 organization_name = $4,
                 referral_reason = $5,
                 priority = $6,
                 referral_date = $7,
                 appointment_date = $8,
                 status = $9,
                 notes = $10
             WHERE referral_id = $11 AND is_active = TRUE
             RETURNING *`,
            [
                referring_provider, referred_to_provider,
                referred_to_specialty, organization_name,
                referral_reason, priority, referral_date,
                appointment_date, status, notes, referral_id
            ]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ message: 'Referral not found' });
        }

        res.json(result.rows[0]);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});


// 5. DELETE PATIENT REFERRAL (SOFT DELETE)
app.delete('/patient-referrals/:referral_id', async (req, res) => {
    try {
        const { referral_id } = req.params;

        const result = await pool.query(
            `UPDATE patient_referrals
             SET is_active = FALSE
             WHERE referral_id = $1 AND is_active = TRUE
             RETURNING *`,
            [referral_id]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ message: 'Referral not found' });
        }

        res.json({
            message: 'Referral deleted successfully',
            referral: result.rows[0]
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});












//

// ==========================================
// PATIENT MEDICAL HISTORY APIs
// ==========================================

// 1. CREATE PATIENT MEDICAL HISTORY
app.post('/patient-medical-history', async (req, res) => {
    try {
        const {
            patient_id,
            condition_name,
            condition_category,
            diagnosis_code,
            onset_date,
            resolution_date,
            severity,
            status,
            treating_provider,
            treatment_description,
            notes
        } = req.body;

        const result = await pool.query(
            `INSERT INTO patient_medical_history (
                patient_id, condition_name, condition_category,
                diagnosis_code, onset_date, resolution_date,
                severity, status, treating_provider,
                treatment_description, notes
            )
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
            RETURNING *`,
            [
                patient_id, condition_name, condition_category,
                diagnosis_code, onset_date, resolution_date,
                severity, status || 'Active', treating_provider,
                treatment_description, notes
            ]
        );

        res.status(201).json(result.rows[0]);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});


// 2. GET ALL PATIENT MEDICAL HISTORY
app.get('/patient-medical-history', async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT * FROM patient_medical_history
             WHERE is_active = TRUE
             ORDER BY medical_history_id DESC`
        );

        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});


// 3. GET MEDICAL HISTORY BY PATIENT ID
app.get('/patient-medical-history/patient/:patient_id', async (req, res) => {
    try {
        const { patient_id } = req.params;

        const result = await pool.query(
            `SELECT * FROM patient_medical_history
             WHERE patient_id = $1 AND is_active = TRUE
             ORDER BY medical_history_id DESC`,
            [patient_id]
        );

        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});


// 4. UPDATE PATIENT MEDICAL HISTORY
app.put('/patient-medical-history/:medical_history_id', async (req, res) => {
    try {
        const { medical_history_id } = req.params;

        const {
            condition_name,
            condition_category,
            diagnosis_code,
            onset_date,
            resolution_date,
            severity,
            status,
            treating_provider,
            treatment_description,
            notes
        } = req.body;

        const result = await pool.query(
            `UPDATE patient_medical_history
             SET condition_name = $1,
                 condition_category = $2,
                 diagnosis_code = $3,
                 onset_date = $4,
                 resolution_date = $5,
                 severity = $6,
                 status = $7,
                 treating_provider = $8,
                 treatment_description = $9,
                 notes = $10
             WHERE medical_history_id = $11
               AND is_active = TRUE
             RETURNING *`,
            [
                condition_name, condition_category, diagnosis_code,
                onset_date, resolution_date, severity, status,
                treating_provider, treatment_description, notes,
                medical_history_id
            ]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                message: 'Medical history record not found'
            });
        }

        res.json(result.rows[0]);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});


// 5. DELETE PATIENT MEDICAL HISTORY (SOFT DELETE)
app.delete('/patient-medical-history/:medical_history_id', async (req, res) => {
    try {
        const { medical_history_id } = req.params;

        const result = await pool.query(
            `UPDATE patient_medical_history
             SET is_active = FALSE
             WHERE medical_history_id = $1
               AND is_active = TRUE
             RETURNING *`,
            [medical_history_id]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                message: 'Medical history record not found'
            });
        }

        res.json({
            message: 'Medical history deleted successfully',
            record: result.rows[0]
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});









//

// ==========================================
// PATIENT FAMILY HISTORY APIs
// ==========================================

// 1. CREATE FAMILY HISTORY
app.post('/patient-family-history', async (req, res) => {
    try {
        const {
            patient_id,
            family_member_relationship,
            family_member_name,
            condition_name,
            condition_category,
            diagnosis_code,
            age_at_diagnosis,
            condition_status,
            age_at_death,
            cause_of_death,
            notes
        } = req.body;

        const result = await pool.query(
            `INSERT INTO patient_family_history (
                patient_id, family_member_relationship,
                family_member_name, condition_name,
                condition_category, diagnosis_code,
                age_at_diagnosis, condition_status,
                age_at_death, cause_of_death, notes
            )
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
            RETURNING *`,
            [
                patient_id, family_member_relationship,
                family_member_name, condition_name,
                condition_category, diagnosis_code,
                age_at_diagnosis, condition_status,
                age_at_death, cause_of_death, notes
            ]
        );

        res.status(201).json(result.rows[0]);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});


// 2. GET ALL FAMILY HISTORY
app.get('/patient-family-history', async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT * FROM patient_family_history
             WHERE is_active = TRUE
             ORDER BY family_history_id DESC`
        );

        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});


// 3. GET FAMILY HISTORY BY PATIENT ID
app.get('/patient-family-history/patient/:patient_id', async (req, res) => {
    try {
        const { patient_id } = req.params;

        const result = await pool.query(
            `SELECT * FROM patient_family_history
             WHERE patient_id = $1 AND is_active = TRUE
             ORDER BY family_history_id DESC`,
            [patient_id]
        );

        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});


// 4. UPDATE FAMILY HISTORY
app.put('/patient-family-history/:family_history_id', async (req, res) => {
    try {
        const { family_history_id } = req.params;

        const {
            family_member_relationship,
            family_member_name,
            condition_name,
            condition_category,
            diagnosis_code,
            age_at_diagnosis,
            condition_status,
            age_at_death,
            cause_of_death,
            notes
        } = req.body;

        const result = await pool.query(
            `UPDATE patient_family_history
             SET family_member_relationship = $1,
                 family_member_name = $2,
                 condition_name = $3,
                 condition_category = $4,
                 diagnosis_code = $5,
                 age_at_diagnosis = $6,
                 condition_status = $7,
                 age_at_death = $8,
                 cause_of_death = $9,
                 notes = $10
             WHERE family_history_id = $11
               AND is_active = TRUE
             RETURNING *`,
            [
                family_member_relationship,
                family_member_name,
                condition_name,
                condition_category,
                diagnosis_code,
                age_at_diagnosis,
                condition_status,
                age_at_death,
                cause_of_death,
                notes,
                family_history_id
            ]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                message: 'Family history record not found'
            });
        }

        res.json(result.rows[0]);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});


// 5. DELETE FAMILY HISTORY (SOFT DELETE)
app.delete('/patient-family-history/:family_history_id', async (req, res) => {
    try {
        const { family_history_id } = req.params;

        const result = await pool.query(
            `UPDATE patient_family_history
             SET is_active = FALSE
             WHERE family_history_id = $1
               AND is_active = TRUE
             RETURNING *`,
            [family_history_id]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                message: 'Family history record not found'
            });
        }

        res.json({
            message: 'Family history deleted successfully',
            record: result.rows[0]
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});








//

// ==========================================
// PATIENT SOCIAL HISTORY APIs
// ==========================================

// 1. CREATE PATIENT SOCIAL HISTORY
app.post('/patient-social-history', async (req, res) => {
    try {
        const {
            patient_id,
            marital_status,
            occupation,
            employment_status,
            smoking_status,
            smoking_frequency,
            years_smoked,
            alcohol_use,
            alcohol_frequency,
            drug_use,
            exercise_frequency,
            diet_type,
            living_situation,
            education_level,
            social_support,
            other_social_factors,
            notes
        } = req.body;

        const result = await pool.query(
            `INSERT INTO patient_social_history (
                patient_id, marital_status, occupation,
                employment_status, smoking_status,
                smoking_frequency, years_smoked, alcohol_use,
                alcohol_frequency, drug_use, exercise_frequency,
                diet_type, living_situation, education_level,
                social_support, other_social_factors, notes
            )
            VALUES (
                $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,
                $11,$12,$13,$14,$15,$16,$17
            )
            RETURNING *`,
            [
                patient_id, marital_status, occupation,
                employment_status, smoking_status,
                smoking_frequency, years_smoked, alcohol_use,
                alcohol_frequency, drug_use, exercise_frequency,
                diet_type, living_situation, education_level,
                social_support, other_social_factors, notes
            ]
        );

        res.status(201).json(result.rows[0]);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});


// 2. GET ALL PATIENT SOCIAL HISTORY
app.get('/patient-social-history', async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT * FROM patient_social_history
             WHERE is_active = TRUE
             ORDER BY social_history_id DESC`
        );

        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});


// 3. GET SOCIAL HISTORY BY PATIENT ID
app.get('/patient-social-history/patient/:patient_id', async (req, res) => {
    try {
        const { patient_id } = req.params;

        const result = await pool.query(
            `SELECT * FROM patient_social_history
             WHERE patient_id = $1 AND is_active = TRUE
             ORDER BY social_history_id DESC`,
            [patient_id]
        );

        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});


// 4. UPDATE PATIENT SOCIAL HISTORY
app.put('/patient-social-history/:social_history_id', async (req, res) => {
    try {
        const { social_history_id } = req.params;

        const {
            marital_status,
            occupation,
            employment_status,
            smoking_status,
            smoking_frequency,
            years_smoked,
            alcohol_use,
            alcohol_frequency,
            drug_use,
            exercise_frequency,
            diet_type,
            living_situation,
            education_level,
            social_support,
            other_social_factors,
            notes
        } = req.body;

        const result = await pool.query(
            `UPDATE patient_social_history
             SET marital_status = $1,
                 occupation = $2,
                 employment_status = $3,
                 smoking_status = $4,
                 smoking_frequency = $5,
                 years_smoked = $6,
                 alcohol_use = $7,
                 alcohol_frequency = $8,
                 drug_use = $9,
                 exercise_frequency = $10,
                 diet_type = $11,
                 living_situation = $12,
                 education_level = $13,
                 social_support = $14,
                 other_social_factors = $15,
                 notes = $16
             WHERE social_history_id = $17
               AND is_active = TRUE
             RETURNING *`,
            [
                marital_status, occupation, employment_status,
                smoking_status, smoking_frequency, years_smoked,
                alcohol_use, alcohol_frequency, drug_use,
                exercise_frequency, diet_type, living_situation,
                education_level, social_support, other_social_factors,
                notes, social_history_id
            ]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                message: 'Social history record not found'
            });
        }

        res.json(result.rows[0]);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});


// 5. DELETE PATIENT SOCIAL HISTORY (SOFT DELETE)
app.delete('/patient-social-history/:social_history_id', async (req, res) => {
    try {
        const { social_history_id } = req.params;

        const result = await pool.query(
            `UPDATE patient_social_history
             SET is_active = FALSE
             WHERE social_history_id = $1
               AND is_active = TRUE
             RETURNING *`,
            [social_history_id]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                message: 'Social history record not found'
            });
        }

        res.json({
            message: 'Social history deleted successfully',
            record: result.rows[0]
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});








//

// ==========================================
// PATIENT CARE PLANS APIs
// ==========================================

// 1. CREATE PATIENT CARE PLAN
app.post('/patient-care-plans', async (req, res) => {
    try {
        const {
            patient_id,
            care_plan_name,
            care_plan_type,
            primary_diagnosis,
            care_goals,
            treatment_interventions,
            responsible_provider,
            start_date,
            target_end_date,
            review_date,
            status,
            progress_notes,
            patient_instructions,
            notes
        } = req.body;

        const result = await pool.query(
            `INSERT INTO patient_care_plans (
                patient_id, care_plan_name, care_plan_type,
                primary_diagnosis, care_goals,
                treatment_interventions, responsible_provider,
                start_date, target_end_date, review_date,
                status, progress_notes, patient_instructions, notes
            )
            VALUES (
                $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,
                $11,$12,$13,$14
            )
            RETURNING *`,
            [
                patient_id, care_plan_name, care_plan_type,
                primary_diagnosis, care_goals,
                treatment_interventions, responsible_provider,
                start_date, target_end_date, review_date,
                status || 'Active', progress_notes,
                patient_instructions, notes
            ]
        );

        res.status(201).json(result.rows[0]);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});


// 2. GET ALL PATIENT CARE PLANS
app.get('/patient-care-plans', async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT * FROM patient_care_plans
             WHERE is_active = TRUE
             ORDER BY care_plan_id DESC`
        );

        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});


// 3. GET CARE PLANS BY PATIENT ID
app.get('/patient-care-plans/patient/:patient_id', async (req, res) => {
    try {
        const { patient_id } = req.params;

        const result = await pool.query(
            `SELECT * FROM patient_care_plans
             WHERE patient_id = $1 AND is_active = TRUE
             ORDER BY care_plan_id DESC`,
            [patient_id]
        );

        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});


// 4. UPDATE PATIENT CARE PLAN
app.put('/patient-care-plans/:care_plan_id', async (req, res) => {
    try {
        const { care_plan_id } = req.params;

        const {
            care_plan_name,
            care_plan_type,
            primary_diagnosis,
            care_goals,
            treatment_interventions,
            responsible_provider,
            start_date,
            target_end_date,
            review_date,
            status,
            progress_notes,
            patient_instructions,
            notes
        } = req.body;

        const result = await pool.query(
            `UPDATE patient_care_plans
             SET care_plan_name = $1,
                 care_plan_type = $2,
                 primary_diagnosis = $3,
                 care_goals = $4,
                 treatment_interventions = $5,
                 responsible_provider = $6,
                 start_date = $7,
                 target_end_date = $8,
                 review_date = $9,
                 status = $10,
                 progress_notes = $11,
                 patient_instructions = $12,
                 notes = $13
             WHERE care_plan_id = $14
               AND is_active = TRUE
             RETURNING *`,
            [
                care_plan_name, care_plan_type,
                primary_diagnosis, care_goals,
                treatment_interventions, responsible_provider,
                start_date, target_end_date, review_date,
                status, progress_notes, patient_instructions,
                notes, care_plan_id
            ]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                message: 'Care plan not found'
            });
        }

        res.json(result.rows[0]);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});


// 5. DELETE PATIENT CARE PLAN (SOFT DELETE)
app.delete('/patient-care-plans/:care_plan_id', async (req, res) => {
    try {
        const { care_plan_id } = req.params;

        const result = await pool.query(
            `UPDATE patient_care_plans
             SET is_active = FALSE
             WHERE care_plan_id = $1
               AND is_active = TRUE
             RETURNING *`,
            [care_plan_id]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                message: 'Care plan not found'
            });
        }

        res.json({
            message: 'Care plan deleted successfully',
            care_plan: result.rows[0]
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});


  
//



//



//

// ==========================================
// CENTRALIZED ERROR HANDLING
// ==========================================
app.use((err, req, res, next) => {
    console.error('Unhandled API error:', err);

    if (res.headersSent) {
        return next(err);
    }

    // Handle appointment scheduling conflicts
    if (err.code === '23P01') {
        return res.status(409).json({
            error: 'Appointment conflicts with an existing appointment'
        });
    }

    return res.status(500).json({
        error: 'An unexpected server error occurred'
    });
});



// Start server
app.listen(process.env.PORT, () => {
    console.log(`Healthcare API running on port ${process.env.PORT}`);
});



