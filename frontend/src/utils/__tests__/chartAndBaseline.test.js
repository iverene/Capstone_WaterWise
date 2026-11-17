import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  fillMonthlyBuckets,
  fillYearlyBuckets,
  manilaCalendar,
  MONTH_OPTIONS,
  monthBuckets,
  parseMonthIndex,
  parseYearMonth,
  rangeMonthBuckets,
  recordYearMonth,
  shortMonthLabel,
  trimTrailingEmpty,
  yearBuckets,
} from '../chartPeriod.js'
import {
  getHistoricalBaselineWarning,
  getMonthlyBaselineStatus,
  getYearlyBaselineStatus,
  MIN_BASELINE_MONTHS,
  monthShortLabels,
} from '../baselineStatus.js'

afterEach(() => vi.useRealTimers())

describe('parseYearMonth', () => {
  it.each([
    ['2026-08', { monthIndex: 7, year: 2026 }],
    ['2026/8', { monthIndex: 7, year: 2026 }],
    ['08/2026', { monthIndex: 7, year: 2026 }],
    ['8-2026', { monthIndex: 7, year: 2026 }],
    ['Sep', { monthIndex: 8, year: null }],
    ['september', { monthIndex: 8, year: null }],
    ['Aug 2026', { monthIndex: 7, year: 2026 }],
    ['May 2026', { monthIndex: 4, year: 2026 }],
    ['08', { monthIndex: 7, year: null }],
    [8, { monthIndex: 7, year: null }],
  ])('parses %j', (input, expected) => {
    expect(parseYearMonth(input)).toEqual(expected)
  })

  it.each([null, '', '2026-13', '13/2026', 'Smarch', 13, 1.5, 2026])('returns null for %j', (input) => {
    expect(parseYearMonth(input)).toBeNull()
  })

  it('uses the fallback year when the value has none', () => {
    expect(parseYearMonth('March', 2025)).toEqual({ monthIndex: 2, year: 2025 })
  })

  it.todo(
    'parses a full month name followed by a year ("August 2026", as the doc comment promises) — BUG: returns null; see report',
  )
  it('documents the current behaviour for "August 2026" (BUG: null instead of {7, 2026})', () => {
    expect(parseYearMonth('August 2026')).toBeNull()
    expect(parseYearMonth('September 2026')).toBeNull()
  })
})

describe('labels and options', () => {
  it('parseMonthIndex returns -1 for unknown input', () => {
    expect(parseMonthIndex('Dec')).toBe(11)
    expect(parseMonthIndex('nope')).toBe(-1)
  })

  it('shortMonthLabel title-cases known months and passes through unknowns', () => {
    expect(shortMonthLabel('january')).toBe('Jan')
    expect(shortMonthLabel('2026-10')).toBe('Oct')
    expect(shortMonthLabel('Q3')).toBe('Q3')
    expect(shortMonthLabel(undefined)).toBe('Unknown')
  })

  it('MONTH_OPTIONS starts with "All months" then the 12 months in order', () => {
    expect(MONTH_OPTIONS).toHaveLength(13)
    expect(MONTH_OPTIONS[0]).toEqual({ label: 'All months', value: 'all' })
    expect(MONTH_OPTIONS.at(-1).value).toBe('december')
  })
})

describe('calendar buckets (Manila time)', () => {
  it('manilaCalendar uses the Manila month even when UTC is still in the previous month', () => {
    vi.useFakeTimers({ now: new Date('2026-03-31T17:00:00Z') }) // April 1, 01:00 Manila
    expect(manilaCalendar()).toEqual({ year: 2026, monthIndex: 3 })
  })

  it('monthBuckets returns the trailing months ending this month, across a year boundary', () => {
    vi.useFakeTimers({ now: new Date('2026-02-10T02:00:00Z') })
    const buckets = monthBuckets({ count: 4 })
    expect(buckets.map((b) => b.key)).toEqual(['2025-11', '2025-12', '2026-01', '2026-02'])
    expect(buckets.map((b) => b.label)).toEqual(['Nov', 'Dec', 'Jan', 'Feb'])
  })

  it('monthBuckets returns Jan-Dec for an explicit year', () => {
    const buckets = monthBuckets({ year: 2024 })
    expect(buckets).toHaveLength(12)
    expect(buckets[1]).toEqual({ key: '2024-02', label: 'Feb', monthIndex: 1, year: 2024 })
  })

  it('yearBuckets returns trailing years ending this Manila year', () => {
    vi.useFakeTimers({ now: new Date('2026-12-31T16:30:00Z') }) // Jan 1 2027 Manila
    expect(yearBuckets(3).map((b) => b.year)).toEqual([2025, 2026, 2027])
  })

  it('rangeMonthBuckets fills gaps and adds a year suffix when crossing years', () => {
    const buckets = rangeMonthBuckets([{ year: 2025, monthIndex: 10 }, { year: 2026, monthIndex: 1 }, null, { year: 2025, monthIndex: 12 }])
    expect(buckets.map((b) => b.label)).toEqual(["Nov '25", "Dec '25", "Jan '26", "Feb '26"])
    expect(rangeMonthBuckets([])).toEqual([])
  })

  it('rangeMonthBuckets omits the year suffix within one year', () => {
    expect(rangeMonthBuckets([{ year: 2026, monthIndex: 0 }, { year: 2026, monthIndex: 2 }]).map((b) => b.label)).toEqual(['Jan', 'Feb', 'Mar'])
  })
})

describe('bucket filling', () => {
  const buckets = monthBuckets({ year: 2026 }).slice(0, 4)

  it('recordYearMonth reads month/period/year fields', () => {
    expect(recordYearMonth({ month: 'march', year: 2026 })).toEqual({ monthIndex: 2, year: 2026, key: '2026-03' })
    expect(recordYearMonth({ period: '2025-12' })).toEqual({ monthIndex: 11, year: 2025, key: '2025-12' })
    expect(recordYearMonth({ month: 'x' })).toBeNull()
    expect(recordYearMonth(null)).toBeNull()
  })

  it('uses the fallback year for records without one', () => {
    expect(recordYearMonth({ month: 'march' }, 2025)).toEqual({ monthIndex: 2, year: 2025, key: '2025-03' })
    // Minor edge: with no year AND no fallback, Number(null) yields year 0
    // instead of null. Every caller passes a fallback, so this is latent.
    expect(recordYearMonth({ month: 'march' })).toEqual({ monthIndex: 2, year: 0, key: '0-03' })
  })

  it('fillMonthlyBuckets sums values per month, keeps empty months at 0 and ignores other years', () => {
    const filled = fillMonthlyBuckets(
      [
        { month: 'january', consumption: 10 },
        { month: 'january', consumption: '5' },
        { month: 'march', consumption: 'bad' },
        { month: 'february', year: 2025, consumption: 99 },
      ],
      buckets,
      (r) => r.consumption,
      2026,
    )
    expect(filled.map((b) => b.consumption)).toEqual([15, 0, 0, 0])
  })

  it('trimTrailingEmpty drops trailing zero months but keeps interior gaps', () => {
    expect(trimTrailingEmpty([{ consumption: 1 }, { consumption: 0 }, { consumption: 2 }, { consumption: 0 }, { consumption: 0 }])).toHaveLength(3)
    expect(trimTrailingEmpty(null)).toEqual([])
  })

  it('fillYearlyBuckets sums by year', () => {
    const years = [{ key: '2025' }, { key: '2026' }]
    const filled = fillYearlyBuckets([{ y: 2025, v: 3 }, { y: 2025, v: 4 }, { y: 2024, v: 9 }, { y: 'x', v: 1 }], years, (r) => r.v, (r) => r.y)
    expect(filled.map((b) => b.consumption)).toEqual([7, 0])
  })
})

describe('baseline status messages', () => {
  it('monthly: complete at 6 months', () => {
    expect(getMonthlyBaselineStatus(6)).toEqual({ count: 6, isComplete: true, message: null, title: null })
  })

  it('monthly: explains how many more months are needed (singular/plural)', () => {
    expect(getMonthlyBaselineStatus(5).message).toMatch(/Add at least 1 more month of valid/)
    expect(getMonthlyBaselineStatus(2).message).toMatch(/Only 2 of the required 6 months.*4 more months/)
    expect(getMonthlyBaselineStatus(0, [], 'recommendation').message).toMatch(/^No monthly history recorded yet\. Recommendations need 6 months/)
    expect(getMonthlyBaselineStatus(3, [], 'recommendation').title).toBe('Recommendation — low confidence')
  })

  it('monthly: counts the history array when provided', () => {
    expect(getMonthlyBaselineStatus(0, new Array(MIN_BASELINE_MONTHS).fill({})).isComplete).toBe(true)
  })

  it('yearly: complete at 2 years, otherwise explains the gap', () => {
    expect(getYearlyBaselineStatus(2).isComplete).toBe(true)
    expect(getYearlyBaselineStatus(1).message).toMatch(/Only 1 of the required 2 years/)
    expect(getYearlyBaselineStatus(0).message).toMatch(/No yearly history recorded yet/)
    expect(getYearlyBaselineStatus('junk').count).toBe(0)
  })

  it('historical warning: none at 0 or 12+ months', () => {
    expect(getHistoricalBaselineWarning(0)).toBeNull()
    expect(getHistoricalBaselineWarning(12)).toBeNull()
  })

  it('historical warning: lists recorded months', () => {
    const warning = getHistoricalBaselineWarning(2, [{ month: 'january' }, { month: 'february' }])
    expect(warning.title).toBe('Historical baseline not completed')
    expect(warning.message).toBe('Only 2 of 6 months recorded (Jan, Feb). Add 4 more months to complete 1 historical record.')
  })

  it('historical warning: one baseline is not enough between 6 and 11 months', () => {
    expect(getHistoricalBaselineWarning(11).message).toMatch(/Add 1 more month to complete 2 historical records/)
  })

  it('monthShortLabels abbreviates names and drops blanks', () => {
    expect(monthShortLabels([{ month: 'March' }, { label: 'Q1' }, {}, null])).toEqual(['Mar', 'Q1'])
    expect(monthShortLabels('nope')).toEqual([])
  })
})
