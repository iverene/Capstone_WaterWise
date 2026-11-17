// Accessibility / touch-target issues found by the first E2E sweep
// (2026-11-17). They are reported in docs/TEST_REPORT.md and should be fixed;
// until then they are annotated instead of failing, so that any NEW violation
// still fails the suite. Remove an entry once it is fixed.
export const KNOWN_AXE_RULES = new Set([
  'aria-prohibited-attr', // aria-label on a role-less <div> in the app header/layout
  'color-contrast', // water-700/800 text on light blue chips; 11px slate captions
  'aria-required-children', // /admin/events list markup
  'aria-required-parent', // /admin/events list markup
  'definition-list', // account-information pages: <dl> children
  'dlitem', // account-information pages: <dt>/<dd> outside <dl>
])

// Pages whose mobile layout has controls under 40px tall.
export const KNOWN_SMALL_TOUCH_TARGETS = new Set([
  '/admin/analytics',
  '/meter-reader/readings-entry',
  '/meter-reader/meter-incidents',
  '/consumer/billing-ledger',
  '/consumer/profile-details',
  '/consumer/payments',
  '/consumer/analytics',
  '/consumer/usage-metrics',
])
