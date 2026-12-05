// @krishalaya/sdk-js · the MOBILE client (PC-56 FOLLOW-5 S-1 · BUNDLE-1c). The phone app calls 44 of the full client's
// resources; the other ~60 (admin consoles, CMS, branding, domains, webhooks, api-keys, insights, logistics-ops, partner/gov
// realms, onboarding-governance, bulk imports, the export plane, storefront, twin, land, warehousing, returns, fintech, …) are
// web-console only. Metro does not tree-shake, so every resource module `client.ts` imports ships in the app's bytecode.
//
// This file builds ONLY the resources apps/mobile calls, and it NEVER imports './client' (nor './index'): reached through the
// `@krishalaya/sdk-js/mobile` entry (./mobile.ts), Metro bundles these resource modules and nothing else of the SDK.
// The list is derived from the code, not from a grep: apps/mobile types its client as `MobileClient`, so a call to any resource
// not listed here is a mobile tsc error (TS2339). Each field has exactly the type the full client gives it, which
// src/test/follow5-mobile-client.spec.ts proves against `KrishalayaClient` at compile time.
// The web apps and `createClient` / `KrishalayaClient` are unchanged.
import { SdkConfig, resolveConfig } from './config';
import { HttpClient, HttpMethod, RequestOptions, Envelope } from './http';
import { ListingsResource } from './resources/listings';
import { CatalogueResource } from './resources/catalogue';
import { LookupsResource } from './resources/lookups';
import { AuthResource } from './resources/auth';
import { MediaResource } from './resources/media';
import { PaymentsResource, PayoutsResource, WalletResource, AutopayResource } from './resources/payments';
import { KycResource, BankAccountsResource, AddressesResource } from './resources/identity';
import { TenancyResource } from './resources/tenancy';
import { DairyResource } from './resources/dairy';
import { SearchResource } from './resources/search';
import { RbacResource, DisputesResource, UsersResource } from './resources/admin';
import { NotificationsResource } from './resources/notifications';
import { OrdersResource } from './resources/orders';
import { ShipmentsResource } from './resources/logistics';
import { ReviewsResource } from './resources/reviews';
import { CartResource, CheckoutResource } from './resources/commerce';
import { BuyerResource } from './resources/buyer';
import { OffersResource } from './resources/offers';
import { ConversationsResource, MaskedCallsResource } from './resources/messaging';
import { AuctionsResource } from './resources/auctions';
import { LabourResource } from './resources/labour';
import { AmbassadorsResource } from './resources/ambassadors';
import { CoursesResource, EnrollmentsResource, ResourcesResource } from './resources/education';
import { LivestockResource } from './resources/livestock';
import { EquipmentResource } from './resources/equipment';
import { MarketResource, WeatherResource } from './resources/market';
import { AssistantResource } from './resources/assistant';
import { SchemesResource } from './resources/schemes';
import { SupportResource } from './resources/support';
import { ParcelsResource } from './resources/parcels';
import { PrivacyResource } from './resources/privacy';
import { OnboardingResource } from './resources/onboarding';

export class MobileClient {
  private readonly http: HttpClient;
  readonly listings: ListingsResource;
  readonly catalogue: CatalogueResource;
  readonly lookups: LookupsResource;
  readonly auth: AuthResource;
  readonly media: MediaResource;
  readonly payments: PaymentsResource;
  readonly payouts: PayoutsResource;
  readonly wallet: WalletResource;
  readonly autopay: AutopayResource;
  readonly kyc: KycResource;
  readonly bankAccounts: BankAccountsResource;
  readonly addresses: AddressesResource;
  readonly notifications: NotificationsResource;
  readonly orders: OrdersResource;
  readonly shipments: ShipmentsResource;
  readonly reviews: ReviewsResource;
  readonly cart: CartResource;
  readonly checkout: CheckoutResource;
  readonly buyer: BuyerResource;
  readonly offers: OffersResource;
  readonly conversations: ConversationsResource;
  readonly maskedCalls: MaskedCallsResource;
  readonly auctions: AuctionsResource;
  readonly labour: LabourResource;
  readonly ambassadors: AmbassadorsResource;
  readonly courses: CoursesResource;
  readonly enrollments: EnrollmentsResource;
  readonly resources: ResourcesResource;
  readonly livestock: LivestockResource;
  readonly equipment: EquipmentResource;
  readonly tenancy: TenancyResource;
  readonly dairy: DairyResource;
  readonly search: SearchResource;
  readonly rbac: RbacResource;
  readonly disputes: DisputesResource;
  readonly users: UsersResource;
  readonly market: MarketResource;
  readonly weather: WeatherResource;
  readonly assistant: AssistantResource;
  readonly schemes: SchemesResource;
  readonly support: SupportResource;
  readonly parcels: ParcelsResource;
  readonly privacy: PrivacyResource;
  readonly onboarding: OnboardingResource;

  constructor(config: SdkConfig) {
    this.http = new HttpClient(resolveConfig(config));
    this.listings = new ListingsResource(this.http);
    this.catalogue = new CatalogueResource(this.http);
    this.lookups = new LookupsResource(this.http);
    this.auth = new AuthResource(this.http);
    this.media = new MediaResource(this.http);
    this.payments = new PaymentsResource(this.http);
    this.payouts = new PayoutsResource(this.http);
    this.wallet = new WalletResource(this.http);
    this.autopay = new AutopayResource(this.http);
    this.kyc = new KycResource(this.http);
    this.bankAccounts = new BankAccountsResource(this.http);
    this.addresses = new AddressesResource(this.http);
    this.notifications = new NotificationsResource(this.http);
    this.orders = new OrdersResource(this.http);
    this.shipments = new ShipmentsResource(this.http);
    this.reviews = new ReviewsResource(this.http);
    this.cart = new CartResource(this.http);
    this.checkout = new CheckoutResource(this.http);
    this.buyer = new BuyerResource(this.http);
    this.offers = new OffersResource(this.http);
    this.conversations = new ConversationsResource(this.http);
    this.maskedCalls = new MaskedCallsResource(this.http);
    this.auctions = new AuctionsResource(this.http);
    this.labour = new LabourResource(this.http);
    this.ambassadors = new AmbassadorsResource(this.http);
    this.courses = new CoursesResource(this.http);
    this.enrollments = new EnrollmentsResource(this.http);
    this.resources = new ResourcesResource(this.http);
    this.livestock = new LivestockResource(this.http);
    this.equipment = new EquipmentResource(this.http);
    this.tenancy = new TenancyResource(this.http);
    this.dairy = new DairyResource(this.http);
    this.search = new SearchResource(this.http);
    this.rbac = new RbacResource(this.http);
    this.disputes = new DisputesResource(this.http);
    this.users = new UsersResource(this.http);
    this.market = new MarketResource(this.http);
    this.weather = new WeatherResource(this.http);
    this.assistant = new AssistantResource(this.http);
    this.schemes = new SchemesResource(this.http);
    this.support = new SupportResource(this.http);
    this.parcels = new ParcelsResource(this.http);
    this.privacy = new PrivacyResource(this.http);
    this.onboarding = new OnboardingResource(this.http);
  }
  /** Escape hatch for endpoints without a dedicated resource method yet. Same envelope + resilience as the full client. */
  request<T>(method: HttpMethod, path: string, opts?: RequestOptions): Promise<Envelope<T>> {
    return this.http.request<T>(method, path, opts);
  }
}
export function createMobileClient(config: SdkConfig): MobileClient { return new MobileClient(config); }
