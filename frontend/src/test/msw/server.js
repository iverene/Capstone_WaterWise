import { setupServer } from 'msw/node'

// Starts with no handlers: every test declares the API responses it relies
// on, and any unexpected request fails the test (onUnhandledRequest: 'error').
export const server = setupServer()
