/**
 * Plantilla de envío para la invitación de domiciliarios de NTW POS.
 *
 * Despliegue:
 * 1. Copia este archivo en un proyecto de script.google.com.
 * 2. En Configuración del proyecto > Propiedades del script, crea
 *    APPS_SCRIPT_TOKEN con el mismo secreto privado configurado en Supabase.
 * 3. Implementar > Nueva implementación > Aplicación web:
 *    Ejecutar como: Yo; Quién tiene acceso: Cualquier persona.
 *    El acceso público solo es aceptable porque cada POST valida el token.
 * 4. Guarda la URL /exec como APPS_SCRIPT_WEBHOOK_URL en Supabase.
 *
 * Para rotar el token, reemplaza la propiedad APPS_SCRIPT_TOKEN y actualiza
 * APPS_SCRIPT_TOKEN en Supabase/GitHub Actions. No guardes el valor aquí.
 *
 * MailApp envía desde la cuenta que ejecuta la aplicación web. El nombre
 * visible se adapta a la tienda, pero el remitente real no se suplanta.
 */
function doPost(event) {
  var payload;
  try {
    var rawBody = event && event.postData && event.postData.contents;
    if (typeof rawBody !== 'string' || rawBody.length > 300000) {
      return jsonOutput({ ok: false, error: 'solicitud_invalida' });
    }
    payload = JSON.parse(rawBody);
  } catch (error) {
    return jsonOutput({ ok: false, error: 'json_invalido' });
  }

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return jsonOutput({ ok: false, error: 'solicitud_invalida' });
  }

  var expectedToken = PropertiesService.getScriptProperties().getProperty('APPS_SCRIPT_TOKEN') || '';
  var suppliedToken = typeof payload.token === 'string' ? payload.token : '';
  if (!expectedToken || !constantTimeEquals(suppliedToken, expectedToken)) {
    return jsonOutput({ ok: false, error: 'no_autorizado' });
  }

  var recipient = typeof payload.to === 'string' ? payload.to.trim() : '';
  var subject = typeof payload.subject === 'string' ? payload.subject.trim() : '';
  var html = typeof payload.html === 'string' ? payload.html : '';
  if (!isValidEmail(recipient) ||
      !subject ||
      subject.length > 200 ||
      /[\r\n]/.test(subject) ||
      !html.trim() ||
      html.length > 250000) {
    return jsonOutput({ ok: false, error: 'datos_de_correo_invalidos' });
  }

  var storeName = payload.store && typeof payload.store.name === 'string'
    ? payload.store.name.replace(/[\r\n]+/g, ' ').trim().slice(0, 100)
    : '';
  var senderName = storeName || 'Equipo de entregas';
  var plainText = htmlToPlainText(html);

  try {
    MailApp.sendEmail({
      to: recipient,
      subject: subject,
      body: plainText || 'Abre este correo en un cliente compatible con HTML para ver tu invitación.',
      htmlBody: html,
      name: senderName
    });
    return jsonOutput({ sent: true });
  } catch (error) {
    console.error('No se pudo enviar el correo mediante MailApp; no se registran datos del mensaje.');
    return jsonOutput({ ok: false, error: 'no_se_pudo_enviar' });
  }
}

function isValidEmail(value) {
  return value.length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value);
}

function constantTimeEquals(first, second) {
  var difference = first.length ^ second.length;
  var length = Math.max(first.length, second.length);
  for (var index = 0; index < length; index += 1) {
    difference |= (first.charCodeAt(index) || 0) ^ (second.charCodeAt(index) || 0);
  }
  return difference === 0;
}

function htmlToPlainText(html) {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, '$2 ($1)')
    .replace(/<\/(p|div|tr|h[1-6])\s*>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function jsonOutput(value) {
  return ContentService
    .createTextOutput(JSON.stringify(value))
    .setMimeType(ContentService.MimeType.JSON);
}
