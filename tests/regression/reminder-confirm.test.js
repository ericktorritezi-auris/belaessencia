'use strict';
/** [Lembretes] link de confirmar/cancelar: abrir (GET) NÃO altera; só o botão (POST) altera. */
const fs = require('fs'), path = require('path');
const { Pool } = require('pg');
const SERVER = fs.readFileSync(path.join(__dirname,'..','..','server.js'),'utf8');
const INDEX = fs.readFileSync(path.join(__dirname,'..','..','public','index.html'),'utf8');
const MANUAL = fs.readFileSync(path.join(__dirname,'..','..','public','manual-profissional.html'),'utf8');
const A = SERVER.indexOf('function reminderToken(req)');
const B = SERVER.indexOf("app.get('/c/:token'");
const src = SERVER.slice(A, B) + '\nreturn { reminderShow, reminderApply };';
const SCHEMA = 'tenant_rem_test';
let pool, client, fns, pushes = [];
beforeAll(async () => {
  pool = new Pool({ connectionString: process.env.DATABASE_URL }); client = await pool.connect();
  await client.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE; CREATE SCHEMA ${SCHEMA}; SET search_path TO ${SCHEMA}`);
  await client.query(`CREATE TABLE appointments (id VARCHAR(30) PRIMARY KEY, name TEXT, proc_name TEXT, st TIME, reminder_status VARCHAR(20) DEFAULT 'pending', reminder_token VARCHAR(64), status TEXT DEFAULT 'confirmed', updated_at TIMESTAMPTZ DEFAULT NOW())`);
  const fakePool = { query: (sql, p) => /FROM tenants WHERE active/.test(sql) ? Promise.resolve({ rows: [{ schema_name: SCHEMA }] })
    : /FROM tenants WHERE schema_name/.test(sql) ? Promise.resolve({ rows: [] }) : client.query(sql, p) };
  const pageFeedback = (i, t, m) => `[${t}] ${m}`;
  fns = new Function('pool','pageFeedback','getSubsByRole','sendPush', src)(fakePool, pageFeedback, async () => [], async (s, t) => { pushes.push(t); });
});
afterAll(async () => { await client.query(`DROP SCHEMA ${SCHEMA} CASCADE`); client.release(); await pool.end(); });
beforeEach(async () => {
  pushes = [];
  await client.query(`DELETE FROM appointments`);
  await client.query(`INSERT INTO appointments(id,name,proc_name,st,reminder_status,reminder_token,status) VALUES ('a1','Ana','Micro','09:00','sent','tok1abc','confirmed'),('a2','Bia','Micro','10:00','sent','tok2abc','confirmed'),('a3','Cai','Micro','11:00','sent','tok3abc','realizado')`);
});
const ast = async id => (await client.query('SELECT status s FROM appointments WHERE id=$1', [id])).rows[0].s;
const st = async id => (await client.query('SELECT reminder_status s FROM appointments WHERE id=$1', [id])).rows[0].s;
const call = async (fn, token, ...extra) => { let out = ''; const res = { set(){}, status(){ return { send: x => { out = x; } }; }, send: x => { out = x; } };
  await fn({ query: { token } }, res, ...extra); return out; };
test('GET (prévia/robô) mostra a página e NÃO muda o status', async () => {
  const html = await call(fns.reminderShow, 'tok1abc');
  expect(html).toContain('Confirmar minha presença');
  expect(html).toContain('/cancelar?token=tok1abc');
  expect(await st('a1')).toBe('sent');
  expect(pushes.length).toBe(0);
});
test('POST confirmar muda para confirmed e notifica; segundo clique é "já utilizado"', async () => {
  expect(await call(fns.reminderApply, 'tok1abc', 'confirmed')).toContain('Presença confirmada');
  expect(await st('a1')).toBe('confirmed');
  expect(pushes).toEqual(['✅ Presença confirmada!']);
  expect(await call(fns.reminderApply, 'tok1abc', 'confirmed')).toContain('já foi processado');
});
test('POST cancelar muda para cancelled e não afeta outro agendamento', async () => {
  expect(await call(fns.reminderApply, 'tok2abc', 'cancelled')).toContain('Cancelamento confirmado');
  expect(await st('a2')).toBe('cancelled'); expect(await st('a1')).toBe('sent');
  expect(await ast('a2')).toBe('cancelled'); expect(await ast('a1')).toBe('confirmed');
  expect(pushes).toEqual(['❌ Agendamento cancelado']);
});
test('GET depois de confirmado informa e não altera; token inválido/sem token', async () => {
  await call(fns.reminderApply, 'tok1abc', 'confirmed');
  expect(await call(fns.reminderShow, 'tok1abc')).toContain('já confirmada');
  expect(await call(fns.reminderShow, 'naoexiste')).toContain('já foi processado');
  expect(await call(fns.reminderShow, '')).toContain('Link inválido');
  expect(await call(fns.reminderApply, "x'; DROP TABLE appointments;--", 'confirmed')).toContain('já foi processado');
  expect((await client.query('SELECT count(*) c FROM appointments')).rows[0].c).toBe('3');
});
test('link curto /c/:token (token vindo da rota) mostra a página sem alterar', async () => {
  let out = ''; const res = { set(){}, status(){ return { send: x => { out = x; } }; }, send: x => { out = x; } };
  await fns.reminderShow({ params:{ token:'tok1abc' }, query:{} }, res);
  expect(out).toContain('Confirmar minha presença');
  expect(out).toContain('og:title');
  expect(await st('a1')).toBe('sent');
});
test('mensagem e token curto', () => {
  expect(SERVER).toMatch(/app\.get\('\/c\/:token', \(req, res\) => reminderShow\(req, res\)\)/);
  expect(SERVER).toMatch(/randomBytes\(8\)\.toString\('hex'\)/);
  expect(INDEX).toMatch(/base \+ '\/c\/' \+ token/);
  expect(INDEX).toMatch(/clique no link abaixo/);
  expect(INDEX).not.toMatch(/\/confirmar\?token=' \+ token/);
});
test('GET /cancelar mostra "Tem certeza?" e NÃO cancela; página de escolha leva até ela por link', async () => {
  const html = await call(fns.reminderShow, 'tok1abc', 'cancel');
  expect(html).toContain('Tem certeza?');
  expect(html).toContain('Sim, cancelar minha sessão');
  expect(await ast('a1')).toBe('confirmed'); expect(await st('a1')).toBe('sent');
  const choice = await call(fns.reminderShow, 'tok1abc');
  expect(choice).toMatch(/<a class="no" href="\/cancelar\?token=tok1abc">/);
  expect(choice).not.toMatch(/action="\/cancelar/);
});
test('confirmar NÃO mexe no status do agendamento; cancelar não altera agendamento já realizado', async () => {
  await call(fns.reminderApply, 'tok1abc', 'confirmed');
  expect(await ast('a1')).toBe('confirmed');
  const out = await call(fns.reminderApply, 'tok3abc', 'cancelled');
  expect(out).toContain('já foi processado');
  expect(pushes.filter(x => /cancelado/.test(x)).length).toBe(0);
  expect(await st('a3')).toBe('sent');
  expect(await ast('a3')).toBe('realizado');
});
test('rotas registradas e botão Desfazer / manual', () => {
  expect(SERVER).toMatch(/app\.get\('\/confirmar', \(req, res\) => reminderShow\(req, res\)\)/);
  expect(SERVER).toMatch(/app\.get\('\/cancelar', \(req, res\) => reminderShow\(req, res, 'cancel'\)\)/);
  expect(SERVER).toMatch(/app\.post\('\/confirmar'/);
  expect(SERVER).toMatch(/app\.post\('\/cancelar'/);
  expect(INDEX).toMatch(/↩️ Desfazer/);
  expect(MANUAL).toMatch(/Confirmar minha presença/);
});
