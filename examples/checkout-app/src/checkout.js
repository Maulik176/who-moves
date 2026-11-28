// Which checkout a customer gets. The flag decides; this code only reads it.
export function checkoutFor(flags) {
  return flags.isFeatureEnabled('express_checkout') ? 'express' : 'standard';
}

export function footerFor(flags) {
  return flags.isFeatureEnabled('new_footer') ? 'new' : 'classic';
}
