// @krishalaya/sdk-js/mobile · the MOBILE entry (PC-56 FOLLOW-5 S-1 · BUNDLE-1c). apps/mobile imports the SDK ONLY from here.
//
// It exports the mobile client (./mobile-client.ts — the 44 resources the app calls), the error classes, and TYPES. It never
// imports './client' or './index', so Metro (which does not tree-shake) bundles only the resource modules the mobile client
// builds, not the ~60 web-console ones. Every other export below is `export type`, erased from the JavaScript, so it costs
// nothing at runtime. The web apps keep using the package root (`createClient`, `KrishalayaClient`), which is unchanged.
export { MobileClient, createMobileClient } from './mobile-client';
export type { SdkConfig } from './config';
export { SdkError, SdkNetworkError, SdkTimeoutError } from './errors';
export type { HttpMethod, RequestOptions, Envelope } from './http';
export type * from './types';
// the types the mobile resource modules declare themselves (types only — no module below is loaded at runtime by these lines)
export type * from './resources/listings';
export type * from './resources/catalogue';
export type * from './resources/orders';
export type * from './resources/offers';
export type * from './resources/labour';
export type * from './resources/auctions';
export type * from './resources/livestock';
export type * from './resources/equipment';
export type * from './resources/logistics';
