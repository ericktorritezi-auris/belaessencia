'use strict';
/**
 * [Cobranças] Funções puras do menu Cobranças (sem banco, sem Express) — fáceis de testar.
 *  - normalização de telefone (chave de agrupamento)
 *  - validação/formatação da chave Pix
 *  - agrupamento das sessões "realizado" não pagas por telefone
 *  - montagem da mensagem de WhatsApp
 */

const PIX_TYPES = ['cpf', 'cnpj', 'phone', 'email', 'random'];
const PIX_LABEL = { cpf: 'CPF', cnpj: 'CNPJ', phone: 'telefone', email: 'e-mail', random: 'chave aleatória' };

// ── Telefone ────────────────────────────────────────────────────────────────
// Chave de agrupamento. Brasil: só dígitos nacionais, sem zeros à esquerda e sem o 55 (como sempre foi).
// Outros países (gravados como "+DDI número"): "+" e os dígitos. Menos de 10 dígitos no Brasil = sem telefone utilizável ('').
function normalizePhone(raw) {
  const txt = String(raw == null ? '' : raw).trim();
  if (txt.charAt(0) === '+') {
    const d = txt.replace(/\D/g, '');
    // "+55…" é Brasil: segue a mesma chave dos números sem DDI
    if (!(d.startsWith('55') && (d.length === 12 || d.length === 13))) return d.length >= 8 && d.length <= 15 ? '+' + d : '';
  }
  let d = txt.replace(/\D/g, '').replace(/^0+/, '');
  if (d.startsWith('55') && (d.length === 12 || d.length === 13)) d = d.slice(2);
  return d.length >= 10 && d.length <= 11 ? d : '';
}

// Dígitos para o link do WhatsApp (wa.me): internacional como está; Brasil com 55 na frente.
function waDigits(key) {
  const k = String(key || '');
  if (k.charAt(0) === '+') return k.slice(1);
  return '55' + k.replace(/\D/g, '');
}

function formatPhone(d) {
  if (String(d || '').charAt(0) === '+') return String(d);
  d = String(d || '').replace(/\D/g, '');
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return d;
}

// ── Chave Pix ───────────────────────────────────────────────────────────────
function validCpf(s) {
  if (!/^\d{11}$/.test(s) || /^(\d)\1{10}$/.test(s)) return false;
  for (const n of [9, 10]) {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += Number(s[i]) * (n + 1 - i);
    const dv = ((sum * 10) % 11) % 10;
    if (dv !== Number(s[n])) return false;
  }
  return true;
}

// CNPJ aceita também o formato alfanumérico (valor de cada caractere = código ASCII − 48).
function validCnpj(s) {
  if (!/^[0-9A-Z]{12}\d{2}$/.test(s) || /^(.)\1{13}$/.test(s)) return false;
  const val = c => c.charCodeAt(0) - 48;
  const calc = (len) => {
    const w = len === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    let sum = 0;
    for (let i = 0; i < len; i++) sum += val(s[i]) * w[i];
    const r = sum % 11;
    return r < 2 ? 0 : 11 - r;
  };
  return calc(12) === Number(s[12]) && calc(13) === Number(s[13]);
}

// Limpa e valida. Devolve { ok, value, error }. `value` é a forma gravada no banco.
function validatePix(type, raw) {
  type = String(type || '').toLowerCase();
  if (!PIX_TYPES.includes(type)) return { ok: false, error: 'Escolha o tipo da chave Pix.' };
  const txt = String(raw == null ? '' : raw).trim();
  if (!txt) return { ok: false, error: 'Informe a chave Pix.' };

  if (type === 'cpf') {
    const d = txt.replace(/\D/g, '');
    return validCpf(d) ? { ok: true, value: d } : { ok: false, error: 'CPF inválido. Confira os números.' };
  }
  if (type === 'cnpj') {
    const d = txt.replace(/[^0-9a-zA-Z]/g, '').toUpperCase();
    return validCnpj(d) ? { ok: true, value: d } : { ok: false, error: 'CNPJ inválido. Confira os números.' };
  }
  if (type === 'phone') {
    const d = normalizePhone(txt);
    if (!d) return { ok: false, error: 'Telefone inválido. Use DDD + número.' };
    if (d.length === 11 && d[2] !== '9') return { ok: false, error: 'Telefone inválido. Celular começa com 9 depois do DDD.' };
    return { ok: true, value: d };
  }
  if (type === 'email') {
    const e = txt.replace(/\s+/g, '').toLowerCase();
    const okMail = e.length <= 77 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e);
    return okMail ? { ok: true, value: e } : { ok: false, error: 'E-mail inválido.' };
  }
  // random (EVP): 32 hex, com ou sem hífens
  const h = txt.replace(/[\s-]/g, '').toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(h)) return { ok: false, error: 'Chave aleatória inválida. Ela tem 32 letras e números.' };
  return { ok: true, value: `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}` };
}

function formatPixKey(type, key) {
  key = String(key || '');
  if (type === 'cpf' && /^\d{11}$/.test(key)) return `${key.slice(0, 3)}.${key.slice(3, 6)}.${key.slice(6, 9)}-${key.slice(9)}`;
  if (type === 'cnpj' && /^[0-9A-Z]{14}$/.test(key)) return `${key.slice(0, 2)}.${key.slice(2, 5)}.${key.slice(5, 8)}/${key.slice(8, 12)}-${key.slice(12)}`;
  if (type === 'phone') return formatPhone(key);
  return key;
}

// ── Dinheiro e datas ────────────────────────────────────────────────────────
function fmtBRL(v) {
  const n = Math.round((Number(v) || 0) * 100) / 100;
  return 'R$ ' + n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function fmtDM(iso) { // '2026-12-12' -> '12/12'
  const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}` : '';
}
function firstName(n) {
  const w = String(n || '').trim().split(/\s+/)[0] || '';
  return w ? w.charAt(0).toLocaleUpperCase('pt-BR') + w.slice(1) : '';
}

// ── Agrupamento ─────────────────────────────────────────────────────────────
// rows: sessões "realizado" não pagas (id, name, phone, proc_name, date 'YYYY-MM-DD', st, price, is_partial, partial_amount)
// Devolve grupos ordenados do mais antigo para o mais recente.
function nameKey(n) {
  return String(n || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function groupCharges(rows) {
  const map = new Map();
  for (const r of rows || []) {
    const price = Number(r.price) || 0;
    let owed = price;
    if (r.is_partial && Number(r.partial_amount) > 0) owed = price - Number(r.partial_amount);
    owed = Math.round(owed * 100) / 100;
    if (!(owed > 0)) continue;
    const key = normalizePhone(r.phone);
    const gkey = key || `sem-${r.id}`;
    if (!map.has(gkey)) map.set(gkey, { key: gkey, hasPhone: !!key, phone: key, items: [], total: 0 });
    const g = map.get(gkey);
    g.items.push({
      id: r.id, name: r.name, proc_name: r.proc_name, date: String(r.date || '').slice(0, 10),
      st: String(r.st || '').slice(0, 5), owed, price, partial: !!(r.is_partial && Number(r.partial_amount) > 0),
    });
    g.total = Math.round((g.total + owed) * 100) / 100;
  }
  const out = [...map.values()];
  for (const g of out) {
    g.items.sort((a, b) => (a.date + a.st).localeCompare(b.date + b.st));
    const last = g.items[g.items.length - 1];
    // Vários nomes no mesmo telefone (ex.: profissional agenda tudo no próprio celular):
    // não escolhe um nome — o cartão mostra só o telefone e cada sessão traz o nome da cliente.
    g.multi = new Set(g.items.map(i => nameKey(i.name))).size > 1;
    g.name = g.multi ? '' : firstName(last.name);
    g.fullName = g.multi ? '' : last.name;
    g.oldest = g.items[0].date;
  }
  out.sort((a, b) => (a.oldest + a.key).localeCompare(b.oldest + b.key));
  return out;
}

// ── Mensagem de WhatsApp ────────────────────────────────────────────────────
function buildMessage({ group, bizName, pix, url }) {
  const lines = [];
  const nome = group.name || '';
  lines.push(`Olá${nome ? ', ' + nome : ''}! 😊`);
  lines.push('');
  const biz = String(bizName || '').trim();
  lines.push(biz ? `Aqui é a Bella, assistente virtual da *${biz}*.` : 'Aqui é a Bella, assistente virtual.');
  lines.push('');
  lines.push('Passando com muito carinho para lembrar das sessões que ainda estão em aberto:');
  lines.push('');
  const multi = !!group.multi || new Set(group.items.map(i => nameKey(i.name))).size > 1;
  for (const it of group.items) {
    const parts = [`📅 *${fmtDM(it.date)}*`];
    if (multi) parts.push(String(it.name || '').trim());
    parts.push(it.proc_name);
    parts.push(`*${fmtBRL(it.owed)}*${it.partial ? ' (restante)' : ''}`);
    lines.push(parts.join(' · '));
  }
  lines.push('');
  lines.push(`💰 *Total a pagar: ${fmtBRL(group.total)}*`);
  lines.push('');
  lines.push(`🔑 *Chave Pix (${PIX_LABEL[pix.type] || 'Pix'}):* ${formatPixKey(pix.type, pix.key)}`);
  if (pix.holder && String(pix.holder).trim()) lines.push(`👤 Titular: ${String(pix.holder).trim()}`);
  lines.push('');
  lines.push('✅ Caso você já tenha pago, por favor clique em *JÁ PAGUEI* para me avisar:');
  lines.push(url);
  lines.push('');
  lines.push('Muito obrigada! 💛');
  return lines.join('\n');
}

module.exports = {
  PIX_TYPES, PIX_LABEL, normalizePhone, waDigits, formatPhone, validatePix, formatPixKey,
  fmtBRL, fmtDM, firstName, nameKey, groupCharges, buildMessage,
};
