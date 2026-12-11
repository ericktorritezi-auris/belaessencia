'use strict';

/**
 * [Fechamento Anual] GET /api/revenue/annual-data
 * Roda o handler REAL (extraído do server.js) contra um schema próprio com o DDL real
 * de appointments/expenses. Também guarda a ligação do menu no painel e a seção do manual.
 */
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

const ROOT = path.join(__dirname, '..', '..');
const SERVER = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const INDEX = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
const MANUAL = fs.readFileSync(path.join(ROOT, 'public', 'manual-profissional.html'), 'utf8');

const START = SERVER.indexOf("app.get('/api/revenue/annual-data'");
const END = SERVER.indexOf('// ── Cockpit: detalhes de 1 mês');
const HANDLER_SRC = SERVER.slice(START, END);

const SCHEMA = 'tenant_annual_test';
let pool, client, handler;

async function call(query) {
  let out;
  await handler(
    { query, db: (sql, p) => client.query(sql, p) },
    { json: (x) => { out = x; }, status: () => ({ json: (x) => { out = x; } }) }
  );
  return out;
}

beforeAll(async () => {
  pool = new Pool({ connectionString: process.env.DATABASE_URL });
  client = await pool.connect();
  await client.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE; CREATE SCHEMA ${SCHEMA}; SET search_path TO ${SCHEMA}`);
  await client.query(`CREATE TABLE appointments (
    id VARCHAR(30) PRIMARY KEY, city_id INTEGER NOT NULL, city_name VARCHAR(100) NOT NULL,
    proc_id INTEGER, proc_name VARCHAR(200) NOT NULL, date DATE NOT NULL,
    st TIME NOT NULL, et TIME NOT NULL, name VARCHAR(200) NOT NULL,
    phone VARCHAR(30) NOT NULL, price NUMERIC(10,2), pt VARCHAR(10),
    status VARCHAR(20) NOT NULL DEFAULT 'confirmed',
    paid BOOLEAN NOT NULL DEFAULT FALSE, paid_at TIMESTAMPTZ,
    is_partial BOOLEAN DEFAULT FALSE, partial_amount NUMERIC(10,2))`);
  await client.query(`CREATE TABLE expenses (
    id SERIAL PRIMARY KEY, category VARCHAR(50) NOT NULL DEFAULT 'outro', description TEXT,
    amount NUMERIC(10,2) NOT NULL, expense_date DATE NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW())`);
  const ins = (id, date, name, phone, proc, city, price, status, paid, partial, pamt) => client.query(
    `INSERT INTO appointments(id,city_id,city_name,proc_name,date,st,et,name,phone,price,status,paid,is_partial,partial_amount)
     VALUES($1,1,$2,$3,$4,'09:00','10:00',$5,$6,$7,$8,$9,$10,$11)`,
    [id, city, proc, date, name, phone, price, status, paid, !!partial, pamt || null]);
  await client.query(`CREATE TABLE procedures (id SERIAL PRIMARY KEY, name VARCHAR(200) NOT NULL);
    CREATE TABLE cities (id SERIAL PRIMARY KEY, name VARCHAR(100) NOT NULL);
    INSERT INTO procedures(id,name) VALUES (7,'Micropigmentação');
    INSERT INTO cities(id,name) VALUES (99,'Ibaiti Atual')`);
  await ins('a1', '2025-05-10', 'Ana', '(43) 99111-2222', 'Micro', 'Ibaiti', 450, 'realizado', true);
  await ins('a2', '2026-02-10', '  ana ', '43991112222', 'Micro', 'Ibaiti', 450.5, 'realizado', false, true, 100.25);
  await ins('a3', '2026-03-10', 'Bia', '43 99333-4444', 'Retorno', '', null, 'realizado', true);
  await ins('a4', '2026-03-11', 'Eva', '43900000000', 'Micro', 'Jaboti', 450, 'cancelled', false);
  await ins('a5', '2026-04-01', 'Sem Fone', '', 'Design', 'Jaboti', 90, 'confirmed', false);
  await ins('a6', '2024-01-01', 'Velha', '43911110000', 'Micro', 'Ibaiti', 10, 'realizado', true);
  await client.query(`INSERT INTO expenses(category,description,amount,expense_date) VALUES
    ('aluguel',NULL,1200.5,'2026-02-05'),('categoria_antiga','x',10,'2026-02-06'),('outro','Insumos',77.7,'2025-06-07'),('aluguel',NULL,5,'2024-01-01')`);
  handler = undefined;
  new Function('app', 'requireAdmin', 'autoCompleteAppointments', 'yearBrasilia', 'todayBrasilia', HANDLER_SRC)(
    { get: (_p, _mw, h) => { handler = h; } }, null, async () => {}, () => '2026', () => '2026-12-10');
});

afterAll(async () => {
  await client.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  client.release();
  await pool.end();
});

describe('[Fechamento Anual] rota annual-data', () => {
  test('o handler foi encontrado e é somente leitura', () => {
    expect(typeof handler).toBe('function');
    expect(HANDLER_SRC).not.toMatch(/\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE)\b/i);
  });

  test('traz ano pedido e ano anterior, e ignora anos mais antigos', async () => {
    const r = await call({ year: '2026' });
    const ids = r.appts.map(a => a.id).sort();
    expect(ids).toEqual(['a1', 'a2', 'a3', 'a4', 'a5']);
    expect(r.expenses.map(e => e.expense_date).sort()).toEqual(['2025-06-07', '2026-02-05', '2026-02-06']);
    expect(r.available_years).toEqual(['2024', '2025', '2026']);
    expect(r.today).toBe('2026-12-10');
  });

  test('tipos prontos para o painel: datas texto, valores numéricos, nulos tratados', async () => {
    const r = await call({ year: '2026' });
    const a2 = r.appts.find(a => a.id === 'a2');
    expect(a2.date).toBe('2026-02-10');
    expect(a2.price).toBe(450.5);
    expect(a2.partial_amount).toBe(100.25);
    expect(a2.is_partial).toBe(true);
    const a3 = r.appts.find(a => a.id === 'a3');
    expect(a3.price).toBe(0);
    expect(a3.city_name).toBe('(sem cidade)');
    expect(typeof r.expenses[0].amount).toBe('number');
  });

  test('cliente = telefone + nome: formatos de telefone/caixa/espaços unem; pessoas diferentes no mesmo telefone ficam separadas', async () => {
    await client.query(`INSERT INTO appointments(id,city_id,city_name,proc_name,date,st,et,name,phone,price,status,paid)
      VALUES('b1',1,'Ibaiti','Micro','2026-05-01','09:00','10:00','Rosimari','43991112222',100,'realizado',true),
            ('b2',1,'Ibaiti','Micro','2026-05-02','09:00','10:00','Claudia','(43) 99111-2222',100,'realizado',true)`);
    const r = await call({ year: '2026' });
    const k = id => r.appts.find(a => a.id === id).ck;
    expect(k('a1')).toBe(k('a2'));               // 'Ana' = '  ana ' com telefone em outro formato
    expect(k('a1')).toBe('43991112222|ana');
    expect(k('b1')).not.toBe(k('b2'));           // mesmo telefone, pessoas diferentes
    expect(k('b1')).not.toBe(k('a1'));
    expect(k('a5')).toBe('|sem fone');           // sem telefone usa só o nome
    await client.query(`INSERT INTO appointments(id,city_id,city_name,proc_name,date,st,et,name,phone,price,status,paid)
      VALUES('b3',1,'Ibaiti','Micro','2026-05-03','09:00','10:00',E'\tANA   ',  '43991112222',100,'realizado',true)`);
    const r2 = await call({ year: '2026' });
    expect(r2.appts.find(a => a.id === 'b3').ck).toBe('43991112222|ana'); // tab, caixa e espaços ignorados
    await client.query(`DELETE FROM appointments WHERE id IN ('b1','b2','b3')`);
  });

  test('procedimento e cidade usam o nome ATUAL do cadastro (renomear não divide em duas linhas); sem cadastro, usa o nome gravado', async () => {
    await client.query(`INSERT INTO appointments(id,city_id,city_name,proc_id,proc_name,date,st,et,name,phone,price,status,paid)
      VALUES('r1',99,'Cidade velha',7,'Micro velho','2026-06-01','09:00','10:00','X','1',10,'realizado',true),
            ('r2',99,'Outro nome',7,'Micropigmentação nova','2026-06-02','09:00','10:00','Y','2',10,'realizado',true),
            ('r3',555,'Cidade apagada',777,'Procedimento apagado','2026-06-03','09:00','10:00','Z','3',10,'realizado',true)`);
    const r = await call({ year: '2026' });
    const g = id => r.appts.find(a => a.id === id);
    expect(g('r1').proc_name).toBe('Micropigmentação');
    expect(g('r2').proc_name).toBe('Micropigmentação');
    expect(g('r1').city_name).toBe('Ibaiti Atual');
    expect(g('r2').city_name).toBe('Ibaiti Atual');
    expect(g('r3').proc_name).toBe('Procedimento apagado');
    expect(g('r3').city_name).toBe('Cidade apagada');
    await client.query(`DELETE FROM appointments WHERE id IN ('r1','r2','r3')`);
  });

  test('first_seen usa só atendimentos não cancelados e a 1ª data de todos os anos', async () => {
    const r = await call({ year: '2026' });
    expect(r.first_seen['43991112222|ana']).toBe('2025-05-10');
    expect(r.first_seen['43993334444|bia']).toBe('2026-03-10');
    expect(r.first_seen['43900000000|eva']).toBeUndefined(); // só cancelado
    expect(r.first_seen['43911110000|velha']).toBeUndefined(); // não aparece no ano
  });

  test('ano inválido ou malicioso cai no ano atual', async () => {
    expect((await call({ year: 'abc' })).year).toBe('2026');
    expect((await call({ year: "2026' OR 1=1--" })).year).toBe('2026');
    expect((await call({})).year).toBe('2026');
  });
});

describe('[Fechamento Anual] ligação no painel e manual', () => {
  test('menu, seção, título, lista de seções e gatilho de carga existem', () => {
    expect(INDEX).toContain('id="nav-annual"');
    expect(INDEX).toContain("showSec('annual')");
    expect(INDEX).toContain('id="sec-annual"');
    expect(INDEX).toMatch(/SEC_TITLES[^;]*annual:'Fechamento Anual'/);
    expect(INDEX).toMatch(/ALL_SECS\s*=\s*\[[^\]]*'annual'/);
    expect(INDEX).toContain("if(name==='annual')");
  });

  test('o item fica dentro de Financeiro, junto do Resumo Financeiro', () => {
    const i = INDEX.indexOf('id="nav-summary-fin"');
    const j = INDEX.indexOf('id="nav-annual"');
    expect(j).toBeGreaterThan(i);
    expect(j - i).toBeLessThan(400);
  });

  test('modal de pendências abre sem nada selecionado e só marca "todos" se todos estiverem selecionados', () => {
    expect(INDEX).toContain('window.faOpenPend=function(){SEL={};');
    expect(INDEX).toContain("(sel.length===L.length?'checked':'')");
    expect(INDEX).toContain("(SEL[x.id]?'checked':'')");
  });

  test('manual do profissional documenta o Fechamento Anual (e não o ajuda.html)', () => {
    expect(MANUAL).toContain('id="fechamento-anual"');
    expect(MANUAL).toContain('href="#fechamento-anual"');
  });
});

describe('[Fechamento Anual] tenant recém-criado já nasce com as colunas de pagamento parcial', () => {
  const NEW = 'tenant_annual_new_test';
  test('createTenantSchema real cria is_partial/partial_amount e a rota annual-data funciona sem restart', async () => {
    const a = SERVER.indexOf('async function createTenantSchema(schemaName)');
    const b = SERVER.indexOf('// Insere dados iniciais no schema do novo tenant');
    const p = new Pool({ connectionString: process.env.DATABASE_URL });
    try {
      await p.query(`DROP SCHEMA IF EXISTS ${NEW} CASCADE`);
      const create = new Function('pool', SERVER.slice(a, b) + '\nreturn createTenantSchema;')(p);
      await create(NEW);
      const cols = await p.query(
        `SELECT column_name FROM information_schema.columns WHERE table_schema=$1 AND table_name='appointments'`, [NEW]);
      const names = cols.rows.map(r => r.column_name);
      expect(names).toEqual(expect.arrayContaining(['is_partial', 'partial_amount']));
      // roda o handler real nesse schema recém-criado
      const c = await p.connect();
      try {
        await c.query(`SET search_path TO ${NEW}`);
        let out;
        await handler({ query: { year: '2026' }, db: (sql, pr) => c.query(sql, pr) },
          { json: (x) => { out = x; }, status: () => ({ json: (x) => { out = x; } }) });
        expect(out.appts).toEqual([]);
        expect(out.error).toBeUndefined();
      } finally { c.release(); }
      // idempotente: criar de novo não quebra
      await create(NEW);
    } finally {
      await p.query(`DROP SCHEMA IF EXISTS ${NEW} CASCADE`);
      await p.end();
    }
  });
});
