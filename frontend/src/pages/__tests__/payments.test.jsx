import { describe, expect, it } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { server } from '../../test/msw/server.js'
import { portalHandlers } from '../../test/handlers.js'
import { billings } from '../../test/fixtures.js'
import { expectNoBadText, renderRoute, waitForPageToSettle } from '../../test/renderApp.jsx'

const dialog = () => screen.queryAllByRole('dialog').find((d) => !/More tools/.test(d.textContent))

async function openPaymentFor(user, rowIndex = 0, extraHandlers = []) {
  server.use(...extraHandlers, ...portalHandlers('admin'))
  renderRoute('/admin/payments', { role: 'admin' })
  await waitForPageToSettle()
  await user.click(screen.getAllByRole('button', { name: 'Record Payment' })[rowIndex])
  await waitFor(() => expect(dialog()).toBeTruthy())
  return dialog()
}

describe('Admin: payment processing', () => {
  it('lists residents with their oldest unpaid bill and total balance in pesos', async () => {
    server.use(...portalHandlers('admin'))
    renderRoute('/admin/payments', { role: 'admin' })
    await waitForPageToSettle()
    const main = document.querySelector('main')
    expect(main).toHaveTextContent('Juan Santos Dela CruzPurok 1')
    expect(main).toHaveTextContent('INV-202 · Due 2026-04-10')
    expect(main).toHaveTextContent('Total balance₱189.00')
    expect(main).toHaveTextContent('Total balance₱270.00')
    // Currency is always shown with the peso sign and two decimals.
    for (const amount of main.textContent.match(/₱[\d,]+(\.\d+)?/g)) expect(amount).toMatch(/^₱[\d,]+\.\d{2}$/)
    expectNoBadText()
  })

  it('opens the payment dialog on the oldest outstanding bill and explains the waterfall', async () => {
    const user = userEvent.setup()
    const modal = await openPaymentFor(user)
    expect(modal).toHaveTextContent('Invoice INV-202')
    expect(modal).toHaveTextContent('Any amount pays oldest first')
    expect(modal).toHaveTextContent('Waterfall (oldest first)')
    expect(within(modal).getByLabelText('Cash received')).toBeInTheDocument()
    expectNoBadText(modal)
  })

  it('"Pay full balance" fills the total and shows zero remaining', async () => {
    const user = userEvent.setup()
    const modal = await openPaymentFor(user)
    await user.click(within(modal).getByRole('button', { name: 'Pay full balance' }))
    expect(Number(String(within(modal).getByLabelText('Cash received').value).replace(/,/g, ''))).toBe(189)
    await waitFor(() => expect(modal).toHaveTextContent('Remaining balance₱0.00'))
  })

  it('computes change for cash above the balance', async () => {
    const user = userEvent.setup()
    const modal = await openPaymentFor(user)
    const cash = within(modal).getByLabelText('Cash received')
    await user.clear(cash)
    await user.type(cash, '200')
    await waitFor(() => expect(modal).toHaveTextContent('Change₱11.00'))
    expect(modal).toHaveTextContent('Remaining balance₱0.00')
  })

  it('shows a partial payment leaving a remaining balance', async () => {
    const user = userEvent.setup()
    const modal = await openPaymentFor(user)
    const cash = within(modal).getByLabelText('Cash received')
    await user.clear(cash)
    await user.type(cash, '89')
    await waitFor(() => expect(modal).toHaveTextContent('Remaining balance₱100.00'))
    expect(modal).toHaveTextContent('Change₱0.00')
  })

  it('reviews and submits the payment to the oldest-first allocation endpoint', async () => {
    const user = userEvent.setup()
    let posted
    const modal = await openPaymentFor(user, 0, [
      http.post('*/api/payments/allocate', async ({ request }) => {
        posted = await request.json()
        return HttpResponse.json({ success: true, message: 'Payment allocated oldest to newest.', data: { total_applied: 189, change_given: 11, changeGiven: 11, totalApplied: 189, payments: [{ id: 990, billing_id: 202, total_paid: 189, payment_date: '2026-04-15', payment_method: 'Cash', remaining_balance: 0, allocation_cash_received: 200, allocation_change_given: 11, allocation_total_applied: 189 }] } }, { status: 201 })
      }),
      http.post('*/api/payments', async ({ request }) => {
        posted = { single: await request.json() }
        return HttpResponse.json({ success: true, data: { id: 990, billing: { ...billings[1], remaining_balance: 0, status: 'Paid' } } }, { status: 201 })
      }),
    ])
    const cash = within(modal).getByLabelText('Cash received')
    await user.clear(cash)
    await user.type(cash, '200')
    await user.click(within(modal).getByRole('button', { name: 'Review payment' }))
    const confirm = await within(dialog()).findByRole('button', { name: /confirm|record payment|submit/i })
    await user.click(confirm)
    await waitFor(() => expect(posted).toBeTruthy())
    const body = posted.single ?? posted
    expect(body.paymentMethod ?? 'Cash').toBe('Cash')
    expect(Number(body.amountTendered)).toBe(200)
    expect(Number(body.totalApplied ?? body.totalPaid ?? body.amount)).toBe(189)
    expect(typeof body.idempotencyKey).toBe('string')
  })

  it('cancel closes the dialog without posting', async () => {
    const user = userEvent.setup()
    let posted = false
    const modal = await openPaymentFor(user, 0, [http.post('*/api/payments*', () => { posted = true; return HttpResponse.json({}) })])
    await user.click(within(modal).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(dialog()).toBeFalsy())
    expect(posted).toBe(false)
  })
})
