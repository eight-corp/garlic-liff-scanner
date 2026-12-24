const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const test = require('node:test');

const requireDependency = createRequire(path.join(__dirname, '../orders/package.json'));
const { PGlite } = requireDependency(process.env.PGLITE_PACKAGE || '@electric-sql/pglite');
const sql = name => readFileSync(path.join(__dirname, '../supabase', name), 'utf8');

test('the migration preserves stock and supports levels four and five with the existing roles and stacking rules', async () => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create schema business_private;
      create table business_private.users(worker_id text primary key, system_admin boolean, enabled boolean, pin_hash text);
      create table business_private.permissions(worker_id text, app_id text, role text);
      create table business_private.apps(app_id text, migrated boolean);
      create table business_private.audit(action text, detail jsonb);
      insert into business_private.users values ('W001', true, true, 'test'), ('W002', false, true, 'test');
      insert into business_private.permissions values ('W001','garlic_fridge','admin'), ('W002','garlic_fridge','operator');
      insert into business_private.apps values ('garlic_fridge', false);
      create function public.business_can(app text, required text) returns boolean language sql stable security definer as $$
        select exists(select 1 from business_private.permissions where app_id=app
          and worker_id=current_setting('fixture.actor',true) and (role='admin' or required<>'admin'));
      $$;
      create function business_private.require_app(app text, required text, worker text) returns void language plpgsql as $$
        begin
          if worker is distinct from current_setting('fixture.actor',true) or not public.business_can(app,required) then
            raise exception 'Permission denied' using errcode='42501';
          end if;
        end;
      $$;`);
    await db.exec(sql('schema.sql').replace('create extension if not exists pgcrypto;', '')
      .replace(/(max_levels|level_no) between 1 and 5/g, '$1 between 1 and 3'));
    const legacyRpc = sql('rpc.sql')
      .replace("    if v_standard = '' then", `    if v_producer_no = '' then
      raise exception '明細%行目の生産者番号を入力してください。', v_detail_no;
    end if;
    if v_standard = '' then`)
      .replace(/\r?\n  v_level integer;/, '')
      .replace(/\n  -- Create any newly added levels[\s\S]*?\n  perform public\.write_history\(v_worker, 'マスタ設定'/,
        "\n\n  perform public.write_history(v_worker, 'マスタ設定'")
      .replace('v_max_levels > 5', 'v_max_levels > 3')
      .replace('最大段数は1〜5', '最大段数は1〜3');
    await db.exec(legacyRpc);
    await db.exec(sql('common-users-002-fridge.sql'));

    const as = (actor, query, params) => db.transaction(async tx => {
      await tx.exec(`set local role anon; set local request.jwt.claims = '{"role":"anon"}';`);
      await tx.query(`select set_config('fixture.actor',$1,true)`, [actor]);
      return tx.query(query, params);
    });
    const coolerRows = maxLevel => JSON.stringify([
      { coolerId: 'COLD-A', coolerName: '1号冷蔵庫', maxLevel, rowCount: 4, colCount: 5, active: true },
      { coolerId: 'COLD-B', coolerName: '2号冷蔵庫', maxLevel: 2, rowCount: 3, colCount: 4, active: true }
    ]);
    const saveCoolers = (actor, maxLevel) => as(actor, 'select public.save_coolers($1,$2)', [actor, coolerRows(maxLevel)]);
    const inbound = level => as('W002', 'select public.record_inbound($1,$2,$3,$4)', ['W002', `P${level}`, `COLD-A-${level}-R01-C01`, '']);
    const outbound = level => as('W002', 'select public.record_outbound($1,$2,$3)', ['W002', `P${level}`, '']);
    const setGrid = level => as('W001', 'select public.save_location_grid($1,$2,$3,$4)', ['W001', 'COLD-A', level,
      JSON.stringify([{row: 1, col: 1, available: true}, {row: 1, col: 2, available: false}])]);

    await db.exec(`insert into public.pallets(pallet_no,crop_year,serial_no)
      select 'P'||n, 2026, n from generate_series(1,5) as g(n)`);
    await inbound(1);
    await assert.rejects(saveCoolers('W001', 5), /最大段数は1〜3/);
    const read = table => db.query(`select * from public.${table} order by 1`);
    const tables = ['coolers', 'locations', 'pallets', 'placements'];
    const before = await Promise.all(tables.map(read));
    const wrapper = () => db.query(`select pg_get_functiondef('public.save_coolers(text,jsonb)'::regprocedure) as definition`);
    const beforeWrapper = await wrapper();

    await db.exec(sql('allow-five-fridge-levels.sql'));
    assert.deepEqual(await Promise.all(tables.map(read)), before);
    assert.deepEqual(await wrapper(), beforeWrapper);
    await assert.rejects(saveCoolers('W002', 5), { code: '42501' });
    await assert.rejects(saveCoolers('W001', 0), /最大段数は1〜5/);
    await assert.rejects(saveCoolers('W001', 6), /最大段数は1〜5/);
    await assert.rejects(db.query(`update public.coolers set max_levels=6 where cooler_id='COLD-A'`), { code: '23514' });
    await assert.rejects(db.query(`insert into public.locations(location_id,cooler_id,level_no,row_no,col_no)
      values ('six','COLD-A',6,1,1)`), { code: '23514' });
    await assert.rejects(setGrid(4), /冷蔵庫の最大段数/);
    await saveCoolers('W001', 4);
    assert.deepEqual((await db.query(`select count(*)::integer as count,
      count(*) filter (where upper_loc.usable is distinct from lower_loc.usable)::integer as mismatches
      from public.locations upper_loc
      join public.locations lower_loc
        on lower_loc.cooler_id=upper_loc.cooler_id
       and lower_loc.level_no=3
       and lower_loc.row_no=upper_loc.row_no
       and lower_loc.col_no=upper_loc.col_no
      where upper_loc.cooler_id='COLD-A' and upper_loc.level_no=4`)).rows,
    [{ count: 20, mismatches: 0 }]);
    await setGrid(4);
    await assert.rejects(setGrid(5), /冷蔵庫の最大段数/);
    await saveCoolers('W001', 5);
    await setGrid(4);
    await assert.rejects(setGrid(6), /冷蔵庫の最大段数/);
    assert.deepEqual((await db.query(`select level_no, usable from public.locations
      where cooler_id='COLD-A' and level_no>3 order by level_no, col_no`)).rows,
    [{ level_no: 4, usable: true }, { level_no: 4, usable: false },
      { level_no: 5, usable: true }, { level_no: 5, usable: false }]);

    await assert.rejects(inbound(4), /4段目.*3段目にパレットが必要/);
    await assert.rejects(inbound(5), /5段目.*4段目にパレットが必要/);
    for (const level of [2, 3, 4, 5]) await inbound(level);
    await assert.rejects(outbound(4), /4段目.*5段目を先に空けて/);
    await outbound(5);
    await outbound(4);
    assert.equal((await read('placements')).rows.length, 3);

    await db.exec(`alter policy business_read on public.pallet_details
      using (public.business_can('garlic_fridge', 'viewer'));
      insert into public.pallet_details(pallet_no,detail_no,producer_no,standard)
      select 'P1', n, '001', 'L' from generate_series(1,1052) as g(n)`);
    const detailPage = 'select detail_no from public.pallet_details order by pallet_no, detail_no limit 1000';
    const firstPage = (await as('W002', detailPage)).rows;
    assert.equal(firstPage.length, 1000);
    await db.exec(sql('optimize-fridge-read-policies.sql'));
    assert.deepEqual((await as('W002', detailPage)).rows, firstPage);
    assert.equal((await as('W002', detailPage + ' offset 1000')).rows.length, 52);
    assert.deepEqual((await as('unknown', detailPage)).rows, []);
    const plan = (await as('W002', 'explain (costs off) ' + detailPage)).rows;
    assert.match(plan.map(row => row['QUERY PLAN']).join('\n'), /InitPlan/);

    await db.exec(sql('fridge-batch.sql'));
    const snapshot = async actor => (await as(actor, 'select public.fridge_batch_inventory() as data')).rows[0].data;
    const batch = (actor, action, numbers, cooler = null) => as(actor,
      'select public.fridge_batch_record($1, $2, $3, $4)', [actor, action, numbers, cooler]);
    assert.equal((await snapshot('W002')).pallets.find(p => p.number === 'P1').cooler, 'COLD-A');
    await assert.rejects(snapshot('unknown'), { code: '42501' });
    await assert.rejects(batch('unknown', 'outbound', ['P1']), { code: '42501' });
    await assert.rejects(batch('W002', 'outbound', ['P1', 'P4']), /出庫できません/);
    assert.equal((await read('placements')).rows.length, 3);
    await assert.rejects(batch('W002', 'inbound', ['P4', 'P4'], 'COLD-B'), /重複/);
    await assert.rejects(batch('unknown', 'transfer', ['P3'], 'COLD-B'), { code: '42501' });
    await assert.rejects(batch('W002', 'transfer', ['P3'], 'COLD-A'), /移動元と異なる/);
    await assert.rejects(batch('W002', 'transfer', ['P3'], 'missing'), /有効な冷蔵庫/);
    await assert.rejects(batch('W002', 'transfer', ['P3', 'P4'], 'COLD-B'), /移動できません/);
    assert.equal((await read('placements')).rows.length, 3);
    await batch('W002', 'transfer', ['P3', 'P2'], 'COLD-B');
    const transferred = (await snapshot('W002')).pallets.filter(p => ['P2', 'P3'].includes(p.number));
    assert.deepEqual(transferred.map(p => [p.status, p.cooler]), [['保管中', 'COLD-B'], ['保管中', 'COLD-B']]);
    assert.equal((await read('placements')).rows.length, 1);
    assert.equal((await db.query(`select * from public.operation_histories
      where action_type='移動確定' and content like '冷蔵庫間移動:%'`)).rows.length, 2);
    await batch('W002', 'outbound', ['P3', 'P2', 'P1']);
    assert.equal((await read('placements')).rows.length, 0);
    await batch('W002', 'inbound', ['P4', 'P5'], 'COLD-B');
    assert.equal((await read('placements')).rows.length, 0);
    assert.deepEqual((await snapshot('W002')).pallets.filter(p => p.status === '保管中').map(p => [p.number, p.cooler]),
      [['P4', 'COLD-B'], ['P5', 'COLD-B']]);
    await batch('W002', 'outbound', ['P4', 'P5']);
    assert.equal((await snapshot('W002')).pallets.filter(p => p.status === '保管中').length, 0);

    const register = details => as('W002', 'select public.upsert_pallet($1)', [JSON.stringify({
      workerId: 'W002', palletNo: '2026-0100', cropYear: 2026, serialNo: 100, details
    })]);
    await assert.rejects(register([{ standard: 'L', weight: 200, memo: '10' }]), /生産者番号/);
    await db.exec(sql('allow-pallet-details-without-producer.sql'));
    await register([{ standard: 'L', weight: 200, memo: '10' }]);
    await register([{ producerNo: '8278', standard: 'L', weight: 201, memo: '10' },
      { standard: 'M', weight: 25, memo: 'スチール' }]);
    const registration = await db.query(`select producer_no, standard, weight, memo
      from public.pallet_details where pallet_no='2026-0100' order by detail_no`);
    assert.deepEqual(registration.rows, [
      { producer_no: '8278', standard: 'L', weight: '201.00', memo: '10' },
      { producer_no: '', standard: 'M', weight: '25.00', memo: 'スチール' }
    ]);
    await db.exec(sql('register-pallet-auto-number.sql'));
    const auto = async (actor, year, extra = {}) => (await as(actor, 'select public.register_pallet_auto_number($1) as result', [
      JSON.stringify({workerId: actor, cropYear: year, details: [{standard: 'L', weight: 100}], ...extra})
    ])).rows[0].result;
    await assert.rejects(auto('unknown', '2026'), { code: '42501' });
    await assert.rejects(auto('W002', '0000'), /年産/);
    const allocated = await auto('W002', '2026', {palletNo: '2026-0100', serialNo: 100, status: '出庫済'});
    assert.equal(allocated.palletNo, '2026-0101');
    await as('W002', 'select public.delete_pallet_rpc($1,$2,$3)', ['W002', allocated.palletNo, '']);
    assert.equal((await auto('W002', '2026')).palletNo, '2026-0102');
    assert.equal((await auto('W002', '2027')).palletNo, '2027-0001');
  } finally {
    await db.close();
  }
});
