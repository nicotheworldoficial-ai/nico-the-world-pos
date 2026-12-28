import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

const jsonResponse = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' }
  });

type QueryDiagnostic = { query: string; code?: string; name?: string };

const safeDiagnosticIdentifier = (value: unknown) =>
  typeof value === 'string' && /^[A-Za-z0-9_]{1,32}$/.test(value) ? value : undefined;

const logQueryError = (query: string, error: { code?: string; name?: string }): QueryDiagnostic => {
  const code = safeDiagnosticIdentifier(error.code);
  const name = safeDiagnosticIdentifier(error.name);
  const diagnostic = { query, ...(code ? { code } : {}), ...(name ? { name } : {}) };
  console.error(JSON.stringify({ event: 'courier_invitation_query_error', ...diagnostic }));
  return diagnostic;
};

const htmlEntities: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
};

const escapeHtml = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, character => htmlEntities[character] || character);

const sha256Hex = async (value: string) => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
};

Deno.serve(async request => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return jsonResponse({ error: 'Método no permitido.' }, 405);

  const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
  const serviceRole = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  if (!supabaseUrl || !serviceRole) {
    return jsonResponse({ error: 'Falta configuración interna de Supabase.', category: 'internal_configuration' }, 500);
  }

  const authorization = request.headers.get('Authorization') || '';
  const token = authorization.replace(/^Bearer\s+/i, '');
  if (!token || token === authorization) return jsonResponse({ error: 'Sesión no válida.', category: 'authentication' }, 401);

  let payload: Record<string, unknown>;
  try {
    payload = await request.json();
  } catch {
    return jsonResponse({ error: 'Solicitud JSON no válida.', category: 'invitation_validation' }, 400);
  }

  const storeId = String(payload.store_id || '').trim();
  const courierId = String(payload.courier_id || '').trim();
  const email = String(payload.email || '').trim().toLowerCase();
  const activationUrl = String(payload.activation_url || '').trim();
  if (!storeId || !courierId || !email || !activationUrl) {
    return jsonResponse({ error: 'Datos de invitación incompletos.', category: 'invitation_validation' }, 400);
  }

  const supabase = createClient(supabaseUrl, serviceRole);
  const { data: caller, error: authError } = await supabase.auth.getUser(token);
  if (authError || !caller?.user) return jsonResponse({ error: 'Sesión no válida.', category: 'authentication' }, 401);

  const [{ data: store, error: storeError }, { data: courier, error: courierError }, { data: membership, error: membershipError }] = await Promise.all([
    supabase.from('stores').select('id,slug,name,logo_url').eq('id', storeId).maybeSingle(),
    supabase.from('couriers').select('id,name,store_id').eq('id', courierId).eq('store_id', storeId).maybeSingle(),
    supabase.from('store_members').select('role').eq('store_id', storeId).eq('user_id', caller.user.id).in('role', ['owner', 'admin']).maybeSingle()
  ]);
  const validationDiagnostics = [
    storeError ? logQueryError('stores', storeError) : null,
    courierError ? logQueryError('couriers', courierError) : null,
    membershipError ? logQueryError('store_members', membershipError) : null
  ].filter((diagnostic): diagnostic is QueryDiagnostic => diagnostic !== null);
  if (validationDiagnostics.length) {
    return jsonResponse({
      error: 'No se pudo consultar la información necesaria para validar la tienda y el acceso administrativo.',
      category: 'database_validation',
      diagnostics: validationDiagnostics
    }, 500);
  }
  if (!store || !courier || !membership) {
    return jsonResponse({
      error: 'Solo el dueño o administrador de la tienda puede enviar esta invitación.',
      category: 'authorization'
    }, 403);
  }

  let invitationUrl: URL;
  try {
    invitationUrl = new URL(activationUrl);
  } catch {
    return jsonResponse({ error: 'El enlace de activación no es válido.', category: 'invitation_validation' }, 400);
  }
  const requestOrigin = request.headers.get('Origin');
  let parsedOrigin: URL | null = null;
  try {
    if (requestOrigin) parsedOrigin = new URL(requestOrigin);
  } catch {
    parsedOrigin = null;
  }
  const inviteToken = invitationUrl.searchParams.get('invite') || '';
  if (
    !parsedOrigin ||
    invitationUrl.origin !== parsedOrigin.origin ||
    (invitationUrl.protocol !== 'https:' && invitationUrl.hostname !== 'localhost' && invitationUrl.hostname !== '127.0.0.1') ||
    !/(^|\/)domicilios\/?$/.test(invitationUrl.pathname) ||
    invitationUrl.searchParams.get('tienda') !== store.slug ||
    !inviteToken
  ) {
    return jsonResponse({
      error: 'El enlace debe apuntar al acceso de domiciliarios de esta tienda.',
      category: 'invitation_validation'
    }, 400);
  }

  const { data: invitation, error: invitationError } = await supabase
    .from('courier_invitations')
    .select('id')
    .eq('store_id', storeId)
    .eq('courier_id', courierId)
    .eq('email', email)
    .eq('token_hash', await sha256Hex(inviteToken))
    .gt('expires_at', new Date().toISOString())
    .is('consumed_at', null)
    .maybeSingle();
  if (invitationError) {
    const diagnostic = logQueryError('courier_invitations', invitationError);
    return jsonResponse({
      error: 'No se pudo consultar la vigencia de la invitación.',
      category: 'database_validation',
      diagnostics: [diagnostic]
    }, 500);
  }
  if (!invitation) {
    return jsonResponse({
      error: 'La invitación no existe, expiró, ya se usó o no corresponde a ese correo.',
      category: 'invitation_validation'
    }, 403);
  }

  let logoUrl = '';
  try {
    const candidate = new URL(String(store.logo_url || ''));
    if (candidate.protocol === 'https:') logoUrl = candidate.href;
  } catch {
    logoUrl = '';
  }

  const storeName = escapeHtml(store.name);
  const courierName = escapeHtml(courier.name);
  const safeActivationUrl = escapeHtml(invitationUrl.href);
  const logo = logoUrl
    ? `<img src="${escapeHtml(logoUrl)}" width="64" height="64" alt="${storeName}" style="max-width:64px;max-height:64px;border-radius:12px;background:#fff;">`
    : '';
  const html = `<!doctype html><html lang="es"><body style="margin:0;background:#f4f6f8;font-family:Arial,sans-serif;color:#172033;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f4f6f8;padding:28px 12px;"><tr><td align="center">
  <table role="presentation" width="600" cellspacing="0" cellpadding="0" style="max-width:600px;width:100%;background:#fff;border:1px solid #dde3ec;border-radius:16px;overflow:hidden;">
  <tr><td style="background:#08101e;padding:22px;text-align:center;color:#fff;">${logo}
  <div style="margin-top:9px;font-size:18px;font-weight:700;">${storeName}</div></td></tr>
  <tr><td style="padding:28px;"><p style="font-size:16px;">Hola ${courierName},</p><p style="line-height:1.55;font-size:14px;">Has sido invitado al panel de domiciliarios de ${storeName}.</p><p style="line-height:1.55;font-size:14px;">Activa tu cuenta y crea tu contraseña desde el siguiente botón.</p><p style="text-align:center;padding:10px 0 20px;"><a href="${safeActivationUrl}" style="display:inline-block;padding:14px 24px;border-radius:10px;background:#5b21b6;color:#fff;text-decoration:none;font-weight:700;">Activar mi cuenta y crear contraseña</a></p><p style="background:#f7f8fb;border:1px solid #e5e9f2;border-radius:10px;padding:12px;color:#657187;font-size:12px;line-height:1.5;">Este enlace es de un solo uso y vence en 24 horas. Tu vínculo quedará fijo a esta tienda hasta que se suspenda o revoque.</p></td></tr>
  </table></td></tr></table></body></html>`;
  const text = [
    `Hola ${String(courier.name || '')},`,
    `Has sido invitado al panel de domiciliarios de ${String(store.name || '')}.`,
    'Activa tu cuenta y crea tu contraseña con este enlace:',
    invitationUrl.href,
    'Este enlace es de un solo uso y vence en 24 horas. Al aceptarlo, tu cuenta quedará vinculada a esta tienda hasta que se suspenda o revoque.'
  ].join('\n\n');

  const globalAppsScriptUrl = Deno.env.get('APPS_SCRIPT_WEBHOOK_URL') || '';
  const globalAppsScriptToken = Deno.env.get('APPS_SCRIPT_TOKEN') || '';
  const globalResendKey = Deno.env.get('RESEND_API_KEY') || '';
  const globalResendFrom = Deno.env.get('RESEND_FROM') || '';
  const { data: privateSettingsRows, error: privateSettingsError } = await supabase.rpc(
    'get_courier_email_settings',
    { p_store_id: storeId }
  );
  const missingOptionalSettingsFunction = privateSettingsError?.code === 'PGRST202' || privateSettingsError?.code === '42883';
  if (privateSettingsError && !missingOptionalSettingsFunction) {
    const diagnostic = logQueryError('get_courier_email_settings', privateSettingsError);
    return jsonResponse({
      error: 'No se pudo consultar la configuración privada de correo de la tienda.',
      category: 'email_configuration',
      diagnostics: [diagnostic]
    }, 500);
  }
  const privateSettings = Array.isArray(privateSettingsRows)
    ? privateSettingsRows[0] as Record<string, unknown> | undefined
    : privateSettingsRows as Record<string, unknown> | null;
  const privateProvider = String(privateSettings?.provider || '');
  let appsScriptUrl = '';
  let appsScriptToken = '';
  let resendKey = '';
  let resendFrom = '';
  if (privateSettings) {
    if (privateProvider === 'apps_script') {
      appsScriptUrl = String(privateSettings.apps_script_webhook_url || '').trim();
      appsScriptToken = String(privateSettings.apps_script_token || '').trim();
      if (!appsScriptUrl || !appsScriptToken) {
        return jsonResponse({
          error: 'La configuración privada de Apps Script para esta tienda está incompleta.',
          category: 'email_configuration'
        }, 503);
      }
    } else if (privateProvider === 'resend') {
      resendKey = String(privateSettings.resend_api_key || '').trim();
      resendFrom = String(privateSettings.resend_from || '').trim();
      if (!resendKey || !resendFrom) {
        return jsonResponse({
          error: 'La configuración privada de Resend para esta tienda está incompleta.',
          category: 'email_configuration'
        }, 503);
      }
    } else {
      return jsonResponse({
        error: 'El proveedor privado de correo de esta tienda no es válido.',
        category: 'email_configuration'
      }, 500);
    }
  } else if (globalAppsScriptUrl || globalAppsScriptToken) {
    appsScriptUrl = globalAppsScriptUrl;
    appsScriptToken = globalAppsScriptToken;
    if (!appsScriptUrl || !appsScriptToken) {
      return jsonResponse({
        error: 'Completa APPS_SCRIPT_WEBHOOK_URL y APPS_SCRIPT_TOKEN en los secretos de Supabase.',
        category: 'email_configuration'
      }, 503);
    }
  } else {
    resendKey = globalResendKey;
    resendFrom = globalResendFrom;
  }
  const subjectStoreName = String(store.name || '').replace(/[\r\n]+/g, ' ').slice(0, 120);
  const subject = `Activa tu cuenta de domiciliario · ${subjectStoreName}`;

  if (appsScriptUrl && appsScriptToken) {
    let webhook: URL;
    try {
      webhook = new URL(appsScriptUrl);
    } catch {
      return jsonResponse({ error: 'APPS_SCRIPT_WEBHOOK_URL no contiene una URL válida.', category: 'email_configuration' }, 500);
    }
    if (webhook.protocol !== 'https:') {
      return jsonResponse({ error: 'El webhook de Apps Script debe usar HTTPS.', category: 'email_configuration' }, 500);
    }

    try {
      const response = await fetch(webhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: appsScriptToken,
          to: email,
          subject,
          html,
          store: { id: storeId, name: store.name, logo_url: logoUrl },
          courier: { id: courierId, name: courier.name }
        })
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || result.sent !== true) {
        return jsonResponse({
          error: 'El proveedor de correo de la tienda rechazó el envío. Revisa su configuración y disponibilidad.',
          category: 'email_delivery'
        }, 502);
      }
      return jsonResponse({ sent: true, provider: 'apps_script' });
    } catch {
      return jsonResponse({
        error: 'No se pudo conectar con el proveedor de correo de la tienda. Revisa la URL y el despliegue del webhook.',
        category: 'email_delivery'
      }, 502);
    }
  }

  if (!resendKey || !resendFrom) {
    return jsonResponse({
      error: 'No hay proveedor de correo configurado para esta tienda. Configura su proveedor privado o los secretos globales de Apps Script o Resend.',
      category: 'email_configuration'
    }, 503);
  }
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ from: resendFrom, to: [email], subject, html, text })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      return jsonResponse({
        error: 'El proveedor Resend rechazó el envío. Revisa la cuenta, el remitente y la disponibilidad del servicio.',
        category: 'email_delivery'
      }, 502);
    }
    return jsonResponse({ sent: true, provider: 'resend', id: result.id || null });
  } catch {
    return jsonResponse({
      error: 'No se pudo conectar con Resend. Revisa su disponibilidad y configuración.',
      category: 'email_delivery'
    }, 502);
  }
});
