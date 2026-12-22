'use strict';
/** [Cobranças] agrupamento por telefone, Pix, mensagem, fluxo "Já paguei" (GET só lê; POST avisa) e baixa pela profissional. */
const fs = require('fs'), path = require('path');
const { Pool } = require('pg');
const L = require('../../lib/charges');
const R = f => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8');
const SERVER = R('server.js'), INDEX = R('public/index.html');

const TS = 'chg_test', PS = 'chg_pub';
let pool, client, handlers = {}, pushes = [];

const A = SERVER.indexOf('function pageFeedback('), B = SERVER.indexOf('// ── Histórico de Atividades');
const block = SERVER.slice(A, B);

function mkRes() {
  const r = { code: 200, body: undefined, headers: {} };
  r.status = c => { r.code = c; return r; };
  r.json = b => { r.body = b; return r; };
  r.send = b => { r.body = b; return r; };
  r.set = (k, v) => { r.headers[k] = v; return r; };
  return r;
}
const reqDb = async (sql, params) => {
  await client.query(`SET search_path TO ${TS}, ${PS}`);
  try { return await client.query(sql, params); } finally { await client.query(`SET search_path TO ${PS}`); }
};
const call = async (key, { body = {}, params = {} } = {}) => {
  const req = { body, params, query: {}, schemaName: TS, db: reqDb, tenant: { business_name: 'Terapia Evolutiva' }, protocol: 'https', get: () => 'cliente.test', session: { isAdmin: true } };
  const res = mkRes();
  await handlers[key](req, res);
  return res;
};
const addAppt = (id, o) => client.query(
  `INSERT INTO ${TS}.appointments (id,name,phone,proc_name,date,st,price,status,paid,is_partial,partial_amount)
   VALUES ($1,$2,$3,$4,$5,'09:00',$6,$7,$8,$9,$10)`,
  [id, o.name, o.phone, o.proc || 'Extensão de Cílios', o.date, o.price, o.status || 'realizado', !!o.paid, !!o.partial, o.partial_amount || null]);
const status = async (k) => (await client.query(`SELECT status, sent_count FROM ${TS}.payment_charges WHERE phone_key=$1`, [k])).rows[0];

beforeAll(async () => {
  pool = new Pool({ connectionString: process.env.DATABASE_URL }); client = await pool.connect();
  await client.query(`DROP SCHEMA IF EXISTS ${TS} CASCADE; DROP SCHEMA IF EXISTS ${PS} CASCADE; CREATE SCHEMA ${TS}; CREATE SCHEMA ${PS}`);
  await client.query(`CREATE TABLE ${PS}.tenants (id SERIAL PRIMARY KEY, schema_name VARCHAR(60), active BOOLEAN DEFAULT TRUE)`);
  await client.query(`CREATE TABLE ${PS}.tenant_configs (tenant_id INTEGER, business_name VARCHAR(100))`);
  await client.query(`INSERT INTO ${PS}.tenants (schema_name) VALUES ('${TS}')`);
  await client.query(`INSERT INTO ${PS}.tenant_configs VALUES (1,'Terapia Evolutiva')`);
  await client.query(`CREATE TABLE ${TS}.appointments (id VARCHAR(30) PRIMARY KEY, name VARCHAR(200), phone VARCHAR(30), proc_name VARCHAR(200),
    date DATE, st TIME, price NUMERIC(10,2), status VARCHAR(20), paid BOOLEAN NOT NULL DEFAULT FALSE, paid_at TIMESTAMPTZ,
    is_partial BOOLEAN NOT NULL DEFAULT FALSE, partial_amount DECIMAL(10,2))`);
  await client.query(`SET search_path TO ${PS}`);
  const app = {};
  for (const m of ['get', 'post', 'put']) app[m] = (p, ...h) => { handlers[m.toUpperCase() + ' ' + p] = h[h.length - 1]; };
  const fakeReq = (n) => { if (n !== './lib/charges') throw new Error('require inesperado: ' + n); return L; };
  new Function('app', 'pool', 'requireAdmin', 'getSubsByRole', 'sendPush', 'require', block)(
    app, client, () => {}, async () => [{ endpoint: 'x' }], async (...a) => { pushes.push(a); }, (n) => (n === 'crypto' ? require('crypto') : fakeReq(n)));
});
afterAll(async () => {
  await client.query(`DROP SCHEMA ${TS} CASCADE; DROP SCHEMA ${PS} CASCADE`); client.release(); await pool.end();
});

describe('funções puras', () => {
  test('telefone: unifica formatos e rejeita número curto', () => {
    expect(L.normalizePhone('(11) 91234-5678')).toBe('11912345678');
    expect(L.normalizePhone('011 91234-5678')).toBe('11912345678');
    expect(L.normalizePhone('+55 11 91234-5678')).toBe('11912345678');
    expect(L.normalizePhone('5511912345678')).toBe('11912345678');
    expect(L.normalizePhone('1234')).toBe('');
    expect(L.normalizePhone('')).toBe('');
  });
  test('Pix: CPF, CNPJ (numérico e alfanumérico), telefone, e-mail e aleatória', () => {
    expect(L.validatePix('cpf', '529.982.247-25')).toEqual({ ok: true, value: '52998224725' });
    expect(L.validatePix('cpf', '529.982.247-26').ok).toBe(false);
    expect(L.validatePix('cpf', '111.111.111-11').ok).toBe(false);
    expect(L.validatePix('cnpj', '11.222.333/0001-81').value).toBe('11222333000181');
    expect(L.validatePix('cnpj', '11.222.333/0001-82').ok).toBe(false);
    expect(L.validatePix('cnpj', '12.ABC.345/01DE-35').value).toBe('12ABC34501DE35');
    expect(L.validatePix('phone', '+55 (11) 91234-5678').value).toBe('11912345678');
    expect(L.validatePix('phone', '(11) 81234-5678').ok).toBe(false);
    expect(L.validatePix('phone', '123').ok).toBe(false);
    expect(L.validatePix('email', ' Maria@Exemplo.COM ').value).toBe('maria@exemplo.com');
    expect(L.validatePix('email', 'sem-arroba').ok).toBe(false);
    expect(L.validatePix('random', '123E4567E89B12D3A456426614174000').value).toBe('123e4567-e89b-12d3-a456-426614174000');
    expect(L.validatePix('random', 'abc').ok).toBe(false);
    expect(L.validatePix('', '123').ok).toBe(false);
    expect(L.validatePix('cpf', '').ok).toBe(false);
  });
  test('agrupamento: por telefone, só saldo > 0, parcial cobra o restante, sem telefone fica individual', () => {
    const g = L.groupCharges([
      { id: 'a', name: 'ana maria', phone: '(11) 91234-5678', proc_name: 'X', date: '2026-12-12', st: '09:00', price: 150 },
      { id: 'b', name: 'Amanda', phone: '5511912345678', proc_name: 'X', date: '2026-12-15', st: '10:00', price: 150, is_partial: true, partial_amount: 80 },
      { id: 'c', name: 'Zé', phone: '', proc_name: 'X', date: '2026-12-01', st: '08:00', price: 10 },
      { id: 'd', name: 'Quitada', phone: '11999999999', proc_name: 'X', date: '2026-12-01', st: '08:00', price: 100, is_partial: true, partial_amount: 100 },
      { id: 'e', name: 'Grátis', phone: '11988887777', proc_name: 'X', date: '2026-12-01', st: '08:00', price: 0 },
    ]);
    expect(g.map(x => [x.key, x.total])).toEqual([['sem-c', 10], ['11912345678', 220]]);
    expect(g[1].name).toBe('');   // nomes diferentes no mesmo telefone: sem nome no topo
    expect(g[1].multi).toBe(true);
    expect(g[1].items.map(i => i.owed)).toEqual([150, 70]);
    expect(g[0].hasPhone).toBe(false);
  });
  test('mensagem: abre com Bella + empresa, linhas, total, Pix, titular opcional, link', () => {
    const grp = L.groupCharges([
      { id: 'a', name: 'Ana Maria', phone: '11912345678', proc_name: 'Extensão de Cílios', date: '2026-12-12', st: '09:00', price: 150 },
      { id: 'b', name: 'Amanda', phone: '11912345678', proc_name: 'Extensão de Cílios', date: '2026-12-15', st: '09:00', price: 150, is_partial: true, partial_amount: 80 },
    ])[0];
    const m = L.buildMessage({ group: grp, bizName: 'Terapia Evolutiva', pix: { type: 'phone', key: '11912345678', holder: 'Maria Souza' }, url: 'https://x/p/abc' });
    expect(m.startsWith('Olá! 😊\n\nAqui é a Bella, assistente virtual da *Terapia Evolutiva*.')).toBe(true);
    expect(m).toContain('📅 *12/12* · Ana Maria · Extensão de Cílios · *R$ 150,00*');
    expect(m).toContain('📅 *15/12* · Amanda · Extensão de Cílios · *R$ 70,00* (restante)');
    expect(m).toContain('💰 *Total a pagar: R$ 220,00*');
    expect(m).toContain('🔑 *Chave Pix (telefone):* (11) 91234-5678');
    expect(m).toContain('👤 Titular: Maria Souza');
    expect(m).toContain('clique em *JÁ PAGUEI*');
    expect(m).toContain('https://x/p/abc');
    const m2 = L.buildMessage({ group: grp, bizName: '', pix: { type: 'cpf', key: '52998224725', holder: '  ' }, url: 'u' });
    expect(m2).not.toContain('Titular');
    expect(m2).toContain('529.982.247-25');
    const um = L.groupCharges([{ id: 'z', name: 'Bia', phone: '11912345678', proc_name: 'Design', date: '2026-12-01', st: '09:00', price: 50 }])[0];
    const m3 = L.buildMessage({ group: um, bizName: 'X', pix: { type: 'email', key: 'a@b.com' }, url: 'u' });
    expect(m3).not.toContain('Bia ·');
    expect(m3).not.toContain('(restante)');
  });
});

describe('fluxo completo (rotas reais do server.js)', () => {
  const K = '11912345678';
  beforeAll(async () => {
    await addAppt('a1', { name: 'Ana Maria', phone: '(11) 91234-5678', date: '2026-12-12', price: 150 });
    await addAppt('a2', { name: 'Amanda', phone: '5511912345678', date: '2026-12-15', price: 150, partial: true, partial_amount: 80 });
    await addAppt('c1', { name: 'Confirmada', phone: '11977776666', date: '2026-12-01', price: 90, status: 'confirmed' });
    await addAppt('p1', { name: 'Paga', phone: '11966665555', date: '2026-12-01', price: 90, paid: true });
    await addAppt('n1', { name: 'Sem Fone', phone: '', date: '2026-12-02', price: 40 });
  });

  test('lista: só realizado e não pago, agrupado por telefone, restante do parcial, sem telefone à parte', async () => {
    const r = await call('GET /api/charges');
    expect(r.code).toBe(200);
    expect(r.body.clients).toBe(2);
    expect(r.body.total).toBe(260);
    const g = r.body.groups.find(x => x.key === K);
    expect(g.items.map(i => i.id)).toEqual(['a1', 'a2']);
    expect(g.total).toBe(220);
    expect(g.status).toBe('none');
    expect(r.body.groups.find(x => x.key === 'sem-n1').hasPhone).toBe(false);
    expect(r.body.pix.configured).toBe(false);
  });

  test('sem Pix cadastrado: não envia e orienta', async () => {
    const r = await call('POST /api/charges/send', { body: { key: K } });
    expect(r.code).toBe(400);
    expect(r.body.code).toBe('NO_PIX');
    expect(await status(K)).toBeUndefined();
  });

  test('Pix: valida, salva, limpa', async () => {
    let r = await call('PUT /api/admin/payment-info', { body: { pix_type: 'cpf', pix_key: '111.111.111-11' } });
    expect(r.code).toBe(400);
    r = await call('PUT /api/admin/payment-info', { body: { pix_type: 'phone', pix_key: '(11) 91234-5678', pix_holder: ' Maria Souza ' } });
    expect(r.code).toBe(200);
    r = await call('GET /api/admin/payment-info');
    expect(r.body).toMatchObject({ pix_type: 'phone', pix_key: '11912345678', pix_holder: 'Maria Souza', pix_display: '(11) 91234-5678' });
    expect((await call('GET /api/charges')).body.pix.configured).toBe(true);
  });

  test('enviar: gera link, mensagem, WhatsApp; reenviar mantém o link e conta 2', async () => {
    const r = await call('POST /api/charges/send', { body: { key: K } });
    expect(r.code).toBe(200);
    expect(r.body.url).toMatch(/^https:\/\/cliente\.test\/p\/[a-f0-9]{24}$/);
    expect(r.body.message).toContain('Aqui é a Bella, assistente virtual da *Terapia Evolutiva*');
    expect(r.body.message).toContain('*Total a pagar: R$ 220,00*');
    expect(r.body.message).toContain(r.body.url);
    expect(r.body.wa_url.startsWith('https://wa.me/5511912345678?text=')).toBe(true);
    const r2 = await call('POST /api/charges/send', { body: { key: K } });
    expect(r2.body.url).toBe(r.body.url);
    expect(r2.body.sent_count).toBe(2);
    expect((await status(K)).status).toBe('sent');
    const sem = await call('POST /api/charges/send', { body: { key: 'sem-n1' } });
    expect(sem.code).toBe(400);
  });

  test('página pública: GET é somente leitura (nem repetido muda o estado) e mostra sessões, total e Pix', async () => {
    const token = (await client.query(`SELECT token FROM ${TS}.payment_charges WHERE phone_key=$1`, [K])).rows[0].token;
    for (let i = 0; i < 3; i++) {
      const r = await call('GET /p/:token', { params: { token } });
      expect(r.code).toBe(200);
      expect(r.body).toContain('R$ 220,00');
      expect(r.body).toContain('(11) 91234-5678');
      expect(r.body).toContain('Maria Souza');
      expect(r.body).toContain('Já paguei');
      expect(r.body).not.toMatch(/vou pagar|preciso conversar/i);
    }
    expect((await status(K)).status).toBe('sent');
    expect(pushes.length).toBe(0);
    const bad = await call('GET /p/:token', { params: { token: 'zzzz' } });
    expect(bad.code).toBe(404);
  });

  test('"Já paguei": só o POST registra, avisa a profissional uma única vez', async () => {
    const token = (await client.query(`SELECT token FROM ${TS}.payment_charges WHERE phone_key=$1`, [K])).rows[0].token;
    const r = await call('POST /p/:token/informar', { params: { token } });
    expect(r.code).toBe(200);
    expect((await status(K)).status).toBe('informed');
    expect(pushes.length).toBe(1);
    expect(pushes[0][1]).toContain('informou pagamento');
    expect(pushes[0][2]).toContain('R$ 220,00');
    const again = await call('POST /p/:token/informar', { params: { token } });
    expect(again.body).toContain('já nos avisou');
    expect(pushes.length).toBe(1);
    // a cliente NUNCA baixa o pagamento sozinha
    const { rows } = await client.query(`SELECT paid FROM ${TS}.appointments WHERE id IN ('a1','a2')`);
    expect(rows.every(x => x.paid === false)).toBe(true);
    // página mostra "aviso recebido" e sem botão
    const pg = await call('GET /p/:token', { params: { token } });
    expect(pg.body).toContain('Recebemos o seu aviso');
    expect(pg.body).not.toContain('class="go"');
    const adm = await call('GET /api/charges');
    expect(adm.body.groups.find(x => x.key === K).status).toBe('informed');
  });

  test('"Não recebi" volta para aguardando', async () => {
    await call('POST /api/charges/not-received', { body: { key: K } });
    expect((await status(K)).status).toBe('sent');
  });

  test('confirmar recebimento parcial: baixa só as marcadas; as demais continuam; rejeita id de outra cliente', async () => {
    const token = (await client.query(`SELECT token FROM ${TS}.payment_charges WHERE phone_key=$1`, [K])).rows[0].token;
    await call('POST /p/:token/informar', { params: { token } });
    expect((await status(K)).status).toBe('informed');
    let r = await call('POST /api/charges/confirm', { body: { key: K, appointment_ids: [] } });
    expect(r.code).toBe(400);
    r = await call('POST /api/charges/confirm', { body: { key: K, appointment_ids: ['n1', 'p1'] } });
    expect(r.code).toBe(400);
    r = await call('POST /api/charges/confirm', { body: { key: K, appointment_ids: ['a1'] } });
    expect(r.body).toMatchObject({ ok: true, paid: 1, remaining: 1 });
    const a1 = (await client.query(`SELECT paid, paid_at FROM ${TS}.appointments WHERE id='a1'`)).rows[0];
    expect(a1.paid).toBe(true); expect(a1.paid_at).not.toBeNull();
    expect((await client.query(`SELECT paid FROM ${TS}.appointments WHERE id='a2'`)).rows[0].paid).toBe(false);
    expect((await status(K)).status).toBe('sent');
    const g = (await call('GET /api/charges')).body.groups.find(x => x.key === K);
    expect(g.total).toBe(70);
    // outra sessão de outra pessoa não foi tocada
    expect((await client.query(`SELECT paid FROM ${TS}.appointments WHERE id='n1'`)).rows[0].paid).toBe(false);
  });

  test('quitar o resto: o cartão some, o registro é limpo e o link antigo diz que está tudo certo', async () => {
    const token = (await client.query(`SELECT token FROM ${TS}.payment_charges WHERE phone_key=$1`, [K])).rows[0].token;
    const r = await call('POST /api/charges/confirm', { body: { key: K, appointment_ids: ['a2'] } });
    expect(r.body.remaining).toBe(0);
    expect(await status(K)).toBeUndefined();
    const adm = await call('GET /api/charges');
    expect(adm.body.groups.map(x => x.key)).toEqual(['sem-n1']);
    const pg = await call('GET /p/:token', { params: { token } });
    expect(pg.code).toBe(404); // registro removido: o link deixa de existir
  });

  test('sem telefone: "Marcar como pago" baixa a sessão', async () => {
    const r = await call('POST /api/charges/confirm', { body: { key: 'sem-n1', appointment_ids: ['n1'] } });
    expect(r.body).toMatchObject({ ok: true, paid: 1, remaining: 0 });
    expect((await call('GET /api/charges')).body.groups).toEqual([]);
  });

  test('registro antigo de quem quitou por outro caminho é limpo ao abrir a lista', async () => {
    await client.query(`INSERT INTO ${TS}.payment_charges (phone_key, token, status, sent_count) VALUES ('11900000000','tok_velho_1234567890','informed',3)`);
    await call('GET /api/charges');
    expect(await status('11900000000')).toBeUndefined();
  });
});

describe('interface e manual', () => {
  test('menu, seção, títulos e carregador de Cobranças; card de Pix no perfil', () => {
    expect(INDEX).toContain('id="nav-charges"');
    expect(INDEX).toContain('id="sec-charges"');
    expect(INDEX).toContain("charges:'Cobranças'");
    expect(INDEX).toContain("'receivables','charges','expenses'");
    expect(INDEX).toContain("if(name==='charges')      initCharges();");
    expect(INDEX).toContain('Informações de pagamento');
    expect(INDEX).toContain('id="pay-type"');
    // o menu fica logo depois de Contas a Receber
    expect(INDEX.indexOf('id="nav-charges"')).toBeGreaterThan(INDEX.indexOf('id="nav-receivables"'));
    expect(INDEX.indexOf('id="nav-charges"')).toBeLessThan(INDEX.indexOf('id="nav-expenses"'));
  });
  test('manual do profissional documenta Cobranças e as informações de pagamento', () => {
    const M = R('public/manual-profissional.html');
    expect(M).toContain('Cobranças');
    expect(M).toContain('Informações de pagamento');
    expect(M).toContain('WhatsApp de clientes de outros países');
  });
});

describe('Cobranças: vários nomes no mesmo telefone', () => {
  const lib = require('../../lib/charges');
  const row = (id, name, date, phone = '(43) 99999-0000') => ({ id, name, phone, proc_name: 'Gel', date, st: '10:00', price: 100 });
  test('uma pessoa só: nome em cima, como antes (acento/maiúscula não separam)', () => {
    const [g] = lib.groupCharges([row(1, 'Débora Paris', '2026-07-01'), row(2, 'debora  paris', '2026-07-05')]);
    expect(g.multi).toBe(false);
    expect(g.name).toBe('Debora');
    expect(g.fullName).toBe('debora  paris');
  });
  test('vários nomes: sem nome no topo, mensagem neutra e nome em cada sessão', () => {
    const [g] = lib.groupCharges([row(1, 'Débora Paris', '2026-07-01'), row(2, 'Ana Lima', '2026-07-05'), row(3, 'Marina', '2026-07-09')]);
    expect(g.multi).toBe(true);
    expect(g.name).toBe('');
    expect(g.fullName).toBe('');
    expect(g.total).toBe(300);
    const msg = lib.buildMessage({ group: g, bizName: 'Studio', pix: { type: 'email', key: 'a@b.com' }, url: 'http://x/p/abc' });
    expect(msg.startsWith('Olá! 😊')).toBe(true);
    expect(msg).toMatch(/Ana Lima · Gel/);
    expect(msg).toMatch(/Marina · Gel/);
  });
});
