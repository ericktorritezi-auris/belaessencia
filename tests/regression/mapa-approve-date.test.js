'use strict';
/** [Mapa] editar data -> aprovar: agendamentos e comissão entram na data editada (qualquer fuso do servidor) */
const fs = require('fs'), path = require('path');
const { Pool } = require('pg');
const SERVER = fs.readFileSync(path.join(__dirname,'..','..','server.js'),'utf8');
const cut = (a,b) => SERVER.slice(SERVER.indexOf(a), SERVER.indexOf(b)).replace(/\}\);\s*(\/\/.*)?\s*$/, '};');
const putSrc = cut("app.put('/api/route-panels/:id'", '// ── Admin: excluir painel');
const apprSrc = cut("app.post('/api/route-panels/:id/approve'", '// ── Admin: enviar para validação');
const mk = (src, route) => new Function('app','requireAdmin','requireMapa','tenantTransaction','const _h={};' + src.replace(new RegExp("app\\.\\w+\\('" + route + "', requireAdmin, requireMapa,"), '_h.fn=') + ';return _h.fn;');
const SCHEMA = 'tenant_mapa_appr';
let pool, client, put, approve;
beforeAll(async () => {
  pool = new Pool({ connectionString: process.env.DATABASE_URL }); client = await pool.connect();
  await client.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE; CREATE SCHEMA ${SCHEMA}`);
  await client.query(`SET search_path TO ${SCHEMA}`);
  await client.query(`CREATE TABLE route_panels (id SERIAL PRIMARY KEY, access_key VARCHAR(10) NOT NULL UNIQUE, city_id INTEGER,
    city_name VARCHAR(100) NOT NULL, exec_date DATE NOT NULL, aux_name VARCHAR(200) NOT NULL, aux_phone VARCHAR(30) NOT NULL,
    commission_pct NUMERIC(5,2) NOT NULL DEFAULT 30, status VARCHAR(20) NOT NULL DEFAULT 'filling', obs_devolucao TEXT,
    approved_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
    CREATE TABLE route_panel_items (id SERIAL PRIMARY KEY, panel_id INTEGER, proc_id INTEGER, proc_name TEXT, st TIME, et TIME, client_name TEXT, client_phone TEXT, price NUMERIC(10,2));
    CREATE TABLE appointments (id VARCHAR(30) PRIMARY KEY, city_id INTEGER, city_name TEXT, proc_id INTEGER, proc_name TEXT, date DATE, st TIME, et TIME, name TEXT, phone TEXT, price NUMERIC(10,2), pt TEXT, status TEXT, privacy_consent BOOLEAN);
    CREATE TABLE expenses (id SERIAL PRIMARY KEY, category TEXT, description TEXT, amount NUMERIC(10,2), expense_date DATE)`);
  await client.query(`INSERT INTO route_panels(id,access_key,city_id,city_name,exec_date,aux_name,aux_phone) VALUES (1,'k1',5,'Sapopema - PR','2027-01-07','Ana','43984248210')`);
  await client.query(`INSERT INTO route_panel_items(panel_id,proc_id,proc_name,st,et,client_name,client_phone,price) VALUES (1,1,'Micro','09:00','10:00','Rosi','43',100),(1,1,'Micro','10:00','11:00','Bia','44',200)`);
  const tt = async (req, cb) => cb(client);
  put = mk(putSrc, '/api/route-panels/:id')({}, null, null, tt);
  approve = mk(apprSrc, '/api/route-panels/:id/approve')({}, null, null, tt);
});
afterAll(async () => { await client.query(`DROP SCHEMA ${SCHEMA} CASCADE`); client.release(); await pool.end(); });
const res = o => ({ json: x => { o.out = x; }, status: c => ({ json: x => { o.code = c; o.out = x; } }) });
test('data editada vale para agendamentos e comissão', async () => {
  const o1 = {}; await put({ params:{id:1}, body:{ exec_date:'2027-01-08', aux_name:'Ana', aux_phone:'43984248210', commission_pct:'30' }, db:(q,p)=>client.query(q,p) }, res(o1));
  const o2 = {}; await approve({ params:{id:1}, schemaName:SCHEMA, db:(q,p)=>client.query(q,p) }, res(o2));
  expect(o2.out.ok).toBe(true);
  const a = await client.query(`SELECT to_char(date,'YYYY-MM-DD') d FROM appointments`);
  expect(a.rows.map(r => r.d)).toEqual(['2027-01-08','2027-01-08']);
  const e = await client.query(`SELECT to_char(expense_date,'YYYY-MM-DD') d, amount, description FROM expenses`);
  expect(e.rows[0].d).toBe('2027-01-08');
  expect(Number(e.rows[0].amount)).toBe(90);
  expect(e.rows[0].description).toContain('08/01/2027');
});
