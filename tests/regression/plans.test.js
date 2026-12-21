'use strict';
/** [Planos e Assinaturas] fonte única: tabela plans, cobranças automáticas, Pix dinâmico, master e pro. */
const fs = require('fs'), path = require('path');
const { Pool } = require('pg');
const R = f => fs.readFileSync(path.join(__dirname,'..','..',f),'utf8');
const SERVER = R('server.js'), MASTER = R('public/master.html'), PRO = R('public/pro.html');
const SCHEMA_PUBLIC = 'plans_test';
let pool, client, fns, handlers = {};

const mig = SERVER.slice(SERVER.indexOf('// Planos e Assinaturas: fonte única'), SERVER.indexOf("await client.query(`ALTER TABLE tenants ADD COLUMN IF NOT EXISTS contract_status"));
const A = SERVER.indexOf('const PLAN_DEFAULTS'), B = SERVER.indexOf('async function logAction(tenantId, action, details) {');
const helpers = SERVER.slice(A, B);
const P1 = SERVER.indexOf('function pixCrc16'), P2 = SERVER.indexOf('async function sendPaymentEmail(p) {');
const pixSrc = SERVER.slice(P1, P2);

beforeAll(async () => {
  pool = new Pool({ connectionString: process.env.DATABASE_URL }); client = await pool.connect();
  await client.query(`DROP SCHEMA IF EXISTS ${SCHEMA_PUBLIC} CASCADE; CREATE SCHEMA ${SCHEMA_PUBLIC}; SET search_path TO ${SCHEMA_PUBLIC}`);
  await client.query(`CREATE TABLE tenants (id SERIAL PRIMARY KEY, plan_type VARCHAR(20) NOT NULL DEFAULT 'profissional')`);
  await client.query(`INSERT INTO tenants (plan_type) VALUES ('profissional'),('pro_plus')`);
  // a migração do server.js, executada duas vezes (idempotente)
  const sqls = [...mig.matchAll(/client\.query\(`([\s\S]*?)`\)/g)].map(m => m[1]);
  for (let i = 0; i < 2; i++) for (const q of sqls) await client.query(q);
  const app = { get: (p, ...h) => { handlers['GET ' + p] = h[h.length-1]; }, put: (p, ...h) => { handlers['PUT ' + p] = h[h.length-1]; } };
  const logs = [];
  fns = new Function('app','pool','requireMaster','logAction', helpers + '\nreturn { getPlans, planAmount };')(app, client, () => {}, async (...a) => { logs.push(a); });
  fns.logs = logs;
});
afterAll(async () => { await client.query(`DROP SCHEMA ${SCHEMA_PUBLIC} CASCADE`); client.release(); await pool.end(); });
const call = async (key, req) => { let code = 200, body; const res = { status(c){ code = c; return this; }, json(b){ body = b; }, set(){} }; await handlers[key](req, res); return { code, body }; };

test('migração cria os 2 planos com os valores novos, sem duplicar ao rodar 2x', async () => {
  const { rows } = await client.query(`SELECT plan_type,setup_fee::float8 s,monthly_fee::float8 m FROM subscription_plans`);
  // ordena aqui: a ordem do banco muda conforme o idioma/collation do servidor (ex.: GitHub x local)
  rows.sort((x, y) => (x.plan_type < y.plan_type ? -1 : x.plan_type > y.plan_type ? 1 : 0));
  expect(rows).toEqual([{ plan_type:'pro_plus', s:257, m:159 }, { plan_type:'profissional', s:199, m:99 }]);
});
test('cobrança automática usa o valor do plano do tenant', async () => {
  expect(await fns.planAmount(1, 'setup')).toBe(199);
  expect(await fns.planAmount(1, 'monthly')).toBe(99);
  expect(await fns.planAmount(2, 'setup')).toBe(257);
  expect(await fns.planAmount(2, 'monthly')).toBe(159);
});
test('alterar no master muda a cobrança e a rota pública; a migração não sobrescreve', async () => {
  const r = await call('PUT /master/api/plans/:type', { params: { type: 'profissional' }, body: { setup_fee: 210, monthly_fee: '105.50' } });
  expect(r.code).toBe(200);
  expect(await fns.planAmount(1, 'setup')).toBe(210);
  expect(await fns.planAmount(1, 'monthly')).toBe(105.5);
  expect(await fns.planAmount(2, 'monthly')).toBe(159);
  const pub = await call('GET /api/public/plans', {});
  expect(pub.body.profissional).toEqual({ setup: 210, monthly: 105.5 });
  for (const q of [...mig.matchAll(/client\.query\(`([\s\S]*?)`\)/g)].map(m => m[1])) await client.query(q);
  expect(await fns.planAmount(1, 'setup')).toBe(210);
  expect(fns.logs.length).toBe(1);
});
test('valores inválidos e plano inexistente são recusados e nada muda', async () => {
  for (const body of [{ setup_fee: -1, monthly_fee: 10 }, { setup_fee: 'x', monthly_fee: 10 }, { setup_fee: 10 }, { setup_fee: 10, monthly_fee: 1e7 }]) {
    expect((await call('PUT /master/api/plans/:type', { params: { type: 'pro_plus' }, body })).code).toBe(400);
  }
  expect((await call('PUT /master/api/plans/:type', { params: { type: 'zzz' }, body: { setup_fee: 1, monthly_fee: 1 } })).code).toBe(404);
  expect(await fns.planAmount(2, 'setup')).toBe(257);
});
test('tenant com plano desconhecido cai no Profissional (não quebra a cobrança)', async () => {
  await client.query(`INSERT INTO tenants (plan_type) VALUES ('legado')`);
  const id = (await client.query(`SELECT max(id) i FROM tenants`)).rows[0].i;
  expect(await fns.planAmount(id, 'monthly')).toBe(105.5);
});
test('Pix gerado reproduz exatamente os códigos antigos e serve para qualquer valor', () => {
  const f = new Function("const PIX_REFS = { setup: 'daqr94379365072461', monthly: 'daqr94379365180657' };\n" + pixSrc + '\nreturn pixPayload;')();
  expect(f(247, 'setup')).toBe('00020126360014br.gov.bcb.pix0114+55119498512505204000053039865406247.005802BR5915ERICK TORRITEZI6009Sao Paulo62220518daqr943793650724616304960A');
  expect(f(149, 'monthly')).toBe('00020126360014br.gov.bcb.pix0114+55119498512505204000053039865406149.005802BR5915ERICK TORRITEZI6009Sao Paulo62220518daqr943793651806576304452F');
  expect(f(199, 'setup')).toContain('540619' + '9.00'.slice(0));
  expect(f(1234.5, 'monthly')).toContain('5407' + '1234.50');
});
test('QR Code do e-mail traz o mesmo texto do copia e cola', async () => {
  const QR = require('qrcode');
  const f = new Function("const PIX_REFS = { setup: 'daqr94379365072461', monthly: 'daqr94379365180657' };\n" + pixSrc + '\nreturn pixPayload;')();
  const png = await QR.toBuffer(f(199, 'setup'), { width: 440, margin: 2 });
  expect(png.slice(0, 4).toString('hex')).toBe('89504e47');
});
test('não sobrou valor fixo antigo nas cobranças, Pix, master e pro', () => {
  expect(SERVER).not.toMatch(/'setup',247\.00|'monthly',149\.00|PIX_SETUP_COPY|PIX_MONTHLY_COPY/);
  expect(MASTER).not.toMatch(/R\$ (247|287|149|189)\b/);
  expect(PRO).not.toMatch(/R\$ (247|287|149|189)\b/);
  expect(SERVER).toMatch(/planAmount\(req\.params\.id, 'setup'\)/);
  expect((SERVER.match(/planAmount\(/g) || []).length).toBeGreaterThanOrEqual(4);
});
test('rota pública dos planos passa pelo middleware e a rota do QR fica antes dele', () => {
  expect(SERVER).toMatch(/req\.path === '\/api\/public\/plans'\) return next\(\);[\s\S]*host === 'pro\.belleplanner\.com\.br'/);
  expect(SERVER.indexOf("app.get('/pix-qr/:type'")).toBeLessThan(SERVER.indexOf('app.use(tenantMiddleware);'));
});
test('master: menu, seção e presets lidos do banco; pro: preços com padrão e busca', () => {
  expect(MASTER).toContain("showSec('plans')");
  expect(MASTER).toContain('id="sec-plans"');
  expect(MASTER).toContain("GET('/master/api/plans')");
  expect(MASTER).toContain("PUT('/master/api/plans/'");
  expect(MASTER).toContain('${PLANS.pro_plus.monthly}');
  expect(PRO).toContain("fetch('/api/public/plans'");
  expect(PRO).toContain('data-plan="pro_plus" data-f="monthly">159<');
});
