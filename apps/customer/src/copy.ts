// Customer-facing copy, shared by the filing confirmation and the tracking page.

// Friendly next step shown on the confirmation screen, per outcome status.
export const NEXT_STEPS: Record<string, string> = {
  FAST_TRACK_APPROVED:
    'Great news — your claim qualified for fast track. The garage can get started right away, and the payout is already estimated.',
  DOCS_PENDING:
    'Just tick off the missing documents shown above — the moment they are in, we move your claim forward automatically.',
  MANUAL_REVIEW:
    'A claims expert is already reviewing your claim. Every update will show up here — no phone calls needed.',
  SENIOR_REVIEW:
    'Your claim is with our senior team for a careful look. We will keep you posted at every step.',
  CUSTOMER_CONFIRMATION_PENDING:
    'Quick heads-up: claiming might not be worth it for you this time (no-claim bonus). Take a look at the numbers and decide.',
}

// The customer's "what do I do now?" line on the tracking page.
export function nextActionFor(status: string, missingDocuments: string[]): string {
  if (status === 'DOCS_PENDING') {
    if (missingDocuments.length) {
      return `Send us: ${missingDocuments.join(', ').replaceAll('_', ' ')} — the moment they're in, we move your claim forward automatically.`
    }
    return 'Send the documents our team listed — the moment they are in, we move your claim forward automatically.'
  }
  const map: Record<string, string> = {
    FAST_TRACK_APPROVED: 'Nothing to do — approved! The garage can start repairs right away.',
    MANUAL_REVIEW:
      'Our claims expert is reviewing your claim right now. Nothing needed from you — updates land here automatically.',
    SENIOR_REVIEW: 'Your claim is with our senior team for a careful look. Sit tight — every update lands here.',
    CUSTOMER_CONFIRMATION_PENDING:
      'Your call: check the payout against your no-claim bonus below and tell us if you want to go ahead.',
    APPROVED: 'Approved 🎉 Your payout is on its way to your bank account.',
    SETTLED: 'All done — this claim is settled. Thanks for claiming with ClaimDesk!',
    REJECT_RECOMMENDED: 'Our team is finalising the decision and will reach out to you personally.',
    REJECTED: 'Our team has completed the review and will reach out to you personally with the details.',
    AUTO_CLOSED:
      'This claim was closed automatically after reminders went unanswered. File a new claim any time — we are here.',
  }
  return map[status] ?? 'We are on it — every update will appear here automatically.'
}
