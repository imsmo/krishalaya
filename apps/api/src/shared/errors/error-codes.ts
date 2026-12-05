// shared/errors/error-codes.ts
// Central registry of stable machine error codes. Clients/i18n map off these,
// so codes are append-only and never renamed once shipped.
export const ErrorCodes = {
  // generic HTTP-shaped (see shared/errors/app-error.ts)
  BAD_REQUEST: 'BAD_REQUEST',
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  TOO_MANY_REQUESTS: 'TOO_MANY_REQUESTS',
  QUOTA_EXCEEDED: 'QUOTA_EXCEEDED',
  INTERNAL: 'INTERNAL',
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
  // listings domain
  LISTING_NOT_FOUND: 'LISTING_NOT_FOUND',
  LISTING_ILLEGAL_TRANSITION: 'LISTING_ILLEGAL_TRANSITION',
  LISTING_INSUFFICIENT_STOCK: 'LISTING_INSUFFICIENT_STOCK',
  LISTING_INVALID_PRICE: 'LISTING_INVALID_PRICE',
  LISTING_CONCURRENCY_CONFLICT: 'LISTING_CONCURRENCY_CONFLICT',
  LISTING_NOT_EDITABLE: 'LISTING_NOT_EDITABLE',
  // PC-56 STORE-2b · the cart and checkout refusals, each named (orders/domain/orders.errors.ts; orders/storefront-cart.guard.ts)
  LISTING_NOT_PURCHASABLE: 'LISTING_NOT_PURCHASABLE',
  BELOW_MIN_ORDER: 'BELOW_MIN_ORDER',
  PRICE_CHANGED: 'PRICE_CHANGED',
  LICENCE_REQUIRED: 'LICENCE_REQUIRED',
  BANNED_IN_REGION: 'BANNED_IN_REGION',
  WRONG_STORE: 'WRONG_STORE',
  STOREFRONT_CART_OFF: 'STOREFRONT_CART_OFF',
  // PC-56 FOLLOW-4 M-1 · a minor-unit amount that cannot be handed to a provider as an exact JSON integer (shared/utils/money.ts)
  MINOR_UNITS_UNSAFE: 'MINOR_UNITS_UNSAFE',
} as const;
export type ErrorCode = typeof ErrorCodes[keyof typeof ErrorCodes];
