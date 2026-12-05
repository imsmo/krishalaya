// @krishalaya/sdk-js · the client facade. Compose once per request context (SSR: a fresh client with the
// request's token; browser: one client reading the in-memory token). Resource clients hang off it.
import { SdkConfig, resolveConfig } from './config';
import { HttpClient, HttpMethod, RequestOptions, Envelope } from './http';
import { ListingsResource } from './resources/listings';
import { CatalogueResource } from './resources/catalogue';
import { LookupsResource } from './resources/lookups';
import { TraceabilityResource } from './resources/traceability';
import { CertificatesResource } from './resources/certificates';
import { AuthResource } from './resources/auth';
import { MediaResource } from './resources/media';
import { PaymentsResource, PayoutsResource, WalletResource, OrgWalletResource, PayoutConsoleResource, SettlementsResource, AutopayResource } from './resources/payments';
import { KycResource, KycDeskResource, BankAccountsResource, AddressesResource } from './resources/identity';
import { TenancyResource, ConsoleHomeResource } from './resources/tenancy';
import { DairyResource } from './resources/dairy';
import { GroupLotsResource } from './resources/group-lots';
import { AuditResource } from './resources/audit';
import { AuditorResource } from './resources/auditor';
import { EsgResource } from './resources/esg';
import { AiReviewResource } from './resources/ai-review';
import { SearchResource } from './resources/search';
import { TenantConfigResource } from './resources/tenant-config';
import { IntegrationsResource } from './resources/integrations';
import { WebhooksResource } from './resources/webhooks';
import { ApiKeysResource } from './resources/api-keys';
import { OrgSettingsResource } from './resources/org-settings';   // PC-56 TENANT-13b
import { BrandingResource } from './resources/branding';   // PC-56 TENANT-13d
import { DomainsResource } from './resources/domains';     // PC-56 TENANT-13d
import { DesksResource } from './resources/desks';
import { TeamResource, MeSecurityResource } from './resources/team';   // PC-56 TENANT-SW-c                 // PC-56 TENANT-13b
import { OrgOnboardingResource, SetupCallsResource, AgmPacksResource, RegisterImportsResource } from './resources/onboarding-governance';   // PC-56 TENANT-SW-d
import { RbacResource, DisputesResource, UsersResource, RefundApprovalsResource } from './resources/admin';
import { NotificationsResource } from './resources/notifications';
import { CmsResource } from './resources/cms';
import { OrdersResource } from './resources/orders';
import { ShipmentsResource, FleetResource, RoutesResource, FreightResource, LogisticsDeskResource } from './resources/logistics';
import { CarriersResource, PickupSlotsResource, VillageRunResource, ColdChainResource } from './resources/logistics-ops';   // PC-56 TENANT-SW-e
import { InsightsResource, ReportsResource, StudioInsightsResource } from './resources/insights';   // PC-56 TENANT-SW-f
import { ReviewsResource } from './resources/reviews';
import { CartResource, CheckoutResource } from './resources/commerce';
import { BuyerResource } from './resources/buyer';
import { OffersResource } from './resources/offers';
import { ConversationsResource, MaskedCallsResource } from './resources/messaging';
import { AuctionsResource } from './resources/auctions';
import { LabourResource } from './resources/labour';
import { AmbassadorsResource } from './resources/ambassadors';
import { CoursesResource, EnrollmentsResource, ResourcesResource, LiveStudioResource, LiveClassesResource, InstructorsResource, InstructorEarningsResource } from './resources/education';
import { MembershipsResource } from './resources/memberships';
import { PromotionsResource } from './resources/promotions';
import { RequirementsResource, ResponsesResource } from './resources/requirements';
import { WarehousingResource } from './resources/warehousing';
import { LivestockResource } from './resources/livestock';
import { ReturnsResource } from './resources/returns';
import { FintechResource, InsuranceAuthoringResource } from './resources/fintech';
import { PartnerApiResource } from './resources/partner-api';
import { PartnerResource } from './resources/partner';   // PC-56 PARTNER-0
import { GovResource } from './resources/gov';   // PC-56 GOV-0
import { EquipmentResource } from './resources/equipment';
import { MarketResource, WeatherResource } from './resources/market';
import { AssistantResource } from './resources/assistant';
import { SchemesResource } from './resources/schemes';
import { SupportResource } from './resources/support';
import { ParcelsResource } from './resources/parcels';
import { CropSeasonsResource, SoilTestsResource } from './resources/land';
import { TwinResource } from './resources/twin';
import { PrivacyResource } from './resources/privacy';
import { OnboardingResource } from './resources/onboarding';
import { StorefrontResource } from './resources/storefront';   // PC-56 STORE-1a
import { MembersResource } from './resources/members';
import { BulkImportsResource } from './resources/bulk-imports';
import { ExportsPlaneResource } from './resources/exports-plane';

export class KrishalayaClient {
  private readonly http: HttpClient;
  readonly listings: ListingsResource;
  readonly catalogue: CatalogueResource;
  readonly lookups: LookupsResource;
  readonly traceability: TraceabilityResource;
  /** PC-56 STORE-5b · D1: the public certificate page's reads */
  readonly certificates: CertificatesResource;
  readonly auth: AuthResource;
  readonly media: MediaResource;
  readonly payments: PaymentsResource;
  readonly payouts: PayoutsResource;
  readonly wallet: WalletResource;
  /** PC-56 TENANT-4a: the ORGANISATION's wallet (W143/W144) — the tenant's own book, not the caller's. */
  readonly orgWallet: OrgWalletResource;
  /** PC-56 TENANT-4b: the ORGANISATION's payout queue + batch approval (W145/W146). */
  readonly payoutConsole: PayoutConsoleResource;
  /** PC-56 TENANT-4c: settlement cycles + statements (W147/W148). */
  readonly settlements: SettlementsResource;
  readonly autopay: AutopayResource;
  readonly kyc: KycResource;
  /** PC-56 FOLLOW-1e (F-13): the KYC desks — `kycDesk.bankChecks` (list · reveal · approve · reject). */
  readonly kycDesk: KycDeskResource;
  readonly bankAccounts: BankAccountsResource;
  readonly notifications: NotificationsResource;
  readonly orders: OrdersResource;
  readonly shipments: ShipmentsResource;
  /** PC-56 TENANT-5b · W229's fleet register (vehicles + carriers). */
  readonly fleet: FleetResource;
  /** PC-56 TENANT-5b · W231's recurring runs. */
  readonly routes: RoutesResource;
  /** PC-56 TENANT-5c · W241/W242's freight desk — tables 0070 built and no code had ever touched. */
  readonly freight: FreightResource;
  /** PC-56 TENANT-5d · W225's overview + W244's insights (reads only; every figure is a verdict). */
  readonly logisticsDesk: LogisticsDeskResource;
  // PC-56 TENANT-SW-e · carriers, pickup-slot proposals, Village Run, cold chain
  readonly carriers: CarriersResource;
  readonly pickupSlots: PickupSlotsResource;
  readonly villageRun: VillageRunResource;
  readonly coldChain: ColdChainResource;
  /** PC-56 TENANT-SW-f · W193–W196 insights, the report builder, W417 learner insights. */
  readonly insights: InsightsResource;
  readonly reports: ReportsResource;
  readonly studioInsights: StudioInsightsResource;
  readonly reviews: ReviewsResource;
  readonly addresses: AddressesResource;
  readonly cart: CartResource;
  readonly buyer: BuyerResource;
  readonly checkout: CheckoutResource;
  readonly offers: OffersResource;
  readonly conversations: ConversationsResource;
  readonly maskedCalls: MaskedCallsResource;
  readonly auctions: AuctionsResource;
  readonly labour: LabourResource;
  readonly ambassadors: AmbassadorsResource;
  readonly courses: CoursesResource;
  readonly enrollments: EnrollmentsResource;
  readonly liveStudio: LiveStudioResource;
  /** PC-56 TENANT-7c · the live class (W414 · W415). */
  readonly liveClasses: LiveClassesResource;
  /** PC-56 TENANT-7d · the instructor (W410 · W419 + chains). */
  readonly instructors: InstructorsResource;
  /** PC-56 TENANT-7d-money · W418 — the instructor's earnings over the royalty ledger. */
  readonly instructorEarnings: InstructorEarningsResource;
  readonly memberships: MembershipsResource;
  readonly promotions: PromotionsResource;
  readonly requirements: RequirementsResource;
  /** PC-56 TENANT-11d · `/v1/responses` — shortlist / accept (by quantity) / reject one quote, or a pooled quote as a whole. */
  readonly responses: ResponsesResource;
  readonly warehousing: WarehousingResource;
  readonly livestock: LivestockResource;
  readonly returns: ReturnsResource;
  readonly fintech: FintechResource;
  /** PC-55 A10 — the partner (bank/NBFC/insurer) machine-to-machine realm; API-key authenticated, read-only. */
  readonly partnerApi: PartnerApiResource;
  /** PC-56 PARTNER-0 — the partner CONSOLE realm (`/v1/partner/*`): sign-in to a partner organisation, its team, the consent-gated applications. */
  readonly partner: PartnerResource;
  /** PC-56 GOV-0 — the GOVERNMENT console realm (`/v1/gov/*`): sign-in to an authority (phone code + authenticator), its people, the recorded read. */
  readonly gov: GovResource;
  readonly insuranceAuthoring: InsuranceAuthoringResource;
  readonly equipment: EquipmentResource;
  readonly tenancy: TenancyResource;
  readonly dairy: DairyResource;
  readonly groupLots: GroupLotsResource;
  readonly audit: AuditResource;
  /** PC-56 TENANT-9c · the auditor realm (W200/W201/W436/W437/W2498). */
  readonly auditor: AuditorResource;
  /** PC-56 TENANT-9d · ESG (W423/W424/W2598–W2604) — a figure only where a published method meets a recorded fact. */
  readonly esg: EsgResource;
  readonly aiReview: AiReviewResource;
  readonly search: SearchResource;
  readonly tenantConfig: TenantConfigResource;
  readonly integrations: IntegrationsResource;
  readonly webhooks: WebhooksResource;
  /** PC-56 TENANT-13c — tenant API keys (W190). */
  readonly apiKeys: ApiKeysResource;
  /** PC-56 TENANT-13b · W186 organisation settings: the registry, ordinary writes, maker-checker proposals, history, languages. */
  readonly orgSettings: OrgSettingsResource;
  /** PC-56 TENANT-13d · W191 white-label branding (draft, contrast, publish with a checker, history). */
  readonly branding: BrandingResource;
  /** PC-56 TENANT-13d · W192 domains (included subdomain, custom claims, proposals). */
  readonly domains: DomainsResource;
  /** PC-56 TENANT-13b · W185 desks: the board, proposals (a second tenant_admin confirms), members. */
  readonly desks: DesksResource;
  /** PC-56 TENANT-SW-c · W183 / W184 the team: seats, staff, maker-checker pairs, invites, conflicts. */
  readonly team: TeamResource;
  /** PC-56 TENANT-SW-c · `/me/security`: the signed-in person's own 2FA and conflict declarations. */
  readonly meSecurity: MeSecurityResource;
  /** PC-56 TENANT-SW-d · W114 signup step 2 (the organisation profile, save-and-exit, the GSTIN state advisory). */
  readonly orgOnboarding: OrgOnboardingResource;
  /** PC-56 TENANT-SW-d · W2619 "Book a setup call (free)" — one open request per organisation. */
  readonly setupCalls: SetupCallsResource;
  /** PC-56 TENANT-SW-d · W199 the AGM pack (facts + methods, maker-checker, immutable, addendum, public verify). */
  readonly agmPacks: AgmPacksResource;
  /** PC-56 TENANT-SW-d · W2626 the share-register import (consent evidence + a second administrator). */
  readonly registerImports: RegisterImportsResource;
  readonly rbac: RbacResource;
  readonly disputes: DisputesResource;
  /** PC-56 TENANT-3b: the refund maker-checker plane (propose → decide → applied by the refund itself). */
  readonly refundApprovals: RefundApprovalsResource;
  readonly users: UsersResource;
  /** PC-56 TENANT-1b · the PEOPLE roster (W153) + member detail (W154). Not `memberships`, which is the paid-tier manager. */
  readonly members: MembersResource;
  /** PC-56 TENANT-1b-4 · bulk imports with W156's validate-first triage. */
  readonly bulkImports: BulkImportsResource;
  /** PC-56 TENANT-6e-2 · the tenant EXPORT PLANE (W2553 queued / W2554 ready): status + position + ETA, signed link, bytes. */
  readonly exportsPlane: ExportsPlaneResource;
  /** PC-56 TENANT-1c · W117's dashboard + W116's go-live checklist. */
  readonly consoleHome: ConsoleHomeResource;
  readonly market: MarketResource;
  readonly weather: WeatherResource;
  readonly resources: ResourcesResource;
  readonly assistant: AssistantResource;
  readonly schemes: SchemesResource;
  readonly support: SupportResource;
  readonly parcels: ParcelsResource;
  /** PC-56 TENANT-12 — crop seasons + soil tests (F-13) and the digital twin. */
  readonly cropSeasons: CropSeasonsResource;
  readonly soilTests: SoilTestsResource;
  readonly twin: TwinResource;
  readonly privacy: PrivacyResource;
  readonly onboarding: OnboardingResource;
  /** PC-56 STORE-1a · the anonymous storefront's resolved tenant (`storefront/tenant`). */
  readonly storefront: StorefrontResource;
  /** PC-56 TENANT-8c · pages + FAQ (`cms/pages`, `cms/faq`); TENANT-8d · banners (`cms/banners`). */
  readonly cms: CmsResource;

  constructor(config: SdkConfig) {
    this.http = new HttpClient(resolveConfig(config));
    this.listings = new ListingsResource(this.http);
    this.catalogue = new CatalogueResource(this.http);
    this.lookups = new LookupsResource(this.http);
    this.traceability = new TraceabilityResource(this.http);
    this.certificates = new CertificatesResource(this.http);
    this.auth = new AuthResource(this.http);
    this.media = new MediaResource(this.http);
    this.payments = new PaymentsResource(this.http);
    this.payouts = new PayoutsResource(this.http);
    this.wallet = new WalletResource(this.http);
    this.orgWallet = new OrgWalletResource(this.http);
    this.payoutConsole = new PayoutConsoleResource(this.http);
    this.settlements = new SettlementsResource(this.http);
    this.autopay = new AutopayResource(this.http);
    this.kyc = new KycResource(this.http);
    this.kycDesk = new KycDeskResource(this.http);
    this.bankAccounts = new BankAccountsResource(this.http);
    this.notifications = new NotificationsResource(this.http);
    this.cms = new CmsResource(this.http);
    this.orders = new OrdersResource(this.http);
    this.shipments = new ShipmentsResource(this.http);
    this.fleet = new FleetResource(this.http);
    this.routes = new RoutesResource(this.http);
    this.freight = new FreightResource(this.http);
    this.logisticsDesk = new LogisticsDeskResource(this.http);
    this.carriers = new CarriersResource(this.http);
    this.pickupSlots = new PickupSlotsResource(this.http);
    this.villageRun = new VillageRunResource(this.http);
    this.coldChain = new ColdChainResource(this.http);
    this.insights = new InsightsResource(this.http);
    this.reports = new ReportsResource(this.http);
    this.studioInsights = new StudioInsightsResource(this.http);
    this.reviews = new ReviewsResource(this.http);
    this.addresses = new AddressesResource(this.http);
    this.cart = new CartResource(this.http);
    this.buyer = new BuyerResource(this.http);
    this.checkout = new CheckoutResource(this.http);
    this.offers = new OffersResource(this.http);
    this.conversations = new ConversationsResource(this.http);
    this.maskedCalls = new MaskedCallsResource(this.http);
    this.auctions = new AuctionsResource(this.http);
    this.labour = new LabourResource(this.http);
    this.ambassadors = new AmbassadorsResource(this.http);
    this.courses = new CoursesResource(this.http);
    this.enrollments = new EnrollmentsResource(this.http);
    this.liveStudio = new LiveStudioResource(this.http);
    this.liveClasses = new LiveClassesResource(this.http);
    this.instructors = new InstructorsResource(this.http);
    this.instructorEarnings = new InstructorEarningsResource(this.http);
    this.memberships = new MembershipsResource(this.http);
    this.promotions = new PromotionsResource(this.http);
    this.requirements = new RequirementsResource(this.http);
    this.responses = new ResponsesResource(this.http);
    this.warehousing = new WarehousingResource(this.http);
    this.livestock = new LivestockResource(this.http);
    this.returns = new ReturnsResource(this.http);
    this.fintech = new FintechResource(this.http);
    this.partnerApi = new PartnerApiResource(this.http);
    this.partner = new PartnerResource(this.http);
    this.gov = new GovResource(this.http);
    this.insuranceAuthoring = new InsuranceAuthoringResource(this.http);
    this.equipment = new EquipmentResource(this.http);
    this.tenancy = new TenancyResource(this.http);
    this.dairy = new DairyResource(this.http);
    this.groupLots = new GroupLotsResource(this.http);
    this.audit = new AuditResource(this.http);
    this.auditor = new AuditorResource(this.http);
    this.esg = new EsgResource(this.http);
    this.aiReview = new AiReviewResource(this.http);
    this.search = new SearchResource(this.http);
    this.tenantConfig = new TenantConfigResource(this.http);
    this.integrations = new IntegrationsResource(this.http);
    this.webhooks = new WebhooksResource(this.http);
    this.apiKeys = new ApiKeysResource(this.http);
    this.orgSettings = new OrgSettingsResource(this.http);
    this.branding = new BrandingResource(this.http);
    this.domains = new DomainsResource(this.http);
    this.desks = new DesksResource(this.http);
    this.team = new TeamResource(this.http);
    this.meSecurity = new MeSecurityResource(this.http);
    this.orgOnboarding = new OrgOnboardingResource(this.http);
    this.setupCalls = new SetupCallsResource(this.http);
    this.agmPacks = new AgmPacksResource(this.http);
    this.registerImports = new RegisterImportsResource(this.http);
    this.rbac = new RbacResource(this.http);
    this.disputes = new DisputesResource(this.http);
    this.refundApprovals = new RefundApprovalsResource(this.http);
    this.users = new UsersResource(this.http);
    this.members = new MembersResource(this.http);
    this.bulkImports = new BulkImportsResource(this.http);
    this.exportsPlane = new ExportsPlaneResource(this.http);
    this.consoleHome = new ConsoleHomeResource(this.http);
    this.market = new MarketResource(this.http);
    this.weather = new WeatherResource(this.http);
    this.resources = new ResourcesResource(this.http);
    this.assistant = new AssistantResource(this.http);
    this.schemes = new SchemesResource(this.http);
    this.support = new SupportResource(this.http);
    this.parcels = new ParcelsResource(this.http);
    this.cropSeasons = new CropSeasonsResource(this.http);
    this.soilTests = new SoilTestsResource(this.http);
    this.twin = new TwinResource(this.http);
    this.privacy = new PrivacyResource(this.http);
    this.onboarding = new OnboardingResource(this.http);
    this.storefront = new StorefrontResource(this.http);
  }
  /** Escape hatch for endpoints without a dedicated resource method yet. Same envelope + resilience. */
  request<T>(method: HttpMethod, path: string, opts?: RequestOptions): Promise<Envelope<T>> {
    return this.http.request<T>(method, path, opts);
  }
}
export function createClient(config: SdkConfig): KrishalayaClient { return new KrishalayaClient(config); }
