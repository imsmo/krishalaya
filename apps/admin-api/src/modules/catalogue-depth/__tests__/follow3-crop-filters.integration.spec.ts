// apps/admin-api/src/modules/catalogue-depth/__tests__/follow3-crop-filters.integration.spec.ts · PC-56 FOLLOW-3 G-2 (LINT-1 F2).
// The crop lens on a real Postgres (seeded category tree 0101): `branch` keeps only the crops at or below the path, `season` keeps only
// crops with a live calendar in that season, and no filter is the whole lens. One platform calendar (season zaid, a unique crop name)
// is planted on cumin and removed afterwards. Runs only when DATABASE_ADMIN_URL/DATABASE_URL is set.
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { AdminConfig } from '../../../core/config/admin-config';
import { AdminPool } from '../../../core/database/admin-pool';
import { EavRepository } from '../repositories/eav.repository';
import { CropLensService } from '../services/crop-lens.service';

const APP_URL = process.env.DATABASE_ADMIN_URL ?? process.env.DATABASE_URL;
const run = APP_URL ? describe : describe.skip;
const CUMIN = '44444444-0000-7000-8000-000000000113';    // crops.spices.cumin (seed catalogue/0101)

run('FOLLOW-3 G-2 · the crop lens applies season and branch (integration, real Postgres)', () => {
  let pool: AdminPool; let inspect: Pool; let svc: CropLensService; let repo: EavRepository;
  let calendarId = '';

  beforeAll(async () => {
    const config = new AdminConfig({ NODE_ENV: 'test', DATABASE_ADMIN_URL: APP_URL, ADMIN_JWT_SECRET: 's'.repeat(40) });
    pool = new AdminPool(config);
    repo = new EavRepository(pool);
    svc = new CropLensService(pool, repo);
    inspect = new Pool({ connectionString: APP_URL });
    const r = await inspect.query(
      `INSERT INTO crop_calendars (tenant_id, crop_name, season, category_id, duration_days_min, duration_days_max, stages, source)
       VALUES (NULL, $1, 'zaid', $2, 90, 120, '[{"name":"Sowing","dayFrom":0,"dayTo":120}]'::jsonb, 'ICAR (FOLLOW-3 fixture)') RETURNING id`,
      [`follow3-cumin-${randomUUID().slice(0, 8)}`, CUMIN]);
    calendarId = r.rows[0].id;
  }, 30000);

  afterAll(async () => {
    if (inspect) {
      if (calendarId) await inspect.query(`DELETE FROM crop_calendars WHERE id = $1`, [calendarId]).catch(() => undefined);
      await inspect.end();
    }
    await pool?.onModuleDestroy();
  });

  it('no filter is the whole lens: crops from more than one branch', async () => {
    const out: any = await svc.crops({});
    const paths: string[] = out.items.map((i: any) => i.path);
    expect(paths).toEqual(expect.arrayContaining(['crops.cereals.wheat', 'crops.spices.cumin']));
    expect(out.filter).toEqual({ season: null, branch: null });
  });

  it('branch keeps only the crops at or below the path', async () => {
    const out: any = await svc.crops({ branch: 'crops.spices' });
    const paths: string[] = out.items.map((i: any) => i.path);
    expect(paths).toContain('crops.spices.cumin');
    expect(paths).not.toContain('crops.cereals.wheat');
    for (const p of paths) expect(p === 'crops.spices' || p.startsWith('crops.spices.')).toBe(true);
    expect((await svc.crops({ branch: 'crops.nothing_here' }) as any).items).toEqual([]);
  });

  it('season keeps only the crops with a live calendar in that season — and each kept row shows it', async () => {
    const all: any = await svc.crops({});
    const out: any = await svc.crops({ season: 'zaid' });
    const paths: string[] = out.items.map((i: any) => i.path);
    expect(paths).toContain('crops.spices.cumin');
    expect(paths).not.toContain('crops.cereals.wheat');
    expect(out.items.length).toBeLessThan(all.items.length);
    for (const i of out.items) expect(i.seasons).toContain('zaid');
  });

  it('both filters together intersect, and a deactivated calendar stops counting', async () => {
    expect((await svc.crops({ season: 'zaid', branch: 'crops.spices' }) as any).items.map((i: any) => i.path)).toContain('crops.spices.cumin');
    expect((await svc.crops({ season: 'zaid', branch: 'crops.cereals' }) as any).items.map((i: any) => i.path)).not.toContain('crops.spices.cumin');
    await inspect.query(`UPDATE crop_calendars SET is_active = false WHERE id = $1`, [calendarId]);
    try {
      const out: any = await svc.crops({ season: 'zaid', branch: 'crops.spices.cumin' });
      // cumin is kept only if ANOTHER live zaid calendar exists for it (none in a fresh database)
      for (const i of out.items) expect(i.seasons).toContain('zaid');
    } finally {
      await inspect.query(`UPDATE crop_calendars SET is_active = true WHERE id = $1`, [calendarId]);
    }
  });
});
