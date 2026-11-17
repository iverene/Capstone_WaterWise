import { describe, expect, it } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { server } from '../../test/msw/server.js'
import { portalHandlers } from '../../test/handlers.js'
import { expectNoBadText, renderRoute, waitForPageToSettle } from '../../test/renderApp.jsx'

async function openResident(user, name = /Juan Santos Dela Cruz/) {
  server.use(...portalHandlers('meter-reader'))
  renderRoute('/meter-reader/readings-entry', { role: 'meter-reader' })
  await waitForPageToSettle()
  await user.click((await screen.findAllByRole('button', { name }))[0])
  return screen.findByLabelText('Current reading')
}

describe('Meter reader: record a reading', () => {
  it('lists residents ready to record with their latest reading', async () => {
    server.use(...portalHandlers('meter-reader'))
    renderRoute('/meter-reader/readings-entry', { role: 'meter-reader' })
    await waitForPageToSettle()
    expect(screen.getByText('Step 1 of 3')).toBeInTheDocument()
    const juan = (await screen.findAllByRole('button', { name: /Juan Santos Dela Cruz/ }))[0]
    expect(juan).toHaveTextContent('Ready to record')
    expect(juan).toHaveTextContent('Latest: 130 m³ on 2026-03-05')
    expectNoBadText()
  })

  it('previews consumption and the tiered bill, then records it', async () => {
    const user = userEvent.setup()
    let posted
    server.use(http.post('*/api/consumption/readings', async ({ request }) => {
      posted = await request.json()
      return HttpResponse.json({ success: true, message: 'Meter reading created and monthly billing generated.', data: { id: 900, consumer_id: 10, previous_reading: 130, present_reading: 145, consumption: 15, reading_date: '2026-04-05', billing: { id: 950, total_bill: 440, due_date: '2026-05-10' } } }, { status: 201 })
    }))
    const input = await openResident(user)
    expect(screen.getByText('Step 2 of 3')).toBeInTheDocument()

    await user.type(input, '145')
    await user.click(screen.getByRole('button', { name: 'Review reading' }))

    expect(await screen.findByText('Step 3 of 3')).toBeInTheDocument()
    const summary = screen.getByText('Step 3 of 3').closest('section, aside, form, [role=dialog]') ?? document.body
    expect(summary).toHaveTextContent('Previous reading130 m³')
    expect(summary).toHaveTextContent('Current reading145 m³')
    expect(summary).toHaveTextContent('Water consumed15 m³')
    const breakdown = screen.getByRole('region', { name: 'Estimated bill breakdown' })
    expect(within(breakdown).getByText('Minimum (5 m³)')).toBeInTheDocument()
    expect(within(breakdown).getByText('Excess 6-15 (10 × ₱17)')).toBeInTheDocument()
    expect(breakdown).toHaveTextContent('Total bill₱440.00')
    expectNoBadText()

    await user.click(screen.getByRole('button', { name: 'Confirm and record' }))
    await waitFor(() => expect(posted).toBeTruthy())
    expect(posted).toMatchObject({ consumerId: 10, presentReading: 145 })
    expect(typeof posted.idempotencyKey).toBe('string')
    expect(posted.idempotencyKey.length).toBeGreaterThan(0)
  })

  it('blocks a reading lower than the previous one before review', async () => {
    const user = userEvent.setup()
    let posted = false
    server.use(http.post('*/api/consumption/readings', () => { posted = true; return HttpResponse.json({}) }))
    const input = await openResident(user)
    await user.type(input, '120')
    await user.click(screen.getByRole('button', { name: 'Review reading' }))
    expect(screen.queryByText('Step 3 of 3')).toBeNull()
    expect(screen.getAllByText(/lower|less than|below|meter (was )?(changed|replaced)/i).length).toBeGreaterThan(0)
    expect(posted).toBe(false)
  })

  it('shows the server message when the month already has a reading', async () => {
    const user = userEvent.setup()
    server.use(http.post('*/api/consumption/readings', () => HttpResponse.json({ success: false, message: 'This consumer already has a reading for this month.' }, { status: 409 })))
    const input = await openResident(user)
    await user.type(input, '145')
    await user.click(screen.getByRole('button', { name: 'Review reading' }))
    await user.click(await screen.findByRole('button', { name: 'Confirm and record' }))
    expect((await screen.findAllByText(/already has a reading for this month/)).length).toBeGreaterThan(0)
  })

  it('cancel returns to the resident list without recording', async () => {
    const user = userEvent.setup()
    await openResident(user)
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(await screen.findByText('Step 1 of 3')).toBeInTheDocument()
  })

  it('filters residents by search text', async () => {
    const user = userEvent.setup()
    server.use(...portalHandlers('meter-reader'))
    renderRoute('/meter-reader/readings-entry', { role: 'meter-reader' })
    await waitForPageToSettle()
    const search = screen.getAllByRole('searchbox', { name: /Search residents/ }).at(-1) ?? screen.getAllByLabelText(/Search residents by name/).at(-1)
    await user.type(search, 'maria')
    await waitFor(() => expect(screen.queryAllByRole('button', { name: /Juan Santos Dela Cruz/ })).toHaveLength(0))
    expect(screen.getAllByRole('button', { name: /Maria Reyes/ }).length).toBeGreaterThan(0)
  })
})
