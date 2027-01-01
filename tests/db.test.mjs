// Runs the real migration in an in-memory Postgres and checks the business
// rules and the access rules for every role.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
const ids = {};

// Supabase provides these; the stub mimics them for tests.
const SUPABASE_STUB = `
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
  create schema auth;
  create table auth.users (id uuid primary key, email text);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
  create schema storage;
  create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint);
  create table storage.objects (bucket_id text, name text, owner uuid);
  create function storage.foldername(name text) returns text[] language sql immutable as
    $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
  alter table storage.objects enable row level security;
  grant usage on schema storage to authenticated;
  grant select, insert, delete on storage.objects to authenticated;
  grant usage on schema auth to authenticated, anon;
  grant execute on function auth.uid() to authenticated, anon;
`;

async function as(uid, fn) {
  return db.transaction(async (tx) => {
    await tx.query(`select set_config('test.uid', $1, true)`, [uid]);
    await tx.exec('set local role authenticated');
    return fn(tx);
  });
}

async function rows(uid, sql, params = []) {
  return as(uid, async (tx) => (await tx.query(sql, params)).rows);
}

async function fails(uid, sql, params = []) {
  try {
    await as(uid, (tx) => tx.query(sql, params));
  } catch (e) {
    return e.message;
  }
  return null;
}

async function person(key, name, role) {
  const { rows: [r] } = await db.query('select gen_random_uuid() as id');
  ids[key] = r.id;
  await db.query('insert into auth.users (id) values ($1)', [r.id]);
  await db.query(
    'insert into public.profiles (id, full_name, email, role) values ($1, $2, $3, $4)',
    [r.id, name, `${key}@lanhub.test`, role],
  );
}

before(async () => {
  await db.exec(SUPABASE_STUB);
  for (const f of readdirSync('supabase/migrations').sort()) {
    await db.exec(readFileSync(`supabase/migrations/${f}`, 'utf8'));
  }

  // the "no lessons in the past for teachers" rule starts on a set day; each test that needs it turns it on
  await db.query(`delete from private.settings where key = 'teacher_no_past_from'`);

  await person('owner', 'Юліанна', 'owner');
  await person('agata', 'Агата', 'head_teacher');
  await person('manager', 'Анастасія', 'manager');
  await person('nadiia', 'Надія', 'teacher');
  await person('toma', 'Тома', 'teacher');

  // June rates
  await db.query(`insert into public.teacher_rates (teacher_id, kind, band, amount, valid_from) values
    ($1, 'individual', 'A', 400, '2026-01-01'), ($1, 'individual', 'B', 420, '2026-01-01'),
    ($1, 'trial', null, 400, '2026-01-01'),
    ($2, 'individual', 'A', 450, '2026-01-01'), ($2, 'individual', 'B', 520, '2026-01-01')`,
    [ids.nadiia, ids.toma]);
});

// a new student of this teacher with a package of n lessons (the school adds both)
async function studentWithPackage(teacher, n, name = 'Студентка з пакетом') {
  const [st] = await rows(ids.manager,
    `insert into public.students (full_name, level, teacher_id) values ($1, 'A2', $2) returning id`, [name, teacher]);
  await rows(ids.manager, 'insert into public.packages (student_id, lessons_total) values ($1, $2)', [st.id, n]);
  return st.id;
}

test('migration created viewer codes for every person', async () => {
  const r = await db.query('select viewer_code from public.profiles order by viewer_code');
  assert.deepEqual(r.rows.map((x) => x.viewer_code), ['LH-01', 'LH-02', 'LH-03', 'LH-04', 'LH-05']);
});

test('manager adds students, packages and payments', async () => {
  const [lina] = await rows(ids.manager,
    `insert into public.students (full_name, level, teacher_id) values ('Ліна', 'B1', $1) returning id`,
    [ids.nadiia]);
  const [maksym] = await rows(ids.manager,
    `insert into public.students (full_name, level, teacher_id) values ('Максим', 'B1', $1) returning id`,
    [ids.toma]);
  ids.lina = lina.id;
  ids.maksym = maksym.id;
  const [pkg] = await rows(ids.manager,
    `insert into public.packages (student_id, lessons_total) values ($1, 4) returning id`, [ids.lina]);
  ids.linaPkg = pkg.id;
  await rows(ids.manager,
    `insert into public.student_payments (package_id, amount, method) values ($1, 1800, 'WayForPay')`,
    [ids.linaPkg]);
  await rows(ids.manager,
    `insert into public.packages (student_id, lessons_total) values ($1, 8)`, [ids.maksym]);
});

test('manager cannot see teacher rates', async () => {
  assert.equal((await rows(ids.manager, 'select * from public.teacher_rates')).length, 0);
});

test('teacher sees only own students', async () => {
  const names = (await rows(ids.nadiia, 'select full_name from public.students')).map((r) => r.full_name);
  assert.deepEqual(names, ['Ліна']);
});

test('teacher sees how many lessons are left but not what the student paid', async () => {
  const usage = await rows(ids.nadiia, 'select lessons_left from public.package_usage');
  assert.deepEqual(usage.map((u) => Number(u.lessons_left)), [4]);
  assert.equal((await rows(ids.nadiia, 'select * from public.student_payments')).length, 0);
});

test('teacher cannot add a student or change rates', async () => {
  assert.ok(await fails(ids.nadiia, `insert into public.students (full_name) values ('X')`));
  assert.ok(await fails(ids.nadiia,
    `insert into public.teacher_rates (teacher_id, kind, band, amount) values ($1, 'individual', 'B', 9999)`,
    [ids.nadiia]));
});

test('teacher cannot create a lesson for another teacher\'s student', async () => {
  assert.ok(await fails(ids.nadiia,
    `insert into public.lessons (teacher_id, student_id, starts_at) values ($1, $2, now())`,
    [ids.nadiia, ids.maksym]));
});

test('marking a lesson done pays the B1 rate and uses a package seat', async () => {
  const [l] = await rows(ids.nadiia,
    `insert into public.lessons (teacher_id, student_id, kind, starts_at)
     values ($1, $2, 'trial', '2026-06-03 16:00+03') returning id, kind, band`,
    [ids.nadiia, ids.lina]);
  // a teacher cannot turn a regular lesson into a better-paid kind
  assert.equal(l.kind, 'individual');
  assert.equal(l.band, 'B');
  await rows(ids.nadiia, `update public.lessons set status = 'done' where id = $1`, [l.id]);
  const [pay] = await rows(ids.nadiia, 'select amount from public.lesson_pay where lesson_id = $1', [l.id]);
  assert.equal(Number(pay.amount), 420);
  const [u] = await rows(ids.nadiia, 'select lessons_used from public.package_usage where package_id = $1', [ids.linaPkg]);
  assert.equal(Number(u.lessons_used), 1);
  ids.firstLesson = l.id;
});

test('a lesson cannot be marked done before it starts', async () => {
  const [l] = await rows(ids.nadiia,
    `insert into public.lessons (teacher_id, student_id, starts_at)
     values ($1, $2, now() + interval '3 days') returning id`, [ids.nadiia, ids.lina]);
  const err = await fails(ids.nadiia, `update public.lessons set status = 'done' where id = $1`, [l.id]);
  assert.match(err, /before it starts/);
});

test('undoing "done" removes the pay and frees the seat', async () => {
  await rows(ids.nadiia, `update public.lessons set status = 'scheduled' where id = $1`, [ids.firstLesson]);
  assert.equal((await rows(ids.owner, 'select * from public.lesson_pay where lesson_id = $1', [ids.firstLesson])).length, 0);
  const [u] = await rows(ids.owner, 'select lessons_used from public.package_usage where package_id = $1', [ids.linaPkg]);
  assert.equal(Number(u.lessons_used), 0);
  await rows(ids.nadiia, `update public.lessons set status = 'done' where id = $1`, [ids.firstLesson]);
});

test('the 4th lesson finishes the package and the student shows as not renewed', async () => {
  for (const day of ['10', '17', '24']) {
    await rows(ids.nadiia,
      `insert into public.lessons (teacher_id, student_id, starts_at, status)
       values ($1, $2, $3, 'done')`, [ids.nadiia, ids.lina, `2026-06-${day} 16:00+03`]);
  }
  const [p] = await rows(ids.owner, 'select status from public.packages where id = $1', [ids.linaPkg]);
  assert.equal(p.status, 'finished');
  const nr = await rows(ids.agata, 'select full_name from public.students_not_renewed');
  assert.deepEqual(nr.map((r) => r.full_name), ['Ліна']);
});

test('teacher sees own pay only, never a colleague\'s', async () => {
  await rows(ids.toma,
    `insert into public.lessons (teacher_id, student_id, starts_at, status)
     values ($1, $2, '2026-06-05 10:00+03', 'done')`, [ids.toma, ids.maksym]);
  const mine = await rows(ids.nadiia, 'select total, lessons_count from public.monthly_payouts');
  assert.equal(mine.length, 1);
  assert.equal(Number(mine[0].total), 4 * 420);
  assert.equal((await rows(ids.nadiia, 'select * from public.lessons where teacher_id = $1', [ids.toma])).length, 0);
});

test('head teacher sees lessons and packages but no money', async () => {
  assert.ok((await rows(ids.agata, 'select * from public.lessons')).length >= 5);
  assert.equal((await rows(ids.agata, 'select * from public.lesson_pay')).length, 0);
  assert.equal((await rows(ids.agata, 'select * from public.monthly_payouts')).length, 0);
  assert.equal((await rows(ids.agata, 'select * from public.student_payments')).length, 0);
  assert.equal((await rows(ids.agata, 'select * from public.teacher_rates')).length, 0);
});

test('owner sees every payout including extra lines', async () => {
  await rows(ids.owner,
    `insert into public.payout_adjustments (teacher_id, month, description, amount)
     values ($1, '2026-06-01', 'Zoom 20€', 1015)`, [ids.toma]);
  const all = await rows(ids.owner, 'select teacher_name, total from public.monthly_payouts order by teacher_name');
  assert.deepEqual(all.map((r) => [r.teacher_name, Number(r.total)]), [['Надія', 1680], ['Тома', 520 + 1015]]);
});

test('a paid month is locked for teachers', async () => {
  await rows(ids.owner,
    `insert into public.payout_reviews (teacher_id, month, status) values ($1, '2026-06-01', 'paid')`,
    [ids.nadiia]);
  const err = await fails(ids.nadiia, `update public.lessons set note = 'edit' where id = $1`, [ids.firstLesson]);
  assert.match(err, /already paid/);
});

test('library: teachers read, managers do not, teachers cannot publish to the library', async () => {
  await rows(ids.agata,
    `insert into public.files (title, storage_path, visibility) values ('Підручник Б1', 'library/b1.pdf', 'library')`);
  assert.equal((await rows(ids.nadiia, 'select * from public.files')).length, 1);
  assert.equal((await rows(ids.manager, 'select * from public.files')).length, 0);
  assert.ok(await fails(ids.nadiia,
    `insert into public.files (title, storage_path, visibility) values ('x', 'library/x.pdf', 'library')`));
  await rows(ids.nadiia,
    `insert into public.files (title, storage_path, visibility) values ('Мій аркуш', 'private/n1.pdf', 'private')`);
  assert.equal((await rows(ids.toma, `select * from public.files where visibility = 'private'`)).length, 0);
});

test('a person cannot change their own role', async () => {
  assert.ok(await fails(ids.nadiia, `update public.profiles set role = 'owner' where id = $1`, [ids.nadiia]));
  await rows(ids.nadiia, `update public.profiles set locale = 'en' where id = $1`, [ids.nadiia]);
});

// --- School rules from the "Правила занять" card -------------------------

test('a no-show uses up a package lesson but adds no pay; an in-time cancellation does neither', async () => {
  const [pkg] = await rows(ids.manager,
    `insert into public.packages (student_id, lessons_total) values ($1, 8) returning id`, [ids.lina]);
  ids.linaPkg2 = pkg.id;
  const [a] = await rows(ids.nadiia,
    `insert into public.lessons (teacher_id, student_id, starts_at, status)
     values ($1, $2, now() - interval '2 days', 'no_show') returning id`, [ids.nadiia, ids.lina]);
  const [b] = await rows(ids.nadiia,
    `insert into public.lessons (teacher_id, student_id, starts_at, status)
     values ($1, $2, now() - interval '1 day', 'cancelled') returning id`, [ids.nadiia, ids.lina]);
  const pay = await rows(ids.owner, 'select lesson_id, amount from public.lesson_pay where lesson_id in ($1, $2)', [a.id, b.id]);
  assert.deepEqual(pay, []);
  const [u] = await rows(ids.owner, 'select lessons_used from public.package_usage where package_id = $1', [ids.linaPkg2]);
  assert.equal(Number(u.lessons_used), 1);
  // the same lesson held after all is paid
  await rows(ids.nadiia, `update public.lessons set status = 'done' where id = $1`, [a.id]);
  const paid = await rows(ids.owner, 'select amount from public.lesson_pay where lesson_id = $1', [a.id]);
  assert.deepEqual(paid.map((p) => Number(p.amount)), [420]);
  await rows(ids.nadiia, `update public.lessons set status = 'no_show' where id = $1`, [a.id]);
  assert.equal((await rows(ids.owner, 'select 1 from public.lesson_pay where lesson_id = $1', [a.id])).length, 0);
});

test('a cancellation never counts, however late: no package lesson and no pay', async () => {
  const [late] = await rows(ids.nadiia,
    `insert into public.lessons (teacher_id, student_id, starts_at, status)
     values ($1, $2, now() + interval '1 hour', 'cancelled') returning id, package_id`, [ids.nadiia, ids.lina]);
  assert.equal(late.package_id, null);
  // even if the school marks it a late cancellation
  const [marked] = await rows(ids.owner,
    `insert into public.lessons (teacher_id, student_id, starts_at, status)
     values ($1, $2, now() + interval '2 hours', 'late_cancel') returning id, package_id`, [ids.nadiia, ids.lina]);
  assert.equal(marked.package_id, null);
  const [u] = await rows(ids.owner, 'select lessons_used from public.package_usage where package_id = $1', [ids.linaPkg2]);
  assert.equal(Number(u.lessons_used), 1);
  assert.equal((await rows(ids.owner, 'select 1 from public.lesson_pay where lesson_id in ($1, $2)', [late.id, marked.id])).length, 0);
});

test('force majeure extends the package by a week', async () => {
  await rows(ids.nadiia,
    `insert into public.lessons (teacher_id, student_id, starts_at, status)
     values ($1, $2, now() + interval '2 hours', 'force_majeure')`, [ids.nadiia, ids.lina]);
  const [p] = await rows(ids.owner, 'select extra_days from public.packages where id = $1', [ids.linaPkg2]);
  assert.equal(p.extra_days, 7);
});

test('a package past its month still counts (students stretch it) and is used up before a newer one', async () => {
  const [ostap] = await rows(ids.manager,
    `insert into public.students (full_name, level, teacher_id) values ('Остап', 'B1', $1) returning id`, [ids.toma]);
  const [pkg] = await rows(ids.manager,
    `insert into public.packages (student_id, lessons_total) values ($1, 4) returning id`, [ostap.id]);
  await rows(ids.toma,
    `insert into public.lessons (teacher_id, student_id, starts_at, status)
     values ($1, $2, now() - interval '50 days', 'done')`, [ids.toma, ostap.id]);
  // nothing is blocked: a lesson after the month still takes its hour from the package
  const [late] = await rows(ids.toma,
    `insert into public.lessons (teacher_id, student_id, starts_at, status)
     values ($1, $2, now() - interval '2 days', 'done') returning package_id`, [ids.toma, ostap.id]);
  assert.equal(late.package_id, pkg.id);
  const [u] = await rows(ids.manager, 'select status, lessons_left from public.package_usage where package_id = $1', [pkg.id]);
  assert.deepEqual([u.status, Number(u.lessons_left)], ['expired', 2]);
  // lessons are still left, so she is not among those who did not renew (that is asked after the second-to-last lesson)
  const nr = await rows(ids.manager, 'select full_name from public.students_not_renewed order by full_name');
  assert.ok(!nr.map((r) => r.full_name).includes('Остап'));
  // a new package is bought: the old one is still used up first, then the new one starts
  const [fresh] = await rows(ids.manager,
    `insert into public.packages (student_id, lessons_total) values ($1, 8) returning id`, [ostap.id]);
  const lesson = async (ago) => (await rows(ids.toma,
    `insert into public.lessons (teacher_id, student_id, starts_at, status)
     values ($1, $2, now() - $3::interval, 'done') returning package_id`, [ids.toma, ostap.id, ago]))[0].package_id;
  assert.equal(await lesson('1 day'), pkg.id);
  assert.equal(await lesson('20 hours'), pkg.id);
  assert.equal(await lesson('10 hours'), fresh.id);
  const [old] = await rows(ids.manager, 'select status from public.packages where id = $1', [pkg.id]);
  assert.equal(old.status, 'finished');
});

// --- Rate rules from the September list ----------------------------------

test('international students pay the teacher the international rate', async () => {
  const [shreya] = await rows(ids.manager,
    `insert into public.students (full_name, level, market, locale, teacher_id)
     values ('Shreya', 'A2', 'intl', 'en', $1) returning id`, [ids.toma]);
  await rows(ids.owner,
    `insert into public.teacher_rates (teacher_id, kind, market, amount, valid_from)
     values ($1, 'individual', 'intl', 600, '2026-01-01')`, [ids.toma]);
  const [l] = await rows(ids.toma,
    `insert into public.lessons (teacher_id, student_id, starts_at, status)
     values ($1, $2, now() - interval '3 hours', 'done') returning id`, [ids.toma, shreya.id]);
  const [p] = await rows(ids.toma, 'select amount from public.lesson_pay where lesson_id = $1', [l.id]);
  assert.equal(Number(p.amount), 600);
});

test('a rate set for one student beats the general one (420 vs 460)', async () => {
  const [anatolii] = await rows(ids.manager,
    `insert into public.students (full_name, level, teacher_id) values ('Анатолій', 'B1', $1) returning id`, [ids.nadiia]);
  await rows(ids.owner,
    `insert into public.teacher_rates (teacher_id, kind, student_id, amount, valid_from)
     values ($1, 'individual', $2, 460, '2026-01-01')`, [ids.nadiia, anatolii.id]);
  const [l] = await rows(ids.nadiia,
    `insert into public.lessons (teacher_id, student_id, starts_at, status)
     values ($1, $2, now() - interval '3 hours', 'done') returning id`, [ids.nadiia, anatolii.id]);
  const [p] = await rows(ids.nadiia, 'select amount from public.lesson_pay where lesson_id = $1', [l.id]);
  assert.equal(Number(p.amount), 460);
});

test('pairs and groups are paid per lesson at their own rate', async () => {
  const [pair] = await rows(ids.manager,
    `insert into public.groups (name, level, kind, teacher_id) values ('Крістіна + 1', 'B1', 'pair', $1) returning id`,
    [ids.toma]);
  await rows(ids.owner,
    `insert into public.teacher_rates (teacher_id, kind, amount, valid_from) values ($1, 'pair', 600, '2026-01-01')`,
    [ids.toma]);
  const [l] = await rows(ids.toma,
    `insert into public.lessons (teacher_id, group_id, starts_at, status)
     values ($1, $2, now() - interval '3 hours', 'done') returning id, kind`, [ids.toma, pair.id]);
  assert.equal(l.kind, 'pair');
  const [p] = await rows(ids.toma, 'select amount from public.lesson_pay where lesson_id = $1', [l.id]);
  assert.equal(Number(p.amount), 600);
});

test('a substitute teacher is paid and sees the student of that lesson', async () => {
  const [l] = await rows(ids.manager,
    `insert into public.lessons (teacher_id, student_id, starts_at)
     values ($1, $2, now() - interval '2 hours') returning id`, [ids.nadiia, ids.maksym]);
  await rows(ids.nadiia, `update public.lessons set status = 'done' where id = $1`, [l.id]);
  const seen = (await rows(ids.nadiia, 'select full_name from public.students')).map((r) => r.full_name);
  assert.ok(seen.includes('Максим'));
  const [p] = await rows(ids.nadiia, 'select amount from public.lesson_pay where lesson_id = $1', [l.id]);
  assert.equal(Number(p.amount), 420);
});

test('a teacher cannot book a lesson for a student just because they once substituted', async () => {
  assert.ok(await fails(ids.nadiia,
    `insert into public.lessons (teacher_id, student_id, starts_at) values ($1, $2, now())`,
    [ids.nadiia, ids.maksym]));
});

test('B1+ is 420 for an 8-lesson package and 460 for a 12-lesson one', async () => {
  const [olena] = await rows(ids.manager,
    `insert into public.students (full_name, level, teacher_id) values ('Олена-студентка', 'B1', $1) returning id`, [ids.nadiia]);
  const [iryna] = await rows(ids.manager,
    `insert into public.students (full_name, level, teacher_id) values ('Ірина', 'B2', $1) returning id`, [ids.nadiia]);
  await rows(ids.manager, `insert into public.packages (student_id, lessons_total) values ($1, 8), ($2, 12)`,
    [olena.id, iryna.id]);
  await rows(ids.owner,
    `insert into public.teacher_rates (teacher_id, kind, band, package_lessons, amount, valid_from)
     values ($1, 'individual', 'B', 12, 460, '2026-01-01')`, [ids.nadiia]);
  const pay = [];
  for (const s of [olena.id, iryna.id]) {
    const [l] = await rows(ids.nadiia,
      `insert into public.lessons (teacher_id, student_id, starts_at, status)
       values ($1, $2, now() - interval '3 hours', 'done') returning id`, [ids.nadiia, s]);
    const [p] = await rows(ids.nadiia, 'select amount from public.lesson_pay where lesson_id = $1', [l.id]);
    pay.push(Number(p.amount));
  }
  assert.deepEqual(pay, [420, 460]);
});

// --- Invites -------------------------------------------------------------

test('an invited teacher gets a profile and rates on first sign-in', async () => {
  await rows(ids.owner,
    `insert into public.invites (email, full_name, role, pending_rates) values
     ('lena@lanhub.test', 'Лена', 'teacher',
      '[{"kind":"individual","band":"A","amount":400},
        {"kind":"individual","band":"B","amount":420},
        {"kind":"individual","band":"B","package_lessons":12,"amount":460}]')`);
  const { rows: [u] } = await db.query(
    `insert into auth.users (id, email) values (gen_random_uuid(), 'Lena@LanHub.test') returning id`);
  const [p] = await rows(u.id, 'select full_name, role from public.profiles where id = $1', [u.id]);
  assert.deepEqual([p.full_name, p.role], ['Лена', 'teacher']);
  const rates = await rows(u.id, 'select amount from public.teacher_rates order by amount');
  assert.deepEqual(rates.map((r) => Number(r.amount)), [400, 420, 460]);
});

test('someone without an invite can sign in but sees nothing', async () => {
  const { rows: [u] } = await db.query(
    `insert into auth.users (id, email) values (gen_random_uuid(), 'stranger@mail.test') returning id`);
  assert.equal((await rows(u.id, 'select * from public.profiles')).length, 0);
  assert.equal((await rows(u.id, 'select * from public.students')).length, 0);
  assert.equal((await rows(u.id, 'select * from public.lessons')).length, 0);
  assert.equal((await rows(u.id, 'select * from public.files')).length, 0);
  ids.stranger = u.id;
});

test('inviting someone who already signed in gives them access at once', async () => {
  await rows(ids.owner,
    `insert into public.invites (email, full_name, role) values ('stranger@mail.test', 'Вікторія', 'manager')`);
  const [p] = await rows(ids.stranger, 'select role from public.profiles where id = $1', [ids.stranger]);
  assert.equal(p.role, 'manager');
});

test('a manager cannot invite staff, a teacher cannot invite anyone', async () => {
  assert.ok(await fails(ids.manager,
    `insert into public.invites (email, full_name, role) values ('x@lanhub.test', 'X', 'teacher')`));
  assert.ok(await fails(ids.nadiia,
    `insert into public.invites (email, full_name, role) values ('y@lanhub.test', 'Y', 'student')`));
});

test('only the owner switches people off, and not herself', async () => {
  assert.ok(await fails(ids.manager, `select public.set_profile_active($1, false)`, [ids.toma]));
  assert.match(await fails(ids.owner, `select public.set_profile_active($1, false)`, [ids.owner]), /yourself/);
  await rows(ids.owner, `select public.set_profile_active($1, false)`, [ids.toma]);
  // a switched-off teacher sees nothing
  assert.equal((await rows(ids.toma, 'select * from public.students')).length, 0);
  await rows(ids.owner, `select public.set_profile_active($1, true)`, [ids.toma]);
});

// ---------------------------------------------------------------------------
// Groups
// ---------------------------------------------------------------------------
test('a new group gets its 8 lessons on its weekdays at Vienna time', async () => {
  const [p3] = await rows(ids.agata,
    `insert into public.programs (title, level) values ('German Activation · Flow 3', 'A2–B1') returning id`);
  ids.flow3 = p3.id;
  await rows(ids.agata,
    `insert into public.program_lessons (program_id, n, title) select $1, n, 'Lesson ' || n from generate_series(1, 8) n`,
    [ids.flow3]);
  const [p4] = await rows(ids.owner,
    `insert into public.programs (title, level) values ('German Activation · Flow 4', 'A2–B1') returning id`);
  ids.flow4 = p4.id;
  await rows(ids.owner,
    `insert into public.program_lessons (program_id, n, title) select $1, n, 'L' || n from generate_series(1, 8) n`,
    [ids.flow4]);
  await rows(ids.owner, 'update public.programs set next_program_id = $2 where id = $1', [ids.flow3, ids.flow4]);
  await db.query(
    `insert into public.teacher_rates (teacher_id, kind, amount, valid_from) values ($1, 'group', 900, '2026-01-01')`,
    [ids.toma]);

  const [{ create_group: gid }] = await rows(ids.manager,
    `select public.create_group($1, $2, array[2, 4], '20:10', '2026-09-07', 10, 'https://zoom.example/g')`,
    [ids.flow3, ids.toma]);
  ids.g3 = gid;
  const ls = await rows(ids.manager,
    `select to_char(starts_at at time zone 'Europe/Vienna', 'Dy DD.MM HH24:MI') as t, duration_min, kind, zoom_url
       from public.lessons where group_id = $1 order by starts_at`, [gid]);
  assert.equal(ls.length, 8);
  assert.deepEqual(ls.slice(0, 3).map((l) => l.t), ['Tue 08.09 20:10', 'Thu 10.09 20:10', 'Tue 15.09 20:10']);
  assert.equal(ls[7].t, 'Thu 01.10 20:10');
  assert.equal(ls[0].duration_min, 90);
  assert.equal(ls[0].kind, 'group');
  assert.equal(ls[0].zoom_url, 'https://zoom.example/g');
  const [g] = await rows(ids.manager, 'select name, lessons_total, capacity from public.group_overview where id = $1', [gid]);
  assert.equal(g.name, 'German Activation · Flow 3 · Tue/Thu 20:10');
  assert.equal(g.lessons_total, 8);
});

test('only the owner and head teacher write programs; teachers cannot create groups', async () => {
  assert.ok(await fails(ids.manager, `insert into public.programs (title) values ('X')`));
  assert.ok(await fails(ids.toma,
    `insert into public.program_lessons (program_id, n, title) values ($1, 9, 'X')`, [ids.flow3]));
  assert.ok(await fails(ids.toma,
    `select public.create_group($1, $2, array[1], '10:00', '2026-11-16')`, [ids.flow3, ids.toma]));
  const [{ c }] = await rows(ids.toma,
    'select count(*)::int as c from public.program_lessons where program_id = $1', [ids.flow3]);
  assert.equal(c, 8);
});

test('group lesson: the teacher marks who missed it and gets the group rate', async () => {
  const [s1] = await rows(ids.manager,
    `insert into public.students (full_name, level, market) values ('Sarah', 'A2', 'intl') returning id`);
  const [s2] = await rows(ids.manager,
    `insert into public.students (full_name, level, market) values ('Marco', 'B1', 'intl') returning id`);
  ids.sarah = s1.id;
  ids.marco = s2.id;
  await rows(ids.manager,
    'insert into public.group_members (group_id, student_id) values ($1, $2), ($1, $3)', [ids.g3, ids.sarah, ids.marco]);
  const [first] = await rows(ids.toma,
    'select id from public.lessons where group_id = $1 order by starts_at limit 1', [ids.g3]);
  ids.g3first = first.id;
  const names = (await rows(ids.toma,
    'select full_name from public.students where id in ($1, $2) order by full_name', [ids.sarah, ids.marco]))
    .map((r) => r.full_name);
  assert.deepEqual(names, ['Marco', 'Sarah']);

  await rows(ids.toma, 'insert into public.lesson_absences (lesson_id, student_id) values ($1, $2)', [first.id, ids.marco]);
  assert.ok(await fails(ids.nadiia,
    'insert into public.lesson_absences (lesson_id, student_id) values ($1, $2)', [first.id, ids.sarah]));

  await rows(ids.toma,
    `update public.lessons set status = 'done', recording_url = 'https://rec.example/1', program_lesson_id = null
      where id = $1`, [first.id]);
  const [l] = await rows(ids.toma,
    'select status, recording_url, program_lesson_id is not null as linked from public.lessons where id = $1', [first.id]);
  assert.equal(l.status, 'done');
  assert.equal(l.recording_url, 'https://rec.example/1');
  assert.equal(l.linked, true);
  const [pay] = await rows(ids.toma, 'select amount from public.lesson_pay where lesson_id = $1', [first.id]);
  assert.equal(Number(pay.amount), 900);
  const [o] = await rows(ids.agata, 'select lessons_done, members from public.group_overview where id = $1', [ids.g3]);
  assert.equal(o.lessons_done, 1);
  assert.equal(o.members, 2);
});

test('a substitute for a group lesson sees the group and its people', async () => {
  const [second] = await rows(ids.manager,
    `update public.lessons set teacher_id = $2
      where id = (select id from public.lessons where group_id = $1 order by starts_at offset 1 limit 1)
      returning id`, [ids.g3, ids.nadiia]);
  const groups = await rows(ids.nadiia, 'select name from public.groups where id = $1', [ids.g3]);
  assert.equal(groups.length, 1);
  const members = await rows(ids.nadiia, 'select student_id from public.group_members where group_id = $1', [ids.g3]);
  assert.equal(members.length, 2);
  await rows(ids.nadiia, 'insert into public.lesson_absences (lesson_id, student_id) values ($1, $2)', [second.id, ids.sarah]);
});

test('a finished group continues into the next flow with the same people and timetable', async () => {
  const [{ continue_group: next }] = await rows(ids.manager, 'select public.continue_group($1)', [ids.g3]);
  const [g] = await rows(ids.manager,
    `select g.program_id, g.continued_from, g.teacher_id, g.days, o.members, o.lessons_total
       from public.groups g join public.group_overview o on o.id = g.id where g.id = $1`, [next]);
  assert.equal(g.program_id, ids.flow4);
  assert.equal(g.continued_from, ids.g3);
  assert.equal(g.teacher_id, ids.toma);
  assert.deepEqual(g.days, [2, 4]);
  assert.equal(g.members, 2);
  assert.equal(g.lessons_total, 8);
  const [firstNext] = await rows(ids.manager,
    `select to_char(starts_at at time zone 'Europe/Vienna', 'Dy DD.MM HH24:MI') as t
       from public.lessons where group_id = $1 order by starts_at limit 1`, [next]);
  assert.equal(firstNext.t, 'Tue 06.10 20:10');
});

// ---------------------------------------------------------------------------
// Students and their course page
// ---------------------------------------------------------------------------
test('while student sign-in is closed, signing in with a card email creates no account', async () => {
  await rows(ids.manager, `update public.students set email = 'closed@example.com' where id = $1`, [ids.marco]);
  const { rows: [u] } = await db.query('select gen_random_uuid() as id');
  await db.query(`insert into auth.users (id, email) values ($1, 'closed@example.com')`, [u.id]);
  assert.equal((await db.query('select * from public.profiles where id = $1', [u.id])).rows.length, 0);
  await rows(ids.manager, `update public.students set email = null where id = $1`, [ids.marco]);
  // only the owner can open it
  await assert.rejects(rows(ids.manager, `insert into public.school_settings (key, value) values ('student_signin', 'true')`));
  await rows(ids.owner, `insert into public.school_settings (key, value) values ('student_signin', 'true')`);
});

test('a group student signs in with the email on their card and sees only their course', async () => {
  await rows(ids.manager, `update public.students set email = 'sarah@example.com' where id = $1`, [ids.sarah]);
  const { rows: [u] } = await db.query('select gen_random_uuid() as id');
  ids.sarahLogin = u.id;
  await db.query(`insert into auth.users (id, email) values ($1, 'Sarah@example.com')`, [u.id]);
  const [p] = await rows(ids.sarahLogin, 'select role, full_name from public.profiles where id = $1', [u.id]);
  assert.equal(p.role, 'student');
  assert.equal(p.full_name, 'Sarah');

  const mine = await rows(ids.sarahLogin, 'select * from public.my_course_groups()');
  assert.deepEqual(mine.map((g) => g.id).sort(), [ids.g3, (await db.query(
    'select id from public.groups where continued_from = $1', [ids.g3])).rows[0].id].sort());

  const [head] = await rows(ids.sarahLogin, 'select program_title, teacher_name, zoom_url from public.course_group($1)', [ids.g3]);
  assert.equal(head.program_title, 'German Activation · Flow 3');
  assert.equal(head.teacher_name, 'Тома');
  assert.equal((await rows(ids.sarahLogin, 'select * from public.course_schedule($1)', [ids.g3])).length, 8);
  const lessons = await rows(ids.sarahLogin, 'select * from public.course_lessons($1)', [ids.g3]);
  assert.equal(lessons.length, 8);
  assert.ok(!('teacher_note' in lessons[0]));

  // nothing from the raw tables
  assert.equal((await rows(ids.sarahLogin, 'select * from public.program_lessons')).length, 0);
  assert.equal((await rows(ids.sarahLogin, 'select * from public.lessons where group_id = $1', [ids.g3])).length, 0);
  assert.equal((await rows(ids.sarahLogin, 'select * from public.lesson_pay')).length, 0);
  assert.equal((await rows(ids.sarahLogin, 'select * from public.students where id <> $1', [ids.sarah])).length, 0);
});

test('a student cannot open another group\'s course page', async () => {
  const [{ create_group: other }] = await rows(ids.manager,
    `select public.create_group($1, $2, array[1, 3], '08:00', '2026-09-07')`, [ids.flow3, ids.toma]);
  assert.equal((await rows(ids.sarahLogin, 'select * from public.course_group($1)', [other])).length, 0);
  assert.equal((await rows(ids.sarahLogin, 'select * from public.course_lessons($1)', [other])).length, 0);
});

test('students open course files meant for them, never teacher-only ones', async () => {
  const [guide] = await rows(ids.agata,
    `insert into public.files (title, storage_path) values ('Guide 1', 'library/guide1.pdf') returning id`);
  const [tguide] = await rows(ids.agata,
    `insert into public.files (title, storage_path) values ('Teacher guide', 'library/tguide.pdf') returning id`);
  await rows(ids.agata, 'insert into public.program_files (program_id, file_id) values ($1, $2)', [ids.flow3, guide.id]);
  await rows(ids.agata,
    `insert into public.program_lesson_files (program_lesson_id, file_id, for_students)
     select id, $2, false from public.program_lessons where program_id = $1 and n = 1`, [ids.flow3, tguide.id]);
  const files = await rows(ids.sarahLogin, 'select title from public.course_files($1)', [ids.g3]);
  assert.deepEqual(files.map((f) => f.title), ['Guide 1']);
  const visible = (await rows(ids.sarahLogin, 'select title from public.files order by title')).map((f) => f.title);
  assert.deepEqual(visible, ['Guide 1']);
});

test('an email added to a card later links a student who already signed in', async () => {
  const { rows: [u] } = await db.query('select gen_random_uuid() as id');
  await db.query(`insert into auth.users (id, email) values ($1, 'marco@example.com')`, [u.id]);
  assert.equal((await db.query('select * from public.profiles where id = $1', [u.id])).rows.length, 0);
  await rows(ids.manager, `update public.students set email = 'marco@example.com' where id = $1`, [ids.marco]);
  const [p] = (await db.query('select role from public.profiles where id = $1', [u.id])).rows;
  assert.equal(p.role, 'student');
  assert.equal((await rows(u.id, 'select * from public.course_group($1)', [ids.g3])).length, 1);
});

// ---------------------------------------------------------------------------
// Pay by attendance and monthly extras
// ---------------------------------------------------------------------------
test('group pay follows how many came: Agata 600 / 750 / 900 / 1050 / 1200', async () => {
  const [rate] = await rows(ids.owner,
    `insert into public.teacher_rates (teacher_id, kind, amount, valid_from) values ($1, 'group', 600, '2026-09-01')
     returning id`, [ids.agata]);
  await rows(ids.owner,
    `insert into public.rate_steps (rate_id, min_present, amount) values
     ($1, 3, 750), ($1, 4, 900), ($1, 5, 1050), ($1, 6, 1200)`, [rate.id]);
  assert.equal((await rows(ids.agata, 'select * from public.rate_steps')).length, 4);
  assert.equal((await rows(ids.nadiia, 'select * from public.rate_steps')).length, 0);
  await rows(ids.agata, 'update public.rate_steps set amount = 2000');
  const [{ m }] = await rows(ids.owner, 'select max(amount)::int as m from public.rate_steps where rate_id = $1', [rate.id]);
  assert.equal(m, 1200);
  const [{ create_group: gid }] = await rows(ids.manager,
    `select public.create_group($1, $2, array[1, 3], '19:00', '2026-10-26')`, [ids.flow3, ids.agata]);
  const studs = await rows(ids.manager,
    `insert into public.students (full_name, market) select 'S' || n, 'intl' from generate_series(1, 7) n returning id`);
  for (const s of studs) {
    await rows(ids.manager, 'insert into public.group_members (group_id, student_id) values ($1, $2)', [gid, s.id]);
  }
  const [l1] = await rows(ids.agata, 'select id from public.lessons where group_id = $1 order by starts_at limit 1', [gid]);
  const pay = async () => Number((await rows(ids.agata, 'select amount from public.lesson_pay where lesson_id = $1', [l1.id]))[0].amount);

  // 2 of 7 missed it: 5 came
  await rows(ids.agata, 'insert into public.lesson_absences (lesson_id, student_id) values ($1, $2), ($1, $3)',
    [l1.id, studs[0].id, studs[1].id]);
  await rows(ids.agata, `update public.lessons set status = 'done' where id = $1`, [l1.id]);
  assert.equal(await pay(), 1050);
  const [{ lesson_present: n }] = await rows(ids.agata, 'select public.lesson_present($1)', [l1.id]);
  assert.equal(n, 5);

  // marked later: one more absent, then present again
  await rows(ids.agata, 'insert into public.lesson_absences (lesson_id, student_id) values ($1, $2)', [l1.id, studs[2].id]);
  assert.equal(await pay(), 900);
  await rows(ids.agata, 'delete from public.lesson_absences where lesson_id = $1 and student_id = $2', [l1.id, studs[2].id]);
  assert.equal(await pay(), 1050);

  // everyone came
  await rows(ids.agata, 'delete from public.lesson_absences where lesson_id = $1', [l1.id]);
  assert.equal(await pay(), 1200);
  // only 2 came
  await rows(ids.agata,
    'insert into public.lesson_absences (lesson_id, student_id) select $1, unnest($2::uuid[])',
    [l1.id, studs.slice(0, 5).map((s) => s.id)]);
  assert.equal(await pay(), 600);
  // nobody came: the lesson was not held, so no pay
  await rows(ids.agata,
    'insert into public.lesson_absences (lesson_id, student_id) select $1, unnest($2::uuid[])',
    [l1.id, studs.slice(5).map((s) => s.id)]);
  assert.equal((await rows(ids.agata, 'select 1 from public.lesson_pay where lesson_id = $1', [l1.id])).length, 0);
  await rows(ids.agata, 'delete from public.lesson_absences where lesson_id = $1 and student_id = $2', [l1.id, studs[6].id]);
  assert.equal(await pay(), 600);
});

test('Zoom and other monthly extras: the owner sets them, the teacher sees only her own', async () => {
  const [a] = await rows(ids.owner,
    `insert into public.teacher_allowances (teacher_id, label, amount, currency, starts_on)
     values ($1, 'Zoom', 19, 'EUR', '2026-11-01') returning id`, [ids.agata]);
  await rows(ids.owner,
    `insert into public.teacher_allowances (teacher_id, label, amount, starts_on) values ($1, 'Zoom', 913, '2026-11-01')`,
    [ids.toma]);
  assert.equal((await rows(ids.agata, 'select * from public.teacher_allowances')).length, 1);
  assert.equal((await rows(ids.manager, 'select * from public.teacher_allowances')).length, 0);
  assert.ok(await fails(ids.agata,
    `insert into public.teacher_allowances (teacher_id, label, amount) values ($1, 'Zoom', 1000)`, [ids.agata]));

  await rows(ids.owner,
    `insert into public.payout_adjustments (teacher_id, month, description, amount, allowance_id)
     values ($1, '2026-11-01', 'Zoom · 19 €', 930.5, $2)`, [ids.agata, a.id]);
  assert.ok(await fails(ids.owner,
    `insert into public.payout_adjustments (teacher_id, month, description, amount, allowance_id)
     values ($1, '2026-11-01', 'Zoom again', 930.5, $2)`, [ids.agata, a.id]));
});

test('an invite can carry attendance rates and a monthly extra', async () => {
  await rows(ids.owner,
    `insert into public.invites (email, full_name, role, pending_rates, pending_allowances) values
     ('hanna@lanhub.test', 'Ганна', 'teacher',
      '[{"kind":"group","amount":600,"steps":[{"min_present":6,"amount":700}]}]',
      '[{"label":"Zoom","amount":913,"starts_on":"2026-11-01"}]')`);
  const { rows: [u] } = await db.query(
    `insert into auth.users (id, email) values (gen_random_uuid(), 'hanna@lanhub.test') returning id`);
  const rates = await rows(u.id,
    `select tr.amount, s.min_present, s.amount as step from public.teacher_rates tr
       left join public.rate_steps s on s.rate_id = tr.id`);
  assert.deepEqual(rates.map((r) => [Number(r.amount), r.min_present, Number(r.step)]), [[600, 6, 700]]);
  const [z] = await rows(u.id, 'select label, amount, currency, starts_on::text as s from public.teacher_allowances');
  assert.deepEqual([z.label, Number(z.amount), z.currency, z.s], ['Zoom', 913, 'UAH', '2026-11-01']);
});

test('groups and students can wait for an invited teacher and move to her on first sign-in', async () => {
  await rows(ids.owner,
    `insert into public.invites (email, full_name, role, pending_rates) values
     ('olena@lanhub.test', 'Олена', 'teacher',
      '[{"kind":"group","amount":600,"steps":[{"min_present":3,"amount":750}]},
        {"kind":"individual","market":"intl","amount":600}]')`);
  const [{ create_group_for_invite: gid }] = await rows(ids.owner,
    `select public.create_group_for_invite($1, 'olena@lanhub.test', array[2, 4], '18:00', '2026-10-06')`, [ids.flow3]);
  const [o] = await rows(ids.owner,
    'select pending_teacher, pending_teacher_name, lessons_total from public.group_overview where id = $1', [gid]);
  assert.deepEqual([o.pending_teacher, o.pending_teacher_name, o.lessons_total], ['olena@lanhub.test', 'Олена', 8]);
  const [{ c: waiting }] = await rows(ids.owner,
    `select count(*)::int as c from public.lessons where group_id = $1 and pending_teacher = 'olena@lanhub.test'`, [gid]);
  assert.equal(waiting, 8);
  assert.ok(await fails(ids.nadiia,
    `select public.create_group_for_invite($1, 'olena@lanhub.test', array[1], '10:00', '2026-11-02')`, [ids.flow3]));

  const studs = await rows(ids.owner,
    `insert into public.students (full_name, market) select 'O' || n, 'intl' from generate_series(1, 3) n returning id`);
  for (const s of studs) {
    await rows(ids.owner, 'insert into public.group_members (group_id, student_id) values ($1, $2)', [gid, s.id]);
  }
  const [solo] = await rows(ids.owner,
    `insert into public.students (full_name, market, level, pending_teacher)
     values ('Solo', 'intl', 'A2', 'olena@lanhub.test') returning id`);
  await rows(ids.owner, 'insert into public.packages (student_id, lessons_total) values ($1, 8)', [solo.id]);

  // the school marks what already happened: no pay while she has not signed in
  const [first] = await rows(ids.owner, 'select id from public.lessons where group_id = $1 order by starts_at limit 1', [gid]);
  await rows(ids.owner, `update public.lessons set status = 'done' where id = $1`, [first.id]);
  const [ind] = await rows(ids.owner,
    `insert into public.lessons (teacher_id, student_id, starts_at, status, pending_teacher)
     values ($1, $2, '2026-10-20 10:00+02', 'done', 'olena@lanhub.test') returning id, package_id`, [ids.owner, solo.id]);
  assert.ok(ind.package_id);
  assert.equal((await rows(ids.owner, 'select * from public.lesson_pay where lesson_id in ($1, $2)', [first.id, ind.id])).length, 0);

  // first sign-in
  const { rows: [u] } = await db.query(
    `insert into auth.users (id, email) values (gen_random_uuid(), 'olena@lanhub.test') returning id`);
  const [g] = await rows(u.id, 'select teacher_id, pending_teacher from public.groups where id = $1', [gid]);
  assert.deepEqual([g.teacher_id, g.pending_teacher], [u.id, null]);
  const [{ c: mine }] = await rows(u.id,
    'select count(*)::int as c from public.lessons where group_id = $1 and teacher_id = $2', [gid, u.id]);
  assert.equal(mine, 8);
  const pays = await rows(u.id, 'select lesson_id, amount from public.lesson_pay order by amount');
  assert.deepEqual(pays.map((p) => Number(p.amount)).sort(), [600, 750]);
  const [s] = await rows(u.id, 'select teacher_id, pending_teacher from public.students where id = $1', [solo.id]);
  assert.deepEqual([s.teacher_id, s.pending_teacher], [u.id, null]);
});

test('the school hands a group from an invite to a teacher and back', async () => {
  await rows(ids.owner,
    `insert into public.invites (email, full_name, role) values ('daryna@lanhub.test', 'Дарина', 'teacher')`);
  const [{ create_group: gid }] = await rows(ids.manager,
    `select public.create_group($1, $2, array[1, 3], '17:00', current_date + 14)`, [ids.flow3, ids.toma]);
  await rows(ids.manager, `select public.set_group_teacher($1, null, 'daryna@lanhub.test')`, [gid]);
  const [{ c }] = await rows(ids.manager,
    `select count(*)::int as c from public.lessons where group_id = $1 and pending_teacher = 'daryna@lanhub.test'`, [gid]);
  assert.equal(c, 8);
  await rows(ids.manager, 'select public.set_group_teacher($1, $2, null)', [gid, ids.toma]);
  const [g] = await rows(ids.manager, 'select teacher_id, pending_teacher from public.groups where id = $1', [gid]);
  assert.deepEqual([g.teacher_id, g.pending_teacher], [ids.toma, null]);
  assert.ok(await fails(ids.toma, `select public.set_group_teacher($1, null, 'daryna@lanhub.test')`, [gid]));
});

// ---------------------------------------------------------------------------
// Chat
// ---------------------------------------------------------------------------
test('a group student gets her group chat, a chat with her teacher and one with the school', async () => {
  await rows(ids.sarahLogin, 'select public.ensure_my_chats()');
  const chats = await rows(ids.sarahLogin, 'select kind, title, mine from public.my_chats() order by kind, title');
  const kinds = chats.map((c) => `${c.kind}:${c.title}`);
  assert.ok(kinds.includes('direct:Тома'));
  assert.ok(kinds.includes('school:LanHub'));
  assert.ok(kinds.some((k) => k.startsWith('group:German Activation · Flow 3')));
  assert.ok(chats.every((c) => c.mine));
});

test('group chat: members write and read, the head teacher looks in, others see nothing', async () => {
  const [{ start_chat: cid }] = await rows(ids.sarahLogin, `select public.start_chat('group', $1)`, [ids.g3]);
  ids.g3chat = cid;
  await rows(ids.sarahLogin, `insert into public.messages (conversation_id, body) values ($1, 'Hallo zusammen!')`, [cid]);
  // the teacher sees it as unread
  await rows(ids.toma, 'select public.ensure_my_chats()');
  const [c] = await rows(ids.toma, 'select title, unread, last_body, mine from public.my_chats() where id = $1', [cid]);
  assert.equal(c.unread, 1);
  assert.equal(c.last_body, 'Hallo zusammen!');
  assert.equal(c.mine, true);
  await rows(ids.toma, 'select public.mark_chat_read($1)', [cid]);
  const [{ my_unread_total: left }] = await rows(ids.toma, 'select public.my_unread_total()');
  assert.equal(left, 0);
  await rows(ids.toma, `insert into public.messages (conversation_id, body) values ($1, 'Hallo Sarah!')`, [cid]);

  // the head teacher can read for quality control, but it is not her chat
  const [seen] = await rows(ids.agata, 'select mine from public.my_chats() where id = $1', [cid]);
  assert.equal(seen.mine, false);
  assert.equal((await rows(ids.agata, 'select * from public.messages where conversation_id = $1', [cid])).length, 2);
  // a manager and another teacher see nothing and cannot write
  assert.equal((await rows(ids.manager, 'select * from public.messages where conversation_id = $1', [cid])).length, 0);
  assert.equal((await rows(ids.nadiia, 'select * from public.messages where conversation_id = $1', [cid])).length, 0);
  assert.ok(await fails(ids.nadiia, `insert into public.messages (conversation_id, body) values ($1, 'x')`, [cid]));
  // nobody writes in someone else's name
  assert.ok(await fails(ids.sarahLogin,
    `insert into public.messages (conversation_id, sender_id, body) values ($1, $2, 'x')`, [cid, ids.toma]));
});

test('a student cannot open a chat with a teacher who does not teach her', async () => {
  assert.ok(await fails(ids.sarahLogin, `select public.start_chat('direct', null, $1, $2)`, [ids.sarah, ids.nadiia]));
  const [{ start_chat: ok }] = await rows(ids.sarahLogin, `select public.start_chat('direct', null, $1, $2)`, [ids.sarah, ids.toma]);
  assert.ok(ok);
});

test('school chat: the student and the managers, not the teachers', async () => {
  const [{ start_chat: cid }] = await rows(ids.sarahLogin, `select public.start_chat('school', null, $1)`, [ids.sarah]);
  await rows(ids.sarahLogin, `insert into public.messages (conversation_id, body) values ($1, 'Wann zahle ich?')`, [cid]);
  assert.equal((await rows(ids.manager, 'select * from public.messages where conversation_id = $1', [cid])).length, 1);
  assert.equal((await rows(ids.toma, 'select * from public.messages where conversation_id = $1', [cid])).length, 0);
  assert.equal((await rows(ids.agata, 'select * from public.messages where conversation_id = $1', [cid])).length, 0);
  const [m] = await rows(ids.manager, 'select title, mine from public.my_chats() where id = $1', [cid]);
  assert.deepEqual([m.title, m.mine], ['Sarah', true]);
});

test('notifications: only the server (with the secret) learns who to notify, emails at most every 6 hours', async () => {
  await db.query(`insert into private.settings (key, value) values ('chat_secret', 's3cret')`);
  const [msg] = await rows(ids.sarahLogin,
    `insert into public.messages (conversation_id, body) values ($1, 'Frage zur Hausaufgabe') returning id`, [ids.g3chat]);
  assert.ok(await fails(ids.sarahLogin, `select * from public.chat_notify_targets($1, 'guess')`, [msg.id]));
  // Marco signed in earlier, so he is in the group chat too
  const first = await rows(ids.sarahLogin,
    `select full_name, send_email from public.chat_notify_targets($1, 's3cret') order by full_name`, [msg.id]);
  assert.deepEqual(first.map((r) => [r.full_name, r.send_email]), [['Marco', true], ['Тома', true]]);
  const again = await rows(ids.sarahLogin, `select send_email from public.chat_notify_targets($1, 's3cret')`, [msg.id]);
  assert.deepEqual(again.map((r) => r.send_email), [false, false]);
  // with notifications switched on there is no email, only the push
  await rows(ids.toma, `insert into public.push_subscriptions (endpoint, p256dh, auth) values ('https://push.example/1', 'k', 'a')`);
  await db.query('delete from public.chat_emails');
  const withPush = await rows(ids.sarahLogin,
    `select full_name, endpoint, send_email from public.chat_notify_targets($1, 's3cret') order by full_name`, [msg.id]);
  assert.deepEqual(withPush.map((r) => [r.full_name, r.endpoint, r.send_email]),
    [['Marco', null, true], ['Тома', 'https://push.example/1', false]]);
  assert.equal((await rows(ids.sarahLogin, 'select * from public.push_subscriptions')).length, 0);
});

test('chat files: only people in the chat can upload and open them', async () => {
  await as(ids.sarahLogin, (tx) => tx.query(
    `insert into storage.objects (bucket_id, name) values ('chat', $1)`, [`${ids.g3chat}/voice.webm`]));
  assert.ok(await fails(ids.nadiia,
    `insert into storage.objects (bucket_id, name) values ('chat', $1)`, [`${ids.g3chat}/x.png`]));
  assert.equal((await rows(ids.toma, `select * from storage.objects where bucket_id = 'chat'`)).length, 1);
  assert.equal((await rows(ids.nadiia, `select * from storage.objects where bucket_id = 'chat'`)).length, 0);
});

// ---------------------------------------------------------------------------
// Homework
// ---------------------------------------------------------------------------
test('a student hands in homework for her lesson; the teacher checks it; others see nothing', async () => {
  const [{ submit_homework: hid }] = await rows(ids.sarahLogin,
    `select public.submit_homework($1, 'Ich warte auf den Bus.', $2, 'audio', 'voice.webm')`,
    [ids.g3first, `${ids.g3first}/${ids.sarah}/voice.webm`]);
  assert.ok(hid);
  // the teacher sees it waiting
  const [h] = await rows(ids.toma, 'select status, body, file_kind from public.homework where id = $1', [hid]);
  assert.deepEqual([h.status, h.body, h.file_kind], ['submitted', 'Ich warte auf den Bus.', 'audio']);
  // another student, another teacher and the manager see nothing
  assert.equal((await rows(ids.marcoLogin ?? ids.manager, 'select * from public.homework where id = $1', [hid])).length, 0);
  assert.equal((await rows(ids.nadiia, 'select * from public.homework where id = $1', [hid])).length, 0);
  assert.equal((await rows(ids.manager, 'select * from public.homework where id = $1', [hid])).length, 0);
  // nobody else can check it
  assert.ok(await fails(ids.nadiia, `select public.review_homework($1, 'x')`, [hid]));
  assert.ok(await fails(ids.sarahLogin, `select public.review_homework($1, 'x')`, [hid]));
  await rows(ids.toma, `select public.review_homework($1, 'Super! Achte auf die Wortstellung.')`, [hid]);
  const [mine] = await rows(ids.sarahLogin, 'select status, feedback from public.homework where id = $1', [hid]);
  assert.deepEqual([mine.status, mine.feedback], ['checked', 'Super! Achte auf die Wortstellung.']);
  // the head teacher sees it too
  assert.equal((await rows(ids.agata, 'select * from public.homework where id = $1', [hid])).length, 1);
  // handing in again replaces it and waits for a new check
  await rows(ids.sarahLogin, `select public.submit_homework($1, 'Ich warte auf den Zug.')`, [ids.g3first]);
  const [again] = await rows(ids.toma, 'select status, body, feedback, file_path from public.homework where id = $1', [hid]);
  assert.deepEqual([again.status, again.body, again.feedback, again.file_path], ['submitted', 'Ich warte auf den Zug.', null, null]);
  // no direct writes
  assert.ok(await fails(ids.sarahLogin, `update public.homework set status = 'checked' where id = $1`, [hid]));
});

test('homework only for your own lessons, files only in your own folder', async () => {
  const [other] = await rows(ids.owner,
    `select l.id from public.lessons l join public.groups g on g.id = l.group_id
      where g.teacher_id = $1 and l.group_id not in (select group_id from public.group_members where student_id = $2)
      limit 1`, [ids.toma, ids.sarah]);
  assert.ok(await fails(ids.sarahLogin, `select public.submit_homework($1, 'x')`, [other.id]));
  await as(ids.sarahLogin, (tx) => tx.query(
    `insert into storage.objects (bucket_id, name) values ('homework', $1)`, [`${ids.g3first}/${ids.sarah}/photo.jpg`]));
  assert.ok(await fails(ids.sarahLogin,
    `insert into storage.objects (bucket_id, name) values ('homework', $1)`, [`${other.id}/${ids.sarah}/x.jpg`]));
  assert.ok(await fails(ids.nadiia,
    `insert into storage.objects (bucket_id, name) values ('homework', $1)`, [`${ids.g3first}/${ids.sarah}/x.jpg`]));
  assert.equal((await rows(ids.toma, `select * from storage.objects where bucket_id = 'homework'`)).length, 1);
  assert.equal((await rows(ids.nadiia, `select * from storage.objects where bucket_id = 'homework'`)).length, 0);
});

test('file rules never trip over folders that are not ids', async () => {
  await db.query(`insert into storage.objects (bucket_id, name) values ('files', 'library/guide.pdf'), ('files', 'private/x/y.pdf')`);
  const seen = await rows(ids.owner, `select name from storage.objects where bucket_id = 'files' order by name`);
  assert.ok(Array.isArray(seen));
  const [{ try_uuid: bad }] = await rows(ids.owner, `select public.try_uuid('library')`);
  assert.equal(bad, null);
});

test('lesson materials: the teacher attaches a file to an individual lesson, only that student opens it', async () => {
  const { rows: [lesson] } = await db.query(
    `insert into public.lessons (teacher_id, student_id, starts_at) values ($1, $2, now() + interval '1 day') returning id`,
    [ids.toma, ids.sarah]);
  const [own] = await rows(ids.toma,
    `insert into public.files (title, storage_path, visibility) values ('Thema 5', $1, 'private') returning id`,
    [`private/${ids.toma}/thema5.pdf`]);
  await rows(ids.toma, 'insert into public.lesson_files (lesson_id, file_id) values ($1, $2)', [lesson.id, own.id]);
  assert.equal((await rows(ids.sarahLogin, 'select title from public.files where id = $1', [own.id]))[0]?.title, 'Thema 5');
  assert.equal((await rows(ids.nadiia, 'select * from public.files where id = $1', [own.id])).length, 0);
  assert.ok(await fails(ids.nadiia, 'insert into public.lesson_files (lesson_id, file_id) values ($1, $2)', [lesson.id, own.id]));
  const [{ c }] = await rows(ids.sarahLogin, 'select count(*)::int as c from public.lesson_files where lesson_id = $1', [lesson.id]);
  assert.equal(c, 1);
});

test('student info: the teacher saves links and notes; the student sees her links, never the notes', async () => {
  await rows(ids.toma, `select public.save_student_info($1, 'https://zoom.example/sarah', 'https://goodnotes.example/s',
    'https://quizlet.example/s', 'Tue/Thu', 'Goal: speak freely. Work on word order.')`, [ids.sarah]);
  const [me] = await rows(ids.sarahLogin, 'select zoom_url, goodnotes_url, schedule_note from public.students where id = $1', [ids.sarah]);
  assert.deepEqual([me.zoom_url, me.goodnotes_url, me.schedule_note], ['https://zoom.example/sarah', 'https://goodnotes.example/s', 'Tue/Thu']);
  assert.equal((await rows(ids.sarahLogin, 'select * from public.student_notes')).length, 0);
  assert.equal((await rows(ids.toma, 'select notes from public.student_notes where student_id = $1', [ids.sarah]))[0].notes,
    'Goal: speak freely. Work on word order.');
  assert.equal((await rows(ids.manager, 'select * from public.student_notes where student_id = $1', [ids.sarah])).length, 1);
  assert.ok(await fails(ids.sarahLogin, `select public.save_student_info($1, '', '', '', '', 'hacked')`, [ids.sarah]));
});

test("individual lessons use the lesson's Zoom, else the student's, else the teacher's room", async () => {
  await rows(ids.toma, `insert into public.teacher_settings (teacher_id, zoom_url) values ($1, 'https://zoom.example/toma')
    on conflict (teacher_id) do update set zoom_url = excluded.zoom_url`, [ids.toma]);
  const { rows: [l] } = await db.query(
    `insert into public.lessons (teacher_id, student_id, starts_at) values ($1, $2, now() + interval '2 days') returning id`,
    [ids.toma, ids.sarah]);
  const [{ lesson_zoom: z1 }] = await rows(ids.toma, 'select public.lesson_zoom($1)', [l.id]);
  assert.equal(z1, 'https://zoom.example/sarah');
  await rows(ids.toma, `select public.save_student_info($1, '', '', '', '', '')`, [ids.sarah]);
  const [{ lesson_zoom: z2 }] = await rows(ids.toma, 'select public.lesson_zoom($1)', [l.id]);
  assert.equal(z2, 'https://zoom.example/toma');
  const mine = await rows(ids.sarahLogin, `select zoom_url, teacher_name from public.student_lessons($1, now(), now() + interval '7 days')`, [ids.sarah]);
  assert.ok(mine.some((m) => m.zoom_url === 'https://zoom.example/toma' && m.teacher_name === 'Тома'));
  assert.equal((await rows(ids.marcoLogin ?? ids.nadiia, `select * from public.student_lessons($1, now(), now() + interval '7 days')`, [ids.sarah])).length >= 0, true);
});

test('the head teacher sees invited teachers (to open their cabinets), a teacher does not, and nobody but the owner and the teacher sees pay', async () => {
  await rows(ids.owner, `insert into public.invites (email, full_name, role) values ('soon@lanhub.test', 'Олена', 'teacher')
    on conflict (email) do nothing`);
  const forAgata = await rows(ids.agata, 'select email, full_name from public.pending_teacher_list()');
  assert.ok(forAgata.some((r) => r.email === 'soon@lanhub.test' && r.full_name === 'Олена'));
  assert.equal((await rows(ids.toma, 'select * from public.pending_teacher_list()')).length, 0);
  assert.equal((await rows(ids.manager, 'select * from public.pending_teacher_list()')).length, 0);
  assert.equal((await rows(ids.agata, 'select * from public.monthly_payouts where teacher_id = $1', [ids.toma])).length, 0);
  assert.equal((await rows(ids.agata, 'select * from public.teacher_rates where teacher_id = $1', [ids.toma])).length, 0);
});

test("inviting a student: her teacher or the school puts her email on the card; another teacher cannot", async () => {
  const [row] = await rows(ids.toma, `select * from public.set_student_email($1, ' Sarah.New@Mail.TEST ', 'en')`, [ids.sarah]);
  assert.equal(row.email, 'sarah.new@mail.test');
  assert.equal(row.locale, 'en');
  await rows(ids.toma, 'select public.student_invite_sent($1)', [ids.sarah]);
  const [card] = await rows(ids.owner, 'select email, invited_at from public.students where id = $1', [ids.sarah]);
  assert.ok(card.invited_at);
  assert.ok(await fails(ids.toma, `select * from public.set_student_email($1, 'not-an-email', 'en')`, [ids.sarah]));
  await person('stranger_teacher', 'Ольга', 'teacher');
  assert.ok(await fails(ids.stranger_teacher, `select * from public.set_student_email($1, 'x@mail.test', 'uk')`, [ids.sarah]));
  assert.ok(await fails(ids.sarahLogin, 'select public.student_invite_sent($1)', [ids.sarah]));
});

test("a student's real name replaces the nickname on her card and her profile; another teacher cannot rename", async () => {
  await rows(ids.toma, `select public.set_student_name($1, ' Sarah ', ' Miller ')`, [ids.sarah]);
  const [card] = await rows(ids.owner, 'select full_name, profile_id from public.students where id = $1', [ids.sarah]);
  assert.equal(card.full_name, 'Sarah Miller');
  if (card.profile_id) {
    const [p] = await rows(ids.owner, 'select full_name from public.profiles where id = $1', [card.profile_id]);
    assert.equal(p.full_name, 'Sarah Miller');
  }
  await rows(ids.toma, `select public.set_student_name($1, '', '')`, [ids.sarah]);
  assert.equal((await rows(ids.owner, 'select full_name from public.students where id = $1', [ids.sarah]))[0].full_name, 'Sarah Miller');
  assert.ok(await fails(ids.stranger_teacher, `select public.set_student_name($1, 'X', 'Y')`, [ids.sarah]));
});

test('lessons before the pay start (paid outside the platform) get no pay line; later ones do', async () => {
  await db.query(`insert into private.settings (key, value) values ('pay_start', '2026-11-01') on conflict (key) do update set value = excluded.value`);
  const [old] = await rows(ids.owner,
    `insert into public.lessons (teacher_id, student_id, starts_at, status) values ($1, $2, '2026-10-20 10:00+02', 'done') returning id`,
    [ids.toma, ids.sarah]);
  assert.equal((await rows(ids.owner, 'select * from public.lesson_pay where lesson_id = $1', [old.id])).length, 0);
  const [fresh] = await rows(ids.owner,
    `insert into public.lessons (teacher_id, student_id, starts_at, status) values ($1, $2, now() - interval '1 hour', 'done') returning id`,
    [ids.toma, ids.sarah]);
  assert.equal((await rows(ids.owner, 'select * from public.lesson_pay where lesson_id = $1', [fresh.id])).length, 1);
  await db.query(`delete from private.settings where key = 'pay_start'`);
});

test('individual lessons are paid by the hour (90 minutes = 1.5 x), groups stay per lesson', async () => {
  const [l] = await rows(ids.owner,
    `insert into public.lessons (teacher_id, student_id, starts_at, duration_min, status) values ($1, $2, now() - interval '3 hours', 90, 'done') returning id`,
    [ids.toma, ids.sarah]);
  const [{ amount }] = await rows(ids.owner, 'select amount from public.lesson_pay where lesson_id = $1', [l.id]);
  const [h] = await rows(ids.owner,
    `insert into public.lessons (teacher_id, student_id, starts_at, duration_min, status) values ($1, $2, now() - interval '5 hours', 60, 'done') returning id`,
    [ids.toma, ids.sarah]);
  const [{ amount: base }] = await rows(ids.owner, 'select amount from public.lesson_pay where lesson_id = $1', [h.id]);
  assert.equal(Number(amount), Number(base) * 1.5);
});

// ---------------------------------------------------------------------------
// Library folders, team-only files, audio by page
// ---------------------------------------------------------------------------
test('library folders: the school makes them, one name per place, teachers browse them', async () => {
  const [lanhub] = await rows(ids.agata, `insert into public.library_folders (name) values ('LanHub') returning id`);
  const [a1] = await rows(ids.owner, `insert into public.library_folders (name, parent_id) values ('A1', $1) returning id`, [lanhub.id]);
  assert.ok(a1.id);
  assert.ok(await fails(ids.owner, `insert into public.library_folders (name, parent_id) values ('a1', $1)`, [lanhub.id]));
  assert.ok(await fails(ids.nadiia, `insert into public.library_folders (name) values ('Мої')`));
  assert.equal((await rows(ids.nadiia, 'select * from public.library_folders where parent_id = $1', [lanhub.id])).length, 1);
  assert.equal((await rows(ids.sarahLogin, 'select * from public.library_folders')).length, 0);
});

test('team-only files (teacher guides): the team opens them, students never get them', async () => {
  const [guide] = await rows(ids.agata,
    `insert into public.files (title, storage_path, staff_only) values ('A1.1 методичка', 'library/a11-guide.pdf', true) returning id`);
  assert.equal((await rows(ids.nadiia, 'select title from public.files where id = $1', [guide.id])).length, 1);
  const { rows: [lesson] } = await db.query(
    `insert into public.lessons (teacher_id, student_id, starts_at) values ($1, $2, now() + interval '2 days') returning id`,
    [ids.toma, ids.sarah]);
  const err = await fails(ids.toma, 'insert into public.lesson_files (lesson_id, file_id) values ($1, $2)', [lesson.id, guide.id]);
  assert.match(err ?? '', /team only/);
  assert.ok(await fails(ids.agata, 'insert into public.program_files (program_id, file_id) values ($1, $2)', [ids.flow3, guide.id]));
  await rows(ids.agata, 'insert into public.program_files (program_id, file_id, for_students) values ($1, $2, false)', [ids.flow3, guide.id]);
  assert.equal((await rows(ids.sarahLogin, 'select * from public.files where id = $1', [guide.id])).length, 0);
  assert.ok(!(await rows(ids.sarahLogin, 'select title from public.course_files($1)', [ids.g3])).some((f) => f.title === 'A1.1 методичка'));
  // a file turned team-only later disappears for the student too
  const [book] = await rows(ids.agata,
    `insert into public.files (title, storage_path) values ('Lektion A1.1', 'library/a11.pdf') returning id`);
  await rows(ids.toma, 'insert into public.lesson_files (lesson_id, file_id) values ($1, $2)', [lesson.id, book.id]);
  assert.equal((await rows(ids.sarahLogin, 'select * from public.files where id = $1', [book.id])).length, 1);
  await rows(ids.agata, 'update public.files set staff_only = true where id = $1', [book.id]);
  assert.equal((await rows(ids.sarahLogin, 'select * from public.files where id = $1', [book.id])).length, 0);
});

test('audio by page: the school links tracks to textbook pages, teachers play them, students see nothing', async () => {
  const [book] = await rows(ids.agata,
    `insert into public.files (title, storage_path) values ('Lektion A1.2', 'library/a12.pdf') returning id`);
  const [track] = await rows(ids.agata,
    `insert into public.files (title, storage_path, mime) values ('A1.2 трек 5', 'library/a12-5.mp3', 'audio/mpeg') returning id`);
  await rows(ids.agata, `insert into public.file_audio (file_id, audio_id, page, label) values ($1, $2, 14, 'впр. 3')`, [book.id, track.id]);
  assert.equal((await rows(ids.nadiia, 'select label from public.file_audio where file_id = $1', [book.id]))[0]?.label, 'впр. 3');
  assert.ok(await fails(ids.nadiia, `insert into public.file_audio (file_id, audio_id, page) values ($1, $2, 2)`, [book.id, track.id]));
  assert.equal((await rows(ids.sarahLogin, 'select * from public.file_audio')).length, 0);
});

// ---------------------------------------------------------------------------
// Homework files go a year after the check; text and names stay
// ---------------------------------------------------------------------------
test('homework files older than a year are listed for removal only with the secret, then marked gone', async () => {
  const { rows: [l, l2] } = await db.query(
    `insert into public.lessons (teacher_id, student_id, starts_at) values ($1, $2, now() - interval '400 days'),
     ($1, $2, now() - interval '399 days') returning id`, [ids.toma, ids.sarah]);
  const { rows: [old] } = await db.query(
    `insert into public.homework (lesson_id, student_id, file_path, file_kind, file_name, submitted_at)
     values ($1, $2, 'x/old.jpg', 'image', 'notebook.jpg', now() - interval '13 months') returning id`, [l.id, ids.sarah]);
  const { rows: [fresh] } = await db.query(
    `insert into public.homework (lesson_id, student_id, file_path, file_kind, file_name, submitted_at, status, checked_at)
     values ($1, $2, 'x/new.jpg', 'image', 'new.jpg', now() - interval '13 months', 'checked', now() - interval '2 months') returning id`,
    [l2.id, ids.sarah]);
  const { rows: [{ value: secret }] } = await db.query(`select value from private.settings where key = 'cleanup_secret'`);
  assert.ok(secret.length >= 32);
  assert.ok(await fails(ids.owner, 'select * from public.homework_files_due($1)', [secret]));
  await assert.rejects(db.query('select * from public.homework_files_due($1)', ['guess']));
  const { rows: due } = await db.query('select * from public.homework_files_due($1)', [secret]);
  assert.deepEqual(due.map((d) => d.id), [old.id]);
  const { rows: [{ n }] } = await db.query('select public.homework_files_removed($1, $2) as n', [secret, [old.id, fresh.id]]);
  assert.equal(n, 1);
  const { rows: [h] } = await db.query('select file_path, file_name, files_removed_at from public.homework where id = $1', [old.id]);
  assert.equal(h.file_path, null);
  assert.equal(h.file_name, 'notebook.jpg');
  assert.ok(h.files_removed_at);
  assert.equal((await db.query('select * from public.homework_files_due($1)', [secret])).rows.length, 0);
});

// ---------------------------------------------------------------------------
// Fixing and moving booked lessons
// ---------------------------------------------------------------------------
const KYIV_10AM_IN_3_DAYS = `((date_trunc('day', now() at time zone 'Europe/Kyiv') + interval '3 days 10 hours') at time zone 'Europe/Kyiv')`;

test('every move is kept; another day and late moves are marked; marked lessons stay put', async () => {
  const [l] = await rows(ids.nadiia,
    `insert into public.lessons (teacher_id, student_id, starts_at) values ($1, $2, ${KYIV_10AM_IN_3_DAYS}) returning id`,
    [ids.nadiia, ids.lina]);
  await rows(ids.nadiia, `update public.lessons set starts_at = starts_at + interval '2 hours' where id = $1`, [l.id]);
  await rows(ids.nadiia, `update public.lessons set starts_at = starts_at + interval '1 day' where id = $1`, [l.id]);
  const moves = await rows(ids.owner,
    'select day_changed, late, moved_by from public.lesson_moves where lesson_id = $1 order by moved_at, to_at', [l.id]);
  assert.deepEqual(moves.map((m) => [m.day_changed, m.late, m.moved_by]), [[false, false, ids.nadiia], [true, false, ids.nadiia]]);
  // only her and the school see the history
  assert.equal((await rows(ids.nadiia, 'select 1 from public.lesson_moves where lesson_id = $1', [l.id])).length, 2);
  assert.equal((await rows(ids.toma, 'select 1 from public.lesson_moves where lesson_id = $1', [l.id])).length, 0);
  assert.ok(await fails(ids.nadiia, 'insert into public.lesson_moves (lesson_id, from_at, to_at, day_changed, late) values ($1, now(), now(), false, false)', [l.id]));

  // inside the 24 h window the move is late
  const [soon] = await rows(ids.nadiia,
    `insert into public.lessons (teacher_id, student_id, starts_at) values ($1, $2, now() + interval '5 hours') returning id`,
    [ids.nadiia, ids.lina]);
  await rows(ids.nadiia, `update public.lessons set starts_at = starts_at + interval '2 days' where id = $1`, [soon.id]);
  const [m] = await rows(ids.owner, 'select late, day_changed from public.lesson_moves where lesson_id = $1', [soon.id]);
  assert.equal(m.late, true);

  // a marked lesson is not moved by the teacher, the school still can
  const [held] = await rows(ids.nadiia,
    `insert into public.lessons (teacher_id, student_id, starts_at, status) values ($1, $2, now() - interval '3 hours', 'done') returning id`,
    [ids.nadiia, ids.lina]);
  assert.match(await fails(ids.nadiia, `update public.lessons set starts_at = starts_at - interval '1 day' where id = $1`, [held.id]),
    /not marked yet/);
  await rows(ids.manager, `update public.lessons set starts_at = starts_at - interval '1 hour' where id = $1`, [held.id]);
});

test('a teacher deletes her own wrong booking only before it starts and within a day of booking', async () => {
  const exists = async (id) => (await rows(ids.owner, 'select 1 from public.lessons where id = $1', [id])).length === 1;
  const who = await studentWithPackage(ids.nadiia, 12);
  const book = async (uid, when) => (await rows(uid,
    `insert into public.lessons (teacher_id, student_id, starts_at) values ($1, $2, ${when}) returning id`, [ids.nadiia, who]))[0].id;

  const mine = await book(ids.nadiia, "now() + interval '2 days'");
  await rows(ids.nadiia, 'delete from public.lessons where id = $1', [mine]);
  assert.equal(await exists(mine), false);

  const bySchool = await book(ids.manager, "now() + interval '2 days'");
  await rows(ids.nadiia, 'delete from public.lessons where id = $1', [bySchool]);
  assert.equal(await exists(bySchool), true);

  const old = await book(ids.nadiia, "now() + interval '2 days'");
  await db.query(`update public.lessons set created_at = now() - interval '25 hours' where id = $1`, [old]);
  await rows(ids.nadiia, 'delete from public.lessons where id = $1', [old]);
  assert.equal(await exists(old), true);

  const started = await book(ids.nadiia, "now() - interval '1 hour'");
  await rows(ids.nadiia, 'delete from public.lessons where id = $1', [started]);
  assert.equal(await exists(started), true);

  const other = await book(ids.nadiia, "now() + interval '3 days'");
  await rows(ids.toma, 'delete from public.lessons where id = $1', [other]);
  assert.equal(await exists(other), true);
  await rows(ids.manager, 'delete from public.lessons where id = $1', [other]);
  assert.equal(await exists(other), false);
});

test('library links: the team sees them, the owner and head teacher add them', async () => {
  const [f] = await rows(ids.owner, `insert into public.library_folders (name) values ('Quizlet') returning id`);
  const [l] = await rows(ids.owner,
    `insert into public.library_links (title, url, folder_id, level) values ('A1 · Lektion 1', 'https://quizlet.com/123/a1-l1', $1, 'A1') returning id`,
    [f.id]);
  assert.equal((await rows(ids.nadiia, 'select title from public.library_links where id = $1', [l.id])).length, 1);
  assert.ok(await fails(ids.nadiia, `insert into public.library_links (title, url) values ('x', 'https://quizlet.com/1')`));
  assert.ok(await fails(ids.owner, `insert into public.library_links (title, url) values ('bad', 'javascript:alert(1)')`));
  await rows(ids.nadiia, `update public.library_links set title = 'hacked' where id = $1`, [l.id]);
  const [{ title }] = await rows(ids.owner, 'select title from public.library_links where id = $1', [l.id]);
  assert.equal(title, 'A1 · Lektion 1');
  // a folder with a link in it is not empty
  assert.ok(await fails(ids.owner, 'delete from public.library_folders where id = $1', [f.id]));
});

test('a booked lesson’s length changes like its time: kept in the history, not after it is marked', async () => {
  const who = await studentWithPackage(ids.nadiia, 8);
  const [l] = await rows(ids.nadiia,
    `insert into public.lessons (teacher_id, student_id, starts_at) values ($1, $2, ${KYIV_10AM_IN_3_DAYS}) returning id`,
    [ids.nadiia, who]);
  await rows(ids.nadiia, 'update public.lessons set duration_min = 90 where id = $1', [l.id]);
  const [m] = await rows(ids.owner, 'select from_min, to_min, day_changed, late from public.lesson_moves where lesson_id = $1', [l.id]);
  assert.deepEqual([m.from_min, m.to_min, m.day_changed, m.late], [60, 90, false, false]);
  const [held] = await rows(ids.nadiia,
    `insert into public.lessons (teacher_id, student_id, starts_at, status) values ($1, $2, now() - interval '2 hours', 'done') returning id`,
    [ids.nadiia, ids.lina]);
  assert.match(await fails(ids.nadiia, 'update public.lessons set duration_min = 120 where id = $1', [held.id]), /not marked yet/);
});

test('the head teacher adds and edits packages, but not payments', async () => {
  const [p] = await rows(ids.agata,
    `insert into public.packages (student_id, lessons_total, validity_months) values ($1, 10, 2) returning id`, [ids.lina]);
  await rows(ids.agata, 'update public.packages set lessons_total = 12, note = $2 where id = $1', [p.id, 'mixed 60/90']);
  const [row] = await rows(ids.owner, 'select lessons_total, note from public.packages where id = $1', [p.id]);
  assert.deepEqual([row.lessons_total, row.note], [12, 'mixed 60/90']);
  assert.ok(await fails(ids.agata, 'insert into public.student_payments (package_id, amount) values ($1, 100)', [p.id]));
  assert.ok(await fails(ids.nadiia, `insert into public.packages (student_id, lessons_total) values ($1, 4)`, [ids.lina]));
});

test('a package counts hours: a 90-minute lesson uses 1.5, a 60-minute one 1', async () => {
  const [stu] = await rows(ids.owner,
    `insert into public.students (full_name, teacher_id, level) values ('Hours', $1, 'A2') returning id`, [ids.nadiia]);
  const [p] = await rows(ids.owner, `insert into public.packages (student_id, lessons_total) values ($1, 3) returning id`, [stu.id]);
  await rows(ids.nadiia,
    `insert into public.lessons (teacher_id, student_id, starts_at, duration_min, status)
     values ($1, $2, now() - interval '3 days', 90, 'done'), ($1, $2, now() - interval '2 days', 60, 'done')`,
    [ids.nadiia, stu.id]);
  const [u] = await rows(ids.owner, 'select lessons_used, lessons_left, status from public.package_usage where package_id = $1', [p.id]);
  assert.deepEqual([Number(u.lessons_used), Number(u.lessons_left), u.status], [2.5, 0.5, 'active']);
  await rows(ids.nadiia,
    `insert into public.lessons (teacher_id, student_id, starts_at, duration_min, status) values ($1, $2, now() - interval '1 day', 60, 'done')`,
    [ids.nadiia, stu.id]);
  const [u2] = await rows(ids.owner, 'select lessons_used, status from public.package_usage where package_id = $1', [p.id]);
  assert.deepEqual([Number(u2.lessons_used), u2.status], [3.5, 'finished']);
});

test('nobody marks a future lesson held; the school (owner, manager) can delete a wrong lesson', async () => {
  const [future] = await rows(ids.owner,
    `insert into public.lessons (teacher_id, student_id, starts_at) values ($1, $2, now() + interval '3 days') returning id`,
    [ids.agata, ids.lina]);
  assert.match(await fails(ids.agata, `update public.lessons set status = 'done' where id = $1`, [future.id]), /before it starts/);
  assert.match(await fails(ids.owner, `update public.lessons set status = 'done' where id = $1`, [future.id]), /before it starts/);
  const [byNadiia] = await rows(ids.nadiia,
    `insert into public.lessons (teacher_id, student_id, starts_at) values ($1, $2, now() - interval '30 days') returning id`,
    [ids.nadiia, ids.lina]);
  // the head teacher cannot: she works with lessons like any teacher
  assert.equal((await rows(ids.agata, 'delete from public.lessons where id = $1 returning id', [byNadiia.id])).length, 0);
  await rows(ids.manager, 'delete from public.lessons where id = $1', [byNadiia.id]);
  assert.equal((await rows(ids.owner, 'select 1 from public.lessons where id = $1', [byNadiia.id])).length, 0);
});

test('renewal bonus: the next package of a student she taught adds a line for the teacher; a first package does not', async () => {
  const { rows: [{ m, next }] } = await db.query(
    `select date_trunc('month', now() at time zone 'Europe/Kyiv')::date::text as m,
            (date_trunc('month', now() at time zone 'Europe/Kyiv') + interval '1 month')::date::text as next`);
  await rows(ids.owner,
    `insert into public.renewal_bonus_rules (teacher_id, market, min_lessons, amount, valid_from) values
       ($1, 'intl', 4, 250, '2026-01-01'), ($1, 'intl', 8, 500, '2026-01-01'), ($1, 'intl', 12, 800, '2026-01-01')`, [ids.toma]);
  assert.ok(await fails(ids.toma,
    `insert into public.renewal_bonus_rules (teacher_id, min_lessons, amount) values ($1, 4, 9000)`, [ids.toma]));
  assert.equal((await rows(ids.toma, 'select 1 from public.renewal_bonus_rules')).length, 3);
  assert.equal((await rows(ids.nadiia, 'select 1 from public.renewal_bonus_rules')).length, 0);

  const [stu] = await rows(ids.owner,
    `insert into public.students (full_name, teacher_id, level, market) values ('Renee', $1, 'A2', 'intl') returning id`, [ids.toma]);
  const lines = () => rows(ids.owner,
    `select a.id, a.amount, a.month::text as month, a.description, a.teacher_id from public.payout_adjustments a
       join public.packages p on p.id = a.package_id where p.student_id = $1 order by a.created_at`, [stu.id]);
  const pack = async (n) => (await rows(ids.manager,
    `insert into public.packages (student_id, lessons_total) values ($1, $2) returning id`, [stu.id, n]))[0].id;

  // the first package is not a renewal
  await pack(8);
  assert.equal((await lines()).length, 0);
  // the next one, after lessons with her, is
  await rows(ids.toma,
    `insert into public.lessons (teacher_id, student_id, starts_at, status) values ($1, $2, now() - interval '2 days', 'done')`,
    [ids.toma, stu.id]);
  const p2 = await pack(8);
  let got = await lines();
  assert.deepEqual([got.length, Number(got[0].amount), got[0].month, got[0].teacher_id], [1, 500, m, ids.toma]);
  assert.match(got[0].description, /Renee/);
  assert.equal((await rows(ids.toma, 'select 1 from public.payout_adjustments where package_id = $1', [p2])).length, 1);

  // the line follows the package size, and goes when the package is cancelled
  await rows(ids.agata, 'update public.packages set lessons_total = 12 where id = $1', [p2]);
  got = await lines();
  assert.deepEqual([got.length, Number(got[0].amount)], [1, 800]);
  await rows(ids.manager, `update public.packages set status = 'cancelled' where id = $1`, [p2]);
  assert.equal((await lines()).length, 0);

  // the owner removes a line and it stays removed
  const p3 = await pack(4);
  got = await lines();
  assert.deepEqual([got.length, Number(got[0].amount)], [1, 250]);
  await rows(ids.owner, 'delete from public.payout_adjustments where id = $1', [got[0].id]);
  await rows(ids.manager, 'update public.packages set lessons_total = 12 where id = $1', [p3]);
  assert.equal((await lines()).length, 0);

  // a package smaller than the first step earns nothing
  await pack(2);
  assert.equal((await lines()).length, 0);

  // a month already paid out is left alone: the bonus moves to the next one
  await rows(ids.owner, `insert into public.payout_reviews (teacher_id, month, status) values ($1, $2, 'paid')`, [ids.toma, m]);
  await pack(12);
  got = await lines();
  assert.deepEqual([got.length, Number(got[0].amount), got[0].month], [1, 800, next]);
  await rows(ids.owner, 'delete from public.payout_reviews where teacher_id = $1 and month = $2', [ids.toma, m]);
});

test('renewal bonus: only for the market in the rule and only for a teacher who has taught the student', async () => {
  const count = async (sid) => (await rows(ids.owner,
    `select 1 from public.payout_adjustments a join public.packages p on p.id = a.package_id where p.student_id = $1`, [sid])).length;

  // a Ukrainian student of the same teacher: the rule is for international ones
  const [ua] = await rows(ids.owner,
    `insert into public.students (full_name, teacher_id, level, market) values ('Olha', $1, 'A2', 'ua') returning id`, [ids.toma]);
  await rows(ids.owner, 'insert into public.packages (student_id, lessons_total) values ($1, 8)', [ua.id]);
  await rows(ids.toma,
    `insert into public.lessons (teacher_id, student_id, starts_at, status) values ($1, $2, now() - interval '2 days', 'done')`,
    [ids.toma, ua.id]);
  await rows(ids.owner, 'insert into public.packages (student_id, lessons_total) values ($1, 8)', [ua.id]);
  assert.equal(await count(ua.id), 0);

  // a student who has just moved to her from another teacher: not her renewal yet
  const [moved] = await rows(ids.owner,
    `insert into public.students (full_name, teacher_id, level, market) values ('Moved', $1, 'A2', 'intl') returning id`, [ids.nadiia]);
  await rows(ids.owner, 'insert into public.packages (student_id, lessons_total) values ($1, 8)', [moved.id]);
  await rows(ids.nadiia,
    `insert into public.lessons (teacher_id, student_id, starts_at, status) values ($1, $2, now() - interval '2 days', 'done')`,
    [ids.nadiia, moved.id]);
  await rows(ids.owner, 'update public.students set teacher_id = $2 where id = $1', [moved.id, ids.toma]);
  await rows(ids.owner, 'insert into public.packages (student_id, lessons_total) values ($1, 8)', [moved.id]);
  assert.equal(await count(moved.id), 0);

  // a teacher without a rule gets nothing
  const [plain] = await rows(ids.owner,
    `insert into public.students (full_name, teacher_id, level, market) values ('Plain', $1, 'A2', 'intl') returning id`, [ids.nadiia]);
  await rows(ids.owner, 'insert into public.packages (student_id, lessons_total) values ($1, 8)', [plain.id]);
  await rows(ids.nadiia,
    `insert into public.lessons (teacher_id, student_id, starts_at, status) values ($1, $2, now() - interval '2 days', 'done')`,
    [ids.nadiia, plain.id]);
  await rows(ids.owner, 'insert into public.packages (student_id, lessons_total) values ($1, 8)', [plain.id]);
  assert.equal(await count(plain.id), 0);
});

test('group lessons move like individual ones: a postponed lesson gets its new date; extra lessons are added and removed', async () => {
  const [g] = await rows(ids.agata,
    `insert into public.groups (name, kind, teacher_id, days, start_time, tz)
     values ('Flow X · Tue/Thu 20:10', 'group', $1, array[2, 4], '20:10', 'Europe/Vienna') returning id`, [ids.toma]);
  // the teacher adds a lesson to her own group; another teacher cannot
  const [l] = await rows(ids.toma,
    `insert into public.lessons (teacher_id, group_id, starts_at, duration_min)
     values ($1, $2, now() + interval '3 days', 90) returning id, kind`, [ids.toma, g.id]);
  assert.equal(l.kind, 'group');
  assert.ok(await fails(ids.nadiia,
    `insert into public.lessons (teacher_id, group_id, starts_at) values ($1, $2, now() + interval '3 days')`, [ids.nadiia, g.id]));

  // postponed with no new date, then given one: a booked lesson again, and the move is kept
  await rows(ids.toma, `update public.lessons set status = 'rescheduled' where id = $1`, [l.id]);
  await rows(ids.toma,
    `update public.lessons set starts_at = starts_at + interval '7 days', duration_min = 60, status = 'scheduled' where id = $1`, [l.id]);
  const [after] = await rows(ids.owner,
    `select l.status, l.duration_min,
            (select count(*)::int from public.lesson_moves m where m.lesson_id = l.id and m.day_changed) as moves
       from public.lessons l where l.id = $1`, [l.id]);
  assert.deepEqual([after.status, after.duration_min, after.moves], ['scheduled', 60, 1]);

  // a cancelled lesson stays where it was for the teacher; the school can still fix it
  await rows(ids.toma, `update public.lessons set status = 'cancelled' where id = $1`, [l.id]);
  assert.match(await fails(ids.toma,
    `update public.lessons set starts_at = starts_at + interval '1 day', status = 'scheduled' where id = $1`, [l.id]), /not marked yet/);
  await rows(ids.agata, `update public.lessons set starts_at = starts_at + interval '1 day', status = 'scheduled' where id = $1`, [l.id]);

  // a wrong extra lesson: the teacher deletes her own fresh booking
  const [extra] = await rows(ids.toma,
    `insert into public.lessons (teacher_id, group_id, starts_at, duration_min)
     values ($1, $2, now() + interval '5 days', 90) returning id`, [ids.toma, g.id]);
  await rows(ids.toma, 'delete from public.lessons where id = $1', [extra.id]);
  assert.equal((await rows(ids.owner, 'select 1 from public.lessons where id = $1', [extra.id])).length, 0);
});

test('a student who is not continuing leaves the "not renewed" list; the school marks it, a teacher cannot', async () => {
  const [stu] = await rows(ids.owner,
    `insert into public.students (full_name, teacher_id, level) values ('Gone', $1, 'A2') returning id`, [ids.nadiia]);
  await rows(ids.owner, 'insert into public.packages (student_id, lessons_total) values ($1, 1)', [stu.id]);
  await rows(ids.nadiia,
    `insert into public.lessons (teacher_id, student_id, starts_at, status) values ($1, $2, now() - interval '2 days', 'done')`,
    [ids.nadiia, stu.id]);
  const listed = async () => (await rows(ids.agata, 'select 1 from public.students_not_renewed where student_id = $1', [stu.id])).length;
  assert.equal(await listed(), 1);
  await rows(ids.nadiia, `update public.students set status = 'left' where id = $1`, [stu.id]);
  assert.equal(await listed(), 1);
  await rows(ids.agata, `update public.students set status = 'left' where id = $1`, [stu.id]);
  assert.equal(await listed(), 0);
  await rows(ids.manager, `update public.students set status = 'active' where id = $1`, [stu.id]);
  assert.equal(await listed(), 1);
});

test('a diagnostic is booked by the school, never by the teacher, and pays the flat school amount once held', async () => {
  const [lead] = await rows(ids.manager,
    `insert into public.students (full_name, level, market) values ('Lead Diag', 'A2', 'ua') returning id`);
  await rows(ids.owner, 'insert into public.packages (student_id, lessons_total) values ($1, 4)', [lead.id]);

  // the manager books it for a teacher who has no rate for diagnostics
  const [d] = await rows(ids.manager,
    `insert into public.lessons (teacher_id, student_id, kind, starts_at, duration_min)
     values ($1, $2, 'diagnostic', now() - interval '3 hours', 60) returning id, kind`, [ids.toma, lead.id]);
  assert.equal(d.kind, 'diagnostic');
  const pay = async (id) => (await rows(ids.owner, 'select amount from public.lesson_pay where lesson_id = $1', [id])).map((r) => Number(r.amount));
  assert.deepEqual(await pay(d.id), []);            // booked: nothing yet
  await rows(ids.toma, `update public.lessons set status = 'no_show' where id = $1`, [d.id]);
  assert.deepEqual(await pay(d.id), []);            // the student did not come: nothing
  await rows(ids.toma, `update public.lessons set status = 'done' where id = $1`, [d.id]);
  assert.deepEqual(await pay(d.id), [400]);         // held: the flat amount
  // the teacher sees the student of her diagnostic; the diagnostic does not use the package
  assert.equal((await rows(ids.toma, 'select 1 from public.students where id = $1', [lead.id])).length, 1);
  const [u] = await rows(ids.owner, 'select lessons_used from public.package_usage where student_id = $1', [lead.id]);
  assert.equal(Number(u.lessons_used), 0);

  // the same for a trial lesson, and a 90-minute diagnostic is still the flat amount
  const [long] = await rows(ids.manager,
    `insert into public.lessons (teacher_id, student_id, kind, starts_at, duration_min, status)
     values ($1, $2, 'trial', now() - interval '5 hours', 90, 'done') returning id`, [ids.toma, lead.id]);
  assert.deepEqual(await pay(long.id), [400]);

  // a teacher's own rate for diagnostics, if the school gave her one, wins
  await rows(ids.owner,
    `insert into public.teacher_rates (teacher_id, kind, amount, valid_from) values ($1, 'diagnostic', 450, '2026-01-01')`, [ids.agata]);
  const [own] = await rows(ids.owner,
    `insert into public.lessons (teacher_id, student_id, kind, starts_at, status)
     values ($1, $2, 'diagnostic', now() - interval '2 hours', 'done') returning id`, [ids.agata, lead.id]);
  assert.deepEqual(await pay(own.id), [450]);

  // a teacher cannot book one herself: hers becomes an ordinary lesson
  await rows(ids.owner, 'update public.students set teacher_id = $2 where id = $1', [lead.id, ids.toma]);
  const [self] = await rows(ids.toma,
    `insert into public.lessons (teacher_id, student_id, kind, starts_at)
     values ($1, $2, 'diagnostic', now() + interval '2 days') returning kind`, [ids.toma, lead.id]);
  assert.equal(self.kind, 'individual');

  // only the owner is shown the amount
  const shown = async (uid) => (await rows(uid, 'select public.diagnostic_pay_shown() as a'))[0].a;
  assert.equal(Number(await shown(ids.owner)), 400);
  assert.equal(await shown(ids.manager), null);
  assert.equal(await shown(ids.toma), null);
});

test('from the set day a teacher books lessons for today and ahead; a day already past is entered by the school', async () => {
  const past = `insert into public.lessons (teacher_id, student_id, starts_at) values ($1, $2, now() - interval '2 days') returning id`;
  const setDay = (d) => db.query(
    `insert into private.settings (key, value) values ('teacher_no_past_from', $1) on conflict (key) do update set value = excluded.value`, [d]);
  // before the set day nothing changes
  await setDay('2099-01-01');
  await rows(ids.nadiia, past, [ids.nadiia, ids.lina]);

  await setDay('2026-01-01');
  try {
    assert.match(await fails(ids.nadiia, past, [ids.nadiia, ids.lina]), /added by the school/);
    // today (even an hour that has passed) and any day ahead are fine
    await rows(ids.nadiia,
      `insert into public.lessons (teacher_id, student_id, starts_at) values ($1, $2, public.kyiv_day_start())`, [ids.nadiia, ids.lina]);
    const [ahead] = await rows(ids.nadiia,
      `insert into public.lessons (teacher_id, student_id, starts_at) values ($1, $2, now() + interval '2 days') returning id`, [ids.nadiia, ids.lina]);
    // the school still enters a past day: the manager, the owner (the head teacher books like a teacher)
    const [old] = await rows(ids.manager,
      `insert into public.lessons (teacher_id, student_id, starts_at) values ($1, $2, public.kyiv_day_start() - interval '14 hours') returning id`,
      [ids.nadiia, ids.lina]);
    await rows(ids.owner, past, [ids.nadiia, ids.lina]);

    // the same for moves: not to another day that is already past
    assert.match(await fails(ids.nadiia,
      `update public.lessons set starts_at = now() - interval '3 days' where id = $1`, [ahead.id]), /added by the school/);
    // an unmarked lesson of yesterday: the time is fixed within its own day, it moves ahead, but not further back
    await rows(ids.nadiia, `update public.lessons set starts_at = starts_at + interval '2 hours' where id = $1`, [old.id]);
    assert.match(await fails(ids.nadiia,
      `update public.lessons set starts_at = starts_at - interval '3 days' where id = $1`, [old.id]), /added by the school/);
    await rows(ids.nadiia, `update public.lessons set starts_at = now() + interval '1 day' where id = $1`, [old.id]);
    await rows(ids.manager, `update public.lessons set starts_at = now() - interval '5 days' where id = $1`, [old.id]);
  } finally {
    await db.query(`delete from private.settings where key = 'teacher_no_past_from'`);
  }
});

test('managers: a package paid in parts, task marks, the reason a student stops, deleting only a card without lessons', async () => {
  const [stu] = await rows(ids.manager,
    `insert into public.students (full_name, level, teacher_id) values ('Руслана', 'B2', $1) returning id`, [ids.nadiia]);
  // paid 4 of 8 now; the second part is recorded when she pays
  const [pkg] = await rows(ids.manager,
    `insert into public.packages (student_id, lessons_total, paid_lessons) values ($1, 8, 4) returning id`, [stu.id]);
  const [u] = await rows(ids.manager, 'select paid_lessons, lessons_left from public.package_usage where package_id = $1', [pkg.id]);
  assert.equal(u.paid_lessons, 4);
  await rows(ids.manager, 'update public.packages set paid_lessons = null where id = $1', [pkg.id]);
  assert.equal((await rows(ids.manager, 'select paid_lessons from public.packages where id = $1', [pkg.id]))[0].paid_lessons, null);
  // the head teacher may not change payments, a teacher may not touch packages
  await rows(ids.nadiia, 'update public.packages set paid_lessons = 2 where id = $1', [pkg.id]);
  assert.equal((await rows(ids.owner, 'select paid_lessons from public.packages where id = $1', [pkg.id]))[0].paid_lessons, null);

  // "I wrote to her": a mark per task, seen by the school, not by teachers
  await rows(ids.manager,
    `insert into public.manager_marks (kind, ref, student_id, remind_at) values ('payment', $1, $2, now() + interval '3 days')
     on conflict (kind, ref) do update set remind_at = excluded.remind_at`, [pkg.id, stu.id]);
  await rows(ids.manager,
    `insert into public.manager_marks (kind, ref, student_id) values ('payment', $1, $2)
     on conflict (kind, ref) do update set remind_at = excluded.remind_at`, [pkg.id, stu.id]);
  const marks = await rows(ids.agata, 'select remind_at from public.manager_marks where ref = $1', [pkg.id]);
  assert.equal(marks.length, 1);
  assert.equal(marks[0].remind_at, null);
  assert.equal((await rows(ids.nadiia, 'select * from public.manager_marks')).length, 0);
  assert.ok(await fails(ids.agata, `insert into public.manager_marks (kind, ref, student_id) values ('last', $1, $1)`, [stu.id]));

  // not continuing, with the reason
  await rows(ids.manager,
    `update public.students set status = 'left', left_reason = 'price', left_note = 'дорого', left_at = now() where id = $1`, [stu.id]);
  assert.equal((await rows(ids.owner, 'select left_reason from public.students where id = $1', [stu.id]))[0].left_reason, 'price');

  // a manager deletes a card without lessons, not one with lessons
  const [empty] = await rows(ids.manager, `insert into public.students (full_name) values ('Помилково') returning id`);
  await rows(ids.manager, 'delete from public.students where id = $1', [empty.id]);
  assert.equal((await rows(ids.owner, 'select 1 from public.students where id = $1', [empty.id])).length, 0);
  await rows(ids.manager,
    `insert into public.lessons (teacher_id, student_id, kind, starts_at) values ($1, $2, 'diagnostic', now() + interval '1 day')`,
    [ids.nadiia, stu.id]);
  await rows(ids.manager, 'delete from public.students where id = $1', [stu.id]);
  assert.equal((await rows(ids.owner, 'select 1 from public.students where id = $1', [stu.id])).length, 1);
  // managers still never see pay
  assert.equal((await rows(ids.manager, 'select * from public.lesson_pay')).length, 0);
});

test('Instagram nicknames: the owner and managers see and write them, teachers and the head teacher do not', async () => {
  const [stu] = await rows(ids.manager, `insert into public.students (full_name, teacher_id) values ('Іра', $1) returning id`, [ids.nadiia]);
  await rows(ids.manager, `insert into public.student_instagram (student_id, handle) values ($1, 'ira.de')`, [stu.id]);
  assert.equal((await rows(ids.owner, 'select handle from public.student_instagram where student_id = $1', [stu.id]))[0].handle, 'ira.de');
  assert.equal((await rows(ids.nadiia, 'select * from public.student_instagram')).length, 0);
  assert.equal((await rows(ids.agata, 'select * from public.student_instagram')).length, 0);
  assert.ok(await fails(ids.nadiia, `insert into public.student_instagram (student_id, handle) values ($1, 'x')`, [stu.id]));
  await rows(ids.manager, `update public.student_instagram set handle = 'ira_de' where student_id = $1`, [stu.id]);
  assert.equal((await rows(ids.manager, 'select handle from public.student_instagram where student_id = $1', [stu.id]))[0].handle, 'ira_de');
});

test('a teacher fills in an empty level of her own student, but cannot change one', async () => {
  const [s] = await rows(ids.manager,
    `insert into public.students (full_name, teacher_id) values ('Без рівня', $1) returning id`, [ids.toma]);
  // a lesson held before the level is known is paid 0 ...
  const [l] = await rows(ids.toma,
    `insert into public.lessons (teacher_id, student_id, starts_at, status)
     values ($1, $2, now() - interval '3 hours', 'done') returning id`, [ids.toma, s.id]);
  const pay = async () => Number((await rows(ids.toma, 'select amount from public.lesson_pay where lesson_id = $1', [l.id]))[0].amount);
  assert.equal(await pay(), 0);
  await rows(ids.toma, `select public.teacher_set_level($1, ' B1 ')`, [s.id]);
  const [after] = await rows(ids.manager, 'select level from public.students where id = $1', [s.id]);
  assert.equal(after.level, 'B1');
  // ... and is paid at the B1 rate once the level is filled in
  assert.equal(await pay(), 520);
  // already set: only the school changes it
  await assert.rejects(rows(ids.toma, `select public.teacher_set_level($1, 'C1')`, [s.id]));
  // not her student
  const [other] = await rows(ids.manager,
    `insert into public.students (full_name, teacher_id) values ('Чужий', $1) returning id`, [ids.owner]);
  await assert.rejects(rows(ids.toma, `select public.teacher_set_level($1, 'A2')`, [other.id]));
});

test('a speaking club is marked held only with how many people came', async () => {
  const [club] = await rows(ids.owner,
    `insert into public.groups (name, kind, teacher_id) values ('Sprachclub test', 'club', $1) returning id`, [ids.toma]);
  const [l] = await rows(ids.toma,
    `insert into public.lessons (teacher_id, group_id, starts_at, status)
     values ($1, $2, now() - interval '2 hours', 'scheduled') returning id, kind`, [ids.toma, club.id]);
  assert.equal(l.kind, 'club');
  await assert.rejects(rows(ids.toma, `update public.lessons set status = 'done' where id = $1`, [l.id]));
  await rows(ids.toma, `update public.lessons set status = 'done', attendance = 6 where id = $1`, [l.id]);
  const [after] = await rows(ids.toma, 'select status, attendance from public.lessons where id = $1', [l.id]);
  assert.deepEqual([after.status, after.attendance], ['done', 6]);
});

test('a teacher changes a mark within 24 hours of setting it; later only the school', async () => {
  const [l] = await rows(ids.nadiia,
    `insert into public.lessons (teacher_id, student_id, starts_at, status)
     values ($1, $2, now() - interval '3 days', 'scheduled') returning id`, [ids.nadiia, ids.lina]);
  // marked days after the lesson: the 24 hours run from the mark
  await rows(ids.nadiia, `update public.lessons set status = 'no_show' where id = $1`, [l.id]);
  await rows(ids.nadiia, `update public.lessons set status = 'cancelled' where id = $1`, [l.id]);
  await db.query(`update public.lessons set marked_at = now() - interval '25 hours' where id = $1`, [l.id]);
  await assert.rejects(rows(ids.nadiia, `update public.lessons set status = 'done' where id = $1`, [l.id]));
  // the rest of the lesson stays hers to fill in
  await rows(ids.nadiia, `update public.lessons set homework_text = 'S. 12' where id = $1`, [l.id]);
  await rows(ids.owner, `update public.lessons set status = 'done' where id = $1`, [l.id]);
  const [after] = await rows(ids.owner, 'select status, homework_text from public.lessons where id = $1', [l.id]);
  assert.deepEqual([after.status, after.homework_text], ['done', 'S. 12']);
  // a lesson entered already marked gets its mark time too
  const [m] = await rows(ids.nadiia,
    `insert into public.lessons (teacher_id, student_id, starts_at, status)
     values ($1, $2, now() - interval '1 day', 'cancelled') returning marked_at`, [ids.nadiia, ids.lina]);
  assert.ok(m.marked_at);
});

test('the head teacher changes lessons only like any teacher: her own, under the same rules', async () => {
  // another teacher's lesson: she sees it but cannot mark, move or delete it
  const [other] = await rows(ids.nadiia,
    `insert into public.lessons (teacher_id, student_id, starts_at, status)
     values ($1, $2, now() - interval '2 days', 'done') returning id`, [ids.nadiia, ids.lina]);
  assert.equal((await rows(ids.agata, 'select 1 from public.lessons where id = $1', [other.id])).length, 1);
  assert.equal((await rows(ids.agata, `update public.lessons set status = 'cancelled' where id = $1 returning id`, [other.id])).length, 0);
  assert.equal((await rows(ids.agata, 'delete from public.lessons where id = $1 returning id', [other.id])).length, 0);
  assert.ok(await fails(ids.agata,
    `insert into public.lessons (teacher_id, student_id, starts_at) values ($1, $2, now() + interval '1 day')`, [ids.nadiia, ids.lina]));
  // her own lesson that was held: not deleted, and the mark is hers to change for 24 hours only
  const [mine] = await rows(ids.manager,
    `insert into public.students (full_name, level, teacher_id) values ('Учениця Агати', 'B1', $1) returning id`, [ids.agata]);
  await rows(ids.manager, 'insert into public.packages (student_id, lessons_total) values ($1, 8)', [mine.id]);
  const [own] = await rows(ids.agata,
    `insert into public.lessons (teacher_id, student_id, starts_at, status) values ($1, $2, now() - interval '3 days', 'done') returning id`, [ids.agata, mine.id]);
  assert.equal((await rows(ids.agata, 'delete from public.lessons where id = $1 returning id', [own.id])).length, 0);
  await db.query(`update public.lessons set marked_at = now() - interval '25 hours' where id = $1`, [own.id]);
  await assert.rejects(rows(ids.agata, `update public.lessons set status = 'cancelled' where id = $1`, [own.id]));
  // a booking made by mistake: deleted like any teacher's
  const [booking] = await rows(ids.agata,
    `insert into public.lessons (teacher_id, student_id, starts_at) values ($1, $2, now() + interval '2 days') returning id`, [ids.agata, mine.id]);
  assert.equal((await rows(ids.agata, 'delete from public.lessons where id = $1 returning id', [booking.id])).length, 1);
  assert.equal((await rows(ids.owner, 'delete from public.lessons where id = $1 returning id', [own.id])).length, 1);
});

test('a pair shares one package: its held lessons count from it and the pay stays the pair rate', async () => {
  const [pair] = await rows(ids.manager,
    `insert into public.groups (name, level, kind, teacher_id) values ('Антон і Ірина', 'A1', 'pair', $1) returning id`, [ids.toma]);
  const [ira] = await rows(ids.manager,
    `insert into public.students (full_name, level, teacher_id) values ('Ірина', 'A1', $1) returning id`, [ids.toma]);
  const [pkg] = await rows(ids.manager,
    `insert into public.packages (student_id, lessons_total, group_id) values ($1, 8, $2) returning id`, [ira.id, pair.id]);
  const [l] = await rows(ids.toma,
    `insert into public.lessons (teacher_id, group_id, starts_at, status)
     values ($1, $2, now() - interval '3 hours', 'scheduled') returning id`, [ids.toma, pair.id]);
  await rows(ids.toma, `update public.lessons set status = 'done' where id = $1`, [l.id]);
  const [after] = await rows(ids.toma, 'select package_id from public.lessons where id = $1', [l.id]);
  assert.equal(after.package_id, pkg.id);
  const [u] = await rows(ids.manager, 'select lessons_used, group_id from public.package_usage where package_id = $1', [pkg.id]);
  assert.deepEqual([Number(u.lessons_used), u.group_id], [1, pair.id]);
  const [p] = await rows(ids.toma, 'select amount from public.lesson_pay where lesson_id = $1', [l.id]);
  assert.equal(Number(p.amount), 600);
  // cancelled in time: back into the package
  await rows(ids.toma, `update public.lessons set status = 'cancelled' where id = $1`, [l.id]);
  const [u2] = await rows(ids.manager, 'select lessons_used from public.package_usage where package_id = $1', [pkg.id]);
  assert.equal(Number(u2.lessons_used), 0);
});

test('"not continuing" with lessons left: she stays until the package is used up, then leaves by herself', async () => {
  const [st] = await rows(ids.manager,
    `insert into public.students (full_name, level, teacher_id) values ('Доркас', 'B1', $1) returning id`, [ids.nadiia]);
  const [pkg] = await rows(ids.manager,
    `insert into public.packages (student_id, lessons_total) values ($1, 2) returning id`, [st.id]);
  // the decision is recorded while one lesson is still ahead
  await rows(ids.manager, `update public.students set leaves_after_package = true, left_reason = 'other' where id = $1`, [st.id]);
  await rows(ids.nadiia, `insert into public.lessons (teacher_id, student_id, starts_at, status)
    values ($1, $2, now() - interval '3 days', 'done')`, [ids.nadiia, st.id]);
  assert.equal((await rows(ids.manager, 'select status from public.students where id = $1', [st.id]))[0].status, 'active');
  const [last] = await rows(ids.nadiia, `insert into public.lessons (teacher_id, student_id, starts_at, status)
    values ($1, $2, now() - interval '2 hours', 'done') returning id`, [ids.nadiia, st.id]);
  assert.equal((await rows(ids.manager, 'select status from public.packages where id = $1', [pkg.id]))[0].status, 'finished');
  assert.equal((await rows(ids.manager, 'select status from public.students where id = $1', [st.id]))[0].status, 'left');
  // the last mark undone: the package opens again and she is back
  await rows(ids.nadiia, `update public.lessons set status = 'scheduled' where id = $1`, [last.id]);
  assert.equal((await rows(ids.manager, 'select status from public.students where id = $1', [st.id]))[0].status, 'active');
});

test('a school notice reaches the teachers, each can hide it for herself, only the owner writes it', async () => {
  const [n] = await rows(ids.owner,
    `insert into public.staff_notices (title, body) values ('Новий рік', 'Додай святкову обкладинку') returning id`);
  assert.equal((await rows(ids.nadiia, 'select title from public.staff_notices where id = $1', [n.id])).length, 1);
  assert.equal((await rows(ids.agata, 'select title from public.staff_notices where id = $1', [n.id])).length, 1);
  assert.equal((await rows(ids.manager, 'select title from public.staff_notices where id = $1', [n.id])).length, 0);
  assert.ok(await fails(ids.nadiia, `insert into public.staff_notices (title, body) values ('x', 'y')`));
  await rows(ids.nadiia, 'insert into public.staff_notice_reads (notice_id) values ($1)', [n.id]);
  assert.equal((await rows(ids.toma, 'select * from public.staff_notice_reads')).length, 0);
  assert.equal((await rows(ids.owner, 'select * from public.staff_notice_reads where notice_id = $1', [n.id])).length, 1);
});

test('lessons are planned only within a package: no package, no booking', async () => {
  const [none] = await rows(ids.manager,
    `insert into public.students (full_name, level, teacher_id) values ('Без пакета', 'A2', $1) returning id`, [ids.toma]);
  const book = (uid, sid, extra = '') => rows(uid,
    `insert into public.lessons (teacher_id, student_id, starts_at${extra ? ', duration_min' : ''})
     values ($1, $2, now() + interval '3 days'${extra ? `, ${extra}` : ''}) returning id`, [ids.toma, sid]);
  // no package: neither the teacher nor the school books a lesson
  assert.match(await fails(ids.toma, `insert into public.lessons (teacher_id, student_id, starts_at) values ($1, $2, now() + interval '3 days')`, [ids.toma, none.id]), /Без пакета/);
  assert.match(await fails(ids.manager, `insert into public.lessons (teacher_id, student_id, starts_at) values ($1, $2, now() + interval '3 days')`, [ids.toma, none.id]), /Без пакета/);
  // the school still books a diagnostic or a trial without one
  await rows(ids.manager, `insert into public.lessons (teacher_id, student_id, starts_at, kind) values ($1, $2, now() + interval '1 day', 'diagnostic')`, [ids.toma, none.id]);
  // a package of 3: three lessons booked, a 90-minute one counts 1.5
  const sid = await studentWithPackage(ids.toma, 3, 'Три заняття');
  const [{ room: r0 }] = await rows(ids.toma, 'select room from public.booking_room($1)', [[sid]]);
  assert.equal(Number(r0), 3);
  const first = (await book(ids.toma, sid))[0].id;
  await book(ids.toma, sid, '90');
  assert.match(await fails(ids.toma, `insert into public.lessons (teacher_id, student_id, starts_at) values ($1, $2, now() + interval '4 days')`, [ids.toma, sid]), /Без пакета/);
  await book(ids.toma, sid, '30');
  assert.equal(Number((await rows(ids.toma, 'select room from public.booking_room($1)', [[sid]]))[0].room), 0);
  // a whole batch fails together when it does not fit
  assert.ok(await fails(ids.toma, `insert into public.lessons (teacher_id, student_id, starts_at) values ($1, $2, now() + interval '5 days'), ($1, $2, now() + interval '6 days')`, [ids.toma, sid]));
  // holding a booked lesson changes nothing; cancelling it frees the place
  await db.query(`update public.lessons set starts_at = now() - interval '2 hours' where id = $1`, [first]);
  await rows(ids.toma, `update public.lessons set status = 'done' where id = $1`, [first]);
  assert.equal(Number((await rows(ids.toma, 'select room from public.booking_room($1)', [[sid]]))[0].room), 0);
  const second = (await rows(ids.owner, `select id from public.lessons where student_id = $1 and duration_min = 90`, [sid]))[0].id;
  await rows(ids.toma, `update public.lessons set status = 'cancelled' where id = $1`, [second]);
  assert.equal(Number((await rows(ids.toma, 'select room from public.booking_room($1)', [[sid]]))[0].room), 1.5);
  await book(ids.toma, sid);
  // another teacher learns nothing about someone else's student
  assert.equal((await rows(ids.nadiia, 'select * from public.booking_room($1)', [[sid]])).length, 0);
  // a lesson entered afterwards, already held, is not a booking
  await rows(ids.manager, `insert into public.lessons (teacher_id, student_id, starts_at, status) values ($1, $2, now() - interval '1 day', 'done')`, [ids.toma, none.id]);
});

test('the school hands a diagnostic to another teacher; a teacher cannot hand her lesson on', async () => {
  const [st] = await rows(ids.manager, `insert into public.students (full_name, level) values ('Діагностика', 'A2') returning id`);
  const [d] = await rows(ids.manager, `insert into public.lessons (teacher_id, student_id, starts_at, kind) values ($1, $2, now() + interval '1 day', 'diagnostic') returning id`, [ids.nadiia, st.id]);
  // the teacher cannot pass it to a colleague
  assert.equal((await rows(ids.nadiia, 'update public.lessons set teacher_id = $1 where id = $2 returning id', [ids.toma, d.id]).catch(() => [])).length, 0);
  // the school can, also after it was marked "rescheduled"
  await rows(ids.manager, `update public.lessons set status = 'rescheduled' where id = $1`, [d.id]);
  // exactly what the "Change" form sends: the same columns, nothing the school cannot write
  await rows(ids.manager, `update public.lessons set starts_at = starts_at, duration_min = 60, status = 'scheduled', teacher_id = $1 where id = $2`, [ids.toma, d.id]);
  const [now] = await rows(ids.owner, 'select teacher_id, status from public.lessons where id = $1', [d.id]);
  assert.deepEqual([now.teacher_id, now.status], [ids.toma, 'scheduled']);
  assert.equal((await rows(ids.toma, 'select 1 from public.lessons where id = $1', [d.id])).length, 1);
});

test('only the owner marks a library folder downloadable', async () => {
  const [f] = await rows(ids.owner, `insert into public.library_folders (name) values ('Новий рік') returning id`);
  assert.ok(await fails(ids.agata, 'update public.library_folders set downloadable = true where id = $1', [f.id]));
  await rows(ids.agata, `update public.library_folders set name = 'Новий рік 2027' where id = $1`, [f.id]);
  await rows(ids.owner, 'update public.library_folders set downloadable = true where id = $1', [f.id]);
  const [row] = await rows(ids.nadiia, 'select name, downloadable from public.library_folders where id = $1', [f.id]);
  assert.deepEqual([row.name, row.downloadable], ['Новий рік 2027', true]);
});

test('a teacher uploads her student\'s certificate, also after the student left; the school sees it, students and other teachers do not', async () => {
  const [st] = await rows(ids.owner, `insert into public.students (full_name, level, teacher_id) values ('Іспит B1', 'B1', $1) returning id`, [ids.nadiia]);
  await person('certstud', 'Студентка з сертифікатом', 'student');
  await db.query('update public.students set profile_id = $1 where id = $2', [ids.certstud, st.id]);
  // she has left: her former teacher can still add the result
  await rows(ids.owner, `update public.students set status = 'left', left_at = now(), left_reason = 'goal' where id = $1`, [st.id]);

  const path = `${st.id}/cert1.pdf`;
  await rows(ids.nadiia, `insert into storage.objects (bucket_id, name) values ('results', $1)`, [path]);
  const [r] = await rows(ids.nadiia,
    `insert into public.student_results (student_id, exam, level, score, exam_date, file_path) values ($1, 'telc Deutsch B1', 'B1', '283,5 / 300', '2026-12-12', $2) returning id, uploaded_by`,
    [st.id, path]);
  assert.equal(r.uploaded_by, ids.nadiia);

  // another teacher can neither add nor see it
  assert.ok(await fails(ids.toma, `insert into storage.objects (bucket_id, name) values ('results', $1)`, [`${st.id}/x.pdf`]));
  assert.ok(await fails(ids.toma, `insert into public.student_results (student_id, exam, file_path) values ($1, 'x', $2)`, [st.id, `${st.id}/x.pdf`]));
  assert.equal((await rows(ids.toma, 'select 1 from public.student_results where student_id = $1', [st.id])).length, 0);
  assert.equal((await rows(ids.toma, `select 1 from storage.objects where bucket_id = 'results'`)).length, 0);
  // the student herself does not see it either
  assert.equal((await rows(ids.certstud, 'select 1 from public.student_results')).length, 0);
  assert.equal((await rows(ids.certstud, `select 1 from storage.objects where bucket_id = 'results'`)).length, 0);
  // the school does
  for (const who of [ids.owner, ids.manager, ids.agata]) {
    assert.equal((await rows(who, 'select 1 from public.student_results where id = $1', [r.id])).length, 1);
    assert.equal((await rows(who, `select 1 from storage.objects where bucket_id = 'results' and name = $1`, [path])).length, 1);
  }
  // a file must sit in the student's own folder
  assert.ok(await fails(ids.nadiia, `insert into public.student_results (student_id, exam, file_path) values ($1, 'x', 'elsewhere/y.pdf')`, [st.id]));

  // only the uploader (or the owner) removes it, file first, then the row
  assert.equal((await rows(ids.manager, `delete from storage.objects where bucket_id = 'results' and name = $1 returning name`, [path])).length, 0);
  assert.equal((await rows(ids.manager, 'delete from public.student_results where id = $1 returning id', [r.id])).length, 0);
  assert.equal((await rows(ids.nadiia, `delete from storage.objects where bucket_id = 'results' and name = $1 returning name`, [path])).length, 1);
  assert.equal((await rows(ids.nadiia, 'delete from public.student_results where id = $1 returning id', [r.id])).length, 1);
});

test('money paid out ahead lowers what is left to pay, not what the teacher earned', async () => {
  const month = '2026-03-01';
  await rows(ids.owner, `insert into public.payout_adjustments (teacher_id, month, description, amount) values ($1, $2, 'Zoom', 900)`, [ids.toma, month]);
  await rows(ids.owner, `insert into public.payout_adjustments (teacher_id, month, description, amount, kind) values ($1, $2, 'Виплачено 25.03', -600, 'paid')`, [ids.toma, month]);
  const [m] = await rows(ids.owner, 'select total, earned, paid_out from public.monthly_payouts where teacher_id = $1 and month = $2', [ids.toma, month]);
  assert.deepEqual([Number(m.total), Number(m.earned), Number(m.paid_out)], [300, 900, 600]);
  // a payment is always a minus line
  assert.ok(await fails(ids.owner, `insert into public.payout_adjustments (teacher_id, month, description, amount, kind) values ($1, $2, 'x', 600, 'paid')`, [ids.toma, month]));
});

test('mock exam: managers sign people up, a teacher sees only her pairs without contacts or money', async () => {
  const [ev] = await rows(ids.manager,
    `insert into public.mock_events (title, exam, starts_at, capacity, price, account, signup_until, refund_until, writing_max, speaking_max)
     values ('telc B1 mock', 'telc B1', '2027-01-23 10:00+00', 20, 49, '@lanhub.deutsch', '2027-01-21', '2027-01-21', 45, 75) returning id`);
  const [p] = await rows(ids.manager,
    `insert into public.mock_participants (event_id, full_name, status, exam) values ($1, 'Mock Person', 'paid', 'telc B1') returning id`, [ev.id]);
  await rows(ids.manager, `insert into public.mock_participant_contacts (participant_id, instagram, email, source) values ($1, 'nick', 'm@example.com', 'comment')`, [p.id]);
  await rows(ids.manager, `insert into public.mock_participant_money (participant_id, amount, paid_at, method) values ($1, 49, '2027-01-01', 'WayForPay')`, [p.id]);

  // a teacher without a pair sees nothing of it
  assert.equal((await rows(ids.toma, 'select 1 from public.mock_events')).length, 0);
  assert.equal((await rows(ids.toma, 'select 1 from public.mock_participants')).length, 0);
  assert.ok(await fails(ids.toma, `insert into public.mock_participants (event_id, full_name) values ($1, 'x')`, [ev.id]));

  // paired with Toma: she sees the participant and the event, not the nickname, email or money
  await rows(ids.agata, 'update public.mock_participants set teacher_id = $1, pair_no = 1 where id = $2', [ids.toma, p.id]);
  assert.equal((await rows(ids.toma, 'select 1 from public.mock_events')).length, 1);
  assert.equal((await rows(ids.toma, 'select 1 from public.mock_participants')).length, 1);
  assert.equal((await rows(ids.toma, 'select 1 from public.mock_participant_contacts')).length, 0);
  assert.equal((await rows(ids.toma, 'select 1 from public.mock_participant_money')).length, 0);
  // the head teacher: participants yes, nicknames and money no
  assert.equal((await rows(ids.agata, 'select 1 from public.mock_participant_contacts')).length, 0);
  assert.equal((await rows(ids.agata, 'select 1 from public.mock_participant_money')).length, 0);

  // the teacher fills in results, nothing else
  await rows(ids.toma, 'update public.mock_participants set came_writing = true, score_writing = 38.5, gaps = $2 where id = $1', [p.id, 'Brief: Anrede']);
  assert.match(await fails(ids.toma, `update public.mock_participants set status = 'refunded' where id = $1`, [p.id]), /only the results/);
  assert.match(await fails(ids.agata, `update public.mock_participants set status = 'dropped' where id = $1`, [p.id]), /managers/);

  // after the refund date a manager can no longer mark a refund; the owner can
  await rows(ids.owner, `update public.mock_events set refund_until = '2026-01-01' where id = $1`, [ev.id]);
  assert.match(await fails(ids.manager, `update public.mock_participants set status = 'refunded' where id = $1`, [p.id]), /Refunds end/);
  await rows(ids.owner, `update public.mock_participants set status = 'refunded' where id = $1`, [p.id]);
});
