const loginForm = document.getElementById('loginForm');
const loginButton = document.getElementById('loginButton');
const loginMessage = document.getElementById('loginMessage');
const passwordInput = document.getElementById('password');
const togglePassword = document.getElementById('togglePassword');

// Authentication and conversation data stay in browser memory.
let activityAuditEntries = [];
let activityAuditOffset = 0;
let activityAuditLimit = 20;
let activityAuditTotal = 0;
let activityAuditLoaded = false;
let isLoadingActivityAudit = false;
let authToken = null;
let currentUser = null;
let conversationId = null;
let isSending = false;
let isLoadingPatients = false;
let isLoadingAppointments = false;
let appointments = [];
let patients = [];
let selectedPatientId = null;
let inactivePatients = [];
let selectedInactivePatientId = null;
let inactivePatientsLoaded = false;
let inactivePatientHistoryRequest = 0;
let selectedAppointmentId = null;

let masterProviders = [];
let masterAppointmentTypes = [];
let masterInsuranceCompanies = [];
let patientInsuranceRecords = [];
let patientInsuranceCompanies = [];
let isLoadingPatientInsurance = false;
let editingInsuranceCompanyIsActive = true;

// Generate a conversation ID accepted by the backend.
function createConversationId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
        return window.crypto.randomUUID();
    }

    return 'conversation_' + Date.now() + '_' +
        Math.random().toString(36).slice(2, 12);
}

// Safely display text.
function escapeHTML(value) {
    return String(value ?? '').replace(/[&<>"']/g, (character) => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    })[character]);
}

// Show or hide the password.
togglePassword.addEventListener('click', () => {
    const isPassword = passwordInput.type === 'password';
    passwordInput.type = isPassword ? 'text' : 'password';
    togglePassword.textContent = isPassword ? 'Hide' : 'Show';
});

// Handle login.
loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();

    loginMessage.textContent = '';
    loginButton.disabled = true;
    loginButton.textContent = 'Signing in...';

    const email = document.getElementById('email').value.trim();
    const password = passwordInput.value;

    try {
        const response = await fetch('/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, password })
        });

        const data = await response.json();

        if (!response.ok) {
            throw new Error(data.message || 'Login failed.');
        }

        if (!data.token || !data.user) {
            throw new Error('Invalid login response from server.');
        }

        authToken = data.token;
        currentUser = data.user;
        conversationId = createConversationId();

        showAssistantScreen();

    } catch (error) {
        loginMessage.textContent = error.message;
    } finally {
        if (document.getElementById('loginButton')) {
            loginButton.disabled = false;
            loginButton.textContent = 'Sign In';
        }
    }
});

// Display the signed-in application.
function showAssistantScreen() {
    const loginCard = document.querySelector('.login-card');
    loginCard.classList.add('assistant-card');

    loginCard.innerHTML = `
        <div class="assistant-header">
            <div>
                <div class="brand-icon">+</div>
                <h1>Healthcare AI</h1>
                <p class="subtitle">Clinical Assistant</p>
            </div>

            <div class="account-info">
                <span class="user-name">${escapeHTML(currentUser.full_name)}</span>
                <span class="user-role">${escapeHTML(currentUser.role)}</span>
                <button type="button" id="logoutButton" class="secondary-button">
                    Sign Out
                </button>
            </div>
        </div>

        <nav class="app-navigation" aria-label="Main navigation">
            <button type="button" id="assistantTab" class="nav-tab active">
                AI Assistant
            </button>
            <button type="button" id="patientsTab" class="nav-tab">
                Patients
            </button>
            <button type="button" id="appointmentsTab" class="nav-tab">
                Appointments
            </button>
            ${currentUser.role === 'admin' ? `
            <button type="button" id="patientInsuranceTab" class="nav-tab">
                Patient Insurance
            </button>
            <div class="master-data-nav-group">
                <button type="button" id="masterDataTab" class="nav-tab"
                        aria-expanded="false" aria-controls="masterDataSubmenu">
                        Master Data
                    </button>
                    <div id="masterDataSubmenu" class="master-data-submenu" hidden>
                        <button type="button" id="providersMasterTab" class="nav-tab">Providers</button>
                        <button type="button" id="appointmentTypesMasterTab" class="nav-tab">Appointment Types</button>
                        <button type="button" id="insuranceCompaniesMasterTab" class="nav-tab">Insurance Companies</button>
                    </div>
                </div>
            ` : ''}

            ${currentUser.role === 'admin' ? `
                <button type="button" id="inactivePatientsTab" class="nav-tab">
                    Inactive Patients
                </button>
            ` : ''}
                    ${currentUser.role === 'admin' ? `
                <button type="button" id="activityAuditTab" class="nav-tab">
                    Activity History
                </button>
            ` : ''}
</nav>

        <section id="assistantView" class="app-view">
            <section class="assistant-chat-panel">
                <div class="chat-toolbar">
                    <div>
                        <h2>AI Assistant</h2>
                    </div>

                    <button type="button" id="newConversationButton"
                        class="secondary-button">
                        + New Conversation
                    </button>
                </div>

                <section id="chatMessages" class="chat-messages" aria-live="polite">
                    <div class="chat-welcome">
                        <h3>How can I help?</h3>
                        <p>Choose an example or type your own question.</p>
                        <div class="chat-example-prompts">
                            <button type="button" class="chat-example-button" data-chat-prompt="I want to find a patient. Please ask me for their first and last name before searching.">Find a patient</button>
                            <button type="button" class="chat-example-button" data-chat-prompt="Summarize appointments for January 1, 2026 through December 31, 2026.">Summarize appointments</button>
                            <button type="button" class="chat-example-button" data-chat-prompt="List the active providers in the practice.">List active providers</button>
                            <button type="button" class="chat-example-button" data-chat-prompt="Show the active appointment types and their default durations.">Show appointment types</button>
                            <button type="button" class="chat-example-button" data-chat-prompt="Give me a practice overview from January 1, 2026 through December 31, 2026.">Practice overview</button>
                        </div>
                    </div>
                </section>
            </section>

            <form id="chatForm" class="chat-form">
                <textarea
                    id="chatInput"
                    maxlength="2000"
                    rows="2"
                    placeholder="Type your message here..."
                    aria-label="Message to Healthcare AI"
                    required
                ></textarea>

                <div class="chat-input-footer">
                    <span id="characterCount">0 / 2000</span>
                    <button type="submit" id="sendButton" class="login-button">
                        Send
                    </button>
                </div>
            </form>

            <p id="chatStatus" class="chat-status" role="status">
                Your session token is held in memory.
            </p>
        </section>

        <section id="patientsView" class="app-view" hidden>
            <div class="patients-toolbar">
                <div>
                    <h2>Patients</h2>
                    <p>View active patient records available to your account.</p>
                </div>

                <div class="patients-toolbar-actions">
                    <button type="button" id="addPatientButton"
                        class="login-button">
                        Add Patient
                    </button>

                    <button type="button" id="refreshPatientsButton"
                        class="secondary-button">
                        Refresh
                    </button>
                </div>
            </div>

            <section id="addPatientFormSection" class="add-patient-section" hidden>
                <h3>Register New Patient</h3>
                <p>Enter the patient's information below.</p>

                <form id="addPatientForm">
                    <div class="add-patient-grid">
                        <div class="form-field">
                            <label for="newPatientFirstName">First Name *</label>
                            <input type="text" id="newPatientFirstName"
                                name="first_name" maxlength="100" required>
                        </div>

                        <div class="form-field">
                            <label for="newPatientLastName">Last Name *</label>
                            <input type="text" id="newPatientLastName"
                                name="last_name" maxlength="100" required>
                        </div>

                        <div class="form-field">
                            <label for="newPatientDob">Date of Birth *</label>
                            <input type="date" id="newPatientDob"
                                name="date_of_birth" required>
                        </div>

                        <div class="form-field">
                            <label for="newPatientGender">Gender</label>
                            <select id="newPatientGender" name="gender">
                                <option value="">Select gender</option>
                                <option value="Male">Male</option>
                                <option value="Female">Female</option>
                                <option value="Other">Other</option>
                                <option value="Prefer not to say">Prefer not to say</option>
                            </select>
                        </div>

                        <div class="form-field">
                            <label for="newPatientEmail">Email</label>
                            <input type="email" id="newPatientEmail"
                                name="email" maxlength="254">
                        </div>

                        <div class="form-field">
                            <label for="newPatientPhone">Phone</label>
                            <input type="tel" id="newPatientPhone"
                                name="phone" maxlength="30">
                        </div>
                    </div>

                    <p id="addPatientStatus" class="patients-status"
                        role="status"></p>

                    <div class="add-patient-actions">
                        <button type="submit" id="savePatientButton"
                            class="login-button">
                            Save Patient
                        </button>

                        <button type="button" id="cancelAddPatientButton"
                            class="secondary-button">
                            Cancel
                        </button>
                    </div>
                </form>
            </section>

            <section class="patients-directory-panel">
                <div class="patients-directory-heading">
                    <div class="patients-directory-title-group">
                        <h3>Patient Directory</h3>
                        <div class="patients-directory-meta">
                            <span class="summary-label">Patients available</span>
                            <strong id="patientCount">0</strong>
                        </div>
                    </div>

                    <div class="patient-search">
                        <label for="patientSearch">Search patients</label>
                        <input
                            type="search"
                            id="patientSearch"
                            placeholder="Search by name, ID, email, or phone..."
                        >
                    </div>
                </div>

                <p id="patientsStatus" class="patients-status" role="status">
                    Select Patients to load records.
                </p>

                <div class="patients-table-wrapper">
                    <table class="patients-table">
                        <thead>
                            <tr>
                                <th>Patient ID</th>
                                <th>First Name</th>
                                <th>Last Name</th>
                                <th>Date of Birth</th>
                                <th>Gender</th>
                                <th>Email</th>
                                <th>Phone</th>
                                <th>Action</th>
                            </tr>
                        </thead>
                        <tbody id="patientsTableBody">
                            <tr>
                                <td colspan="8">Patient records have not been loaded.</td>
                            </tr>
                        </tbody>
                    </table>
                </div>

                <p id="patientResultsCount" class="patient-results-count"></p>
            </section>
        </section>

        <section id="inactivePatientsView" class="app-view" hidden>
            <div class="patients-toolbar">
                <div>
                    <h2>Inactive Patients</h2>
                    <p>View inactive patient records, appointment history, and reactivate patients when needed.</p>
                </div>
                <div class="patients-toolbar-actions">
                    <button type="button" id="refreshInactivePatientsButton"
                        class="secondary-button">
                        Refresh
                    </button>
                </div>
            </div>

            <div class="patient-search">
                <label for="inactivePatientSearch">Search inactive patients</label>
                <input type="search" id="inactivePatientSearch"
                    placeholder="Search by name or patient ID...">
            </div>

            <p id="inactivePatientsStatus" class="patients-status"
                role="status">Select Inactive Patients to load records.</p>

            <div class="patients-table-wrapper">
                <table class="patients-table">
                    <thead>
                        <tr>
                            <th>Patient ID</th>
                            <th>First Name</th>
                            <th>Last Name</th>
                            <th>Date of Birth</th>
                            <th>Email</th>
                            <th>Phone</th>
                            <th>Action</th>
                        </tr>
                    </thead>
                    <tbody id="inactivePatientsTableBody">
                        <tr><td colspan="7">No records loaded.</td></tr>
                    </tbody>
                </table>
            </div>

            <section id="inactivePatientDetails" hidden>
                <h3>Archived Patient Record</h3>
                <p id="inactivePatientIdentity"></p>
                <p id="inactivePatientContact"></p>
                <p><strong>Record status:</strong> Inactive Patient</p>

                <h3>Appointment History &amp; Retained Upcoming</h3>
                <p id="inactivePatientHistoryStatus" class="patients-status"
                    role="status"></p>

                <div class="patients-table-wrapper">
                    <table class="patients-table">
                        <thead>
                            <tr>
                                <th>Appointment ID</th>
                                <th>Date</th>
                                <th>Type</th>
                                <th>Provider</th>
                                <th>Status</th>
                                <th>Duration</th>
                                <th>Appointment Category</th>
                                <th>Reason</th>
                            </tr>
                        </thead>
                        <tbody id="inactivePatientAppointmentsBody">
                            <tr><td colspan="8">Select a patient to view history.</td></tr>
                        </tbody>
                    </table>
                </div>
            </section>
        </section>

        <section id="appointmentsView" class="app-view" hidden>
            <div class="patients-toolbar">
                <div>
                    <h2>Appointments</h2>
                    <p>View appointments available to your account.</p>
                </div>

                <div class="patients-toolbar-actions">


					<button type="button" id="addAppointmentButton"
						class="login-button">
						Add Appointment
					</button>

                    <button type="button" id="refreshAppointmentsButton"
                        class="secondary-button">
                        Refresh
                    </button>
                </div>
            </div>



			<section id="addAppointmentFormSection"
				class="add-patient-section" hidden>
				<h3>Schedule New Appointment</h3>
				<p>Enter the appointment information below.</p>

				<form id="addAppointmentForm">
					<div class="add-patient-grid">
						<div class="form-field">
							<label for="newAppointmentPatient">Patient *</label>
							<select id="newAppointmentPatient"
								name="patient_id" required>
								<option value="">Select a patient</option>
							</select>
						</div>

						<div class="form-field">
							<label for="newAppointmentDate">Date and Time *</label>
							<input type="datetime-local"
								id="newAppointmentDate"
								name="appointment_date" required>
						</div>


						<div class="form-field">
								<label for="newAppointmentType">Appointment Type *</label>
								<select id="newAppointmentType"
										name="appointment_type" required>
										<option value="">Select appointment type</option>
								</select>
						</div>

						<div class="form-field">
								<label for="newAppointmentProvider">Provider *</label>
								<select id="newAppointmentProvider"
										name="provider_id" required>
										<option value="">Select provider</option>
								</select>
						</div>

						<div class="form-field">
							<label for="newAppointmentDuration">Duration (minutes)</label>
							<input type="number" id="newAppointmentDuration"
								name="duration_minutes" min="1" max="1440"
								placeholder="Leave blank for default">
						</div>

						<div class="form-field">
							<label for="newAppointmentReason">Reason</label>
							<input type="text" id="newAppointmentReason"
								name="reason" maxlength="500">
						</div>
					</div>

					<p id="addAppointmentStatus" class="patients-status"
						role="status"></p>

					<div class="add-patient-actions">
						<button type="submit" id="saveAppointmentButton"
							class="login-button">
							Save Appointment
						</button>

						<button type="button" id="cancelAddAppointmentButton"
							class="secondary-button">
							Cancel
						</button>
					</div>
				</form>
			</section>



            <div class="appointments-directory-panel">
    <div class="appointments-directory-heading">
        <div class="appointments-directory-title-group">
            <h3>Appointment Directory</h3>
            <p id="appointmentResultsCount" class="patient-results-count"></p>
        </div>

        <div class="patient-search">
            <label for="appointmentSearch">Search appointments</label>
            <input
                type="search"
                id="appointmentSearch"
                placeholder="Search by appointment ID, patient, provider, type, or status..."
            >
        </div>
    </div>

    <p id="appointmentsStatus" class="patients-status" role="status">
        Select Appointments to load records.
    </p>

    <div class="patients-table-wrapper">
        <table class="appointments-table">
            <thead>
                <tr>
                    <th>Appointment ID</th>
                    <th>Patient</th>
                    <th>Date &amp; Time</th>
                    <th>Type</th>
                    <th>Duration</th>
                    <th>Provider</th>
                    <th>Status</th>
                    <th>Reason</th>
                    <th>Action</th>
                </tr>
            </thead>
            <tbody id="appointmentsTableBody">
                <tr>
                    <td colspan="9">Appointment records have not been loaded.</td>
                </tr>
            </tbody>
        </table>
    </div>
</div>
        </section>

        <section id="patientInsuranceView" class="app-view" hidden>
            <div class="patients-toolbar">
                <div>
                    <h2>Patient Insurance</h2>

                </div>
                <div class="patients-toolbar-actions">
                    <button type="button" id="refreshPatientInsuranceButton" class="secondary-button">Refresh</button>
                </div>
            </div>
            <p id="patientInsuranceStatus" role="status" aria-live="polite"></p>
            <section class="patient-insurance-form-panel">
                <h3 id="patientInsuranceFormTitle">Add/Update Patient Insurance</h3>
                <form id="patientInsuranceForm">
                    <input type="hidden" id="patientInsuranceRecordId">
                    <div class="patient-insurance-fields-panel">
                    <div class="patient-details-grid">
                        <div class="form-group">
                            <label for="patientInsurancePatient">Patient *</label>
                            <select id="patientInsurancePatient" name="patient_id" required>
                                <option value="">Select patient</option>
                            </select>
                        </div>
                        <div class="form-group">
                            <label for="patientInsuranceCompany">Insurance Company *</label>
                            <select id="patientInsuranceCompany" name="insurance_company" required>
                                <option value="">Select insurance company</option>
                            </select>
                        </div>
                        <div class="form-group">
                            <label for="patientInsurancePlan">Plan Name</label>
                            <input type="text" id="patientInsurancePlan" maxlength="150">
                        </div>
                        <div class="form-group">
                            <label for="patientInsuranceMemberId">Member ID *</label>
                            <input type="text" id="patientInsuranceMemberId" maxlength="100" required>
                        </div>
                        <div class="form-group">
                            <label for="patientInsuranceGroupNumber">Group Number</label>
                            <input type="text" id="patientInsuranceGroupNumber" maxlength="100">
                        </div>
                        <div class="form-group">
                            <label for="patientInsuranceCoverageStart">Coverage Start</label>
                            <input type="date" id="patientInsuranceCoverageStart">
                        </div>
                        <div class="form-group">
                            <label for="patientInsuranceCoverageEnd">Coverage End</label>
                            <input type="date" id="patientInsuranceCoverageEnd">
                        </div>
                        <div class="form-group">
                            <label for="patientInsuranceStatusSelect">Status</label>
                            <select id="patientInsuranceStatusSelect">
                                <option value="ACTIVE">Active</option>
                                <option value="INACTIVE">Inactive</option>
                            </select>
                        </div>
                        <div class="form-group patient-insurance-primary-option">
                            <label><input type="checkbox" id="patientInsuranceIsPrimary"> Set as Primary</label>
                        </div>
                    </div>
                    <div class="patients-toolbar-actions patient-insurance-form-actions">
                        <button type="submit" id="savePatientInsuranceButton" class="primary-button">Add Insurance</button>
                        <button type="button" id="cancelPatientInsuranceButton" class="secondary-button">Clear</button>
                    </div>
                    </div>
                </form>
            </section>
            <section class="patient-insurance-records-panel">
                <h3>Manage Insurance Records</h3>
                <div class="patients-table-wrapper">
                    <table class="patients-table">
                        <thead>
                            <tr>
                                <th>Patient</th><th>Insurance Company</th><th>Plan</th>
                                <th>Member ID</th><th>Coverage Period</th><th>Primary</th>
                                <th>Status</th><th>Actions</th>
                            </tr>
                        </thead>
                        <tbody id="patientInsuranceTableBody">
                            <tr><td colspan="8">Insurance records have not been loaded.</td></tr>
                        </tbody>
                    </table>
                </div>
                <p id="patientInsuranceRecordCount" class="records-count" aria-live="polite"></p>
            </section>
        </section>
        <section id="masterDataView" class="app-view" hidden>
            <div class="patients-toolbar">
                <div>
                    <h2>Master Data Management</h2>
                    <p>Manage authorized providers and appointment types.</p>
                </div>
                <button type="button" id="refreshMasterDataButton"
                    class="secondary-button">
                    Refresh
                </button>
            </div>

            <p id="masterDataStatus" class="patients-status" role="status"></p>


            <div id="providersMasterScreen">
                <section class="add-patient-section">
                <h3>Provider Master</h3>

                <form id="providerMasterForm">
                    <input type="hidden" id="providerMasterId">


                    <div class="add-patient-grid">
                        <div class="form-field">
                            <label for="providerMasterPrefix">Prefix</label>
                            <select id="providerMasterPrefix">
                                <option value="">None</option>
                                <option value="Dr.">Dr.</option>
                                <option value="Nurse">Nurse</option>
                            </select>
                        </div>
                        <div class="form-field">
                            <label for="providerMasterFirstName">First Name *</label>
                            <input id="providerMasterFirstName" required maxlength="75">
                        </div>
                        <div class="form-field">
                            <label for="providerMasterLastName">Last Name</label>
                            <input id="providerMasterLastName" maxlength="75">
                        </div>


                        <div class="form-field">
                            <label for="providerMasterSpecialty">Specialty</label>
                            <input id="providerMasterSpecialty" maxlength="150">
                        </div>
                        <div class="form-field">
                            <label for="providerMasterNpi">NPI Number</label>
                            <input id="providerMasterNpi" maxlength="20">
                        </div>
                        <div class="form-field">
                            <label for="providerMasterEmail">Email</label>
                            <input id="providerMasterEmail" type="email" maxlength="255">
                        </div>
                        <div class="form-field">
                            <label for="providerMasterPhone">Phone</label>
                            <input id="providerMasterPhone" maxlength="30">
                        </div>
                    </div>

                    <button type="submit" class="login-button" id="saveProviderMasterButton">
                        Add Provider
                    </button>
                    <button type="button" class="secondary-button"
                        id="cancelProviderMasterButton">
                        Clear
                    </button>
                </form>

                <div class="table-container">
                    <table>
                        <thead>
                            <tr>
                                <th>Name</th>
                                <th>Specialty</th>
                                <th>NPI</th>
                                <th>Status</th>
                                <th>Action</th>
                            </tr>
                        </thead>
                        <tbody id="providerMasterTableBody"></tbody>
                    </table>
                </div>
            </section>
                </div>


            <div id="appointmentTypesMasterScreen" hidden>
                <section class="add-patient-section">
                <h3>Appointment Type Master</h3>

                <form id="appointmentTypeMasterForm">
                    <input type="hidden" id="appointmentTypeMasterId">

                    <div class="add-patient-grid">
                        <div class="form-field">
                            <label for="appointmentTypeMasterName">Appointment Type *</label>
                            <input id="appointmentTypeMasterName" required maxlength="100">
                        </div>
                        <div class="form-field">
                            <label for="appointmentTypeMasterDuration">Default Duration (minutes) *</label>
                            <input id="appointmentTypeMasterDuration"
                                type="number" min="1" max="1440" value="30" required>
                        </div>
                        <div class="form-field">
                            <label for="appointmentTypeMasterDescription">Description</label>
                            <input id="appointmentTypeMasterDescription">
                        </div>
                    </div>

                    <button type="submit" class="login-button"
                        id="saveAppointmentTypeMasterButton">
                        Add Appointment Type
                    </button>
                    <button type="button" class="secondary-button"
                        id="cancelAppointmentTypeMasterButton">
                        Clear
                    </button>
                </form>

                <div class="table-container">
                    <table>
                        <thead>
                            <tr>
                                <th>Appointment Type</th>
                                <th>Default Duration</th>
                                <th>Status</th>
                                <th>Action</th>
                            </tr>
                        </thead>
                        <tbody id="appointmentTypeMasterTableBody"></tbody>
                    </table>
                </div>
            </section>
                </div>

            <div id="insuranceCompaniesMasterScreen" hidden>
                <section class="add-patient-section">
                <h3>Insurance Companies</h3>
                <form id="insuranceCompanyMasterForm">
                    <input type="hidden" id="insuranceCompanyMasterId">
                    <div class="add-patient-grid">
                        <div class="form-field">
                            <label for="insuranceCompanyMasterName">Company Name *</label>
                            <input type="text" id="insuranceCompanyMasterName" maxlength="150" required>
                        </div>
                        <div class="form-field">
                            <label for="insuranceCompanyMasterPhone">Phone</label>
                            <input type="tel" id="insuranceCompanyMasterPhone" maxlength="30">
                        </div>
                        <div class="form-field">
                            <label for="insuranceCompanyMasterWebsite">Website</label>
                            <input type="url" id="insuranceCompanyMasterWebsite" maxlength="255">
                        </div>
                        <div class="form-field">
                            <label for="insuranceCompanyMasterAddress">Address</label>
                            <input type="text" id="insuranceCompanyMasterAddress" maxlength="2000">
                        </div>
                    </div>
                    <button type="submit" id="saveInsuranceCompanyMasterButton" class="login-button">Add Insurance Company</button>
                    <button type="button" id="cancelInsuranceCompanyMasterButton" class="secondary-button">Clear</button>
                </form>
                <div class="table-container">
                    <table>
                        <thead>
                            <tr>
                                <th>Company Name</th>
                                <th>Phone</th>
                                <th>Website</th>
                                <th>Address</th>
                                <th>Status</th>
                                <th>Action</th>
                            </tr>
                        </thead>
                        <tbody id="insuranceCompanyMasterTableBody">
                            <tr><td colspan="6">Loading insurance companies...</td></tr>
                        </tbody>
                    </table>
                </div>
            </section>
                </div>
        </section>

        <section id="activityAuditView" class="app-view" hidden>
    <div class="patients-toolbar">
        <div>
            <h2>Activity History</h2>
            <p>Review administrative changes recorded by the system.</p>
        </div>
        <div class="patients-toolbar-actions">
            <button type="button" id="refreshActivityAuditButton"
                class="secondary-button">Refresh</button>
        </div>
    </div>

    <div class="activity-audit-filters">
        <label>
            Action
            <select id="activityAuditAction">
                <option value="">All recorded actions</option>
                <option value="PATIENT_CREATED">Patient created</option>
                <option value="PATIENT_UPDATED">Patient updated</option>
                <option value="APPOINTMENT_CREATED">Appointment created</option>
                <option value="APPOINTMENT_RESCHEDULED">Appointment rescheduled</option>
                <option value="APPOINTMENT_CANCELLED">Appointment cancelled</option>
                <option value="APPOINTMENT_STATUS_CHANGED">Appointment status changed</option>
                <option value="APPOINTMENT_DURATION_CHANGED">Appointment duration changed</option>
                <option value="APPOINTMENT_UPDATED">Appointment updated</option>
            </select>
        </label>
        <label>
            From
            <input type="date" id="activityAuditFromDate">
        </label>
        <label>
            To
            <input type="date" id="activityAuditToDate">
        </label>
        <div class="activity-audit-filter-actions">
            <button type="button" id="applyActivityAuditFilters"
                class="login-button">Apply Filters</button>
            <button type="button" id="clearActivityAuditFilters"
                class="secondary-button">Clear</button>
        </div>
    </div>

    <p id="activityAuditStatus" class="patients-status" role="status"
        aria-live="polite">Activity history has not been loaded yet.</p>

    <div class="patients-table-wrapper">
        <table class="patients-table activity-audit-table">
            <thead>
                <tr>
                    <th>Date / Time</th>
                    <th>Actor</th>
                    <th>Role</th>
                    <th>Action</th>
                    <th>Entity</th>
                    <th>Entity ID</th>
                    <th>Patient ID</th>
                    <th>Appointment ID</th>
                    <th>Summary</th>
                </tr>
            </thead>
            <tbody id="activityAuditTableBody">
                <tr><td colspan="9">Select Activity History to load records.</td></tr>
            </tbody>
        </table>
    </div>

    <div class="activity-audit-pagination">
        <span id="activityAuditPageInfo">No records loaded</span>
        <div>
            <button type="button" id="activityAuditPrevious"
                class="secondary-button" disabled>Previous</button>
            <button type="button" id="activityAuditNext"
                class="secondary-button" disabled>Next</button>
        </div>
    </div>
</section>
<section id="appointmentDetailsView" class="app-view" hidden>
            <div class="patients-toolbar">
                <div>
                    <h2>Appointment Details</h2>
                    <p>View the selected appointment record.</p>
                </div>

                <button type="button" id="appointmentDetailsBackButton"
                    class="secondary-button">
                    Back to Appointments
                </button>
            </div>

            <p id="appointmentDetailsStatus" class="patients-status" role="status">
                Loading appointment details...
            </p>

            <div id="appointmentDetailsContent" class="patient-details-grid"></div>
        </section>

        <section id="patientDetailsView" class="app-view" hidden>
            <div class="patients-toolbar">
                <div>
                    <h2>Patient Details</h2>
                    <p>View the selected patient record.</p>
                </div>

                <button type="button" id="patientDetailsBackButton"
                    class="secondary-button">
                    Back to Patients
                </button>
            </div>

            <p id="patientDetailsStatus" class="patients-status" role="status">
                Loading patient details...
            </p>

            <div id="patientDetailsContent" class="patient-details-grid"></div>
        </section>
    `;

    document.getElementById('logoutButton').addEventListener('click', signOut);

    document.getElementById('assistantTab')
        .addEventListener('click', () => switchView('assistant'));

    document.getElementById('patientsTab')
        .addEventListener('click', () => switchView('patients'));

    document.getElementById('appointmentsTab')
        .addEventListener('click', () => switchView('appointments'));
    const patientInsuranceNavButton = document.getElementById('patientInsuranceTab');
    if (patientInsuranceNavButton) {
        patientInsuranceNavButton.addEventListener('click', () => switchView('patientInsurance'));
    }

    document.getElementById('refreshPatientInsuranceButton')
        .addEventListener('click', loadPatientInsurance);

    document.getElementById('patientInsuranceForm')
        .addEventListener('submit', savePatientInsurance);

    document.getElementById('cancelPatientInsuranceButton')
        .addEventListener('click', resetPatientInsuranceForm);

    document.getElementById('patientInsuranceTableBody')
        .addEventListener('click', handlePatientInsuranceAction);

    const inactivePatientsTab =
        document.getElementById('inactivePatientsTab');

    if (inactivePatientsTab && currentUser?.role === 'admin') {
        inactivePatientsTab.addEventListener('click', () => {
            switchView('inactivePatients');
        });

        document.getElementById('refreshInactivePatientsButton')
            .addEventListener('click', () => loadInactivePatients(true));

        document.getElementById('inactivePatientSearch')
            .addEventListener('input', renderInactivePatients);
    }

    const activityAuditTab = document.getElementById('activityAuditTab');

    if (activityAuditTab && currentUser?.role === 'admin') {
        activityAuditTab.addEventListener('click', () => {
            switchView('activityAudit');
        });

        document.getElementById('refreshActivityAuditButton')
            .addEventListener('click', () => loadActivityAudit());

        document.getElementById('applyActivityAuditFilters')
            .addEventListener('click', () => {
                activityAuditOffset = 0;
                loadActivityAudit();
            });

        document.getElementById('clearActivityAuditFilters')
            .addEventListener('click', () => {
                document.getElementById('activityAuditAction').value = '';
                document.getElementById('activityAuditFromDate').value = '';
                document.getElementById('activityAuditToDate').value = '';
                activityAuditOffset = 0;
                loadActivityAudit();
            });

        document.getElementById('activityAuditPrevious')
            .addEventListener('click', () => {
                if (activityAuditOffset >= activityAuditLimit) {
                    activityAuditOffset -= activityAuditLimit;
                    loadActivityAudit();
                }
            });

        document.getElementById('activityAuditNext')
            .addEventListener('click', () => {
                if (activityAuditOffset + activityAuditLimit < activityAuditTotal) {
                    activityAuditOffset += activityAuditLimit;
                    loadActivityAudit();
                }
            });
    }
    const masterDataTab = document.getElementById('masterDataTab');

    if (masterDataTab && currentUser?.role === 'admin') {
        const masterDataSubmenu = document.getElementById('masterDataSubmenu');

        masterDataTab.addEventListener('click', () => {
            const isExpanded =
                masterDataTab.getAttribute('aria-expanded') === 'true';
            masterDataTab.setAttribute('aria-expanded', String(!isExpanded));
            masterDataSubmenu.hidden = isExpanded;
        });

        document.getElementById('providersMasterTab')
            .addEventListener('click', () => switchView('providersMaster'));

        document.getElementById('appointmentTypesMasterTab')
            .addEventListener('click', () => switchView('appointmentTypesMaster'));

        document.getElementById('insuranceCompaniesMasterTab')
            .addEventListener('click', () => switchView('insuranceCompaniesMaster'));

        document.getElementById('refreshMasterDataButton')
            .addEventListener('click', loadMasterData);

        document.getElementById('providerMasterForm')
            .addEventListener('submit', saveProviderMaster);

        document.getElementById('cancelProviderMasterButton')
            .addEventListener('click', resetProviderMasterForm);

        document.getElementById('providerMasterTableBody')
            .addEventListener('click', handleProviderMasterAction);

        document.getElementById('appointmentTypeMasterForm')
            .addEventListener('submit', saveAppointmentTypeMaster);

        document.getElementById('cancelAppointmentTypeMasterButton')
            .addEventListener('click', resetAppointmentTypeMasterForm);

        document.getElementById('appointmentTypeMasterTableBody')
            .addEventListener('click', handleAppointmentTypeMasterAction);

        document.getElementById('insuranceCompanyMasterForm')
            .addEventListener('submit', saveInsuranceCompanyMaster);

        document.getElementById('cancelInsuranceCompanyMasterButton')
            .addEventListener('click', resetInsuranceCompanyMasterForm);

        document.getElementById('insuranceCompanyMasterTableBody')
            .addEventListener('click', handleInsuranceCompanyMasterAction);
    }

    document.getElementById('refreshAppointmentsButton')
        .addEventListener('click', loadAppointments);



	document.getElementById('addAppointmentButton')
		.addEventListener('click', async () => {
				const section = document.getElementById('addAppointmentFormSection');
				const status = document.getElementById('addAppointmentStatus');

				if (section.hidden) {
						try {
								status.textContent = 'Loading appointment options...';

                                                          if (patients.length === 0) {
										await loadPatients();
                                                          }

								populateAppointmentPatients();

								await Promise.all([
										loadAppointmentTypes(),
										loadAppointmentProviders()
								]);

								status.textContent = '';
								section.hidden = false;

								document.getElementById('newAppointmentPatient').focus();

						} catch (error) {
								console.error('Appointment form loading error:', error);
								status.textContent =
										'Unable to load appointment options. Please refresh and try again.';
						}
				} else {
						section.hidden = true;
						status.textContent = '';
				}
		});


	document.getElementById('cancelAddAppointmentButton')
		.addEventListener('click', () => {
			document.getElementById('addAppointmentForm').reset();
			document.getElementById('addAppointmentFormSection').hidden = true;
			document.getElementById('addAppointmentStatus').textContent = '';
		});

	document.getElementById('addAppointmentForm')
		.addEventListener('submit', submitNewAppointment);


	// Set default duration when appointment type changes.
	document.getElementById('newAppointmentType')
		.addEventListener('change', (event) => {
			const selectedOption = event.target.selectedOptions[0];
			const durationInput =
				document.getElementById('newAppointmentDuration');

			if (selectedOption && selectedOption.dataset.duration) {
				durationInput.value = selectedOption.dataset.duration;
			} else {
				durationInput.value = '';
			}
		});

    document.getElementById('appointmentSearch')
        .addEventListener('input', renderAppointments);

    document.getElementById('newConversationButton')
        .addEventListener('click', startNewConversation);

    document.getElementById('refreshPatientsButton')
        .addEventListener('click', loadPatients);

    document.getElementById('addPatientButton')
        .addEventListener('click', () => {
            const section = document.getElementById('addPatientFormSection');
            section.hidden = !section.hidden;

            if (!section.hidden) {
                document.getElementById('newPatientFirstName').focus();
            }
        });

    document.getElementById('cancelAddPatientButton')
        .addEventListener('click', () => {
            document.getElementById('addPatientForm').reset();
            document.getElementById('addPatientFormSection').hidden = true;
            document.getElementById('addPatientStatus').textContent = '';
        });

    document.getElementById('addPatientForm')
        .addEventListener('submit', submitNewPatient);

    document.getElementById('patientDetailsBackButton')
        .addEventListener('click', async () => {
            switchView('patients');
            await loadPatients();
        });

    document.getElementById('appointmentDetailsBackButton')
        .addEventListener('click', () => switchView('appointments'));

    document.getElementById('patientSearch')
        .addEventListener('input', renderPatients);

    const chatForm = document.getElementById('chatForm');
    const chatInput = document.getElementById('chatInput');

    chatForm.addEventListener('submit', sendMessage);

    // Example prompts use the existing authenticated chat workflow.
    document.getElementById('chatMessages')
        .addEventListener('click', (event) => {
            const promptButton = event.target.closest('[data-chat-prompt]');

            if (!promptButton || isSending) {
                return;
            }

            chatInput.value = promptButton.dataset.chatPrompt;
            document.getElementById('characterCount').textContent =
                `${chatInput.value.length} / 2000`;

            chatForm.requestSubmit();
        });

    chatInput.addEventListener('input', () => {
        document.getElementById('characterCount').textContent =
            `${chatInput.value.length} / 2000`;
    });

    chatInput.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            chatForm.requestSubmit();
        }
    });
}

// Switch between application screens without destroying either screen.
function switchView(view) {
    const isMasterDataView = [
        'providersMaster',
        'appointmentTypesMaster',
        'insuranceCompaniesMaster'
    ].includes(view);

    const assistantView = document.getElementById('assistantView');
    const patientsView = document.getElementById('patientsView');
    const appointmentsView = document.getElementById('appointmentsView');
    const patientInsuranceView = document.getElementById('patientInsuranceView');
    const inactivePatientsView =
        document.getElementById('inactivePatientsView');
    const masterDataView = document.getElementById('masterDataView');
    const providersMasterScreen = document.getElementById('providersMasterScreen');
    const appointmentTypesMasterScreen = document.getElementById('appointmentTypesMasterScreen');
    const insuranceCompaniesMasterScreen = document.getElementById('insuranceCompaniesMasterScreen');
    const masterDataSubmenu = document.getElementById('masterDataSubmenu');
    const activityAuditView = document.getElementById('activityAuditView');
    const patientDetailsView = document.getElementById('patientDetailsView');
    const appointmentDetailsView = document.getElementById('appointmentDetailsView');

    const assistantTab = document.getElementById('assistantTab');
    const patientsTab = document.getElementById('patientsTab');
    const appointmentsTab = document.getElementById('appointmentsTab');
    const patientInsuranceTab = document.getElementById('patientInsuranceTab');
    const inactivePatientsNavTab =
        document.getElementById('inactivePatientsTab');
    const masterDataTab = document.getElementById('masterDataTab');
    const providersMasterTab = document.getElementById('providersMasterTab');
    const appointmentTypesMasterTab = document.getElementById('appointmentTypesMasterTab');
    const insuranceCompaniesMasterTab = document.getElementById('insuranceCompaniesMasterTab');

    assistantView.hidden = view !== 'assistant';
    patientsView.hidden = view !== 'patients';
    appointmentsView.hidden = view !== 'appointments';
    patientInsuranceView.hidden = view !== 'patientInsurance';
    if (inactivePatientsView) {
        inactivePatientsView.hidden = view !== 'inactivePatients';
    }
    masterDataView.hidden = !isMasterDataView;
    if (providersMasterScreen) {
        providersMasterScreen.hidden = view !== 'providersMaster';
    }
    if (appointmentTypesMasterScreen) {
        appointmentTypesMasterScreen.hidden = view !== 'appointmentTypesMaster';
    }
    if (insuranceCompaniesMasterScreen) {
        insuranceCompaniesMasterScreen.hidden = view !== 'insuranceCompaniesMaster';
    }
    if (activityAuditView) {
        activityAuditView.hidden = view !== 'activityAudit';
    }
    patientDetailsView.hidden = view !== 'details';
    appointmentDetailsView.hidden = view !== 'appointmentDetails';

    assistantTab.classList.toggle('active', view === 'assistant');

    patientsTab.classList.toggle(
        'active',
        view === 'patients' || view === 'details'
    );

    appointmentsTab.classList.toggle(
        'active',
        view === 'appointments' || view === 'appointmentDetails'
    );
    if (patientInsuranceTab) {
        patientInsuranceTab.classList.toggle('active', view === 'patientInsurance');
    }

    if (inactivePatientsNavTab) {
        inactivePatientsNavTab.classList.toggle(
            'active',
            view === 'inactivePatients'
        );
    }

    if (masterDataTab) {
        masterDataTab.classList.toggle('active', isMasterDataView);
    }

    if (providersMasterTab) {
        providersMasterTab.classList.toggle('active', view === 'providersMaster');
    }
    if (appointmentTypesMasterTab) {
        appointmentTypesMasterTab.classList.toggle('active', view === 'appointmentTypesMaster');
    }
    if (insuranceCompaniesMasterTab) {
        insuranceCompaniesMasterTab.classList.toggle('active', view === 'insuranceCompaniesMaster');
    }

    if (masterDataSubmenu && isMasterDataView) {
        masterDataSubmenu.hidden = true;
        if (masterDataTab) {
            masterDataTab.setAttribute('aria-expanded', 'false');
        }
    }



    const activityAuditNavTab = document.getElementById('activityAuditTab');
    if (activityAuditNavTab) {
        activityAuditNavTab.classList.toggle('active', view === 'activityAudit');
    }

    if (view === 'patients' && patients.length === 0) {
        loadPatients();
    }

    if (view === 'appointments') {
        loadPatients();
    }
    if (view === 'appointments' && appointments.length === 0) {
        loadAppointments();
    }

    if (view === 'patientInsurance') {
        loadPatientInsurance();
    }

    if (isMasterDataView && currentUser?.role === 'admin') {
        loadMasterData();
    }

    if (view === 'inactivePatients' && currentUser?.role === 'admin') {
        if (!inactivePatientsLoaded) {
            loadInactivePatients();
        }
    }

    if (view === 'activityAudit' && currentUser?.role === 'admin') {
        if (!activityAuditLoaded) {
            loadActivityAudit();
        }
    }
}


// Submit a new patient using the existing protected API.
async function submitNewPatient(event) {
    event.preventDefault();

    if (!authToken) {
        return;
    }

    const form = document.getElementById('addPatientForm');
    const status = document.getElementById('addPatientStatus');
    const saveButton = document.getElementById('savePatientButton');

    const patientData = {
        first_name: form.elements.first_name.value.trim(),
        last_name: form.elements.last_name.value.trim(),
        date_of_birth: form.elements.date_of_birth.value,
        gender: form.elements.gender.value.trim(),
        email: form.elements.email.value.trim(),
        phone: form.elements.phone.value.trim()
    };

    if (!patientData.first_name || !patientData.last_name ||
        !patientData.date_of_birth) {
        status.textContent = 'First name, last name, and date of birth are required.';
        return;
    }

    saveButton.disabled = true;
    status.textContent = 'Registering patient...';

    try {
        const response = await fetch('/api/patients', {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${authToken}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(patientData)
        });

        const data = await response.json();

        if (!response.ok) {
            if (response.status === 401) {
                throw new Error('Your session has expired. Please sign in again.');
            }

            if (response.status === 403) {
                throw new Error('Your account is not authorized to register patients.');
            }

            const validationMessage = Array.isArray(data.errors)
                ? data.errors.map(item => item.msg).join(' ')
                : '';

            throw new Error(
                validationMessage ||
                data.message ||
                'Unable to register patient.'
            );
        }

        if (!data.patient) {
            throw new Error('Patient was created, but the response was unexpected.');
        }

        form.reset();
        document.getElementById('addPatientFormSection').hidden = true;

        await loadPatients();

        document.getElementById('patientsStatus').textContent =
            `Patient ${data.patient.patient_id} registered successfully.`;

    } catch (error) {
        status.textContent = error.message;

    } finally {
        saveButton.disabled = false;
    }
}

// Format SQL DATE values without timezone conversion.
function formatDateOnly(value) {
    if (!value) return '';

    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value));
    if (!match) return String(value);

    return `${match[2]}/${match[3]}/${match[1]}`;
}

// Load the admin-only inactive patient archive.
async function loadInactivePatients(force = false) {
    if (currentUser?.role !== 'admin') {
        return;
    }

    const status = document.getElementById('inactivePatientsStatus');
    const body = document.getElementById('inactivePatientsTableBody');

    if (!status || !body) return;

    if (inactivePatientsLoaded && !force) {
        renderInactivePatients();
        return;
    }

    status.textContent = 'Loading inactive patients...';

    try {
        const response = await fetch('/api/admin/inactive-patients', {
            headers: {
                Authorization: `Bearer ${authToken}`
            }
        });

        const data = await response.json();

        if (!response.ok || !data.success) {
            throw new Error(data.message || 'Unable to load inactive patients');
        }

        inactivePatients = Array.isArray(data.patients) ? data.patients : [];
        inactivePatientsLoaded = true;

        if (
            selectedInactivePatientId !== null &&
            !inactivePatients.some(
                p => Number(p.patient_id) === Number(selectedInactivePatientId)
            )
        ) {
            selectedInactivePatientId = null;
            document.getElementById('inactivePatientDetails').hidden = true;
        }

        renderInactivePatients();

        status.textContent = inactivePatients.length
            ? `Loaded ${inactivePatients.length} inactive patient record(s).`
            : 'No inactive patients found.';
    } catch (error) {
        console.error('Inactive patient loading error:', error);
        status.textContent = error.message || 'Unable to load inactive patients.';
        body.innerHTML =
            '<tr><td colspan="7">Unable to load inactive patient records.</td></tr>';
    }
}

// Load the admin-only Activity History page.
async function loadActivityAudit() {
    if (currentUser?.role !== 'admin' || !authToken || isLoadingActivityAudit) {
        return;
    }

    const status = document.getElementById('activityAuditStatus');
    const body = document.getElementById('activityAuditTableBody');
    const pageInfo = document.getElementById('activityAuditPageInfo');
    const previousButton = document.getElementById('activityAuditPrevious');
    const nextButton = document.getElementById('activityAuditNext');

    if (!status || !body || !pageInfo || !previousButton || !nextButton) {
        return;
    }

    isLoadingActivityAudit = true;
    status.textContent = 'Loading activity history...';
    previousButton.disabled = true;
    nextButton.disabled = true;

    try {
        const params = new URLSearchParams({
            limit: String(activityAuditLimit),
            offset: String(activityAuditOffset)
        });

        const action = document.getElementById('activityAuditAction').value;
        const fromDate = document.getElementById('activityAuditFromDate').value;
        const toDate = document.getElementById('activityAuditToDate').value;

        if (action) params.set('action_type', action);
        if (fromDate) params.set('from_date', fromDate);
        if (toDate) params.set('to_date', toDate);

        const response = await fetch(
            `/api/admin/activity-audit?${params.toString()}`,
            {
                headers: { Authorization: `Bearer ${authToken}` }
            }
        );

        const data = await response.json();

        if (!response.ok || !data.success) {
            throw new Error(data.message || 'Unable to load activity history.');
        }

        activityAuditEntries = Array.isArray(data.entries) ? data.entries : [];
        activityAuditTotal = Number(data.pagination?.total || 0);
        activityAuditLoaded = true;

        if (activityAuditEntries.length === 0) {
            body.innerHTML =
                '<tr><td colspan="9">No activity records match these filters.</td></tr>';
        } else {
            body.innerHTML = activityAuditEntries.map(entry => {
                const parsedDate = new Date(entry.created_at);
                const dateText = Number.isNaN(parsedDate.getTime())
                    ? String(entry.created_at ?? '')
                    : parsedDate.toLocaleString();

                return `
                    <tr>
                        <td>${escapeHTML(dateText)}</td>
                        <td>${escapeHTML(entry.actor_name)}</td>
                        <td>${escapeHTML(entry.actor_role)}</td>
                        <td>${escapeHTML(entry.action_type)}</td>
                        <td>${escapeHTML(entry.entity_type)}</td>
                        <td>${escapeHTML(entry.entity_id ?? '—')}</td>
                        <td>${escapeHTML(entry.patient_id ?? '—')}</td>
                        <td>${escapeHTML(entry.appointment_id ?? '—')}</td>
                        <td>${escapeHTML(entry.summary)}</td>
                    </tr>
                `;
            }).join('');
        }

        const firstRecord = activityAuditTotal === 0
            ? 0
            : activityAuditOffset + 1;
        const lastRecord = activityAuditOffset + activityAuditEntries.length;

        pageInfo.textContent =
            `Showing ${firstRecord}–${lastRecord} of ${activityAuditTotal}`;

        status.textContent = activityAuditTotal
            ? `Loaded ${activityAuditEntries.length} record(s) on this page.`
            : 'No activity records found.';

        previousButton.disabled = activityAuditOffset === 0;
        nextButton.disabled =
            activityAuditOffset + activityAuditLimit >= activityAuditTotal;

    } catch (error) {
        console.error('Activity history loading error:', error);
        status.textContent = error.message || 'Unable to load activity history.';
        body.innerHTML =
            '<tr><td colspan="9">Unable to load activity history.</td></tr>';
        pageInfo.textContent = 'Unable to load records';
        activityAuditLoaded = false;
    } finally {
        isLoadingActivityAudit = false;
    }
}
// Render the archive list using the current search text.
function renderInactivePatients() {
    const body = document.getElementById('inactivePatientsTableBody');
    const searchInput = document.getElementById('inactivePatientSearch');

    if (!body || !searchInput) return;

    const term = searchInput.value.trim().toLowerCase();

    const filtered = inactivePatients.filter(patient => {
        const values = [
            patient.patient_id,
            patient.first_name,
            patient.last_name,
            patient.email,
            patient.phone
        ];

        return values.some(value =>
            String(value ?? '').toLowerCase().includes(term)
        );
    });

    body.replaceChildren();

    if (filtered.length === 0) {
        const row = document.createElement('tr');
        const cell = document.createElement('td');
        cell.colSpan = 7;
        cell.textContent = 'No matching inactive patients found.';
        row.appendChild(cell);
        body.appendChild(row);
        return;
    }

    filtered.forEach(patient => {
        const row = document.createElement('tr');
        row.classList.add('patient-clickable-row');
        row.tabIndex = 0;
        row.setAttribute('role', 'button');
        row.setAttribute(
            'aria-label',
            `View archived details for ${patient.first_name} ${patient.last_name}`
        );

        const openHistory = () => {
            selectedInactivePatientId = patient.patient_id;
            loadInactivePatientHistory(patient.patient_id);
        };

        row.addEventListener('click', openHistory);

        row.addEventListener('keydown', event => {
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                openHistory();
            }
        });

        const values = [
            patient.patient_id,
            patient.first_name,
            patient.last_name,
            patient.date_of_birth
                ? formatDateOnly(patient.date_of_birth)
                : '',
            patient.email,
            patient.phone
        ];

        values.forEach(value => {
            const cell = document.createElement('td');
            cell.textContent = value == null ? '' : String(value);
            row.appendChild(cell);
        });

        const actionCell = document.createElement('td');
        const reactivateButton = document.createElement('button');
        reactivateButton.type = 'button';
        reactivateButton.className = 'secondary-button';
        reactivateButton.textContent = 'Reactivate';
        reactivateButton.addEventListener('click', event => {
            event.stopPropagation();
            reactivateInactivePatient(
                patient.patient_id,
                `${patient.first_name} ${patient.last_name}`,
                reactivateButton
            );
        });
        actionCell.appendChild(reactivateButton);
        row.appendChild(actionCell);

        body.appendChild(row);
    });
}

async function reactivateInactivePatient(patientId, patientName, button) {
    if (!confirm(`Reactivate ${patientName}?`)) return;

    button.disabled = true;
    const status = document.getElementById('inactivePatientsStatus');

    try {
        const response = await fetch(
            `/api/admin/inactive-patients/${encodeURIComponent(patientId)}/reactivate`,
            {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${authToken}`
                }
            }
        );

        const data = await response.json();

        if (!response.ok || !data.success) {
            throw new Error(data.message || 'Unable to reactivate patient');
        }

        if (Number(selectedInactivePatientId) === Number(patientId)) {
            selectedInactivePatientId = null;
            document.getElementById('inactivePatientDetails').hidden = true;
        }

        await Promise.all([
            loadInactivePatients(true),
            loadPatients(),
            loadAppointments()
        ]);

        status.textContent = `${patientName} was reactivated successfully.`;
    } catch (error) {
        console.error('Patient reactivation error:', error);
        status.textContent = error.message || 'Patient reactivation failed.';
    } finally {
        button.disabled = false;
    }
}
// Ask the administrator to decide what happens to every future appointment.
function requestPatientDeactivationDecisions(patient, upcomingAppointments) {
    return new Promise(resolve => {
        const dialog = document.createElement('dialog');

        dialog.id = 'patientDeactivationReviewDialog';
        dialog.setAttribute('aria-labelledby', 'deactivationReviewTitle');
        dialog.style.cssText =
            'width:min(900px, calc(100vw - 32px));' +
            'max-height:90vh;overflow:auto;border:1px solid #e2e8f0;' +
            'border-radius:12px;padding:24px;color:#1e293b;' +
            'box-shadow:0 20px 60px rgba(0,0,0,.2);';

        const title = document.createElement('h2');
        title.id = 'deactivationReviewTitle';
        title.textContent = 'Review Future Appointments';
        dialog.appendChild(title);

        const patientName = [
            patient.first_name,
            patient.last_name
        ].filter(Boolean).join(' ');

        const description = document.createElement('p');
        description.textContent =
            `Review every future appointment for ${patientName || 'this patient'} ` +
            'before deactivation. Choose an action for each appointment.';
        dialog.appendChild(description);

        const message = document.createElement('p');
        message.setAttribute('role', 'status');
        message.style.cssText = 'color:#b45309;min-height:20px;';
        dialog.appendChild(message);

        const tableWrapper = document.createElement('div');
        tableWrapper.className = 'patients-table-wrapper';
        tableWrapper.style.maxHeight = '48vh';

        if (upcomingAppointments.length === 0) {
            const emptyMessage = document.createElement('p');
            emptyMessage.textContent =
                'There are no future scheduled or confirmed appointments requiring action.';
            tableWrapper.appendChild(emptyMessage);
        } else {
            const table = document.createElement('table');
            table.className = 'patients-table';

            const thead = document.createElement('thead');
            const headerRow = document.createElement('tr');

            [
                'Date and Time',
                'Appointment',
                'Provider',
                'Status',
                'Decision'
            ].forEach(label => {
                const th = document.createElement('th');
                th.textContent = label;
                headerRow.appendChild(th);
            });

            thead.appendChild(headerRow);
            table.appendChild(thead);

            const tbody = document.createElement('tbody');

            upcomingAppointments.forEach(appointment => {
                const row = document.createElement('tr');

                const date = document.createElement('td');
                const parsedDate = new Date(appointment.appointment_date);
                date.textContent = Number.isNaN(parsedDate.getTime())
                    ? String(appointment.appointment_date || '')
                    : parsedDate.toLocaleString();

                const type = document.createElement('td');
                type.textContent = appointment.appointment_type || '';

                const provider = document.createElement('td');
                provider.textContent = appointment.provider_name || '';

                const currentStatus = document.createElement('td');
                currentStatus.textContent = appointment.status || '';

                const decisionCell = document.createElement('td');
                const select = document.createElement('select');

                select.dataset.appointmentId =
                    String(appointment.appointment_id);
                select.setAttribute(
                    'aria-label',
                    `Decision for appointment ${appointment.appointment_id}`
                );
                select.required = true;
                select.style.minWidth = '180px';

                const placeholder = document.createElement('option');
                placeholder.value = '';
                placeholder.textContent = 'Choose action';
                select.appendChild(placeholder);

                const cancelOption = document.createElement('option');
                cancelOption.value = 'CANCEL';
                cancelOption.textContent = 'Cancel appointment';
                select.appendChild(cancelOption);

                const keepOption = document.createElement('option');
                keepOption.value = 'KEEP';
                keepOption.textContent = 'Keep scheduled';
                select.appendChild(keepOption);

                decisionCell.appendChild(select);

                [
                    date,
                    type,
                    provider,
                    currentStatus,
                    decisionCell
                ].forEach(cell => row.appendChild(cell));

                tbody.appendChild(row);
            });

            table.appendChild(tbody);
            tableWrapper.appendChild(table);
        }

        dialog.appendChild(tableWrapper);

        const explanation = document.createElement('p');
        explanation.textContent =
            'Cancelled appointments remain in the patient record. ' +
            'Appointments kept scheduled will be hidden from the regular ' +
            'Appointments list and preserved in Inactive Patients.';
        explanation.style.cssText = 'color:#64748b;font-size:13px;';
        dialog.appendChild(explanation);

        const footer = document.createElement('div');
        footer.style.cssText =
            'display:flex;justify-content:flex-end;gap:10px;' +
            'flex-wrap:wrap;margin-top:20px;';

        const cancelButton = document.createElement('button');
        cancelButton.type = 'button';
        cancelButton.className = 'secondary-button';
        cancelButton.textContent = 'Go Back';

        const confirmButton = document.createElement('button');
        confirmButton.type = 'button';
        confirmButton.className = 'login-button';
        confirmButton.textContent = 'Confirm Deactivation';

        footer.append(cancelButton, confirmButton);
        dialog.appendChild(footer);

        let settled = false;

        const finish = value => {
            if (settled) return;
            settled = true;

            if (dialog.open) dialog.close();
            dialog.remove();
            resolve(value);
        };

        cancelButton.addEventListener('click', () => finish(null));

        dialog.addEventListener('cancel', event => {
            event.preventDefault();
            finish(null);
        });

        confirmButton.addEventListener('click', () => {
            const selects = [
                ...dialog.querySelectorAll('select[data-appointment-id]')
            ];

            const incomplete = selects.some(select => !select.value);

            if (incomplete) {
                message.textContent =
                    'Please choose Cancel or Keep for every future appointment.';
                return;
            }

            const actions = selects.map(select => ({
                appointment_id: Number(select.dataset.appointmentId),
                action: select.value
            }));

            confirmButton.disabled = true;
            finish(actions);
        });

        document.body.appendChild(dialog);
        dialog.showModal();
    });
}

// Load historical appointments for one inactive patient.
async function loadInactivePatientHistory(patientId) {
    const requestId = ++inactivePatientHistoryRequest;

    const details = document.getElementById('inactivePatientDetails');
    const identity = document.getElementById('inactivePatientIdentity');
    const contact = document.getElementById('inactivePatientContact');
    const status = document.getElementById('inactivePatientHistoryStatus');
    const body = document.getElementById('inactivePatientAppointmentsBody');

    details.hidden = false;
    identity.textContent = 'Loading patient record...';
    contact.textContent = '';
    status.textContent = 'Loading appointment history...';
    body.replaceChildren();

    try {
        const response = await fetch(
            `/api/admin/inactive-patients/${encodeURIComponent(patientId)}/appointments`,
            {
                headers: {
                    Authorization: `Bearer ${authToken}`
                }
            }
        );

        const data = await response.json();

        if (!response.ok || !data.success) {
            throw new Error(data.message || 'Unable to load patient history');
        }

        if (
            requestId !== inactivePatientHistoryRequest ||
            Number(selectedInactivePatientId) !== Number(patientId)
        ) {
            return;
        }

        const patient = data.patient;

        identity.textContent =
            `Patient ID: ${patient.patient_id} | ${patient.first_name || ''} ${patient.last_name || ''}`.trim();

        contact.textContent = [
            patient.date_of_birth
                ? `Date of birth: ${formatDateOnly(patient.date_of_birth)}`
                : '',
            patient.gender ? `Gender: ${patient.gender}` : '',
            patient.email ? `Email: ${patient.email}` : '',
            patient.phone ? `Phone: ${patient.phone}` : ''
        ].filter(Boolean).join(' | ');

        const appointments = Array.isArray(data.appointments)
            ? data.appointments : [];

        if (appointments.length === 0) {
            const row = document.createElement('tr');
            const cell = document.createElement('td');
            cell.colSpan = 8;
            cell.textContent = 'No appointments found for this patient.';
            row.appendChild(cell);
            body.appendChild(row);
        } else {
            appointments.forEach(appointment => {
                const row = document.createElement('tr');

                const values = [
                    appointment.appointment_id,
                    appointment.appointment_date
                        ? new Date(appointment.appointment_date).toLocaleString()
                        : '',
                    appointment.appointment_type,
                    appointment.provider_name,
                    appointment.status,
                    appointment.duration_minutes == null
                        ? ''
                        : `${appointment.duration_minutes} minutes`,
                    appointment.appointment_category || 'Historical',
                    appointment.reason
                ];

                values.forEach(value => {
                    const cell = document.createElement('td');
                    cell.textContent = value == null ? '' : String(value);
                    row.appendChild(cell);
                });

                body.appendChild(row);
            });
        }

        status.textContent =
            `Showing ${appointments.length} appointment record(s). Retained upcoming appointments, when present, remain scheduled. This record is read-only.`;
    } catch (error) {
        if (requestId !== inactivePatientHistoryRequest) return;

        console.error('Inactive patient history error:', error);
        identity.textContent = 'Unable to load patient record.';
        status.textContent =
            error.message || 'Unable to load historical appointments.';
    }
}


// Load patients using the existing authenticated API.
async function loadPatients() {
    if (isLoadingPatients || !authToken) {
        return;
    }

    isLoadingPatients = true;

    const status = document.getElementById('patientsStatus');
    const refreshButton = document.getElementById('refreshPatientsButton');
    const tableBody = document.getElementById('patientsTableBody');

    status.textContent = 'Loading patient records...';
    refreshButton.disabled = true;

    try {
        const response = await fetch('/api/patients', {
            method: 'GET',
            headers: {
                'Authorization': `Bearer ${authToken}`
            }
        });

        const data = await response.json();

        if (!response.ok) {
            if (response.status === 401) {
                throw new Error('Your session is no longer valid. Please sign in again.');
            }

            if (response.status === 403) {
                throw new Error('Your account is not authorized to view patients.');
            }

            throw new Error(data.message || 'Unable to retrieve patients.');
        }

        if (!Array.isArray(data)) {
            throw new Error('Unexpected response from the patients API.');
        }

        patients = data;
        renderPatients();
        populateAppointmentPatients();

        status.textContent = 'Patient records loaded successfully.';

    } catch (error) {
        patients = [];
        document.getElementById('patientCount').textContent = '0';
        document.getElementById('patientResultsCount').textContent = '';
        tableBody.replaceChildren();

        const row = document.createElement('tr');
        const cell = document.createElement('td');
        cell.colSpan = 7;
        cell.textContent = error.message;
        row.appendChild(cell);
        tableBody.appendChild(row);

        status.textContent = 'Unable to load patient records.';

    } finally {
        isLoadingPatients = false;
        refreshButton.disabled = false;
    }
}

// Render the patient table safely using textContent.
function renderPatients() {
    const tableBody = document.getElementById('patientsTableBody');

    if (!tableBody) {
        return;
    }

    const searchTerm = document.getElementById('patientSearch')
        .value.trim().toLowerCase();

    const filteredPatients = patients.filter((patient) => {
        const searchableText = [
            patient.patient_id,
            patient.first_name,
            patient.last_name,
            patient.email,
            patient.phone
        ].join(' ').toLowerCase();

        return searchableText.includes(searchTerm);
    });

    document.getElementById('patientCount').textContent = patients.length;

    tableBody.replaceChildren();

    if (filteredPatients.length === 0) {
        const row = document.createElement('tr');
        const cell = document.createElement('td');
        cell.colSpan = 8;
        cell.textContent = patients.length === 0
            ? 'No active patients are available.'
            : 'No patients match your search.';
        row.appendChild(cell);
        tableBody.appendChild(row);
    } else {
        filteredPatients.forEach((patient) => {
            const row = document.createElement('tr');
            row.classList.add('patient-clickable-row');
            row.tabIndex = 0;
            row.setAttribute('role', 'button');
            row.setAttribute('aria-label',
                `View details for ${patient.first_name} ${patient.last_name}`);

            row.addEventListener('click', () =>
                showPatientDetails(patient.patient_id));

            row.addEventListener('keydown', (event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    showPatientDetails(patient.patient_id);
                }
            });

            const values = [
                patient.patient_id,
                patient.first_name,
                patient.last_name,
                formatDate(patient.date_of_birth),
                patient.gender,
                patient.email,
                patient.phone
            ];

            values.forEach((value) => {
                const cell = document.createElement('td');
                cell.textContent = value ?? '\uFFFD';
                row.appendChild(cell);
            });

            const actionCell = document.createElement('td');
            const viewButton = document.createElement('button');
            viewButton.type = 'button';
            viewButton.className = 'secondary-button';
            viewButton.textContent = 'View/Edit';
            viewButton.setAttribute(
                'aria-label',
                `View details for ${patient.first_name} ${patient.last_name}`
            );
            viewButton.addEventListener('click', (event) => {
                event.stopPropagation();
                showPatientDetails(patient.patient_id);
            });
            actionCell.appendChild(viewButton);
            row.appendChild(actionCell);
            tableBody.appendChild(row);
        });
    }

    document.getElementById('patientResultsCount').textContent =
        `Showing ${filteredPatients.length} of ${patients.length} patients.`;
}




// Populate appointment patient choices from the authorized patient list.
function populatePatientInsuranceOptions() {
    const patientSelect =
        document.getElementById('patientInsurancePatient');

    const companySelect =
        document.getElementById('patientInsuranceCompany');

    patientSelect.replaceChildren();
    companySelect.replaceChildren();

    const patientPlaceholder = document.createElement('option');
    patientPlaceholder.value = '';
    patientPlaceholder.textContent = patients.length
        ? 'Select patient'
        : 'No authorized active patients available';

    patientSelect.appendChild(patientPlaceholder);
    patientSelect.disabled = patients.length === 0;

    patients.forEach((patient) => {
        const option = document.createElement('option');
        option.value = String(patient.patient_id);
        option.textContent =
            `${patient.first_name} ${patient.last_name} (ID: ${patient.patient_id})`;
        patientSelect.appendChild(option);
    });

    const companyPlaceholder = document.createElement('option');
    companyPlaceholder.value = '';
    companyPlaceholder.textContent = patientInsuranceCompanies.length
        ? 'Select insurance company'
        : 'No active insurance companies available';

    companySelect.appendChild(companyPlaceholder);

    patientInsuranceCompanies.forEach((company) => {
        const option = document.createElement('option');
        option.value = String(company.insurance_company_id);
        option.textContent = company.company_name;
        companySelect.appendChild(option);
    });
}


// Load insurance companies and records using authenticated APIs.
async function loadPatientInsurance() {
    if (!authToken || isLoadingPatientInsurance) {
        return;
    }

    isLoadingPatientInsurance = true;

    const status = document.getElementById('patientInsuranceStatus');
    const refreshButton =
        document.getElementById('refreshPatientInsuranceButton');

    status.textContent = 'Loading patient insurance records...';
    refreshButton.disabled = true;

    try {
        if (patients.length === 0) {
            await loadPatients();
        }

        const headers = {
            Authorization: `Bearer ${authToken}`
        };

        const [companiesResponse, recordsResponse] = await Promise.all([
            fetch('/api/patient-insurance/companies', {
                method: 'GET',
                headers
            }),
            fetch('/api/patient-insurance', {
                method: 'GET',
                headers
            })
        ]);

        const [companies, records] = await Promise.all([
            companiesResponse.json(),
            recordsResponse.json()
        ]);

        if (!companiesResponse.ok) {
            throw new Error(
                companies.message ||
                companies.error ||
                'Unable to load insurance companies.'
            );
        }

        if (!recordsResponse.ok) {
            throw new Error(
                records.message ||
                records.error ||
                'Unable to load patient insurance records.'
            );
        }

        if (!Array.isArray(companies) || !Array.isArray(records)) {
            throw new Error('Unexpected response from the insurance API.');
        }

        patientInsuranceCompanies = companies;
        patientInsuranceRecords = records;

        populatePatientInsuranceOptions();
        renderPatientInsuranceRecords();

        status.textContent = '';
    } catch (error) {
        console.error('Patient insurance loading error:', error);

        status.textContent =
            error.message || 'Unable to load patient insurance records.';

        const body =
            document.getElementById('patientInsuranceTableBody');

        body.replaceChildren();


        const row = document.createElement('tr');
        const cell = document.createElement('td');
        cell.colSpan = 8;
        cell.textContent = 'Unable to load insurance records.';
        row.appendChild(cell);
        body.appendChild(row);
    } finally {
        isLoadingPatientInsurance = false;
        refreshButton.disabled = false;
    }
}


// Render insurance records without exposing complete member IDs.
function renderPatientInsuranceRecords() {
    const body =
        document.getElementById('patientInsuranceTableBody');

    body.replaceChildren();

    const recordCount = patientInsuranceRecords.length;
    const recordCountElement =
        document.getElementById('patientInsuranceRecordCount');

    if (recordCountElement) {
        recordCountElement.textContent = recordCount === 0
            ? 'Showing 0 of 0 records'
            : `Showing 1â€“${recordCount} of ${recordCount} records`;
    }

    if (patientInsuranceRecords.length === 0) {
        const row = document.createElement('tr');
        const cell = document.createElement('td');
        cell.colSpan = 8;
        cell.textContent = 'No insurance records found.';
        row.appendChild(cell);
        body.appendChild(row);
        return;
    }

    patientInsuranceRecords.forEach((record) => {
        const row = document.createElement('tr');

        const memberId = String(record.member_id || '');
        const maskedMemberId = memberId.length > 4
            ? `${'*'.repeat(memberId.length - 4)}${memberId.slice(-4)}`
            : '*'.repeat(memberId.length);

        const coveragePeriod = [
            formatDateOnly(record.coverage_start),
            formatDateOnly(record.coverage_end)
        ].filter(Boolean).join(' - ') || 'Not specified';

        const values = [
            `${record.first_name || ''} ${record.last_name || ''} (ID: ${record.patient_id})`,
            record.insurance_company,
            record.plan_name || '',
            maskedMemberId,
            coveragePeriod,
            record.is_primary ? 'Yes' : 'No',
            record.status
        ];

        values.forEach((value) => {
            const cell = document.createElement('td');
            cell.textContent = value == null ? '' : String(value);
            row.appendChild(cell);
        });

        const actionsCell = document.createElement('td');

        const editButton = document.createElement('button');
        editButton.type = 'button';
        editButton.className = 'secondary-button';
        editButton.textContent = 'Edit';
        editButton.dataset.insuranceAction = 'edit';
        editButton.dataset.insuranceId = String(record.insurance_id);
        actionsCell.appendChild(editButton);

        if (String(record.status).toUpperCase() !== 'INACTIVE') {
            const deactivateButton = document.createElement('button');
            deactivateButton.type = 'button';
            deactivateButton.className = 'secondary-button';
            deactivateButton.textContent = 'Deactivate';
            deactivateButton.dataset.insuranceAction = 'deactivate';
            deactivateButton.dataset.insuranceId =
                String(record.insurance_id);

            actionsCell.appendChild(deactivateButton);
        }

        row.appendChild(actionsCell);
        body.appendChild(row);
    });
}


// Reset the Patient Insurance form.
function resetPatientInsuranceForm() {
    const companySelect =
        document.getElementById('patientInsuranceCompany');

    [...companySelect.options].forEach(option => {
        if (option.value.startsWith('legacy:')) {
            option.remove();
        }
    });

    document.getElementById('patientInsuranceForm').reset();

    document.getElementById('patientInsuranceRecordId').value = '';
    document.getElementById('patientInsuranceStatusSelect').value = 'ACTIVE';
    document.getElementById('patientInsuranceIsPrimary').checked = false;

    document.getElementById('patientInsuranceFormTitle').textContent =
        'Add/Update Patient Insurance';

    document.getElementById('savePatientInsuranceButton').textContent =
        'Add Insurance';
}


// Save a new insurance record or update an existing one.
async function savePatientInsurance(event) {
    event.preventDefault();

    if (!authToken) {
        return;
    }

    const status = document.getElementById('patientInsuranceStatus');
    const saveButton =
        document.getElementById('savePatientInsuranceButton');

    const recordId =
        document.getElementById('patientInsuranceRecordId').value;

    const patientId =
        Number(document.getElementById('patientInsurancePatient').value);

    const selectedCompanyValue =
        document.getElementById('patientInsuranceCompany').value;
    const isLegacyCompany = selectedCompanyValue.startsWith('legacy:');
    const insuranceCompanyId = isLegacyCompany
        ? null
        : Number(selectedCompanyValue);
    const selectedCompany = patientInsuranceCompanies.find(
        company => String(company.insurance_company_id) === selectedCompanyValue
    );
    const insuranceCompany = isLegacyCompany
        ? selectedCompanyValue.slice(7)
        : selectedCompany?.company_name;

    const memberId =
        document.getElementById('patientInsuranceMemberId').value.trim();

    if (!Number.isSafeInteger(patientId) || patientId <= 0 ||
        !memberId ||
        (isLegacyCompany && !recordId) ||
        (!isLegacyCompany &&
            (!Number.isSafeInteger(insuranceCompanyId) ||
             insuranceCompanyId <= 0))) {
        status.textContent =
            'Select a valid patient and insurance company, and enter a member ID.';
        return;
    }

    const payload = {
        patient_id: patientId,
        insurance_company_id: insuranceCompanyId,
        insurance_company: insuranceCompany,
        plan_name: document.getElementById('patientInsurancePlan').value.trim(),
        member_id: memberId,
        group_number:
            document.getElementById('patientInsuranceGroupNumber').value.trim(),
        coverage_start:
            document.getElementById('patientInsuranceCoverageStart').value || null,
        coverage_end:
            document.getElementById('patientInsuranceCoverageEnd').value || null,
        is_primary:
            document.getElementById('patientInsuranceIsPrimary').checked,
        status:
            document.getElementById('patientInsuranceStatusSelect').value
    };

    saveButton.disabled = true;
    status.textContent = recordId
        ? 'Updating insurance record...'
        : 'Registering insurance coverage...';

    try {
        const response = await fetch(
            recordId
                ? `/api/patient-insurance/${encodeURIComponent(recordId)}`
                : '/api/patient-insurance',
            {
                method: recordId ? 'PUT' : 'POST',
                headers: {
                    Authorization: `Bearer ${authToken}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify(payload)
            }
        );

        const data = await response.json();

        if (!response.ok) {
            throw new Error(
                data.message ||
                data.error ||
                'Unable to save patient insurance.'
            );
        }

        const successMessage = recordId
            ? 'Patient insurance updated successfully.'
            : 'Patient insurance registered successfully.';

        resetPatientInsuranceForm();
        await loadPatientInsurance();

        status.textContent = successMessage;
    } catch (error) {
        console.error('Patient insurance save error:', error);
        status.textContent =
            error.message || 'Unable to save patient insurance.';
    } finally {
        saveButton.disabled = false;
    }
}


// Retrieve a complete authorized insurance record for editing.
async function editPatientInsuranceRecord(recordId) {
    const status = document.getElementById('patientInsuranceStatus');

    status.textContent = 'Loading insurance record for editing...';

    try {
        const response = await fetch(
            `/api/patient-insurance/${encodeURIComponent(recordId)}`,
            {
                headers: {
                    Authorization: `Bearer ${authToken}`
                }
            }
        );

        const record = await response.json();

        if (!response.ok) {
            throw new Error(
                record.message ||
                record.error ||
                'Unable to retrieve insurance record.'
            );
        }

        const patientSelect =
            document.getElementById('patientInsurancePatient');

        const companySelect =
            document.getElementById('patientInsuranceCompany');

        const patientValue = String(record.patient_id);

        if (![...patientSelect.options].some(
            option => option.value === patientValue
        )) {
            const option = document.createElement('option');
            option.value = patientValue;
            option.textContent = `Patient ID ${patientValue}`;
            patientSelect.appendChild(option);
        }

        const companyValue = record.insurance_company || '';
        const companyId = record.insurance_company_id;

        const companySelectValue = companyId !== null && companyId !== undefined
            ? String(companyId)
            : `legacy:${companyValue}`;

        if (![...companySelect.options].some(
            option => option.value === companySelectValue
        )) {
            const option = document.createElement('option');
            option.value = companySelectValue;
            option.textContent = companyValue + ' (existing coverage)';
            companySelect.appendChild(option);
        }

        document.getElementById('patientInsuranceRecordId').value =
            record.insurance_id;

        patientSelect.value = patientValue;
        companySelect.value = companySelectValue;

        document.getElementById('patientInsurancePlan').value =
            record.plan_name || '';

        document.getElementById('patientInsuranceMemberId').value =
            record.member_id || '';

        document.getElementById('patientInsuranceGroupNumber').value =
            record.group_number || '';

        document.getElementById('patientInsuranceCoverageStart').value =
            record.coverage_start
                ? String(record.coverage_start).slice(0, 10)
                : '';

        document.getElementById('patientInsuranceCoverageEnd').value =
            record.coverage_end
                ? String(record.coverage_end).slice(0, 10)
                : '';

        document.getElementById('patientInsuranceStatusSelect').value =
            record.status || 'ACTIVE';

        document.getElementById('patientInsuranceIsPrimary').checked =
            Boolean(record.is_primary);

        document.getElementById('patientInsuranceFormTitle').textContent =
            'Edit Patient Insurance';

        document.getElementById('savePatientInsuranceButton').textContent =
            'Update Insurance';

        status.textContent =
            'Insurance record loaded. Review and save your changes.';
    } catch (error) {
        console.error('Patient insurance edit error:', error);
        status.textContent =
            error.message || 'Unable to load insurance record.';
    }
}


// Deactivate an insurance record without deleting its history.
async function deactivatePatientInsurance(recordId, button) {
    if (!confirm(
        'Deactivate this insurance record? The historical record will be retained.'
    )) {
        return;
    }

    const status = document.getElementById('patientInsuranceStatus');

    button.disabled = true;
    status.textContent = 'Deactivating insurance record...';

    try {
        const response = await fetch(
            `/api/patient-insurance/${encodeURIComponent(recordId)}`,
            {
                method: 'DELETE',
                headers: {
                    Authorization: `Bearer ${authToken}`
                }
            }
        );

        const data = await response.json();

        if (!response.ok) {
            throw new Error(
                data.message ||
                data.error ||
                'Unable to deactivate insurance record.'
            );
        }

        await loadPatientInsurance();

        status.textContent =
            'Patient insurance deactivated successfully.';
    } catch (error) {
        console.error('Patient insurance deactivation error:', error);
        status.textContent =
            error.message || 'Unable to deactivate insurance record.';
        button.disabled = false;
    }
}


// Handle edit and deactivate actions in the insurance table.
function handlePatientInsuranceAction(event) {
    const button = event.target.closest(
        'button[data-insurance-action]'
    );

    if (!button) {
        return;
    }

    const recordId = button.dataset.insuranceId;

    if (!recordId) {
        return;
    }

    if (button.dataset.insuranceAction === 'edit') {
        editPatientInsuranceRecord(recordId);
    } else if (button.dataset.insuranceAction === 'deactivate') {
        deactivatePatientInsurance(recordId, button);
    }
}


// Populate appointment patient choices from the authorized patient list.

function populateAppointmentPatients() {
    const select = document.getElementById('newAppointmentPatient');

    select.replaceChildren();

    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'Select a patient';
    select.appendChild(placeholder);

    patients.forEach((patient) => {
        const option = document.createElement('option');
        option.value = patient.patient_id;
        option.textContent =
            `${patient.first_name} ${patient.last_name} (ID: ${patient.patient_id})`;
        select.appendChild(option);
    });

    if (patients.length === 0) {
        placeholder.textContent = 'No authorized active patients available';
    }
}


// Load active appointment types from the master-data API.
async function loadAppointmentTypes() {
    const select = document.getElementById('newAppointmentType');

    const response = await fetch('/api/master-data/appointment-types', {
        headers: {
            'Authorization': `Bearer ${authToken}`
        }
    });

    if (!response.ok) {
        throw new Error('Unable to load appointment types');
    }

    const data = await response.json();

    select.replaceChildren();

    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'Select appointment type';
    select.appendChild(placeholder);

    data.appointment_types.forEach((item) => {
        const option = document.createElement('option');
        option.value = item.appointment_type_name;
        option.textContent = item.appointment_type_name;
        option.dataset.duration = item.default_duration_minutes;
        select.appendChild(option);
    });
}


// Load active providers from the master-data API.
async function loadAppointmentProviders() {
    const select = document.getElementById('newAppointmentProvider');

    const response = await fetch('/api/master-data/providers', {
        headers: {
            'Authorization': `Bearer ${authToken}`
        }
    });

    if (!response.ok) {
        throw new Error('Unable to load providers');
    }

    const data = await response.json();

    select.replaceChildren();

    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'Select provider';
    select.appendChild(placeholder);

    data.providers.forEach((item) => {
        const option = document.createElement('option');
        option.value = String(item.provider_id);
        option.textContent = [
            item.name_prefix,
            item.first_name,
            item.last_name
        ].filter(Boolean).join(' ') || item.provider_name;
        select.appendChild(option);
    });
}

// Refresh appointment dropdowns after master-data changes.
async function refreshAppointmentDropdowns() {
    const typeSelect = document.getElementById('newAppointmentType');
    const providerSelect = document.getElementById('newAppointmentProvider');

    if (!typeSelect || !providerSelect) return;

    const selectedType = typeSelect.value;
    const selectedProvider = providerSelect.value;

    await Promise.all([
        loadAppointmentTypes(),
        loadAppointmentProviders()
    ]);

    // Preserve selections when the records are still active.
    if ([...typeSelect.options].some(option => option.value === selectedType)) {
        typeSelect.value = selectedType;
    }

    if ([...providerSelect.options].some(option => option.value === selectedProvider)) {
        providerSelect.value = selectedProvider;
    }
}


// Load provider and appointment-type master records for administrators.
async function loadMasterData() {
    const status = document.getElementById('masterDataStatus');

    if (!authToken || currentUser?.role !== 'admin') {
        status.textContent = 'Administrator access is required.';
        return;
    }

    status.textContent = 'Loading master data...';

    try {
        const headers = {
            'Authorization': `Bearer ${authToken}`
        };

        const [providerResponse, typeResponse] = await Promise.all([
            fetch('/api/master-data/providers?include_inactive=true', { headers }),
            fetch('/api/master-data/appointment-types?include_inactive=true', { headers })
        ]);

        if (!providerResponse.ok || !typeResponse.ok) {
            throw new Error('Unable to retrieve master data.');
        }

        const providerData = await providerResponse.json();
        const typeData = await typeResponse.json();

        masterProviders = providerData.providers || [];
        masterAppointmentTypes = typeData.appointment_types || [];

        const providerBody = document.getElementById('providerMasterTableBody');
        const typeBody = document.getElementById('appointmentTypeMasterTableBody');

        providerBody.replaceChildren();
        typeBody.replaceChildren();

        masterProviders.forEach((provider) => {
            const row = document.createElement('tr');

            row.innerHTML = `
                <td>${escapeHTML([
                    provider.name_prefix,
                    provider.first_name,
                    provider.last_name
                ].filter(Boolean).join(' ') || provider.provider_name || '')}</td>
                <td>${escapeHTML(provider.specialty || '')}</td>
                <td>${escapeHTML(provider.npi_number || '')}</td>
                <td>${provider.is_active ? 'Active' : 'Inactive'}</td>
                <td>
                    <button type="button" class="secondary-button"
                        data-provider-edit="${provider.provider_id}">
                        Edit
                    </button>
                    <button type="button" class="secondary-button"
                        data-provider-toggle="${provider.provider_id}">
                        ${provider.is_active ? 'Deactivate' : 'Activate'}
                    </button>
                </td>
            `;

            providerBody.appendChild(row);
        });

        masterAppointmentTypes.forEach((item) => {
            const row = document.createElement('tr');

            row.innerHTML = `
                <td>${escapeHTML(item.appointment_type_name || '')}</td>
                <td>${escapeHTML(String(item.default_duration_minutes))} minutes</td>
                <td>${item.is_active ? 'Active' : 'Inactive'}</td>
                <td>
                    <button type="button" class="secondary-button"
                        data-type-edit="${item.appointment_type_id}">
                        Edit
                    </button>
                    <button type="button" class="secondary-button"
                        data-type-toggle="${item.appointment_type_id}">
                        ${item.is_active ? 'Deactivate' : 'Activate'}
                    </button>
                </td>
            `;

            typeBody.appendChild(row);
        });

        try {
            const insuranceResponse = await fetch(
                '/api/master-data/insurance-companies?include_inactive=true',
                { headers }
            );

            if (!insuranceResponse.ok) {
                throw new Error('Unable to retrieve insurance companies.');
            }

            const insuranceData = await insuranceResponse.json();
            masterInsuranceCompanies = insuranceData.insurance_companies || [];

            const insuranceBody =
                document.getElementById('insuranceCompanyMasterTableBody');

            insuranceBody.replaceChildren();

            if (masterInsuranceCompanies.length === 0) {
                insuranceBody.innerHTML =
                    '<tr><td colspan="6">No insurance companies found.</td></tr>';
            } else {
                masterInsuranceCompanies.forEach((company) => {
                    const row = document.createElement('tr');

                    row.innerHTML = `
                        <td>${escapeHTML(company.company_name || '')}</td>
                        <td>${escapeHTML(company.phone || '')}</td>
                        <td>${escapeHTML(company.website || '')}</td>
                        <td>${escapeHTML(company.address || '')}</td>
                        <td>${company.is_active ? 'Active' : 'Inactive'}</td>
                        <td>
                            <button type="button" class="secondary-button"
                                data-insurance-edit="${company.insurance_company_id}">
                                Edit
                            </button>
                            <button type="button" class="secondary-button"
                                data-insurance-toggle="${company.insurance_company_id}">
                                ${company.is_active ? 'Deactivate' : 'Activate'}
                            </button>
                        </td>
                    `;

                    insuranceBody.appendChild(row);
                });
            }
        } catch (insuranceError) {
            console.error('Insurance company loading error:', insuranceError);
            masterInsuranceCompanies = [];

            const insuranceBody =
                document.getElementById('insuranceCompanyMasterTableBody');

            if (insuranceBody) {
                insuranceBody.innerHTML =
                    '<tr><td colspan="6">Unable to load insurance companies.</td></tr>';
            }
        }
        status.textContent = 'Master data loaded successfully.';

    } catch (error) {
        console.error('Master data loading error:', error);
        status.textContent = 'Unable to load master data. Please try again.';
    }
}


let editingProviderIsActive = true;

function resetProviderMasterForm() {
    document.getElementById('providerMasterForm').reset();
    document.getElementById('providerMasterId').value = '';
    editingProviderIsActive = true;
    document.getElementById('saveProviderMasterButton').textContent =
        'Add Provider';
}

async function saveProviderMaster(event) {
    event.preventDefault();

    const status = document.getElementById('masterDataStatus');
    const id = document.getElementById('providerMasterId').value;

    const payload = {
        name_prefix: document.getElementById('providerMasterPrefix').value,
        first_name: document.getElementById('providerMasterFirstName').value.trim(),
        last_name: document.getElementById('providerMasterLastName').value.trim(),
        specialty: document.getElementById('providerMasterSpecialty').value.trim(),
        npi_number: document.getElementById('providerMasterNpi').value.trim(),
        email: document.getElementById('providerMasterEmail').value.trim(),
        phone: document.getElementById('providerMasterPhone').value.trim()
    };

    if (id) {
        payload.is_active = editingProviderIsActive;
    }

    try {
        const response = await fetch(
            id ? `/api/master-data/providers/${id}` : '/api/master-data/providers',
            {
                method: id ? 'PUT' : 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${authToken}`
                },
                body: JSON.stringify(payload)
            }
        );

        const data = await response.json();

        if (!response.ok) {
            throw new Error(data.message || 'Unable to save provider.');
        }

        status.textContent = data.message || 'Provider saved successfully.';
        resetProviderMasterForm();
        await loadMasterData();
		await refreshAppointmentDropdowns();

    } catch (error) {
        console.error('Provider save error:', error);
        status.textContent = error.message;
    }
}

async function handleProviderMasterAction(event) {
    const editButton = event.target.closest('[data-provider-edit]');
    const toggleButton = event.target.closest('[data-provider-toggle]');

    if (editButton) {
        const provider = masterProviders.find(
            item => String(item.provider_id) === editButton.dataset.providerEdit
        );

        if (!provider) return;

        document.getElementById('providerMasterId').value = provider.provider_id;
        document.getElementById('providerMasterPrefix').value = provider.name_prefix || '';
        document.getElementById('providerMasterFirstName').value = provider.first_name || '';
        document.getElementById('providerMasterLastName').value = provider.last_name || '';
        document.getElementById('providerMasterSpecialty').value = provider.specialty || '';
        document.getElementById('providerMasterNpi').value = provider.npi_number || '';
        document.getElementById('providerMasterEmail').value = provider.email || '';
        document.getElementById('providerMasterPhone').value = provider.phone || '';

        editingProviderIsActive = provider.is_active;
        document.getElementById('saveProviderMasterButton').textContent =
            'Update Provider';

        return;
    }

    if (toggleButton) {
        const provider = masterProviders.find(
            item => String(item.provider_id) === toggleButton.dataset.providerToggle
        );

        if (!provider) return;

        try {
            const response = await fetch(
                `/api/master-data/providers/${provider.provider_id}`,
                {
                    method: 'PUT',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${authToken}`
                    },

                    body: JSON.stringify({
                        name_prefix: provider.name_prefix || '',
                        first_name: provider.first_name || '',
                        last_name: provider.last_name || '',
                        specialty: provider.specialty || '',
                        npi_number: provider.npi_number || '',
                        email: provider.email || '',
                        phone: provider.phone || '',
                        is_active: !provider.is_active
                    })
                }
            );

            const data = await response.json();

            if (!response.ok) {
                throw new Error(data.message || 'Unable to update provider.');
            }

            document.getElementById('masterDataStatus').textContent =
                data.message || 'Provider status updated.';

            await loadMasterData();
			await refreshAppointmentDropdowns();

        } catch (error) {
            console.error('Provider status error:', error);
            document.getElementById('masterDataStatus').textContent =
                error.message;
        }
    }
}


let editingAppointmentTypeIsActive = true;

function resetAppointmentTypeMasterForm() {
    document.getElementById('appointmentTypeMasterForm').reset();
    document.getElementById('appointmentTypeMasterId').value = '';
    editingAppointmentTypeIsActive = true;
    document.getElementById('saveAppointmentTypeMasterButton').textContent =
        'Add Appointment Type';
}

async function saveAppointmentTypeMaster(event) {
    event.preventDefault();

    const status = document.getElementById('masterDataStatus');
    const id = document.getElementById('appointmentTypeMasterId').value;

    const payload = {
        appointment_type_name:
            document.getElementById('appointmentTypeMasterName').value.trim(),
        default_duration_minutes:
            Number(document.getElementById('appointmentTypeMasterDuration').value),
        description:
            document.getElementById('appointmentTypeMasterDescription').value.trim()
    };

    if (id) {
        payload.is_active = editingAppointmentTypeIsActive;
    }

    try {
        const response = await fetch(
            id
                ? `/api/master-data/appointment-types/${id}`
                : '/api/master-data/appointment-types',
            {
                method: id ? 'PUT' : 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${authToken}`
                },
                body: JSON.stringify(payload)
            }
        );

        const data = await response.json();

        if (!response.ok) {
            throw new Error(data.message || 'Unable to save appointment type.');
        }

        status.textContent =
            data.message || 'Appointment type saved successfully.';

        resetAppointmentTypeMasterForm();
        await loadMasterData();
		await refreshAppointmentDropdowns();

    } catch (error) {
        console.error('Appointment type save error:', error);
        status.textContent = error.message;
    }
}

async function handleAppointmentTypeMasterAction(event) {
    const editButton = event.target.closest('[data-type-edit]');
    const toggleButton = event.target.closest('[data-type-toggle]');

    if (editButton) {
        const item = masterAppointmentTypes.find(
            record =>
                String(record.appointment_type_id) === editButton.dataset.typeEdit
        );

        if (!item) return;

        document.getElementById('appointmentTypeMasterId').value =
            item.appointment_type_id;

        document.getElementById('appointmentTypeMasterName').value =
            item.appointment_type_name || '';

        document.getElementById('appointmentTypeMasterDuration').value =
            item.default_duration_minutes || 30;

        document.getElementById('appointmentTypeMasterDescription').value =
            item.description || '';

        editingAppointmentTypeIsActive = item.is_active;

        document.getElementById('saveAppointmentTypeMasterButton').textContent =
            'Update Appointment Type';

        return;
    }

    if (toggleButton) {
        const item = masterAppointmentTypes.find(
            record =>
                String(record.appointment_type_id) === toggleButton.dataset.typeToggle
        );

        if (!item) return;

        try {
            const response = await fetch(
                `/api/master-data/appointment-types/${item.appointment_type_id}`,
                {
                    method: 'PUT',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${authToken}`
                    },
                    body: JSON.stringify({
                        appointment_type_name: item.appointment_type_name,
                        default_duration_minutes: item.default_duration_minutes,
                        description: item.description,
                        is_active: !item.is_active
                    })
                }
            );

            const data = await response.json();

            if (!response.ok) {
                throw new Error(
                    data.message || 'Unable to update appointment type.'
                );
            }

            document.getElementById('masterDataStatus').textContent =
                data.message || 'Appointment type status updated.';

            await loadMasterData();
			await refreshAppointmentDropdowns();

        } catch (error) {
            console.error('Appointment type status error:', error);
            document.getElementById('masterDataStatus').textContent =
                error.message;
        }
    }
}


// Insurance Company Master
// ------------------------------------------------------------

function resetInsuranceCompanyMasterForm() {
    document.getElementById('insuranceCompanyMasterForm').reset();

    document.getElementById('insuranceCompanyMasterId').value = '';

    editingInsuranceCompanyIsActive = true;

    document.getElementById('saveInsuranceCompanyMasterButton').textContent =
        'Add Insurance Company';
}

async function saveInsuranceCompanyMaster(event) {
    event.preventDefault();

    const status = document.getElementById('masterDataStatus');
    const id = document.getElementById('insuranceCompanyMasterId').value;

    const payload = {
        company_name: document.getElementById('insuranceCompanyMasterName').value.trim(),
        phone: document.getElementById('insuranceCompanyMasterPhone').value.trim(),
        website: document.getElementById('insuranceCompanyMasterWebsite').value.trim(),
        address: document.getElementById('insuranceCompanyMasterAddress').value.trim()
    };

    if (id) {
        payload.is_active = editingInsuranceCompanyIsActive;
    }

    try {
        const response = await fetch(
            id
                ? `/api/master-data/insurance-companies/${id}`
                : '/api/master-data/insurance-companies',
            {
                method: id ? 'PUT' : 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${authToken}`
                },
                body: JSON.stringify(payload)
            }
        );

        const data = await response.json();

        if (!response.ok) {
            throw new Error(
                data.message || 'Unable to save insurance company.'
            );
        }

        resetInsuranceCompanyMasterForm();
        await loadMasterData();

        status.textContent =
            data.message || 'Insurance company saved successfully.';

    } catch (error) {
        console.error('Insurance company save error:', error);
        status.textContent = error.message;
    }
}

async function handleInsuranceCompanyMasterAction(event) {
    const editButton = event.target.closest('[data-insurance-edit]');
    const toggleButton = event.target.closest('[data-insurance-toggle]');

    if (editButton) {
        const company = masterInsuranceCompanies.find(
            item =>
                String(item.insurance_company_id) === editButton.dataset.insuranceEdit
        );

        if (!company) return;

        document.getElementById('insuranceCompanyMasterId').value =
            company.insurance_company_id;

        document.getElementById('insuranceCompanyMasterName').value =
            company.company_name || '';

        document.getElementById('insuranceCompanyMasterPhone').value =
            company.phone || '';

        document.getElementById('insuranceCompanyMasterWebsite').value =
            company.website || '';

        document.getElementById('insuranceCompanyMasterAddress').value =
            company.address || '';

        editingInsuranceCompanyIsActive = company.is_active;

        document.getElementById('saveInsuranceCompanyMasterButton').textContent =
            'Update Insurance Company';

        return;
    }

    if (toggleButton) {
        const company = masterInsuranceCompanies.find(
            item =>
                String(item.insurance_company_id) === toggleButton.dataset.insuranceToggle
        );

        if (!company) return;

        try {
            const response = await fetch(
                `/api/master-data/insurance-companies/${company.insurance_company_id}`,
                {
                    method: 'PUT',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${authToken}`
                    },
                    body: JSON.stringify({
                        company_name: company.company_name,
                        phone: company.phone || '',
                        website: company.website || '',
                        address: company.address || '',
                        is_active: !company.is_active
                    })
                }
            );

            const data = await response.json();

            if (!response.ok) {
                throw new Error(
                    data.message || 'Unable to update insurance company status.'
                );
            }

            document.getElementById('masterDataStatus').textContent =
                data.message || 'Insurance company status updated.';

            await loadMasterData();

        } catch (error) {
            console.error('Insurance company status error:', error);
            document.getElementById('masterDataStatus').textContent =
                error.message;
        }
    }
}

// Submit a new appointment to the protected appointments API.
async function submitNewAppointment(event) {
    event.preventDefault();

    const form = document.getElementById('addAppointmentForm');
    const status = document.getElementById('addAppointmentStatus');
    const saveButton = document.getElementById('saveAppointmentButton');

    if (!authToken) {
        status.textContent = 'Your session has expired. Please sign in again.';
        return;
    }

    const patientId = Number(
        document.getElementById('newAppointmentPatient').value
    );

    const appointmentDate =
        document.getElementById('newAppointmentDate').value.trim();

    const appointmentType =
        document.getElementById('newAppointmentType').value.trim();

    const providerId = Number(
        document.getElementById('newAppointmentProvider').value
    );

    const durationValue =
        document.getElementById('newAppointmentDuration').value.trim();

    const reason =
        document.getElementById('newAppointmentReason').value.trim();

    if (!Number.isSafeInteger(patientId) || patientId <= 0) {
        status.textContent = 'Please select a valid patient.';
        return;
    }


    if (!appointmentDate) {
        status.textContent = 'Please select an appointment date and time.';
        return;
    }

    if (!appointmentType) {
        status.textContent = 'Please select an appointment type.';
        return;
    }

    if (!Number.isSafeInteger(providerId) || providerId <= 0) {
        status.textContent = 'Please select a valid provider.';
        return;
    }

    const payload = {
        patient_id: patientId,
        appointment_date: appointmentDate,
        appointment_type: appointmentType,
        provider_id: providerId,
        reason: reason
    };

    if (durationValue !== '') {
        const duration = Number(durationValue);

        if (!Number.isInteger(duration) || duration < 1 || duration > 1440) {
            status.textContent = 'Duration must be between 1 and 1440 minutes.';
            return;
        }

        payload.duration_minutes = duration;
    }

    saveButton.disabled = true;
    status.textContent = 'Scheduling appointment...';

    try {
        const response = await fetch('/api/appointments', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${authToken}`
            },
            body: JSON.stringify(payload)
        });

        let data = {};

        try {
            data = await response.json();
        } catch {
            data = {};
        }

        if (!response.ok) {
            if (response.status === 401) {
                status.textContent = 'Your session has expired. Please sign in again.';
            } else if (response.status === 403) {
                status.textContent = 'You are not authorized to schedule this appointment.';
            } else if (response.status === 409) {
                status.textContent = 'This appointment conflicts with an existing appointment.';
            } else {
                status.textContent =
                    data.error || data.message || 'Unable to schedule the appointment.';
            }

            return;
        }

        form.reset();

        status.textContent =
            `Appointment ${data.appointment?.appointment_id ?? ''} scheduled successfully.`;

        await loadAppointments();

    } catch (error) {
        console.error('Appointment creation error:', error);
        status.textContent = 'A network error occurred while scheduling the appointment.';
    } finally {
        saveButton.disabled = false;
    }
}




// Retrieve and display one patient using the existing protected API.
async function loadPatientProviderAssignments(patientId, container) {
    const panel = document.createElement('section');
    panel.className = 'patient-provider-panel';

    const heading = document.createElement('h3');
    heading.textContent = 'Provider Assignments';
    panel.appendChild(heading);

    const description = document.createElement('p');
    description.textContent =
        'Assign the primary care, referring, and rendering providers for this patient.';
    panel.appendChild(description);

    const grid = document.createElement('div');
    grid.className = 'patient-provider-grid';
    panel.appendChild(grid);

    const controls = [
        { key: 'pcp_provider_id', label: 'Primary Care Provider (PCP)' },
        { key: 'referring_provider_id', label: 'Referring Provider' },
        { key: 'rendering_provider_id', label: 'Rendering Provider' }
    ];

    const selects = {};

    controls.forEach((item) => {
        const field = document.createElement('label');
        field.className = 'patient-provider-field';
        field.textContent = item.label;

        const select = document.createElement('select');
        select.className = 'patient-provider-select';
        select.appendChild(new Option('Not assigned', ''));

        field.appendChild(select);
        grid.appendChild(field);

        selects[item.key] = select;
    });

    const actions = document.createElement('div');
    actions.className = 'patient-provider-actions';

    const saveButton = document.createElement('button');
    saveButton.type = 'button';
    saveButton.className = 'primary-button';
    saveButton.textContent = 'Save Provider Assignments';

    const message = document.createElement('p');
    message.className = 'patient-provider-message';
    message.setAttribute('role', 'status');

    actions.appendChild(saveButton);
    panel.appendChild(actions);
    panel.appendChild(message);
    container.appendChild(panel);

    try {
        const headers = {
            'Authorization': `Bearer ${authToken}`
        };

        const [providerResponse, relationshipResponse] = await Promise.all([
            fetch('/api/master-data/providers', { headers }),
            fetch(
                `/patient-providers/patient/${encodeURIComponent(patientId)}`,
                { headers }
            )
        ]);

        if (selectedPatientId !== patientId) return;

        if (!providerResponse.ok) {
            throw new Error('Unable to load the active provider list.');
        }

        const providerData = await providerResponse.json();

        if (!providerData.success || !Array.isArray(providerData.providers)) {
            throw new Error('Unexpected provider-list response.');
        }

        let relationship = null;

        if (relationshipResponse.ok) {
            relationship = await relationshipResponse.json();
        } else if (relationshipResponse.status !== 404) {
            const errorData = await relationshipResponse.json().catch(() => ({}));
            throw new Error(
                errorData.error || 'Unable to load existing provider assignments.'
            );
        }

        providerData.providers.forEach((provider) => {
            const providerName = [
                provider.name_prefix,
                provider.first_name,
                provider.last_name
            ].filter(Boolean).join(' ') || provider.provider_name;

            controls.forEach((item) => {
                const option = new Option(
                    providerName,
                    String(provider.provider_id)
                );
                selects[item.key].appendChild(option);
            });
        });

        if (relationship) {
            controls.forEach((item) => {
                selects[item.key].value =
                    relationship[item.key] == null
                        ? ''
                        : String(relationship[item.key]);
            });
        }

        saveButton.addEventListener('click', async () => {
            const payload = {};

            controls.forEach((item) => {
                payload[item.key] = selects[item.key].value || null;
            });

            if (controls.every(item => payload[item.key] === null)) {
                message.textContent =
                    'Assign at least one provider before saving.';
                return;
            }

            saveButton.disabled = true;
            message.textContent = 'Saving provider assignments...';

            try {
                const isUpdate = Boolean(relationship);

                const response = await fetch(
                    isUpdate
                        ? `/patient-providers/${encodeURIComponent(patientId)}`
                        : '/patient-providers',
                    {
                        method: isUpdate ? 'PUT' : 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            'Authorization': `Bearer ${authToken}`
                        },
                        body: JSON.stringify(
                            isUpdate
                                ? payload
                                : { patient_id: patientId, ...payload }
                        )
                    }
                );

                const result = await response.json().catch(() => ({}));

                if (!response.ok) {
                    throw new Error(
                        result.error || 'Unable to save provider assignments.'
                    );
                }

                relationship = result;
                message.textContent = 'Provider assignments saved successfully.';
            } catch (error) {
                message.textContent = error.message;
            } finally {
                saveButton.disabled = false;
            }
        });

    } catch (error) {
        message.textContent = error.message;
        saveButton.disabled = true;
    }
}
async function showPatientEditForm(patientId, patient) {
    if (!['admin', 'doctor', 'nurse'].includes(currentUser?.role)) {
        return;
    }

    const view = document.getElementById('patientDetailsView');
    const content = document.getElementById('patientDetailsContent');

    document.getElementById('editPatientFormSection')?.remove();
    content.hidden = true;

    const section = document.createElement('section');
    section.id = 'editPatientFormSection';
    section.className = 'add-patient-section';

    const heading = document.createElement('h3');
    heading.textContent = 'Edit Patient';
    section.appendChild(heading);

    const description = document.createElement('p');
    description.textContent = 'Update patient information and provider assignments below.';
    section.appendChild(description);

    const form = document.createElement('form');
    form.id = 'editPatientForm';

    const grid = document.createElement('div');
    grid.className = 'add-patient-grid';

    const fields = [
        { name: 'first_name', label: 'First Name *', type: 'text', required: true, maxLength: 100 },
        { name: 'last_name', label: 'Last Name *', type: 'text', required: true, maxLength: 100 },
        { name: 'date_of_birth', label: 'Date of Birth *', type: 'date', required: true },
        { name: 'gender', label: 'Gender', type: 'select' },
        { name: 'email', label: 'Email', type: 'email', maxLength: 254 },
        { name: 'phone', label: 'Phone', type: 'tel', maxLength: 30 }
    ];

    fields.forEach((item) => {
        const field = document.createElement('div');
        field.className = 'form-field';

        const label = document.createElement('label');
        label.textContent = item.label;

        const control = document.createElement(
            item.type === 'select' ? 'select' : 'input'
        );

        control.name = item.name;
        control.id = `editPatient_${item.name}`;

        if (item.type !== 'select') {
            control.type = item.type;
        }

        if (item.required) control.required = true;
        if (item.maxLength) control.maxLength = item.maxLength;

        if (item.type === 'select') {
            [
                ['', 'Select gender'],
                ['Male', 'Male'],
                ['Female', 'Female'],
                ['Other', 'Other'],
                ['Prefer not to say', 'Prefer not to say']
            ].forEach(([value, text]) => {
                control.appendChild(new Option(text, value));
            });
        }

        const currentValue = patient[item.name];

        control.value = item.name === 'date_of_birth'
            ? String(currentValue || '').slice(0, 10)
            : (currentValue ?? '');

        label.htmlFor = control.id;
        field.appendChild(label);
        field.appendChild(control);
        grid.appendChild(field);
    });

    form.appendChild(grid);

    // Provider assignments are part of this same Edit Patient form.
    const providerSection = document.createElement('section');
    providerSection.className = 'patient-provider-panel';

    const providerHeading = document.createElement('h3');
    providerHeading.textContent = 'Provider Assignments';
    providerSection.appendChild(providerHeading);

    const providerDescription = document.createElement('p');
    providerDescription.textContent =
        'Assign the primary care, referring, and rendering providers for this patient.';
    providerSection.appendChild(providerDescription);

    const providerGrid = document.createElement('div');
    providerGrid.className = 'patient-provider-grid';
    providerSection.appendChild(providerGrid);

    const providerControls = [
        { key: 'pcp_provider_id', label: 'Primary Care Provider (PCP)' },
        { key: 'referring_provider_id', label: 'Referring Provider' },
        { key: 'rendering_provider_id', label: 'Rendering Provider' }
    ];

    const providerSelects = {};

    providerControls.forEach((item) => {
        const field = document.createElement('label');
        field.className = 'patient-provider-field';
        field.textContent = item.label;

        const select = document.createElement('select');
        select.className = 'patient-provider-select';
        select.name = item.key;
        select.id = `editPatient_${item.key}`;
        select.appendChild(new Option('Not assigned', ''));

        field.appendChild(select);
        providerGrid.appendChild(field);
        providerSelects[item.key] = select;
    });

    form.appendChild(providerSection);

    const status = document.createElement('p');
    status.className = 'patients-status';
    status.setAttribute('role', 'status');
    form.appendChild(status);

    const actions = document.createElement('div');
    actions.className = 'add-patient-actions';

    const saveButton = document.createElement('button');
    saveButton.type = 'submit';
    saveButton.className = 'login-button';
    saveButton.textContent = 'Save Changes';
    saveButton.disabled = true;

    const cancelButton = document.createElement('button');
    cancelButton.type = 'button';
    cancelButton.className = 'secondary-button';
    cancelButton.textContent = 'Cancel';

    actions.appendChild(saveButton);
    actions.appendChild(cancelButton);
    form.appendChild(actions);

    section.appendChild(form);
    view.appendChild(section);

    let relationship = null;
    let providersLoaded = false;

    cancelButton.addEventListener('click', () => {
        section.remove();
        content.hidden = false;
    });

    form.addEventListener('submit', async (event) => {
        event.preventDefault();

        if (selectedPatientId !== patientId || !authToken) {
            status.textContent = 'Patient selection or session has changed.';
            return;
        }

        if (!providersLoaded) {
            status.textContent = 'Provider assignments have not finished loading.';
            return;
        }

        saveButton.disabled = true;
        cancelButton.disabled = true;
        status.textContent = 'Saving patient changes...';

        const updatedPatient = {
            first_name: form.elements.namedItem('first_name').value.trim(),
            last_name: form.elements.namedItem('last_name').value.trim(),
            date_of_birth: form.elements.namedItem('date_of_birth').value,
            gender: form.elements.namedItem('gender').value,
            email: form.elements.namedItem('email').value.trim(),
            phone: form.elements.namedItem('phone').value.trim()
        };

        const providerPayload = {};
        providerControls.forEach((item) => {
            providerPayload[item.key] = providerSelects[item.key].value || null;
        });

        const hasProviderAssignment = providerControls.some(
            item => providerPayload[item.key] !== null
        );

        try {
            const patientResponse = await fetch(
                `/api/patients/${encodeURIComponent(patientId)}`,
                {
                    method: 'PUT',
                    headers: {
                        'Authorization': `Bearer ${authToken}`,
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify(updatedPatient)
                }
            );

            const patientResult = await patientResponse.json().catch(() => ({}));

            if (!patientResponse.ok || patientResult.success === false) {
                throw new Error(
                    patientResult.message ||
                    patientResult.error ||
                    'Unable to save patient changes.'
                );
            }

            status.textContent = 'Patient details saved. Saving provider assignments...';

            let providerResponse;

            if (relationship && !hasProviderAssignment) {
                providerResponse = await fetch(
                    `/patient-providers/${encodeURIComponent(patientId)}`,
                    {
                        method: 'DELETE',
                        headers: {
                            'Authorization': `Bearer ${authToken}`
                        }
                    }
                );
            } else if (relationship && hasProviderAssignment) {
                providerResponse = await fetch(
                    `/patient-providers/${encodeURIComponent(patientId)}`,
                    {
                        method: 'PUT',
                        headers: {
                            'Authorization': `Bearer ${authToken}`,
                            'Content-Type': 'application/json'
                        },
                        body: JSON.stringify(providerPayload)
                    }
                );
            } else if (!relationship && hasProviderAssignment) {
                providerResponse = await fetch('/patient-providers', {
                    method: 'POST',
                    headers: {
                        'Authorization': `Bearer ${authToken}`,
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({
                        patient_id: patientId,
                        ...providerPayload
                    })
                });
            }

            if (providerResponse) {
                const providerResult = await providerResponse.json().catch(() => ({}));

                if (!providerResponse.ok) {
                    throw new Error(
                        `Patient details were saved, but provider assignments were not saved: ${
                            providerResult.error || 'Provider assignment update failed.'
                        }`
                    );
                }
            }

            status.textContent = 'Patient and provider assignments saved successfully.';
            await showPatientDetails(patientId);

        } catch (error) {
            status.textContent = error.message;
            saveButton.disabled = false;
            cancelButton.disabled = false;
        }
    });

    // Load active providers and the patient's current assignments.
    status.textContent = 'Loading provider assignments...';

    try {
        const headers = {
            'Authorization': `Bearer ${authToken}`
        };

        const [providerResponse, relationshipResponse] = await Promise.all([
            fetch('/api/master-data/providers', { headers }),
            fetch(
                `/patient-providers/patient/${encodeURIComponent(patientId)}`,
                { headers }
            )
        ]);

        if (selectedPatientId !== patientId) return;

        if (!providerResponse.ok) {
            throw new Error('Unable to load the active provider list.');
        }

        const providerData = await providerResponse.json();

        if (!providerData.success || !Array.isArray(providerData.providers)) {
            throw new Error('Unexpected provider-list response.');
        }

        if (relationshipResponse.ok) {
            relationship = await relationshipResponse.json();
        } else if (relationshipResponse.status !== 404) {
            const errorData = await relationshipResponse.json().catch(() => ({}));
            throw new Error(
                errorData.error || 'Unable to load existing provider assignments.'
            );
        }

        providerData.providers.forEach((provider) => {
            const providerName = [
                provider.name_prefix,
                provider.first_name,
                provider.last_name
            ].filter(Boolean).join(' ') || provider.provider_name;

            providerControls.forEach((item) => {
                providerSelects[item.key].appendChild(
                    new Option(providerName, String(provider.provider_id))
                );
            });
        });

        if (relationship) {
            providerControls.forEach((item) => {
                providerSelects[item.key].value =
                    relationship[item.key] == null
                        ? ''
                        : String(relationship[item.key]);
            });
        }

        providersLoaded = true;
        status.textContent = '';
        saveButton.disabled = false;

    } catch (error) {
        status.textContent = `Unable to load provider assignments: ${error.message}`;
        saveButton.disabled = true;
    }

    form.elements.namedItem('first_name').focus();
}

async function showPatientDetails(patientId) {
    if (!authToken) {
        return;
    }

    selectedPatientId = patientId;
    switchView('details');

    const status = document.getElementById('patientDetailsStatus');
    const content = document.getElementById('patientDetailsContent');
    document.getElementById('editPatientFormSection')?.remove();
    content.hidden = false;

    status.textContent = 'Loading patient details...';
    content.replaceChildren();

    try {
        const response = await fetch(
            `/api/patients/${encodeURIComponent(patientId)}`,
            {
                method: 'GET',
                headers: {
                    'Authorization': `Bearer ${authToken}`
                }
            }
        );

        const data = await response.json();

        if (selectedPatientId !== patientId) {
            return;
        }

        if (!response.ok) {
            if (response.status === 401) {
                throw new Error('Your session is no longer valid. Please sign in again.');
            }

            if (response.status === 403) {
                throw new Error('You are not authorized to view this patient.');
            }

            if (response.status === 404) {
                throw new Error('Patient not found or you do not have access.');
            }

            throw new Error(data.message || 'Unable to retrieve patient details.');
        }

        if (!data.success || !data.patient) {
            throw new Error('Unexpected response from the patient details API.');
        }

        const patient = data.patient;
        const toolbar = document.querySelector(
            '#patientDetailsView .patients-toolbar'
        );
        const backButton = document.getElementById(
            'patientDetailsBackButton'
        );

        let toolbarActions = toolbar.querySelector(
            '.patients-toolbar-actions'
        );

        if (!toolbarActions) {
            toolbarActions = document.createElement('div');
            toolbarActions.className = 'patients-toolbar-actions';
            toolbar.appendChild(toolbarActions);
            toolbarActions.appendChild(backButton);
        }

        let editButton = document.getElementById('editPatientButton');

        if (!editButton) {
            editButton = document.createElement('button');
            editButton.type = 'button';
            editButton.id = 'editPatientButton';
            editButton.className = 'primary-button';
            editButton.textContent = 'Edit Patient';
            toolbarActions.insertBefore(editButton, backButton);
        }

        const canEditPatient = [
            'admin',
            'doctor',
            'nurse'
        ].includes(currentUser?.role);

        editButton.hidden = !canEditPatient;
        editButton.onclick = () => showPatientEditForm(patientId, patient);
        let inactivateButton = document.getElementById(
            'inactivatePatientButton'
        );

        if (!inactivateButton) {
            inactivateButton = document.createElement('button');
            inactivateButton.type = 'button';
            inactivateButton.id = 'inactivatePatientButton';
            inactivateButton.className = 'secondary-button';
            inactivateButton.textContent = 'Inactivate Patient';
            toolbarActions.insertBefore(inactivateButton, backButton);
        }

        inactivateButton.hidden = !canEditPatient;
        inactivateButton.disabled = false;
        inactivateButton.onclick = async () => {
            inactivateButton.disabled = true;
            status.textContent = 'Reviewing future appointments...';

            try {
                const reviewResponse = await fetch(
                    `/api/patients/${encodeURIComponent(patientId)}/deactivation-review`,
                    {
                        headers: {
                            Authorization: `Bearer ${authToken}`
                        }
                    }
                );

                const reviewData = await reviewResponse.json();

                if (!reviewResponse.ok || !reviewData.success) {
                    throw new Error(
                        reviewData.message ||
                        'Unable to review future appointments.'
                    );
                }

                const upcomingAppointments =
                    Array.isArray(reviewData.appointments)
                        ? reviewData.appointments
                        : [];

                const appointmentActions =
                    await requestPatientDeactivationDecisions(
                        reviewData.patient,
                        upcomingAppointments
                    );

                if (appointmentActions === null) {
                    status.textContent =
                        'Patient deactivation cancelled. No changes were made.';
                    return;
                }

                status.textContent = 'Saving appointment decisions and inactivating patient...';

                const response = await fetch(
                    `/api/patients/${encodeURIComponent(patientId)}`,
                    {
                        method: 'DELETE',
                        headers: {
                            'Content-Type': 'application/json',
                            Authorization: `Bearer ${authToken}`
                        },
                        body: JSON.stringify({
                            appointment_actions: appointmentActions
                        })
                    }
                );

                const result = await response.json();

                if (!response.ok || result.success === false) {
                    throw new Error(
                        result.message ||
                        result.error ||
                        'Unable to inactivate patient.'
                    );
                }

                if (selectedPatientId !== patientId) return;

                selectedPatientId = null;

                await loadPatients();
                await loadAppointments();

                if (currentUser?.role === 'admin') {
                    await loadInactivePatients(true);
                }

                const summary = [];

                if (result.cancelled_appointments > 0) {
                    summary.push(
                        `${result.cancelled_appointments} appointment(s) cancelled`
                    );
                }

                if (result.retained_appointments > 0) {
                    summary.push(
                        `${result.retained_appointments} appointment(s) retained`
                    );
                }

                switchView('patients');

                document.getElementById('patientsStatus').textContent = [
                    result.message || 'Patient inactivated successfully.',
                    ...summary
                ].join(' ');

            } catch (error) {
                console.error('Patient deactivation error:', error);
                status.textContent = error.message;
            } finally {
                inactivateButton.disabled = false;
            }
        };

        const fields = [
            ['Patient ID', patient.patient_id],
            ['First Name', patient.first_name],
            ['Last Name', patient.last_name],
            ['Date of Birth', formatDate(patient.date_of_birth)],
            ['Gender', patient.gender],
            ['Email', patient.email],
            ['Phone', patient.phone]
        ];

        fields.forEach(([labelText, value]) => {
            const card = document.createElement('div');
            card.className = 'patient-detail-card';

            const label = document.createElement('span');
            label.className = 'patient-detail-label';
            label.textContent = labelText;

            const fieldValue = document.createElement('strong');
            fieldValue.className = 'patient-detail-value';
            fieldValue.textContent = value ?? '\uFFFD';

            card.appendChild(label);
            card.appendChild(fieldValue);
            content.appendChild(card);
        });


        await loadPatientProviderAssignmentSummary(patientId, content);

        if (selectedPatientId !== patientId) return;

        status.textContent = 'Patient details loaded successfully.';

    } catch (error) {
        if (selectedPatientId !== patientId) {
            return;
        }

        status.textContent = error.message;
    }
}

// Display provider assignments as read-only patient detail cards.
async function loadPatientProviderAssignmentSummary(patientId, container) {
    const panel = document.createElement('section');
    panel.className = 'patient-provider-panel';

    const heading = document.createElement('h3');
    heading.textContent = 'Provider Assignments';
    panel.appendChild(heading);

    const grid = document.createElement('div');
    grid.className = 'patient-provider-grid';
    panel.appendChild(grid);

    container.appendChild(panel);

    const controls = [
        { key: 'pcp_provider_id', label: 'Primary Care Provider (PCP)' },
        { key: 'referring_provider_id', label: 'Referring Provider' },
        { key: 'rendering_provider_id', label: 'Rendering Provider' }
    ];

    try {
        const headers = {
            'Authorization': `Bearer ${authToken}`
        };

        const [providerResponse, relationshipResponse] = await Promise.all([
            fetch('/api/master-data/providers', { headers }),
            fetch(
                `/patient-providers/patient/${encodeURIComponent(patientId)}`,
                { headers }
            )
        ]);

        if (selectedPatientId !== patientId) return;

        if (!providerResponse.ok) {
            throw new Error('Unable to load the provider list.');
        }

        const providerData = await providerResponse.json();

        if (!providerData.success || !Array.isArray(providerData.providers)) {
            throw new Error('Unexpected provider-list response.');
        }

        let relationship = null;

        if (relationshipResponse.ok) {
            relationship = await relationshipResponse.json();
        } else if (relationshipResponse.status !== 404) {
            const errorData = await relationshipResponse.json().catch(() => ({}));
            throw new Error(
                errorData.error || 'Unable to load provider assignments.'
            );
        }

        const providerNames = new Map();

        providerData.providers.forEach((provider) => {
            const name = [
                provider.name_prefix,
                provider.first_name,
                provider.last_name
            ].filter(Boolean).join(' ') || provider.provider_name;

            providerNames.set(String(provider.provider_id), name);
        });

        controls.forEach((item) => {
            const card = document.createElement('div');
            card.className = 'patient-detail-card';

            const label = document.createElement('span');
            label.className = 'patient-detail-label';
            label.textContent = item.label;

            const value = document.createElement('strong');
            value.className = 'patient-detail-value';

            const providerId = relationship?.[item.key];
            value.textContent = providerId == null
                ? 'Not assigned'
                : (providerNames.get(String(providerId)) || 'Provider unavailable');

            card.appendChild(label);
            card.appendChild(value);
            grid.appendChild(card);
        });

    } catch (error) {
        if (selectedPatientId !== patientId) return;

        const message = document.createElement('p');
        message.className = 'patient-provider-message';
        message.textContent = error.message;
        panel.appendChild(message);
    }
}
// Retrieve and display one appointment using the existing protected API.
async function showAppointmentDetails(appointmentId) {
    if (!authToken) {
        return;
    }

    selectedAppointmentId = appointmentId;
    switchView('appointmentDetails');

    const status = document.getElementById('appointmentDetailsStatus');
    const content = document.getElementById('appointmentDetailsContent');

    status.textContent = 'Loading appointment details...';
    content.replaceChildren();

    try {
        const response = await fetch(
            `/api/appointments/${encodeURIComponent(appointmentId)}`,
            {
                method: 'GET',
                headers: {
                    'Authorization': `Bearer ${authToken}`
                }
            }
        );

        let data = {};
        try {
            data = await response.json();
        } catch {
            data = {};
        }

        if (selectedAppointmentId !== appointmentId) {
            return;
        }

        if (!response.ok) {
            if (response.status === 401) {
                throw new Error('Your session is no longer valid. Please sign in again.');
            }

            if (response.status === 403) {
                throw new Error('You are not authorized to view this appointment.');
            }

            if (response.status === 404) {
                throw new Error('Appointment not found or you do not have access.');
            }

            throw new Error(data.message || 'Unable to retrieve appointment details.');
        }

        const appointment = data.appointment || data;

        if (!appointment || appointment.appointment_id == null) {
            throw new Error('Unexpected response from the appointment details API.');
        }

        await loadAppointmentManagementData();
        renderAppointmentActions(appointment, content);

        status.textContent = 'Appointment details loaded successfully.';

    } catch (error) {
        if (selectedAppointmentId !== appointmentId) {
            return;
        }

        status.textContent = error.message;
    }
}

function appointmentDateTimeLocal(value) {
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return '';
    const pad = number => String(number).padStart(2, '0');
    return parsed.getFullYear() + '-' +
        pad(parsed.getMonth() + 1) + '-' +
        pad(parsed.getDate()) + 'T' +
        pad(parsed.getHours()) + ':' +
        pad(parsed.getMinutes());
}

async function loadAppointmentManagementData() {
    const headers = { Authorization: `Bearer ${authToken}` };

    const [providerResponse, typeResponse] = await Promise.all([
        fetch('/api/master-data/providers', { headers }),
        fetch('/api/master-data/appointment-types', { headers })
    ]);

    if (!providerResponse.ok || !typeResponse.ok) {
        throw new Error('Unable to load appointment management options.');
    }

    const [providerData, typeData] = await Promise.all([
        providerResponse.json(),
        typeResponse.json()
    ]);

    masterProviders = providerData.providers || [];
    masterAppointmentTypes = typeData.appointment_types || [];
}
// Render actions only for appointments that the API permits users to change.
function renderAppointmentActions(appointment, content) {
    const currentStatus = String(appointment.status || '').toUpperCase();

    const panel = document.createElement('section');
    panel.className = 'appointment-actions';

    const heading = document.createElement('h3');
    heading.textContent = 'Appointment Management';
    panel.appendChild(heading);

    if (!['SCHEDULED', 'CONFIRMED'].includes(currentStatus)) {
        const displayDateTime = (value) => {
            if (!value) return '\u2014';
            const parsed = new Date(value);
            return Number.isNaN(parsed.getTime())
                ? String(value)
                : parsed.toLocaleString();
        };

        const patientName = [
            appointment.first_name,
            appointment.last_name
        ].filter(Boolean).join(' ') ||
            (appointment.patient_id
                ? `Patient #${appointment.patient_id}`
                : '\u2014');

        const readOnlyFields = [
            ['Appointment ID', appointment.appointment_id],
            ['Patient ID', appointment.patient_id],
            ['Patient Name', patientName],
            ['Appointment Date & Time', displayDateTime(appointment.appointment_date)],
            ['Appointment End', displayDateTime(appointment.appointment_end)],
            ['Appointment Type', appointment.appointment_type],
            ['Duration', appointment.duration_minutes != null
                ? `${appointment.duration_minutes} minutes`
                : '\u2014'],
            ['Provider', appointment.provider_name],
            ['Status', appointment.status],
            ['Reason', appointment.reason]
        ];

        const detailsCard = document.createElement('div');
        detailsCard.className = 'appointment-edit-card';

        const detailsHeading = document.createElement('h4');
        detailsHeading.textContent = 'Appointment Details';
        detailsCard.appendChild(detailsHeading);

        const detailsGrid = document.createElement('div');
        detailsGrid.className = 'appointment-edit-grid';

        readOnlyFields.forEach(([labelText, value], index) => {
            const field = document.createElement('div');
            field.className = 'form-field';

            const label = document.createElement('label');
            label.htmlFor = `appointmentReadOnlyField${index}`;
            label.textContent = labelText;

            const fieldValue = document.createElement('input');
            fieldValue.id = `appointmentReadOnlyField${index}`;
            fieldValue.type = 'text';
            fieldValue.readOnly = true;
            fieldValue.value = value == null || value === ''
                ? '\u2014'
                : String(value);

            field.appendChild(label);
            field.appendChild(fieldValue);
            detailsGrid.appendChild(field);
        });

        detailsCard.appendChild(detailsGrid);
        panel.appendChild(detailsCard);

        const message = document.createElement('p');
        message.className = 'appointment-actions-note';
        message.textContent =
            'This appointment is in a terminal status. No changes are available.';
        panel.appendChild(message);

        content.appendChild(panel);
        return;
    }
    const appointmentDate = appointmentDateTimeLocal(
        appointment.appointment_date
    );

    const currentType = String(appointment.appointment_type || '');
    const currentProviderId = String(appointment.provider_id || '');

    const activeTypeExists = masterAppointmentTypes.some(item =>
        item.is_active &&
        String(item.appointment_type_name || '').trim().toLowerCase() ===
            currentType.trim().toLowerCase()
    );

    const typeOptions = masterAppointmentTypes
        .filter(item => item.is_active)
        .map(item => {
            const value = String(item.appointment_type_name || '');
            return `<option value="${escapeHTML(value)}" ${
                value === currentType ? 'selected' : ''
            }>${escapeHTML(value)}</option>`;
        }).join('') +
        (!activeTypeExists && currentType
            ? `<option value="${escapeHTML(currentType)}" selected>${escapeHTML(currentType)} (Inactive — existing appointment)</option>`
            : '');

    const activeProviderExists = masterProviders.some(item =>
        item.is_active &&
        String(item.provider_id) === currentProviderId
    );

    const typeSafeCurrentProviderName = String(
        appointment.provider_name || `Provider #${currentProviderId}`
    );

    const providerOptions = masterProviders
        .filter(item => item.is_active)
        .map(item => {
            const value = String(item.provider_id);
            const name = [
                item.name_prefix,
                item.first_name,
                item.last_name
            ].filter(Boolean).join(' ') || item.provider_name || `Provider #${value}`;

            return `<option value="${escapeHTML(value)}" ${
                value === currentProviderId ? 'selected' : ''
            }>${escapeHTML(name)}</option>`;
        }).join('') +
        (!activeProviderExists && currentProviderId
            ? `<option value="${escapeHTML(currentProviderId)}" selected>${escapeHTML(typeSafeCurrentProviderName)} (Inactive — existing appointment)</option>`
            : '');

    const statusOptions = currentStatus === 'SCHEDULED'
        ? [
            ['CONFIRMED', 'Confirmed'],
            ['COMPLETED', 'Completed'],
            ['NO_SHOW', 'No Show']
        ]
        : [
            ['COMPLETED', 'Completed'],
            ['NO_SHOW', 'No Show']
        ];

    const currentStatusLabel = currentStatus === 'SCHEDULED'
        ? 'Scheduled' : 'Confirmed';

    panel.innerHTML += `
        <form id="appointmentEditForm" class="appointment-edit-card">
            <h4>Edit Appointment</h4>
            <p class="appointment-actions-note">
                Update the appointment details below and save them together.
            </p>

            <div class="appointment-edit-grid">
                <div class="form-field">
                    <label for="appointmentEditDate">Date and Time</label>
                    <input id="appointmentEditDate" type="datetime-local"
                        required value="${escapeHTML(appointmentDate)}">
                </div>

                <div class="form-field">
                    <label for="appointmentEditDuration">Duration (minutes)</label>
                    <input id="appointmentEditDuration" type="number"
                        min="1" max="1440" step="1" required
                        value="${escapeHTML(String(appointment.duration_minutes || ''))}">
                </div>

                <div class="form-field">
                    <label for="appointmentEditType">Appointment Type</label>
                    <select id="appointmentEditType" required>
                        <option value="">Select appointment type</option>
                        ${typeOptions}
                    </select>
                </div>

                <div class="form-field">
                    <label for="appointmentEditProvider">Provider</label>
                    <select id="appointmentEditProvider" required>
                        <option value="">Select provider</option>
                        ${providerOptions}
                    </select>
                </div>

                <div class="form-field">
                    <label for="appointmentEditStatus">Status</label>
                    <select id="appointmentEditStatus" required>
                        <option value="${currentStatus}" selected>Current: ${currentStatusLabel}</option>
                        ${statusOptions.map(([value, label]) =>
                            `<option value="${value}">${label}</option>`
                        ).join('')}
                    </select>
                </div>

                <div class="form-field appointment-edit-reason">
                    <label for="appointmentEditReason">Reason</label>
                    <input id="appointmentEditReason" type="text"
                        maxlength="500"
                        value="${escapeHTML(appointment.reason || '')}">
                </div>
            </div>

            <button type="submit" class="secondary-button">
                Save Changes
            </button>
        </form>

        <div class="appointment-secondary-actions">

            <div class="appointment-action-card appointment-cancel-card">
                <h4>Cancel Appointment</h4>
                <p>
                    Cancellation is permanent for this appointment record.
                    Only scheduled or confirmed appointments can be cancelled.
                </p>
                <button type="button" id="appointmentCancelButton"
                    class="appointment-danger-button">
                    Cancel Appointment
                </button>
            </div>
        </div>
    `;

    content.appendChild(panel);

    const actionStatus = document.getElementById('appointmentDetailsStatus');
    const appointmentId = appointment.appointment_id;

    async function submitMutation(url, method, body) {
        const controls = panel.querySelectorAll('button, input, select');
        controls.forEach(control => {
            control.disabled = true;
        });

        actionStatus.textContent = 'Saving appointment change...';

        let mutationSucceeded = false;

        try {
            const response = await fetch(url, {
                method,
                headers: {
                    'Authorization': `Bearer ${authToken}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify(body)
            });

            let data = {};
            try {
                data = await response.json();
            } catch {
                data = {};
            }

            if (!response.ok) {
                throw new Error(
                    data.message || data.error || 'Unable to update appointment.'
                );
            }

            mutationSucceeded = true;
            actionStatus.textContent = 'Appointment updated successfully.';

        } catch (error) {
            actionStatus.textContent = error.message;
        }

        if (mutationSucceeded) {
            try {
                await loadAppointments();
                await showAppointmentDetails(appointmentId);
            } catch (error) {
                actionStatus.textContent =
                    'The change was saved, but the refreshed appointment details could not be loaded. Please refresh the page.';
            }
        } else {
            controls.forEach(control => {
                control.disabled = false;
            });
        }
    }

    document.getElementById('appointmentEditForm')
        .addEventListener('submit', async event => {
            event.preventDefault();

            const newDate =
                document.getElementById('appointmentEditDate').value;
            const appointmentType =
                document.getElementById('appointmentEditType').value.trim();
            const providerId = Number(
                document.getElementById('appointmentEditProvider').value
            );
            const duration = Number(
                document.getElementById('appointmentEditDuration').value
            );
            const reason =
                document.getElementById('appointmentEditReason').value.trim();
            const newStatus =
                document.getElementById('appointmentEditStatus').value;

            if (!newDate || !appointmentType || !newStatus ||
                !Number.isSafeInteger(providerId) || providerId <= 0 ||
                !Number.isInteger(duration) || duration < 1 || duration > 1440) {
                actionStatus.textContent =
                    'Enter a valid date, appointment type, provider, and duration (1–1440 minutes).';
                return;
            }

            await submitMutation(
                `/api/appointments/${encodeURIComponent(appointmentId)}`,
                'PUT',
                {
                    appointment_date: newDate,
                    appointment_type: appointmentType,
                    provider_id: providerId,
                    duration_minutes: duration,
                    status: newStatus,
                    reason
                }
            );
        });

    document.getElementById('appointmentCancelButton')
        .addEventListener('click', async () => {
            const confirmed = window.confirm(
                'Are you sure you want to cancel this appointment?'
            );

            if (!confirmed) {
                return;
            }

            await submitMutation(
                `/api/appointments/${encodeURIComponent(appointmentId)}/cancel`,
                'PATCH',
                {}
            );
        });
}
// Format database date values without timezone conversion.
function formatDate(value) {
    if (!value) {
        return '\uFFFD';
    }

    const match = String(value).match(/^(\d{4})-(\d{2})-(\d{2})/);

    if (!match) {
        return String(value);
    }

    return `${match[2]}/${match[3]}/${match[1]}`;
}

// Add a chat message without inserting user or server text as HTML.
function addChatMessage(role, message) {
    const chatMessages = document.getElementById('chatMessages');

    const welcome = chatMessages.querySelector('.chat-welcome');
    if (welcome) {
        welcome.remove();
    }

    const messageElement = document.createElement('div');
    messageElement.className = `chat-message ${role}-message`;

    const label = document.createElement('div');
    label.className = 'message-label';
    label.textContent = role === 'user' ? 'You' : 'Healthcare AI';

    const content = document.createElement('div');
    content.className = 'message-content';
    content.textContent = message;

    messageElement.appendChild(label);
    messageElement.appendChild(content);
    chatMessages.appendChild(messageElement);

    chatMessages.scrollTop = chatMessages.scrollHeight;

    return messageElement;
}

// Display the AI response, including structured data.
function displayAIResponse(data) {
    const chatMessages = document.getElementById('chatMessages');

    const reply = typeof data.reply === 'string'
        ? data.reply
        : JSON.stringify(data.reply ?? data, null, 2);

    const messageElement = addChatMessage('assistant', reply);

    const additionalData = { ...data };
    delete additionalData.reply;

    if (Object.keys(additionalData).length > 0) {
        const details = document.createElement('details');
        details.className = 'response-details';

        const summary = document.createElement('summary');
        summary.textContent = 'View returned details';

        const pre = document.createElement('pre');
        pre.textContent = JSON.stringify(additionalData, null, 2);

        details.appendChild(summary);
        details.appendChild(pre);
        messageElement.appendChild(details);

        chatMessages.scrollTop = chatMessages.scrollHeight;
    }
}

// Send a message to the authenticated AI endpoint.
async function sendMessage(event) {
    event.preventDefault();

    if (isSending || !authToken) {
        return;
    }

    const chatInput = document.getElementById('chatInput');
    const sendButton = document.getElementById('sendButton');
    const chatStatus = document.getElementById('chatStatus');

    const message = chatInput.value.trim();

    if (!message) {
        chatStatus.textContent = 'Please enter a message.';
        return;
    }

    if (message.length > 2000) {
        chatStatus.textContent = 'Your message cannot exceed 2000 characters.';
        return;
    }

    isSending = true;
    sendButton.disabled = true;
    sendButton.textContent = 'Sending...';
    chatInput.disabled = true;
    chatStatus.textContent = 'Healthcare AI is processing your message...';

    addChatMessage('user', message);

    chatInput.value = '';
    document.getElementById('characterCount').textContent = '0 / 2000';

    try {
        const response = await fetch('/api/ai/chat', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${authToken}`
            },
            body: JSON.stringify({
                message,
                conversation_id: conversationId
            })
        });

        const data = await response.json();

        if (!response.ok) {
            throw new Error(
                data.reply || data.error || data.message ||
                'Unable to process your message.'
            );
        }

        displayAIResponse(data);
        chatStatus.textContent = 'Ready';

    } catch (error) {
        addChatMessage('assistant', `Error: ${error.message}`);
        chatStatus.textContent = 'There was a problem processing your request.';
    } finally {
        isSending = false;

        if (document.getElementById('sendButton')) {
            sendButton.disabled = false;
            sendButton.textContent = 'Send';
            chatInput.disabled = false;
            chatInput.focus();
        }
    }
}

// Start a separate conversation with a fresh conversation ID.
function startNewConversation() {
    if (isSending) {
        return;
    }

    conversationId = createConversationId();

    const chatMessages = document.getElementById('chatMessages');

    chatMessages.innerHTML = `
        <div class="chat-welcome">
            <h3>New conversation started</h3>
            <p>Choose an example or type your own question.</p>
            <div class="chat-example-prompts">
                <button type="button" class="chat-example-button" data-chat-prompt="I want to find a patient. Please ask me for their first and last name before searching.">Find a patient</button>
                <button type="button" class="chat-example-button" data-chat-prompt="Summarize appointments for January 1, 2026 through December 31, 2026.">Summarize appointments</button>
                <button type="button" class="chat-example-button" data-chat-prompt="List the active providers in the practice.">List active providers</button>
                <button type="button" class="chat-example-button" data-chat-prompt="Show the active appointment types and their default durations.">Show appointment types</button>
                <button type="button" class="chat-example-button" data-chat-prompt="Give me a practice overview from January 1, 2026 through December 31, 2026.">Practice overview</button>
            </div>
        </div>
    `;

    document.getElementById('chatStatus').textContent =
        'New conversation ready.';
    document.getElementById('chatInput').focus();
}

// Load appointments using the existing authenticated API.
async function loadAppointments() {
    if (isLoadingAppointments || !authToken) {
        return;
    }

    isLoadingAppointments = true;

    const status = document.getElementById('appointmentsStatus');
    const refreshButton = document.getElementById('refreshAppointmentsButton');
    const tableBody = document.getElementById('appointmentsTableBody');

    status.textContent = 'Loading appointment records...';
    refreshButton.disabled = true;

    try {
        const response = await fetch('/api/appointments', {
            method: 'GET',
            headers: {
                'Authorization': `Bearer ${authToken}`
            }
        });

        const data = await response.json();

        if (!response.ok) {
            if (response.status === 401) {
                throw new Error('Your session is no longer valid. Please sign in again.');
            }

            if (response.status === 403) {
                throw new Error('Your account is not authorized to view appointments.');
            }

            throw new Error(data.message || 'Unable to retrieve appointments.');
        }

        if (!Array.isArray(data)) {
            throw new Error('Unexpected response from the appointments API.');
        }

        appointments = data;
        renderAppointments();

        status.textContent = 'Appointment records loaded successfully.';

    } catch (error) {
        appointments = [];
        document.getElementById('appointmentResultsCount').textContent = '';
        tableBody.replaceChildren();

        const row = document.createElement('tr');
        const cell = document.createElement('td');
        cell.colSpan = 9;
        cell.textContent = error.message;
        row.appendChild(cell);
        tableBody.appendChild(row);

        status.textContent = 'Unable to load appointment records.';

    } finally {
        isLoadingAppointments = false;
        refreshButton.disabled = false;
    }
}

// Render appointments safely using textContent.
function renderAppointments() {
    const tableBody = document.getElementById('appointmentsTableBody');

    if (!tableBody) {
        return;
    }

    const searchTerm = document.getElementById('appointmentSearch')
        .value.trim().toLowerCase();

    const filteredAppointments = appointments.filter((appointment) => {
        const searchableText = [
            appointment.appointment_id,
            appointment.patient_id,
            appointment.first_name,
            appointment.last_name,
            appointment.appointment_type,
            appointment.provider_name,
            appointment.status,
            appointment.reason,
            appointment.appointment_date
        ].join(' ').toLowerCase();

        return searchableText.includes(searchTerm);
    });

    tableBody.replaceChildren();

    if (filteredAppointments.length === 0) {
        const row = document.createElement('tr');
        const cell = document.createElement('td');
        cell.colSpan = 9;
        cell.textContent = appointments.length === 0
            ? 'No appointments are available.'
            : 'No appointments match your search.';
        row.appendChild(cell);
        tableBody.appendChild(row);
    } else {
        filteredAppointments.forEach((appointment) => {
            const row = document.createElement('tr');

            let dateTime = appointment.appointment_date || '';

            if (dateTime) {
                const parsedDate = new Date(dateTime);

                if (!Number.isNaN(parsedDate.getTime())) {
                    dateTime = parsedDate.toLocaleString();
                }
            }

            const patientName = [
                appointment.first_name,
                appointment.last_name
            ].filter(Boolean).join(' ') ||
                (appointment.patient_id
                    ? `Patient #${appointment.patient_id}`
                    : '\u2014');

            const values = [
                appointment.appointment_id,
                patientName,
                dateTime || '\u2014',
                appointment.appointment_type,
                appointment.duration_minutes != null
                    ? `${appointment.duration_minutes} min`
                    : '\u2014',
                appointment.provider_name,
                appointment.status,
                appointment.reason
            ];

            values.forEach((value) => {
                const cell = document.createElement('td');
                cell.textContent = value == null || value === ''
                    ? '\u2014'
                    : String(value);
                row.appendChild(cell);
            });

            const actionCell = document.createElement('td');
            const detailsButton = document.createElement('button');
            detailsButton.type = 'button';
            detailsButton.className = 'secondary-button';
            detailsButton.textContent = 'View/Edit';
            detailsButton.addEventListener('click', () => {
                showAppointmentDetails(appointment.appointment_id);
            });
            actionCell.appendChild(detailsButton);
            row.appendChild(actionCell);

            tableBody.appendChild(row);
        });
    }

    document.getElementById('appointmentResultsCount').textContent =
        `Showing ${filteredAppointments.length} of ${appointments.length} appointments.`;
}

// Sign out and discard in-memory authentication and conversation data.
function signOut() {
    authToken = null;
    currentUser = null;
    conversationId = null;
    patients = [];
    appointments = [];
    inactivePatients = [];
    selectedInactivePatientId = null;
    inactivePatientsLoaded = false;
    inactivePatientHistoryRequest++;
    isSending = false;
    isLoadingPatients = false;

    window.location.reload();
}
