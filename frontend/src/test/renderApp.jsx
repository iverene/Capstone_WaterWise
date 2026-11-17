import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { expect } from 'vitest'
import { AppRoutes } from '../App.jsx'
import { ToastProvider } from '../components/Toast.jsx'
import { storeSession } from '../services/authToken.js'
import { ACCOUNTS } from './fixtures.js'

/** Sign in the way the login page does (identity only; the session cookie is HttpOnly). */
export function signInAs(role) {
  if (!role) return null
  const account = ACCOUNTS[role]
  storeSession({ user: account })
  return account
}

export function renderRoute(path, { role } = {}) {
  signInAs(role)
  window.history.replaceState({}, '', path)
  return render(
    <ToastProvider>
      <MemoryRouter initialEntries={[path]}>
        <AppRoutes />
      </MemoryRouter>
    </ToastProvider>,
  )
}

const BAD_TEXT = [/\bundefined\b/, /\bNaN\b/, /\[object Object\]/, /(^|[^A-Za-z])null([^A-Za-z]|$)/, /Invalid Date/]

/** Fail if the rendered text shows a programming artefact instead of data. */
export function expectNoBadText(container = document.body) {
  const text = container.textContent ?? ''
  for (const pattern of BAD_TEXT) {
    const match = text.match(pattern)
    if (match) {
      const at = Math.max(0, match.index - 60)
      throw new Error(`Rendered text contains ${pattern}: "…${text.slice(at, match.index + 60)}…"`)
    }
  }
}

/**
 * Wait until the lazily loaded route has rendered its own content (a heading
 * inside <main>, or any heading for layout-less pages) and no loading skeleton
 * is left.
 */
export async function waitForPageToSettle({ requireHeading = true } = {}) {
  await waitFor(
    () => {
      if (requireHeading) {
        expect(document.querySelectorAll('h1, h2, [role="heading"]').length).toBeGreaterThan(0)
      }
      expect(document.querySelector('[aria-busy="true"]')).toBeNull()
    },
    { timeout: 10000 },
  )
}

export function expectNoErrorBoundary() {
  const crash = screen.queryByText('This page could not be displayed')
  if (crash) {
    const details = crash.closest('[role="alert"]')?.querySelector('pre')?.textContent ?? ''
    throw new Error(`Page crashed into the ErrorBoundary: ${details}`)
  }
}
