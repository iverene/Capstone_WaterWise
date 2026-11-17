import { describe, expect, it, vi } from 'vitest'
import { clearOtpChallenge, isChallengeExpired, loadOtpChallenge, saveOtpChallenge } from '../otpChallenge.js'
import {
  clearAnalyticsBaselineWarningSession,
  hasDismissedAnalyticsBaselineWarning,
  markAnalyticsBaselineWarningDismissed,
} from '../analyticsBaselineToastSession.js'
import { getDeviceFingerprint } from '../deviceFingerprint.js'
import { storeAccountIdentity } from '../../services/authToken.js'

const jwtWithExp = (exp) => {
  const b64 = (o) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  return `${b64({ alg: 'HS256' })}.${b64({ exp })}.sig`
}

describe('isChallengeExpired', () => {
  it('is true once exp has passed and false before', () => {
    vi.useFakeTimers({ now: new Date('2026-04-15T00:00:00Z') })
    const now = Date.now() / 1000
    expect(isChallengeExpired(jwtWithExp(now - 1))).toBe(true)
    expect(isChallengeExpired(jwtWithExp(now))).toBe(true)
    expect(isChallengeExpired(jwtWithExp(now + 60))).toBe(false)
  })

  it('treats malformed tokens or tokens without exp as not expired (server decides)', () => {
    expect(isChallengeExpired('garbage')).toBe(false)
    expect(isChallengeExpired(null)).toBe(false)
    expect(isChallengeExpired(`${btoa('{}')}.${btoa('{}')}.x`)).toBe(false)
  })
})

describe('OTP challenge persistence', () => {
  const future = () => jwtWithExp(Date.now() / 1000 + 300)

  it('round-trips a challenge for the same account', () => {
    storeAccountIdentity({ id: 1, role: 'admin', username: 'a' })
    saveOtpChallenge('settings', { challengeToken: future(), maskedEmail: 'a***@x.com' })
    expect(loadOtpChallenge('settings')).toMatchObject({ maskedEmail: 'a***@x.com', accountId: 1 })
  })

  it('never restores another account\'s challenge', () => {
    storeAccountIdentity({ id: 1, role: 'admin', username: 'a' })
    saveOtpChallenge('settings', { challengeToken: future() })
    storeAccountIdentity({ id: 2, role: 'admin', username: 'b' })
    expect(loadOtpChallenge('settings')).toBeNull()
  })

  it('drops an expired challenge', () => {
    saveOtpChallenge('x', { challengeToken: jwtWithExp(1) })
    expect(loadOtpChallenge('x')).toBeNull()
  })

  it('keeps scopes separate and clears one scope', () => {
    saveOtpChallenge('a', { challengeToken: future() })
    saveOtpChallenge('b', { challengeToken: future() })
    clearOtpChallenge('a')
    expect(loadOtpChallenge('a')).toBeNull()
    expect(loadOtpChallenge('b')).not.toBeNull()
  })

  it('returns null for corrupt storage', () => {
    sessionStorage.setItem('waterwise:otp-challenge:bad', '{not json')
    expect(loadOtpChallenge('bad')).toBeNull()
  })
})

describe('analytics baseline toast dismissal', () => {
  it('remembers a dismissal per section until cleared', () => {
    expect(hasDismissedAnalyticsBaselineWarning('predictive')).toBe(false)
    markAnalyticsBaselineWarningDismissed('predictive')
    expect(hasDismissedAnalyticsBaselineWarning('predictive')).toBe(true)
    expect(hasDismissedAnalyticsBaselineWarning('prescriptive')).toBe(false)
  })

  it('clearing removes current and legacy keys but leaves unrelated keys', () => {
    markAnalyticsBaselineWarningDismissed('predictive')
    sessionStorage.setItem('waterwise:analytics-baseline-warning:old', '1')
    sessionStorage.setItem('unrelated', 'keep')
    clearAnalyticsBaselineWarningSession()
    expect(hasDismissedAnalyticsBaselineWarning('predictive')).toBe(false)
    expect(sessionStorage.getItem('waterwise:analytics-baseline-warning:old')).toBeNull()
    expect(sessionStorage.getItem('unrelated')).toBe('keep')
  })
})

describe('getDeviceFingerprint', () => {
  it('is a stable 32-character hex string', async () => {
    const first = await getDeviceFingerprint()
    expect(first).toMatch(/^[0-9a-f]{32}$/)
    expect(await getDeviceFingerprint()).toBe(first)
  })

  it('falls back to a non-crypto hash when crypto.subtle is unavailable (LAN http)', async () => {
    const original = window.crypto.subtle
    Object.defineProperty(window.crypto, 'subtle', { value: undefined, configurable: true })
    try {
      const fingerprint = await getDeviceFingerprint()
      expect(fingerprint).toMatch(/^[0-9a-f]{16,32}$/)
    } finally {
      Object.defineProperty(window.crypto, 'subtle', { value: original, configurable: true })
    }
  })

  it('does not change when the screen is resized or rotated', async () => {
    const before = await getDeviceFingerprint()
    Object.defineProperty(window.screen, 'width', { value: 390, configurable: true })
    Object.defineProperty(window.screen, 'height', { value: 844, configurable: true })
    expect(await getDeviceFingerprint()).toBe(before)
  })
})
