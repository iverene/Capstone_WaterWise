import { afterEach, describe, expect, it, vi } from 'vitest'
import { breakdownTieredBill, computeTieredBill, TIER_DEFAULTS, tierRatesFromSettings } from '../waterBill.js'
import {
  addCalendarDays,
  calendarDaysBetween,
  disconnectionGrace,
  isOverdueBilling,
  manilaTimeNow,
  manilaToday,
} from '../billingPolicy.js'

// Backend implementations, for parity checks. billingTiers imports the
// settings model (and through it Supabase), so stub that dependency.
vi.mock('../../../../backend/models/systemSettingsModels.js', () => ({ getSystemSetting: vi.fn() }))
const backendTiers = await import('../../../../backend/services/billingTiers.js')
const backendPolicy = await import('../../../../backend/utils/billingPolicy.js')

afterEach(() => vi.useRealTimers())

describe('computeTieredBill (frontend)', () => {
  it.each([
    [0, 270], [5, 270], [6, 287], [15, 440], [16, 460], [25, 640], [26, 663], [50, 1215], [51, 1240], [100, 2465],
  ])('charges ₱%#: %d m³ -> ₱%d', (m3, expected) => {
    expect(computeTieredBill(m3)).toBe(expected)
  })

  it('treats negative and non-numeric consumption as zero', () => {
    expect(computeTieredBill(-3)).toBe(270)
    expect(computeTieredBill('x')).toBe(270)
  })
})

describe('frontend/backend billing parity', () => {
  const rateSets = [
    TIER_DEFAULTS,
    { minimumCharge: 300, minimumM3: 10, rate6_15: 20, rate16_25: 25, rate26_50: 30, rate51Up: 40 },
    { minimumCharge: 250.5, minimumM3: 3, rate6_15: 15.75, rate16_25: 18, rate26_50: 21, rate51Up: 24 },
  ]
  const volumes = [0, 1, 3, 5, 5.5, 6, 10, 14.99, 15, 16, 25, 26, 49, 50, 51, 77.7, 120, 500]

  for (const rates of rateSets) {
    it(`computes identical totals for every volume with minimum ₱${rates.minimumCharge}`, () => {
      for (const m3 of volumes) {
        expect(computeTieredBill(m3, rates), `${m3} m³`).toBe(backendTiers.computeTieredBill(m3, rates))
      }
    })

    it(`computes identical breakdown amounts with minimum ₱${rates.minimumCharge}`, () => {
      for (const m3 of volumes) {
        const frontend = breakdownTieredBill(m3, rates).map((l) => l.amount)
        const backend = backendTiers.breakdownTieredBill(m3, rates).map((l) => l.amount)
        expect(frontend, `${m3} m³`).toEqual(backend)
      }
    })
  }

  it('agrees on disconnection grace for the same dates', () => {
    for (const [due, today] of [['2026-04-10', '2026-04-13'], ['2026-04-10', '2026-04-14'], ['2026-12-30', '2027-01-05'], ['2028-02-27', '2028-03-01']]) {
      expect(disconnectionGrace(due, today)).toEqual(backendPolicy.disconnectionGrace(due, today))
    }
  })

  it('agrees on the Manila calendar date across the UTC day boundary', () => {
    for (const iso of ['2026-03-15T15:59:59Z', '2026-03-15T16:00:00Z', '2026-12-31T16:00:00Z']) {
      vi.useFakeTimers({ now: new Date(iso) })
      expect(manilaToday()).toBe(backendPolicy.currentManilaDate(new Date(iso)))
    }
  })
})

describe('breakdownTieredBill (frontend)', () => {
  it('lists only the minimum at or below 5 m³', () => {
    expect(breakdownTieredBill(4)).toEqual([{ label: 'Minimum (5 m³)', amount: 270 }])
  })

  it('labels each excess tier with volume and rate', () => {
    expect(breakdownTieredBill(17).map((l) => l.label)).toEqual([
      'Minimum (5 m³)', 'Excess 6-15 (10 × ₱17)', 'Excess 16-25 (2 × ₱20)',
    ])
  })
})

describe('tierRatesFromSettings', () => {
  it('maps setting keys to rate fields', () => {
    const rates = tierRatesFromSettings([
      { setting_key: 'minimum_charge', setting_value: '300' },
      { setting_key: 'rate_51_up', setting_value: '30' },
    ])
    expect(rates).toEqual({ ...TIER_DEFAULTS, minimumCharge: 300, rate51Up: 30 })
  })

  it('falls back for negative or non-numeric values and non-array input', () => {
    expect(tierRatesFromSettings([{ setting_key: 'rate_6_15', setting_value: '-1' }]).rate6_15).toBe(17)
    expect(tierRatesFromSettings([{ setting_key: 'rate_6_15', setting_value: 'abc' }]).rate6_15).toBe(17)
    expect(tierRatesFromSettings(null)).toEqual(TIER_DEFAULTS)
  })
})

describe('billingPolicy (frontend)', () => {
  it('manilaTimeNow reports Manila wall-clock time', () => {
    vi.useFakeTimers({ now: new Date('2026-03-15T05:07:00Z') })
    expect(manilaTimeNow()).toBe('13:07')
  })

  it('addCalendarDays handles month/leap boundaries and rejects bad input', () => {
    expect(addCalendarDays('2028-02-28', 1)).toBe('2028-02-29')
    expect(addCalendarDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addCalendarDays('31/12/2026', 1)).toBeNull()
  })

  it('calendarDaysBetween returns 0 for invalid input', () => {
    expect(calendarDaysBetween('2026-01-01', '2026-01-31')).toBe(30)
    expect(calendarDaysBetween('bad', '2026-01-31')).toBe(0)
  })

  it('isOverdueBilling needs a positive balance and a past due date', () => {
    const today = '2026-04-15'
    expect(isOverdueBilling({ outstandingBalance: 10, dueDate: '2026-04-14' }, today)).toBe(true)
    expect(isOverdueBilling({ outstandingBalance: 10, dueDate: '2026-04-15' }, today)).toBe(false)
    expect(isOverdueBilling({ outstandingBalance: 0, dueDate: '2026-01-01' }, today)).toBe(false)
    expect(isOverdueBilling({ remaining_balance: 5, raw: { due_date: '2026-01-01' } }, today)).toBe(true)
    expect(isOverdueBilling({ outstandingBalance: 5, dueDate: 'soon' }, today)).toBe(false)
    expect(isOverdueBilling(null, today)).toBe(false)
  })

  it('disconnectionGrace handles an invalid due date', () => {
    expect(disconnectionGrace('nope', '2026-01-01')).toEqual({ daysRemaining: 0, eligibleDate: null, isEligible: false })
  })
})
