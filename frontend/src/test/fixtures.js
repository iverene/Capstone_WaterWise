// Realistic API payloads, shaped after the backend models' select lists.
// Dates are fixed so rendering is deterministic.

export const ACCOUNTS = {
  'super-admin': { id: 1, role: 'super-admin', username: 'superadmin', email: 'super@waterwise.test', name: 'superadmin', status: 'active' },
  admin: { id: 2, role: 'admin', username: 'admin', email: 'admin@waterwise.test', name: 'admin', status: 'active' },
  'meter-reader': { id: 3, role: 'meter-reader', username: 'reader', email: 'reader@waterwise.test', name: 'reader', status: 'active' },
  consumer: { id: 10, role: 'consumer', username: 'juan', email: 'juan@waterwise.test', name: 'juan', status: 'active', onboardingCompleted: true },
}

export const consumers = [
  { id: 10, username: 'juan', first_name: 'Juan', middle_name: 'Santos', last_name: 'Dela Cruz', full_name: 'Juan Santos Dela Cruz', email: 'juan@waterwise.test', contact_number: '09171234567', purok_no: 1, status: 'active', onboarding_completed: true, created_at: '2025-01-05T02:00:00Z', updated_at: '2025-01-05T02:00:00Z' },
  { id: 11, username: 'maria', first_name: 'Maria', middle_name: null, last_name: 'Reyes', full_name: 'Maria Reyes', email: 'maria@waterwise.test', contact_number: '09181234567', purok_no: 3, status: 'active', onboarding_completed: true, created_at: '2025-02-05T02:00:00Z', updated_at: '2025-02-05T02:00:00Z' },
  { id: 12, username: 'pedro', first_name: 'Pedro', middle_name: null, last_name: 'Garcia', full_name: 'Pedro Garcia', email: 'pedro@waterwise.test', contact_number: '09191234567', purok_no: 6, status: 'disconnected', onboarding_completed: true, created_at: '2025-03-05T02:00:00Z', updated_at: '2025-03-05T02:00:00Z' },
]

const consumerJoin = (c) => ({ id: c.id, first_name: c.first_name, middle_name: c.middle_name, last_name: c.last_name, full_name: c.full_name, purok_no: c.purok_no, username: c.username })

export const readings = [
  { id: 101, consumer_id: 10, consumer_name: 'Juan Santos Dela Cruz', purok_no: 1, reading_date: '2026-02-05', previous_reading: 100, present_reading: 118, consumption: 18, reading_source: 'actual', carried_consumption: 0, prior_usage_basis: null, new_baseline: null, meter_incident_id: null, consumers: consumerJoin(consumers[0]) },
  { id: 102, consumer_id: 10, consumer_name: 'Juan Santos Dela Cruz', purok_no: 1, reading_date: '2026-03-05', previous_reading: 118, present_reading: 130, consumption: 12, reading_source: 'actual', carried_consumption: 0, prior_usage_basis: null, new_baseline: null, meter_incident_id: null, consumers: consumerJoin(consumers[0]) },
  { id: 103, consumer_id: 11, consumer_name: 'Maria Reyes', purok_no: 3, reading_date: '2026-03-06', previous_reading: 40, present_reading: 44, consumption: 4, reading_source: 'actual', carried_consumption: 0, prior_usage_basis: null, new_baseline: null, meter_incident_id: null, consumers: consumerJoin(consumers[1]) },
]

export const billings = [
  { id: 201, consumption_id: 101, user_id: 10, billing_date: '2026-02-05', due_date: '2026-03-10', total_bill: 494, remaining_balance: 0, status: 'Paid', created_at: '2026-02-05T02:00:00Z', updated_at: '2026-02-20T02:00:00Z', consumers: consumerJoin(consumers[0]), consumption: readings[0] },
  { id: 202, consumption_id: 102, user_id: 10, billing_date: '2026-03-05', due_date: '2026-04-10', total_bill: 389, remaining_balance: 189, status: 'Partially Paid', created_at: '2026-03-05T02:00:00Z', updated_at: '2026-03-20T02:00:00Z', consumers: consumerJoin(consumers[0]), consumption: readings[1] },
  { id: 203, consumption_id: 103, user_id: 11, billing_date: '2026-03-06', due_date: '2026-04-10', total_bill: 270, remaining_balance: 270, status: 'Unpaid', created_at: '2026-03-06T02:00:00Z', updated_at: '2026-03-06T02:00:00Z', consumers: consumerJoin(consumers[1]), consumption: readings[2] },
]

export const payments = [
  { id: 301, billing_id: 201, total_paid: 494, amount_tendered: 500, change_given: 6, remaining_balance: 0, payment_date: '2026-02-20', payment_method: 'Cash', reference_number: null, created_at: '2026-02-20T02:00:00Z', updated_at: '2026-02-20T02:00:00Z', billing: { id: 201, user_id: 10, consumers: consumerJoin(consumers[0]) } },
  { id: 302, billing_id: 202, total_paid: 200, amount_tendered: 200, change_given: 0, remaining_balance: 189, payment_date: '2026-03-20', payment_method: 'GCash', reference_number: 'GC-12345', created_at: '2026-03-20T02:00:00Z', updated_at: '2026-03-20T02:00:00Z', billing: { id: 202, user_id: 10, consumers: consumerJoin(consumers[0]) } },
]

export const notifications = [
  { id: 401, consumer_id: 10, announcement_type: 'Billing Alert', notification_type: 'bill_due_soon', type: 'bill_due_soon', priority: 'normal', title: 'Bill due soon', announcement_date: '2026-04-07', message: 'Your outstanding balance of ₱189.00 is due on 2026-04-10.', billing_id: 202, action_path: '/consumer/billing-ledger', event_key: 'bill-due-soon:202', is_read: false, read: false, created_at: '2026-04-07T02:00:00Z' },
  { id: 402, consumer_id: null, announcement_type: 'Announcement', notification_type: 'announcement', type: 'announcement', priority: 'normal', title: 'Pipe flushing in Purok 3', announcement_date: '2026-04-01', message: 'Low pressure expected from 9:00 to 12:00.', action_path: '/consumer/announcements', event_key: 'event:1', is_read: true, read: true, created_at: '2026-04-01T02:00:00Z' },
]

export const events = [
  { id: 501, title: 'Pipe flushing', description: 'Scheduled flushing of main line.', event_date: '2099-01-10', event_time: '09:00:00', location: 'Purok 3', tags: ['Maintenance'], status: 'Scheduled', created_by: 2, created_at: '2026-03-01T02:00:00Z', updated_at: '2026-03-01T02:00:00Z' },
  { id: 502, title: 'Barangay fiesta', description: 'Expect higher demand.', event_date: '2026-01-20', event_time: '08:00:00', location: 'All Puroks', tags: ['Community'], status: 'Scheduled', created_by: 2, created_at: '2026-01-01T02:00:00Z', updated_at: '2026-01-01T02:00:00Z' },
]

// Shape of backend normalizeIncident() (models/meterIncidentModels.js).
export const incidents = [
  { id: 601, consumerId: 11, consumerName: 'Maria Reyes', incidentType: 'replacement', effectiveDate: '2026-03-01', oldMeterSerial: 'OLD-001', oldFinalReading: 40, priorUsage: 4, priorUsageBasis: 'actual', averageWindow: null, averageValue: null, newMeterSerial: 'NEW-001', newBaseline: 0, status: 'open', reviewStatus: 'pending', source: 'meter-reader', recordedById: 3, recordedByRole: 'meter-reader', approvedById: null, approvedAt: null, rejectedReason: null, expiresAt: '2026-05-01T00:00:00Z', notes: '', createdAt: '2026-03-01T02:00:00Z', updatedAt: '2026-03-01T02:00:00Z', currentPriorUsage: 4, currentPriorUsageBasis: 'actual', currentAverageWindow: null, currentAverageValue: null, currentBasisIsProjection: false, purokNo: 3 },
]

export const dashboardMetrics = {
  currentMonthLabel: 'April 2026',
  previousMonthLabel: 'March',
  outstandingTotal: 459,
  debtorCount: 2,
  collectedMonth: 200,
  collectedPrevious: 494,
  readingsDone: 2,
  residentsActive: 2,
  flaggedCount: 0,
  collectionsSeries: [{ month: 'Jan', amount: 0 }, { month: 'Feb', amount: 494 }, { month: 'Mar', amount: 200 }, { month: 'Apr', amount: 0 }],
  consumptionSeries: [{ month: 'Jan', cubicMeters: 0 }, { month: 'Feb', cubicMeters: 18 }, { month: 'Mar', cubicMeters: 16 }, { month: 'Apr', cubicMeters: 0 }],
  billingStatus: [{ name: 'Paid This Month', value: 0 }, { name: 'Unpaid', value: 270 }, { name: 'Partially Paid', value: 189 }],
  purokTop: Array.from({ length: 6 }, (_, i) => ({ purok: `Purok ${i + 1}`, cubicMeters: i === 0 ? 12 : i === 2 ? 4 : 0, hasRecords: i === 0 || i === 2 })),
}

export const monthlyHistory = [
  { month: 'january', consumption: 30 }, { month: 'february', consumption: 18 }, { month: 'march', consumption: 16 },
]
export const yearlyHistory = [{ year: 2025, consumption: 400 }, { year: 2026, consumption: 64 }]
export const purokMonthly = Array.from({ length: 6 }, (_, i) => ({ purok: `Purok ${i + 1}`, latestYear: 2026, historical: monthlyHistory }))
export const purokYearly = Array.from({ length: 6 }, (_, i) => ({ purok: `Purok ${i + 1}`, historical: yearlyHistory }))

export const recommendation = { summary: 'Usage is stable.', recommendations: [{ title: 'Check for leaks', description: 'Inspect pipes in Purok 1.' }] }

export const systemSettings = [
  { id: 1, setting_key: 'minimum_charge', setting_value: '270', description: 'Minimum charge', created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-01T00:00:00Z' },
  { id: 2, setting_key: 'minimum_m3', setting_value: '5', description: 'Minimum volume', created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-01T00:00:00Z' },
  { id: 3, setting_key: 'rate_6_15', setting_value: '17', description: '6-15', created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-01T00:00:00Z' },
  { id: 4, setting_key: 'rate_16_25', setting_value: '20', description: '16-25', created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-01T00:00:00Z' },
  { id: 5, setting_key: 'rate_26_50', setting_value: '23', description: '26-50', created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-01T00:00:00Z' },
  { id: 6, setting_key: 'rate_51_up', setting_value: '25', description: '51+', created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-01T00:00:00Z' },
]
export const rates = { minimum_charge: 270, minimum_m3: 5, rate_6_15: 17, rate_16_25: 20, rate_26_50: 23, rate_51_up: 25 }

export const reports = [
  { id: 701, title: 'Billing Report - 2026-01-01 to 2026-03-31', report_type: 'billing', start_date: '2026-01-01', end_date: '2026-03-31', sections: ['summary', 'billing'], generated_by: 2, record_count: 3, status: 'Ready', created_at: '2026-04-01T02:00:00Z' },
]

export const staff = {
  admins: [{ id: 2, username: 'admin', email: 'admin@waterwise.test', role: 'admin', status: 'active', created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-01T00:00:00Z' }],
  meterReaders: [{ id: 3, username: 'reader', email: 'reader@waterwise.test', status: 'active', created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-01T00:00:00Z' }],
}

// Shape of backend buildReadingContext() (models/consumptionModels.js).
export const recordingContexts = consumers.slice(0, 2).map((c, i) => ({
  consumer_id: c.id,
  consumer_name: c.full_name,
  purok_no: c.purok_no,
  status: 'active',
  has_previous_record: true,
  latest_reading_id: i === 0 ? 102 : 103,
  latest_reading_date: i === 0 ? '2026-03-05' : '2026-03-06',
  latest_reading_source: 'actual',
  latest_created_at: i === 0 ? '2026-03-05T02:00:00Z' : '2026-03-06T02:00:00Z',
  latest_previous_reading: i === 0 ? 118 : 40,
  latest_present_reading: i === 0 ? 130 : 44,
  latest_consumption: i === 0 ? 12 : 4,
  latest_carried_consumption: 0,
  average_recent_consumption: i === 0 ? 15 : 4,
  average_window: 3,
  average_sample_count: 2,
  open_incident: null,
  has_reading_in_selected_month: false,
  can_record: true,
  recording_block_reason: null,
  current_month_receipt: null,
}))
