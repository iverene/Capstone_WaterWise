import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { MemoryRouter } from 'react-router'
import Modal from '../Modal.jsx'
import { isAnyModalOpen, subscribeToModalStack } from '../modalStack.js'
import Table from '../Table.jsx'
import Search from '../Search.jsx'
import Dropdown from '../Dropdown.jsx'
import DiscardChangesDialog from '../DiscardChangesDialog.jsx'
import LogoutConfirmationModal from '../LogoutConfirmationModal.jsx'
import ErrorBoundary from '../ErrorBoundary.jsx'
import { ToastProvider, useToast } from '../Toast.jsx'
import { expectNoBadText } from '../../test/renderApp.jsx'

describe('Modal', () => {
  function Harness({ dismissible = true, closeOnOverlay = true, onClose = () => {} }) {
    const [open, setOpen] = useState(true)
    return (
      <>
        <button type="button">outside</button>
        <Modal
          closeOnOverlay={closeOnOverlay}
          description="Modal description"
          dismissible={dismissible}
          isOpen={open}
          onClose={() => { onClose(); setOpen(false) }}
          title="Confirm action"
        >
          <button type="button">first</button>
          <button type="button">last</button>
        </Modal>
      </>
    )
  }

  it('renders an accessible dialog named by its title and shows the description', () => {
    render(<Harness />)
    const dialog = screen.getByRole('dialog', { name: 'Confirm action' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(within(dialog).getByText('Modal description')).toBeInTheDocument()
  })

  it.todo('links the description with aria-describedby — A11Y: Modal.jsx renders `description` without aria-describedby, so screen readers skip it')

  it('closes on Escape and via the close button', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(<Harness onClose={onClose} />)
    await user.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('close button has an accessible name', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByRole('button', { name: 'Close modal' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('ignores Escape when not dismissible', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(<Harness dismissible={false} onClose={onClose} />)
    await user.keyboard('{Escape}')
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('keeps keyboard focus inside the dialog (focus trap)', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    const dialog = screen.getByRole('dialog')
    for (let i = 0; i < 6; i += 1) {
      await user.tab()
      expect(dialog.contains(document.activeElement)).toBe(true)
    }
  })

  it('registers with the modal stack and locks body scroll while open', async () => {
    const changes = []
    const unsubscribe = subscribeToModalStack((open) => changes.push(open))
    const { unmount } = render(<Harness />)
    expect(isAnyModalOpen()).toBe(true)
    expect(document.body.style.overflow).toBe('hidden')
    unmount()
    expect(isAnyModalOpen()).toBe(false)
    expect(document.body.style.overflow).not.toBe('hidden')
    unsubscribe()
    expect(changes).toContain(true)
  })
})

describe('Table', () => {
  const columns = [{ key: 'name', label: 'Name' }, { key: 'amount', label: 'Amount' }]
  const renderRow = (row) => (
    <>
      <td>{row.name}</td>
      <td>{row.amount}</td>
    </>
  )
  const rows = Array.from({ length: 23 }, (_, i) => ({ id: i + 1, name: `Resident ${i + 1}`, amount: `₱${(i + 1) * 10}.00` }))

  it('renders headers and rows', () => {
    render(<Table ariaLabel="Residents" columns={columns} data={rows.slice(0, 3)} getRowKey={(r) => r.id} renderRow={renderRow} />)
    const table = screen.getByRole('table', { name: 'Residents' })
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(expect.arrayContaining(['Name', 'Amount']))
    expect(within(table).getByText('Resident 2')).toBeInTheDocument()
    expectNoBadText(table)
  })

  it('shows the empty state title and description', () => {
    render(<Table ariaLabel="Residents" columns={columns} data={[]} renderRow={renderRow} emptyDescription="Add a resident to begin." emptyTitle="No residents yet" />)
    expect(screen.getByText('No residents yet')).toBeInTheDocument()
    expect(screen.getByText('Add a resident to begin.')).toBeInTheDocument()
  })

  it('paginates long lists', async () => {
    const user = userEvent.setup()
    render(<Table ariaLabel="Residents" columns={columns} data={rows} getRowKey={(r) => r.id} pageSize={10} renderRow={renderRow} />)
    expect(screen.getByText('Resident 1')).toBeInTheDocument()
    expect(screen.queryByText('Resident 11')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Next page' }))
    expect(screen.getByText('Resident 11')).toBeInTheDocument()
    expect(screen.queryByText('Resident 1')).toBeNull()
  })
})

describe('Search', () => {
  it('reports typed values and has an accessible label', async () => {
    const user = userEvent.setup()
    const onValueChange = vi.fn()
    function Harness() {
      const [v, setV] = useState('')
      return <Search ariaLabel="Search residents" onValueChange={(x) => { onValueChange(x); setV(x) }} value={v} />
    }
    render(<Harness />)
    await user.type(screen.getByLabelText('Search residents'), 'juan')
    expect(onValueChange).toHaveBeenLastCalledWith('juan')
  })
})

describe('Dropdown', () => {
  it('opens, lists options and selects one by keyboard or click', async () => {
    const user = userEvent.setup()
    const onValueChange = vi.fn()
    render(<Dropdown ariaLabel="Purok" onValueChange={onValueChange} options={[{ label: 'Purok 1', value: '1' }, { label: 'Purok 2', value: '2' }]} value="" />)
    await user.click(screen.getByRole('button', { name: /Purok/ }) ?? screen.getByRole('combobox'))
    await user.click(await screen.findByRole('option', { name: 'Purok 2' }))
    expect(onValueChange).toHaveBeenCalledWith('2')
  })
})

describe('confirmation dialogs', () => {
  it('DiscardChangesDialog calls discard / keep editing', async () => {
    const user = userEvent.setup()
    const onDiscard = vi.fn()
    const onKeepEditing = vi.fn()
    render(<DiscardChangesDialog isOpen onDiscard={onDiscard} onKeepEditing={onKeepEditing} />)
    expect(screen.getByRole('dialog', { name: 'Discard changes?' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onKeepEditing).toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Discard changes' }))
    expect(onDiscard).toHaveBeenCalled()
  })

  it('LogoutConfirmationModal confirms, cancels, and disables while signing out', async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn()
    const onCancel = vi.fn()
    const { rerender } = render(<LogoutConfirmationModal isOpen onCancel={onCancel} onConfirm={onConfirm} />)
    await user.click(screen.getByRole('button', { name: /log ?out|sign out/i }))
    expect(onConfirm).toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: /cancel|stay/i }))
    expect(onCancel).toHaveBeenCalled()
    rerender(<LogoutConfirmationModal isOpen isSigningOut onCancel={onCancel} onConfirm={onConfirm} />)
    expect(screen.getByRole('button', { name: /signing out|log ?out|sign out/i })).toBeDisabled()
  })
})

describe('ErrorBoundary', () => {
  it('shows a recoverable error panel instead of a blank page', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    function Boom() {
      throw new Error('kaboom')
    }
    render(
      <MemoryRouter>
        <ErrorBoundary>
          <Boom />
        </ErrorBoundary>
      </MemoryRouter>,
    )
    expect(screen.getByRole('alert')).toHaveTextContent('This page could not be displayed')
    expect(screen.getByRole('alert')).toHaveTextContent('kaboom')
  })
})

describe('Toast', () => {
  function Trigger({ fire }) {
    const toast = useToast()
    return <button onClick={() => fire(toast)} type="button">fire</button>
  }

  it('announces success and error toasts in the notifications region', async () => {
    const user = userEvent.setup()
    render(
      <ToastProvider>
        <Trigger fire={(t) => { t.success('Saved', 'Reading recorded.'); t.error('Failed', 'Try again.') }} />
      </ToastProvider>,
    )
    await user.click(screen.getByRole('button', { name: 'fire' }))
    expect(await screen.findByText('Reading recorded.')).toBeInTheDocument()
    expect(screen.getByText('Try again.')).toBeInTheDocument()
    const region = screen.getByLabelText('System notifications')
    expect(region).toHaveTextContent('Saved')
    expect(region).toHaveTextContent('Failed')
  })
})
