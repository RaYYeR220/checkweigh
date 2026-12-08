/**
 * Payment terms MandateRegistry fixes for every hold (v2). A PaymentInfo is accepted only if each field equals
 * what these constants, the cart and the mandate give — see `MandateRegistry.paymentInfoFor`.
 */

/** Checkweigh fee on every capture, in basis points: PaymentInfo.minFeeBps = maxFeeBps = FEE_BPS. */
export const FEE_BPS = 50;
/** @deprecated the fee is fixed; use FEE_BPS */
export const MAX_FEE_BPS = FEE_BPS;
/** Longest a cart may set its delivery date ahead of the time it is presented (seconds). */
export const MAX_LEAD = 30 * 86_400;
/** Longest acceptance window an open mandate may set (seconds). */
export const MAX_ACCEPTANCE_WINDOW = 30 * 86_400;
/** After the acceptance window, how long the supplier still has to capture (seconds). */
export const CAPTURE_GRACE = 2 * 86_400;
/** After the capture deadline, how long refunds stay possible (seconds). */
export const REFUND_WINDOW = 7 * 86_400;

/** PaymentInfo.authorizationExpiry for a cart under a mandate. */
export const captureDeadlineFor = (deliverBy: number, acceptanceWindow: number) =>
  deliverBy + acceptanceWindow + CAPTURE_GRACE;

/** PaymentInfo.refundExpiry for a cart under a mandate. */
export const refundDeadlineFor = (deliverBy: number, acceptanceWindow: number) =>
  captureDeadlineFor(deliverBy, acceptanceWindow) + REFUND_WINDOW;
