// apps/admin-api/src/modules/catalogue-depth/__tests__/follow3-crop-filters.spec.ts · PC-56 FOLLOW-3 G-2 (LINT-1 F2).
// GET …/crops validated `season` / `branch` and then ignored them: a caller filtering by season got the whole lens. The filters now
// reach the SQL. This proves the three hops — the schema accepts only what the query can use, the service passes both through, and the
// repository puts both into the WHERE with the right parameters (the real-Postgres half is follow3-crop-filters.integration.spec.ts).
import { QueryCropsSchema } from '../dto/catalogue-depth.dto';
import { CropLensService } from '../services/crop-lens.service';
import { EavRepository } from '../repositories/eav.repository';

describe('FOLLOW-3 G-2 · QueryCropsSchema validates to what the lens can apply', () => {
  it('season: one of the four 0061 seasons, nothing else', () => {
    for (const s of ['kharif', 'rabi', 'zaid', 'perennial']) expect(QueryCropsSchema.safeParse({ season: s }).success).toBe(true);
    for (const s of ['monsoon', 'Rabi', '', "rabi'--"]) expect(QueryCropsSchema.safeParse({ season: s }).success).toBe(false);
  });
  it('branch: a category path (ltree labels joined by dots) — never a string the ltree cast would 500 on', () => {
    for (const b of ['crops', 'crops.cereals', 'crops.cereals.wheat', 'crops.fruits_2']) expect(QueryCropsSchema.safeParse({ branch: b }).success).toBe(true);
    for (const b of ['crops.', '.crops', 'crops..cereals', 'crops cereals', "crops');--", 'crops.*', 'x'.repeat(81)]) {
      expect([b, QueryCropsSchema.safeParse({ branch: b }).success]).toEqual([b, false]);
    }
  });
  it('still strict: an unknown key is refused', () => {
    expect(QueryCropsSchema.safeParse({ season: 'rabi', state: 'GJ' }).success).toBe(false);
  });
});

describe('FOLLOW-3 G-2 · CropLensService.crops passes the filters through', () => {
  const lensRow = { id: 'c1', code: 'crops.cereals.wheat', path: 'crops.cereals.wheat', seasons: ['rabi'], productCount: 0, mappedCount: 0 };
  const make = () => {
    const cropLens = jest.fn(async () => [lensRow]);
    const svc = new CropLensService({} as never, { cropLens } as unknown as EavRepository);
    return { svc, cropLens };
  };
  it('season and branch reach the repository, and are said back', async () => {
    const { svc, cropLens } = make();
    const out: any = await svc.crops({ season: 'rabi', branch: 'crops.cereals' });
    expect(cropLens).toHaveBeenCalledTimes(1);
    expect(cropLens.mock.calls[0]).toEqual([500, { season: 'rabi', branch: 'crops.cereals' }]);
    expect(out.filter).toEqual({ season: 'rabi', branch: 'crops.cereals' });
    expect(out.items.map((i: any) => i.seasons)).toEqual([['rabi']]);
  });
  it('no filter → the whole lens, as before (both undefined), and the echo says so', async () => {
    const { svc, cropLens } = make();
    const out: any = await svc.crops({});
    expect(cropLens.mock.calls[0]).toEqual([500, { season: undefined, branch: undefined }]);
    expect(out.filter).toEqual({ season: null, branch: null });
  });
});

describe('FOLLOW-3 G-2 · EavRepository.cropLens puts both filters in the WHERE', () => {
  const capture = () => {
    const calls: Array<[string, unknown[]]> = [];
    const pool = { query: jest.fn(async (sql: string, params: unknown[]) => { calls.push([sql, params]); return { rows: [] }; }) };
    return { repo: new EavRepository(pool as never), calls };
  };
  it('parameters are [limit, season, branch] — NULL when absent', async () => {
    const { repo, calls } = capture();
    await repo.cropLens(500, { season: 'zaid', branch: 'crops.spices' });
    await repo.cropLens(500);
    expect(calls.map((c) => c[1])).toEqual([[500, 'zaid', 'crops.spices'], [500, null, null]]);
  });
  it('the branch keeps crops AT OR BELOW the path; the season keeps crops with a live calendar in it', async () => {
    const { repo, calls } = capture();
    await repo.cropLens(500, { season: 'rabi' });
    const sql = calls[0][0].replace(/\s+/g, ' ');
    expect(sql).toContain('AND ($3::text IS NULL OR c.path <@ $3::ltree)');
    expect(sql).toContain('AND ($2::text IS NULL OR EXISTS ( SELECT 1 FROM crop_calendars f WHERE f.category_id = c.id AND f.is_active AND f.deleted_at IS NULL AND f.season = $2::text))');
  });
});
