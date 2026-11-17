import { describe, expect, it } from 'vitest'
import { FiAlertCircle, FiAlertTriangle, FiBell, FiCheckCircle, FiDroplet } from 'react-icons/fi'
import { toLocalMobileNumber } from '../phoneNumber.js'
import { isValidEmail } from '../email.js'
import { DEFAULT_RESIDENT_PASSWORD } from '../residentCredentials.js'
import { getNotificationPresentation } from '../notificationPresentation.js'

describe('toLocalMobileNumber', () => {
  it.each([
    ['+639171234567', '09171234567'],
    ['+63 917 123 4567', '09171234567'],
    ['+63(917)123-4567', '09171234567'],
    ['09171234567', '09171234567'],
    ['0917-123-4567', '09171234567'],
    ['091712345678999', '09171234567'],
    [null, ''],
    [undefined, ''],
  ])('%s -> %s', (input, expected) => {
    expect(toLocalMobileNumber(input)).toBe(expected)
  })
})

describe('isValidEmail', () => {
  it.each([
    'juan@example.com',
    'office@school.edu.ph',
    'first.last+tag@sub.domain.gov.ph',
    '  padded@example.com  ',
  ])('accepts %s', (email) => expect(isValidEmail(email)).toBe(true))

  it.each([
    '',
    'plain',
    'no-tld@example',
    'space in@example.com',
    'a@-bad.com',
    'a@bad-.com',
    'a@.com',
    'a@example.c',
    `${'x'.repeat(250)}@example.com`,
    null,
  ])('rejects %s', (email) => expect(isValidEmail(email)).toBe(false))
})

describe('DEFAULT_RESIDENT_PASSWORD', () => {
  it('satisfies the strong-password rule enforced by the backend', () => {
    expect(DEFAULT_RESIDENT_PASSWORD.length).toBeGreaterThanOrEqual(8)
    expect(DEFAULT_RESIDENT_PASSWORD).toMatch(/[A-Z]/)
    expect(DEFAULT_RESIDENT_PASSWORD).toMatch(/[a-z]/)
    expect(DEFAULT_RESIDENT_PASSWORD).toMatch(/\d/)
    expect(DEFAULT_RESIDENT_PASSWORD).toMatch(/[^A-Za-z0-9]/)
  })
})

describe('getNotificationPresentation', () => {
  it('maps every overdue stage to the overdue presentation', () => {
    for (const type of ['bill_overdue', 'bill_overdue_30', 'BILL_OVERDUE_90']) {
      expect(getNotificationPresentation({ type })).toEqual({ Icon: FiAlertCircle, label: 'Overdue bill' })
    }
  })

  it('maps known types', () => {
    expect(getNotificationPresentation({ type: 'payment_received' })).toEqual({ Icon: FiCheckCircle, label: 'Payment received' })
    expect(getNotificationPresentation({ type: 'disconnection_warning' }).label).toBe('Disconnection warning')
  })

  it('falls back by priority, then category, then a generic bell', () => {
    expect(getNotificationPresentation({ type: 'x', priority: 'critical' })).toEqual({ Icon: FiAlertTriangle, label: 'Urgent notification' })
    expect(getNotificationPresentation({ type: 'x', category: 'bill' })).toEqual({ Icon: FiDroplet, label: 'Billing notification' })
    expect(getNotificationPresentation({ type: 'x' })).toEqual({ Icon: FiBell, label: 'Notification' })
  })

  it('defaults a missing type to announcement', () => {
    expect(getNotificationPresentation().label).toBe('Community announcement')
  })
})
