// modules/communication/controllers/v1/unsubscribe.controller.ts · PC-56 NOTIFY-1c (founder D-11, N1-B14) · THE ONE-CLICK UNSUBSCRIBE.
//
// PUBLIC and UNAUTHENTICATED by design (RFC 8058: the mail client POSTs with no cookie, no sign-in). Trust is the signed token alone
// (`?t=`, HMAC, constant-time verified, expiring — domain/unsubscribe-token.ts); a refused token is a typed 400 / 410 that changes nothing.
//   GET  /v1/notifications/unsubscribe?t=        what the link would do + the current state (writes NOTHING — a link scanner that follows
//                                                 every URL in a mail never unsubscribes anybody). A browser asking for HTML is sent to
//                                                 the storefront's landing page, which confirms in the person's language.
//   POST /v1/notifications/unsubscribe?t=        THE ACT (the List-Unsubscribe-Post one-click target, and the landing page's button)
//   POST /v1/notifications/unsubscribe/undo?t=   the landing page's Undo
// Rate-limited per IP (the token space cannot be walked, but a flood is still refused). No flag: withdrawing consent is a legal right
// (DPDP), never switched off (the 0214 / 0223 precedent); the email that carries the link is itself behind `notify_email`.
import { Controller, Get, HttpCode, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { RateLimit } from '../../../../core/http/rate-limit.guard';
import { clientIpOf } from '../../../../core/http/client-ip';
import { AppConfig } from '../../../../core/config/app-config';
import { UnsubscribeService } from '../../services/unsubscribe.service';

@Controller({ path: 'notifications/unsubscribe', version: '1' })
export class UnsubscribeController {
  constructor(private readonly svc: UnsubscribeService, private readonly config: AppConfig) {}

  @Get()
  @RateLimit({ limit: 30, windowSec: 60, by: 'ip' })
  async preview(@Query('t') t: string | undefined, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const web = this.config.notifyLinks.webBaseUrl.replace(/\/+$/, '');
    const wantsHtml = /text\/html/i.test(String(req.headers.accept ?? '')) && !/application\/json/i.test(String(req.headers.accept ?? ''));
    if (wantsHtml && web && typeof t === 'string' && t.length <= 600) {
      res.redirect(303, `${web}/unsubscribe?t=${encodeURIComponent(t)}`);
      return undefined;
    }
    res.setHeader('Cache-Control', 'no-store');
    return { data: await this.svc.preview(t) };
  }

  @Post()
  @HttpCode(200)
  @RateLimit({ limit: 20, windowSec: 60, by: 'ip' })
  async unsubscribe(@Query('t') t: string | undefined, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    return { data: await this.svc.unsubscribe(t, clientIpOf(req) || null) };
  }

  @Post('undo')
  @HttpCode(200)
  @RateLimit({ limit: 20, windowSec: 60, by: 'ip' })
  async undo(@Query('t') t: string | undefined, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    return { data: await this.svc.undo(t, clientIpOf(req) || null) };
  }
}
