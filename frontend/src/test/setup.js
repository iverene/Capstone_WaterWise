import '@testing-library/jest-dom/vitest'
import 'fake-indexeddb/auto'
import { cleanup } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, vi } from 'vitest'
import { server } from './msw/server.js'

// ---- Browser APIs jsdom does not implement -------------------------------
class ResizeObserverStub {
  constructor(callback) {
    this.callback = callback
  }
  observe(target) {
    // Recharts' ResponsiveContainer needs a non-zero size to render charts.
    this.callback([{ target, contentRect: { width: 800, height: 400 } }], this)
  }
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver = ResizeObserverStub

class IntersectionObserverStub {
  static instances = []
  constructor(callback, options) {
    this.callback = callback
    this.options = options
    this.targets = new Set()
    IntersectionObserverStub.instances.push(this)
  }
  observe(target) { this.targets.add(target) }
  unobserve(target) { this.targets.delete(target) }
  disconnect() { this.targets.clear() }
  takeRecords() { return [] }
  /** Test helper: report every observed target as visible. */
  trigger(isIntersecting = true) {
    this.callback([...this.targets].map((target) => ({ target, isIntersecting, intersectionRatio: isIntersecting ? 1 : 0 })), this)
  }
}
globalThis.IntersectionObserver = IntersectionObserverStub

if (!window.matchMedia) {
  window.matchMedia = (query) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })
}
window.scrollTo = () => {}
Element.prototype.scrollIntoView = Element.prototype.scrollIntoView || function scrollIntoView() {}
if (!globalThis.EventSource) {
  globalThis.EventSource = class {
    constructor(url) { this.url = url; this.readyState = 0 }
    addEventListener() {}
    removeEventListener() {}
    close() { this.readyState = 2 }
  }
}
if (!URL.createObjectURL) URL.createObjectURL = () => 'blob:mock'
if (!URL.revokeObjectURL) URL.revokeObjectURL = () => {}

// Recharts measures SVG text; jsdom returns zeros which is fine, but
// getBBox must exist.
if (!SVGElement.prototype.getBBox) {
  SVGElement.prototype.getBBox = () => ({ x: 0, y: 0, width: 0, height: 0 })
}

// ---- Network: every request must be handled by MSW -----------------------
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
afterEach(() => {
  server.resetHandlers()
  cleanup()
  sessionStorage.clear()
  localStorage.clear()
  vi.useRealTimers()
})
afterAll(() => server.close())
