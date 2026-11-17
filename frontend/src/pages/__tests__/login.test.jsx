import { describe, expect, it } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { render } from '@testing-library/react'
import { server } from '../../test/msw/server.js'
import { portalHandlers } from '../../test/handlers.js'
import { ACCOUNTS } from '../../test/fixtures.js'
import { expectNoBadText, renderRoute } from '../../test/renderApp.jsx'
import OtpInput from '../../components/OtpInput.jsx'

const api = (path) => `*/api${path}`

/** Portal data for `role`, but /auth/me reports no session until login succeeds. */
function signedOutUntilLogin(role, loginResponse) {
  let signedIn = false
  return [
    http.get(api('/auth/me'), () => (signedIn
      ? HttpResponse.json({ success: true, user: ACCOUNTS[role] })
      : HttpResponse.json({ success: false, message: 'Authentication is required.' }, { status: 401 }))),
    http.post(api('/auth/login'), async ({ request }) => {
      const result = await loginResponse(request)
      if (result.status === 200) {
        const body = await result.clone().json()
        if (!body.requiresOtp) signedIn = true
      }
      return result
    }),
    http.post(api('/auth/admin/verify-login-otp'), async () => {
      signedIn = true
      return HttpResponse.json({ success: true, user: ACCOUNTS[role], trustedDevice: true })
    }),
    ...portalHandlers(role).filter((h) => !String(h.info.path).endsWith('/auth/me')),
  ]
}

async function fillLogin(user, identifier, password) {
  await user.type(await screen.findByLabelText(/email|username/i), identifier)
  await user.type(screen.getByLabelText('Password'), password)
  await user.click(screen.getByRole('button', { name: 'Sign in' }))
}

describe('Login page', () => {
  it.each([
    ['consumer', /^Home$/],
    ['meter-reader', /record|reading/i],
  ])('signs a %s in and opens their home page', async (role, heading) => {
    const user = userEvent.setup()
    let body
    server.use(...signedOutUntilLogin(role, async (request) => {
      body = await request.json()
      return HttpResponse.json({ success: true, user: ACCOUNTS[role] })
    }))
    renderRoute('/login')
    await fillLogin(user, `${ACCOUNTS[role].username}  `, 'Secret-Pass1')
    expect(body).toEqual({ email: ACCOUNTS[role].username, password: 'Secret-Pass1' })
    expect((await screen.findAllByRole('heading', { name: heading }, { timeout: 8000 })).length).toBeGreaterThan(0)
    expect(JSON.parse(sessionStorage.getItem('user')).role).toBe(role)
  })

  it('sends a consumer who has not finished onboarding to the onboarding wizard', async () => {
    const user = userEvent.setup()
    server.use(...signedOutUntilLogin('consumer', () => HttpResponse.json({ success: true, user: { ...ACCOUNTS.consumer, onboardingCompleted: false } })))
    renderRoute('/login')
    await fillLogin(user, 'juan', 'Secret-Pass1')
    await waitFor(() => expect(window.location.pathname === '/consumer/onboarding' || screen.queryAllByText(/onboarding|welcome|set up/i).length > 0).toBe(true), { timeout: 8000 })
  })

  it('shows the server error for a wrong password and stays on the login page', async () => {
    const user = userEvent.setup()
    server.use(http.post(api('/auth/login'), () => HttpResponse.json({ success: false, message: 'Incorrect password.', field: 'password' }, { status: 401 })))
    renderRoute('/login')
    await fillLogin(user, 'juan', 'wrong')
    expect(await screen.findByText('Incorrect password.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeEnabled()
    expect(sessionStorage.getItem('user')).toBeNull()
    expectNoBadText()
  })

  it('validates empty fields without calling the API', async () => {
    const user = userEvent.setup()
    let called = false
    server.use(http.post(api('/auth/login'), () => { called = true; return HttpResponse.json({}) }))
    renderRoute('/login')
    await user.click(await screen.findByRole('button', { name: 'Sign in' }))
    expect(called).toBe(false)
    expect(screen.getAllByText(/required|enter/i).length).toBeGreaterThan(0)
  })

  it('toggles password visibility', async () => {
    const user = userEvent.setup()
    renderRoute('/login')
    const password = await screen.findByLabelText('Password')
    expect(password).toHaveAttribute('type', 'password')
    await user.click(screen.getByRole('button', { name: 'Show password' }))
    expect(password).toHaveAttribute('type', 'text')
  })

  it('walks an admin through email OTP and into the dashboard', async () => {
    const user = userEvent.setup()
    let verifyBody
    server.use(
      http.post(api('/auth/admin/verify-login-otp'), async ({ request }) => {
        verifyBody = await request.clone().json()
        return undefined // fall through to the stateful handler below
      }),
      ...signedOutUntilLogin('admin', () => HttpResponse.json({ success: true, requiresOtp: true, challengeToken: 'challenge', maskedEmail: 'ad***@waterwise.test', message: 'A verification code was sent to your registered admin email.', cooldownSeconds: 300 })),
    )
    renderRoute('/login')
    await fillLogin(user, 'admin', 'Secret-Pass1')
    expect(await screen.findByText(/ad\*\*\*@waterwise\.test/)).toBeInTheDocument()
    await user.type(screen.getByLabelText('Verification code digit 1 of 6'), '123456')
    await waitFor(() => expect(verifyBody).toMatchObject({ challengeToken: 'challenge', otp: '123456' }))
    expect(await screen.findByRole('heading', { name: 'Dashboard' }, { timeout: 8000 })).toBeInTheDocument()
  })

  it('shows a rate-limit lock with a countdown after 429', async () => {
    const user = userEvent.setup()
    server.use(http.post(api('/auth/login'), () => HttpResponse.json({ success: false, message: 'Too many login attempts. Try again shortly.', retryAfterSeconds: 90 }, { status: 429, headers: { 'Retry-After': '90' } })))
    renderRoute('/login')
    await fillLogin(user, 'juan', 'x')
    expect((await screen.findAllByText(/too many|try again/i)).length).toBeGreaterThan(0)
    expectNoBadText()
  })
})

describe('OtpInput', () => {
  function Harness({ onAutoVerify }) {
    const [value, setValue] = useState('')
    return (
      <>
        <OtpInput onAutoVerify={onAutoVerify} onChange={setValue} value={value} />
        <output data-testid="value">{value}</output>
      </>
    )
  }

  const boxes = () => screen.getAllByRole('textbox')

  it('renders six labelled numeric boxes', () => {
    render(<Harness />)
    expect(boxes()).toHaveLength(6)
    expect(boxes()[0]).toHaveAttribute('inputmode', 'numeric')
    expect(boxes()[0]).toHaveAttribute('autocomplete', 'one-time-code')
    expect(screen.getByRole('group', { name: 'Six-digit verification code' })).toBeInTheDocument()
  })

  it('advances focus as digits are typed and auto-verifies on the sixth', async () => {
    const user = userEvent.setup()
    const verified = []
    render(<Harness onAutoVerify={(code) => verified.push(code)} />)
    await user.click(boxes()[0])
    await user.keyboard('48291')
    expect(boxes()[5]).toHaveFocus()
    expect(verified).toEqual([])
    await user.keyboard('3')
    expect(screen.getByTestId('value')).toHaveTextContent('482913')
    expect(verified).toEqual(['482913'])
  })

  it('accepts a pasted code in the first box', async () => {
    const user = userEvent.setup()
    const verified = []
    render(<Harness onAutoVerify={(code) => verified.push(code)} />)
    await user.click(boxes()[0])
    await user.paste('987654')
    expect(screen.getByTestId('value')).toHaveTextContent('987654')
    expect(verified).toEqual(['987654'])
  })

  it('ignores letters', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(boxes()[0])
    await user.keyboard('a')
    expect(screen.getByTestId('value')).toHaveTextContent('')
  })

  it('moves back and clears the previous digit on Backspace in an empty box', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(boxes()[0])
    await user.keyboard('12')
    expect(boxes()[2]).toHaveFocus()
    await user.keyboard('{Backspace}')
    expect(boxes()[1]).toHaveFocus()
    expect(screen.getByTestId('value')).toHaveTextContent(/^1$/)
  })

  it('supports arrow-key navigation', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(boxes()[2])
    await user.keyboard('{ArrowLeft}')
    expect(boxes()[1]).toHaveFocus()
    await user.keyboard('{ArrowRight}{ArrowRight}')
    expect(boxes()[3]).toHaveFocus()
  })

  it('marks every box invalid when invalid is set', () => {
    render(<OtpInput invalid onChange={() => {}} value="" />)
    for (const box of boxes()) expect(box).toHaveAttribute('aria-invalid', 'true')
  })
})
