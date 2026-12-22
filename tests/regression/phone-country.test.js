'use strict';
/** [Telefone com país] Brasil continua como sempre; outros países gravam "+DDI número"; dados antigos nunca são reescritos. */
const fs = require('fs'), path = require('path');
const R = f => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8');
const INDEX = R('public/index.html');
const src = INDEX.slice(INDEX.indexOf('/*PCORE-START*/'), INDEX.indexOf('/*PCORE-END*/'));
const P = new Function(src + ';return PCORE')();
const L = require('../../lib/charges');

describe('núcleo de telefone (mesmo código do index.html)', () => {
  test('lista: Brasil primeiro (+55), sem ISO repetido, nomes em português', () => {
    expect(P.list[0]).toEqual({ iso: 'BR', name: 'Brasil', ddi: '55' });
    expect(P.list.length).toBeGreaterThan(190);
    expect(new Set(P.list.map(c => c.iso)).size).toBe(P.list.length);
    expect(P.byIso.PT.ddi).toBe('351'); expect(P.byIso.US.ddi).toBe('1'); expect(P.byIso.JP.name).toBe('Japão');
  });
  test('Brasil: grava como sempre, sem DDI', () => {
    expect(P.build('BR', '43999999999')).toBe('(43) 99999-9999');
    expect(P.build('BR', '(43) 99999-9999')).toBe('(43) 99999-9999');
    expect(P.build('BR', '+55 43 99999-9999')).toBe('(43) 99999-9999');
    expect(P.build('BR', '043 3333-4444')).toBe('(43) 3333-4444');
    expect(P.build('BR', '')).toBe('');
  });
  test('outro país: "+" + DDI + número; zero de tronco removido', () => {
    expect(P.build('PT', '912 345 678')).toBe('+351912345678');
    expect(P.build('GB', '07912 345678')).toBe('+447912345678');
    expect(P.build('US', '(555) 123-4567')).toBe('+15551234567');
    expect(P.build('AR', '11 5555-1234')).toBe('+541155551234');
  });
  test('validação: Brasil estrito = 10 ou 11 dígitos; exterior = 5 a 15 no total', () => {
    expect(P.validate('BR', '4399', true)).toBe(false);
    expect(P.validate('BR', '43999999999', true)).toBe(true);
    expect(P.validate('BR', '4333334444', true)).toBe(true);
    expect(P.validate('BR', '12')).toBe(true);        // não estrito (Retroativa/Tática/Edição): comportamento antigo, não bloqueia
    expect(P.validate('PT', '912345678')).toBe(true);
    expect(P.validate('PT', '12')).toBe(false);
    expect(P.validate('US', '5551234567')).toBe(true);
  });
  test('leitura do que já está gravado: antigo = Brasil; novo = país pelo DDI', () => {
    expect(P.parse('(43) 99999-9999')).toEqual({ iso: 'BR', national: '43999999999' });
    expect(P.parse('5543999999999')).toEqual({ iso: 'BR', national: '43999999999' });
    expect(P.parse('43999999999')).toEqual({ iso: 'BR', national: '43999999999' });
    expect(P.parse('+351912345678')).toEqual({ iso: 'PT', national: '912345678' });
    expect(P.parse('+447912345678')).toEqual({ iso: 'GB', national: '7912345678' });
    expect(P.parse('+15551234567')).toEqual({ iso: 'US', national: '5551234567' });
    expect(P.parse('+5543999999999')).toEqual({ iso: 'BR', national: '43999999999' });
  });
  test('WhatsApp: antigo segue a regra de sempre (55); estrangeiro usa o próprio DDI', () => {
    expect(P.waDigits('(43) 99999-9999')).toBe('5543999999999');
    expect(P.waDigits('43999999999')).toBe('5543999999999');
    expect(P.waDigits('5543999999999')).toBe('5543999999999');
    expect(P.waDigits('+351912345678')).toBe('351912345678');
    expect(P.waDigits('+15551234567')).toBe('15551234567');
    expect(P.waDigits('')).toBe('');
    // DDD 55 (RS) com 11 dígitos não pode ser confundido com DDI
    expect(P.waDigits('(55) 99999-9999')).toBe('5555999999999');
  });
  test('exibição: só o formato novo ganha bandeira; antigo segue como era', () => {
    expect(P.display('+351912345678')).toBe('🇵🇹 +351 912 345 678');
    expect(P.display('(43) 99999-9999')).toBeNull();
    expect(P.display('43999999999')).toBeNull();
  });
});

describe('integração no index.html', () => {
  test('todos os campos de telefone de agendamento usam o seletor de país', () => {
    for (const id of ['f-phone', 'man-phone', 'retro-phone', 'tat-phone', 'ed-phone', 'mi-phone']) {
      expect(INDEX).toContain(`PC.get('${id}')`);
    }
    expect(INDEX).toContain("['f-phone', 'man-phone', 'retro-phone', 'tat-phone', 'mi-phone'].forEach(function (i) { PC.enhance(i); })");
    expect(INDEX).toContain("PC.enhance('ed-phone'); PC.set('ed-phone', appt.phone || '');");
    // nenhuma leitura direta antiga restou
    for (const id of ['f-phone', 'man-phone', 'retro-phone', 'tat-phone', 'ed-phone', 'mi-phone']) {
      expect(INDEX).not.toContain(`getElementById('${id}').value.trim()`);
    }
  });
  test('links de WhatsApp do cliente passam pelo helper (não fixam mais o 55)', () => {
    expect(INDEX).toContain('const intlPhone = waDigits(BK.phone);');
    expect(INDEX).toContain("const intl     = waDigits(a.phone || '');");
    expect(INDEX).toContain("'https://wa.me/' + waDigits(phone) + '?text='");
    expect(INDEX).toContain('function phoneToWA(ph){return `https://wa.me/${waDigits(ph)}`}');
  });
  test('telefone antigo editado sem mexer volta exatamente como estava (proteção de dados antigos)', () => {
    expect(INDEX).toContain("return inp.getAttribute('data-pc-orig')");
  });
});

describe('Cobranças com telefone estrangeiro', () => {
  test('chave própria, não se mistura com número do Brasil, e o WhatsApp usa o DDI certo', () => {
    expect(L.normalizePhone('+351 912 345 678')).toBe('+351912345678');
    expect(L.normalizePhone('(11) 91234-5678')).toBe('11912345678');
    expect(L.normalizePhone('+12')).toBe('');
    expect(L.waDigits('+351912345678')).toBe('351912345678');
    expect(L.waDigits('11912345678')).toBe('5511912345678');
    const g = L.groupCharges([
      { id: 'a', name: 'Ana', phone: '+351912345678', proc_name: 'X', date: '2026-12-01', st: '09:00', price: 100 },
      { id: 'b', name: 'Ana', phone: '+351 912 345 678', proc_name: 'Y', date: '2026-12-02', st: '09:00', price: 50 },
      { id: 'c', name: 'Bia', phone: '(11) 91234-5678', proc_name: 'X', date: '2026-12-03', st: '09:00', price: 70 },
    ]);
    expect(g.map(x => [x.key, x.total])).toEqual([['+351912345678', 150], ['11912345678', 70]]);
    expect(g[0].hasPhone).toBe(true);
  });
});

describe('página pública do Mapa', () => {
  const MAPA = R('public/mapa.html');
  test('usa o mesmo núcleo de telefone do painel (sem divergência) e o seletor no campo do cliente', () => {
    const core = t => t.slice(t.indexOf('/*PCORE-START*/'), t.indexOf('/*PCORE-END*/'));
    expect(core(MAPA)).toBe(core(INDEX));
    expect(MAPA).toContain("PC.enhance('fPhone');");
    expect(MAPA).toContain("const phone    = PC.get('fPhone');");
    expect(MAPA).toContain("PC.set('fPhone', it.client_phone || '');");
    expect(MAPA).not.toContain("document.getElementById('fPhone').addEventListener('input'"); // máscara antiga só do Brasil saiu
  });
});

describe('Bella (chat.html) com seletor de país', () => {
  const fs = require('fs'), path = require('path');
  const chat = fs.readFileSync(path.join(__dirname, '../../public/chat.html'), 'utf8');
  const core = s => s.slice(s.indexOf('/*PCORE-START*/'), s.indexOf('/*PCORE-END*/'));
  test('PCORE da Bella é idêntico ao do painel', () => {
    const idx = fs.readFileSync(path.join(__dirname, '../../public/index.html'), 'utf8');
    expect(core(chat)).toBe(core(idx));
  });
  test('Brasil continua salvo como digitado e WhatsApp usa waDigits', () => {
    expect(chat).toMatch(/iso === 'BR' \? txt\.trim\(\) : PCORE\.build\(iso, txt\)/);
    expect(chat).toMatch(/PCORE\.waDigits\(visitorPhone\)/);
  });
});
