'use strict';
/** [Mapa de Atendimento] PUT /api/route-panels/:id — editar data sem enviar cidade (bug: city_name NOT NULL) */
const fs = require('fs'), path = require('path');
const { Pool } = require('pg');
const SERVER = fs.readFileSync(path.join(__dirname,'..','..','server.js'),'utf8');
const START = SERVER.indexOf("app.put('/api/route-panels/:id'");
const END = SERVER.indexOf('// ── Admin: excluir painel');
const src = SERVER.slice(START, END).replace(/\}\);\s*(\/\/.*)?\s*$/, '};');
const handler = new Function('app','requireAdmin','requireMapa', 'const _h={};' + src.replace("app.put('/api/route-panels/:id', requireAdmin, requireMapa,", '_h.fn=') + ';return _h.fn;')({}, null, null);
const SCHEMA = 'tenant_mapa_test';
let pool, client;
async function put(id, body) {
  let out, code = 200;
  await handler({ params:{id}, body, db:(q,p)=>client.query(q,p) },
    { json:x=>{out=x;}, status:c=>({json:x=>{code=c;out=x;}}) });
  return { code, out };
}
beforeAll(async () => {
  pool = new Pool({ connectionString: process.env.DATABASE_URL }); client = await pool.connect();
  await client.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE; CREATE SCHEMA ${SCHEMA}; SET search_path TO ${SCHEMA}`);
  await client.query(`CREATE TABLE route_panels (id SERIAL PRIMARY KEY, access_key VARCHAR(10) NOT NULL UNIQUE, city_id INTEGER,
    city_name VARCHAR(100) NOT NULL, exec_date DATE NOT NULL, aux_name VARCHAR(200) NOT NULL, aux_phone VARCHAR(30) NOT NULL,
    commission_pct NUMERIC(5,2) NOT NULL DEFAULT 30, status VARCHAR(20) NOT NULL DEFAULT 'filling', obs_devolucao TEXT,
    approved_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  await client.query(`INSERT INTO route_panels(id,access_key,city_id,city_name,exec_date,aux_name,aux_phone,status) VALUES
    (1,'k1',5,'Sapopema - PR','2027-01-07','Ana','43984248210','filling'),(2,'k2',5,'X','2027-01-07','Ana','43','approved')`);
});
afterAll(async () => { await client.query(`DROP SCHEMA ${SCHEMA} CASCADE`); client.release(); await pool.end(); });
const base = { exec_date:'2027-01-08', aux_name:'Ana Rodrigues', aux_phone:'43984248210', commission_pct:'30' };
test('muda a data sem enviar cidade e preserva cidade', async () => {
  const r = await put(1, base);
  expect(r.code).toBe(200);
  const { rows:[p] } = await client.query('SELECT to_char(exec_date,\'YYYY-MM-DD\') d, city_id, city_name FROM route_panels WHERE id=1');
  expect(p).toEqual({ d:'2027-01-08', city_id:5, city_name:'Sapopema - PR' });
});
test('cidade enviada ainda é atualizada', async () => {
  await put(1, { ...base, city_id:9, city_name:'Ibaiti - PR' });
  const { rows:[p] } = await client.query('SELECT city_id, city_name FROM route_panels WHERE id=1');
  expect(p).toEqual({ city_id:9, city_name:'Ibaiti - PR' });
});
test('data inválida ou campos vazios retornam 400 sem alterar', async () => {
  expect((await put(1, { ...base, exec_date:'' })).code).toBe(400);
  expect((await put(1, { ...base, aux_name:'' })).code).toBe(400);
});
test('painel aprovado continua não editável (404)', async () => {
  expect((await put(2, base)).code).toBe(404);
});
