// No Apps Script, crie a propriedade REMINDER_SECRET com um segredo longo.
// Publique como app da Web, executando como o proprietário. Veja ATIVAR-LEMBRETES.md.
function doPost(e) {
  const output = (ok) => ContentService.createTextOutput(JSON.stringify({ok:ok}))
    .setMimeType(ContentService.MimeType.JSON);
  let lock;
  try {
    if (!e || !e.postData || e.postData.contents.length > 4096) return output(false);
    const input = JSON.parse(e.postData.contents);
    const secret = PropertiesService.getScriptProperties().getProperty('REMINDER_SECRET');
    if (!secret || secret.length < 24 || !/^\d{10}$/.test(input.ts || '') ||
        !/^[a-f0-9]{64}$/.test(input.sig || '') || typeof input.data !== 'string' ||
        Math.abs(Date.now()/1000 - Number(input.ts)) > 180) return output(false);
    const bytes = Utilities.computeHmacSha256Signature(input.ts + '.' + input.data, secret, Utilities.Charset.UTF_8);
    const expected = bytes.map(function (x) { return ('0'+((x+256)%256).toString(16)).slice(-2); }).join('');
    let diff = 0;
    for (let i=0;i<expected.length;i++) diff |= expected.charCodeAt(i)^input.sig.charCodeAt(i);
    if (diff !== 0) return output(false);
    const m = JSON.parse(input.data);
    if (!/^[-a-f0-9]{36}-\d+$/.test(m.id || '') || typeof m.to !== 'string' || m.to.length>160 ||
        !/^[A-Za-z0-9.!#$%&'*+\/=?^_{}|~-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(m.to) ||
        typeof m.subject !== 'string' || m.subject.length>150 || /[\r\n]/.test(m.subject) ||
        typeof m.text !== 'string' || m.text.length>600) return output(false);
    lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) return output(false);
    const cache = CacheService.getScriptCache();
    if (cache.get(m.id)) return output(true);
    if (MailApp.getRemainingDailyQuota()<1) return output(false);
    MailApp.sendEmail({to:m.to,subject:m.subject,body:m.text,name:'Agenda da Barbearia'});
    cache.put(m.id,'1',900);
    return output(true);
  } catch (_err) {
    return output(false);
  } finally {
    if (lock && lock.hasLock()) lock.releaseLock();
  }
}
