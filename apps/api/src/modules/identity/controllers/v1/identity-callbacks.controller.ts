// modules/identity/controllers/v1/identity-callbacks.controller.ts · PC-56 KYC-1b (E-1) · THE IDENTITY VENDOR'S CALLBACK.
// PUBLIC, UNAUTHENTICATED — there is no JWT here. The adapter checks the vendor's signature over the RAW body (main.ts sets
// rawBody:true); the tenant comes from OUR session row by the vendor's session reference (0255 definer). The callback is a HINT:
// it never verifies anybody — the server then fetches the result itself. A bad signature → 403 IDENTITY_CALLBACK_REFUSED.
// Nothing about a person is logged here.
import { Controller, HttpCode, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { EkycService } from '../../services/ekyc.service';

@Controller({ path: 'kyc/identity-callbacks', version: '1' })
export class IdentityCallbacksController {
  constructor(private readonly ekyc: EkycService) {}

  @Post(':provider')
  @HttpCode(200)
  async callback(@Param('provider') provider: string, @Req() req: Request & { rawBody?: Buffer }) {
    const raw = req.rawBody ? req.rawBody.toString('utf8') : JSON.stringify(req.body ?? {});
    const headers: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(req.headers)) headers[k.toLowerCase()] = Array.isArray(v) ? v[0] : v;
    return { data: await this.ekyc.callback(String(provider).slice(0, 40), raw, headers) };
  }
}
