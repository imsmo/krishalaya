// modules/communication/gateway/gateway.provider.ts · binds NOTIFICATION_GATEWAY by config.
// If NOTIFY_GATEWAY_URL is set → the resilience-wrapped HTTP adapter to the external notification product;
// otherwise the noop gateway (dev accepts, prod drops + warns). Swapping/scaling the notifier is config, not code.
import { Provider } from '@nestjs/common';
import { AppConfig } from '../../../core/config/app-config';
import { ResilienceService } from '../../../core/resilience/resilience.service';
import { NOTIFICATION_GATEWAY } from './notification-gateway.port';
import { HttpNotificationGateway } from './http.gateway';
import { NoopNotificationGateway } from './noop.gateway';

export const notificationGatewayProvider: Provider = {
  provide: NOTIFICATION_GATEWAY,
  inject: [AppConfig, ResilienceService],
  useFactory: (config: AppConfig, resilience: ResilienceService) => {
    const n = config.notifications;
    if (n.gatewayUrl) return new HttpNotificationGateway({ baseUrl: n.gatewayUrl, apiKey: n.gatewayApiKey }, resilience);
    return new NoopNotificationGateway(config);
  },
};

import { PUSH_SENDER } from './push-sender.port';
import { ExpoPushSender } from './expo-push.sender';
import { NoopPushSender } from './noop-push.sender';

// First-party push sender (P0-10): Expo by default (no key needed for basic sends); PUSH_PROVIDER='none' → noop.
export const pushSenderProvider: Provider = {
  provide: PUSH_SENDER,
  inject: [AppConfig, ResilienceService],
  useFactory: (config: AppConfig, resilience: ResilienceService) => {
    const p = config.push;
    if (p.provider === 'expo') return new ExpoPushSender({ baseUrl: p.expoBaseUrl, accessToken: p.expoAccessToken }, resilience);
    return new NoopPushSender(config.isProd);
  },
};

import { MASKING_PROVIDER } from './masking-provider.port';
import { HttpMaskingGateway } from './http-masking.gateway';
import { NoopMaskingGateway } from './noop-masking.gateway';

export const maskingProviderProvider: Provider = {
  provide: MASKING_PROVIDER,
  inject: [AppConfig, ResilienceService],
  useFactory: (config: AppConfig, resilience: ResilienceService) => {
    const m = config.masking;
    if (m.providerUrl) return new HttpMaskingGateway({ baseUrl: m.providerUrl, apiKey: m.providerApiKey }, resilience);
    return new NoopMaskingGateway(config);
  },
};

// ---------------------------------------------------------------------------------------------------------------------------------
// PC-56 NOTIFY-1b (N1-B3) · THE CHANNEL ROUTER — a real sender per channel. sms: MSG91 transactional when SMS_PROVIDER=msg91; email: Amazon
// SES when EMAIL_PROVIDER=ses. Anything else goes to the legacy NOTIFICATION_GATEWAY OUTSIDE production only (dev / test); in production a
// channel with no real sender is `failed · channel_unavailable` (and boot refuses an active email template without SES — CommunicationModule).
// ---------------------------------------------------------------------------------------------------------------------------------
import { createHmac } from 'node:crypto';
import { CHANNEL_ROUTER, ChannelRouter } from './channel-router';
import { Msg91TransactionalSender } from './msg91-transactional.sender';
import { SesEmailSender } from './ses-email.sender';

/** The suppression list's key: HMAC-SHA256 of the normalised address under the platform pepper (an address is never stored). */
export function emailAddressHasher(pepper: string): (address: string) => string {
  return (address: string) => createHmac('sha256', `email-suppression|${pepper}`).update(address.trim().toLowerCase()).digest('hex');
}

export function buildChannelRouter(config: AppConfig, resilience: ResilienceService): ChannelRouter {
  const m = config.sms.msg91;
  const e = config.email;
  const sms = config.sms.provider === 'msg91' && m.authKey ? new Msg91TransactionalSender({ authKey: m.authKey, senderId: m.senderId, baseUrl: m.baseUrl }, resilience) : null;
  const email = e.provider === 'ses' && e.fromAddress
    ? new SesEmailSender({ region: e.region, fromAddress: e.fromAddress, configurationSet: e.configurationSet, endpoint: e.endpoint || undefined, staticCredentials: e.staticCredentials }, resilience)
    : null;
  return new ChannelRouter({
    sms, email, legacyInline: !config.isProd, hashEmail: emailAddressHasher(e.addressPepper),
    fromNameFormat: e.fromNameFormat, platformFromName: e.platformFromName,
  });
}

export const channelRouterProvider: Provider = {
  provide: CHANNEL_ROUTER,
  inject: [AppConfig, ResilienceService],
  useFactory: (config: AppConfig, resilience: ResilienceService) => buildChannelRouter(config, resilience),
};

// ---------------------------------------------------------------------------------------------------------------------------------
// PC-56 NOTIFY-1c · the email links (founder D-11) and the SES identity client for a tenant's own domain (founder D-12). The identity
// client exists only where the email sender does (EMAIL_PROVIDER=ses with a From address); otherwise null and the console says so.
// ---------------------------------------------------------------------------------------------------------------------------------
import { NOTIFY_EMAIL_LINKS } from '../services/notification.service';
import { SES_IDENTITY_CLIENT, SesIdentityClient } from './ses-identity.client';
import { buildSesClient } from './ses-email.sender';

export const notifyEmailLinksProvider: Provider = {
  provide: NOTIFY_EMAIL_LINKS,
  inject: [AppConfig],
  useFactory: (config: AppConfig) => config.notifyLinks,
};

export function buildSesIdentityClient(config: AppConfig, resilience: ResilienceService): SesIdentityClient | null {
  const e = config.email;
  if (e.provider !== 'ses' || !e.fromAddress) return null;
  return new SesIdentityClient(buildSesClient({ region: e.region, fromAddress: e.fromAddress, configurationSet: e.configurationSet, endpoint: e.endpoint || undefined, staticCredentials: e.staticCredentials }), resilience);
}

export const sesIdentityProvider: Provider = {
  provide: SES_IDENTITY_CLIENT,
  inject: [AppConfig, ResilienceService],
  useFactory: (config: AppConfig, resilience: ResilienceService) => buildSesIdentityClient(config, resilience),
};
