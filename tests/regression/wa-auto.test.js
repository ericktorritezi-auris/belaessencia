const fs = require('fs'), path = require('path');
const idx = fs.readFileSync(path.join(__dirname,'../../public/index.html'),'utf8');
const chat = fs.readFileSync(path.join(__dirname,'../../public/chat.html'),'utf8');
describe('WhatsApp automático após agendar', () => {
  test('fluxo normal: dispara 1x, só com telefone, com guarda de tela', () => {
    expect(idx).toMatch(/BK\.phone && !BK\._waAuto/);
    expect(idx).toMatch(/sendWaSelf\(true\)/);
    expect(idx).toMatch(/function sendWaSelf\(auto\)/);
    expect(idx).toMatch(/window\.open\(url, '_blank'\)/); // botão manual preservado
    expect(idx).toMatch(/id="wa-self-btn" class="btn btn-wa" onclick="sendWaSelf\(\)"/);
  });
  test('Bella: dispara só se salvou e tem telefone, 1x por agendamento', () => {
    expect(chat).toMatch(/saved && selfDigits\.length >= \(selfIntl \? 8 : 10\) && !bk\._waAuto/);
    expect(chat).toMatch(/_waAuto: false/);
    expect(chat).toMatch(/bellaHg/);
    expect(idx).toMatch(/id="wa-wait"/);
    expect(idx).toMatch(/}, 3000\);/);
    expect(chat).toMatch(/btn-whatsapp/); // botões existentes preservados
    expect(chat).toMatch(/btn-gcal/);
  });
});
