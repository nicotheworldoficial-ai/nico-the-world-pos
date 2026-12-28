import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

Deno.serve(async request => {
  if (request.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }
  if (request.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Método no permitido.' }), {
      status: 405,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }

  const authorization = request.headers.get('Authorization') || '';
  const resendKey = Deno.env.get('RESEND_API_KEY') || '';
  const resendFrom = Deno.env.get('RESEND_FROM') || '';
  const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
  const serviceRole = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  if (!resendKey || !resendFrom) {
    return new Response(JSON.stringify({ error: 'Configura RESEND_API_KEY y RESEND_FROM en Edge Function secrets.' }), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
  if (!supabaseUrl || !serviceRole) {
    return new Response(JSON.stringify({ error: 'Falta configuración interna de Supabase.' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }

  const payload = await request.json();
  const storeId = String(payload.store_id || '').trim();
  const courierId = String(payload.courier_id || '').trim();
  const email = String(payload.email || '').trim();
  const activationUrl = String(payload.activation_url || '').trim();
  if (!storeId || !courierId || !email || !activationUrl) {
    return new Response(JSON.stringify({ error: 'Datos de invitación incompletos.' }), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }

  const supabase = createClient(supabaseUrl, serviceRole);
  const token = authorization.replace(/^Bearer\s+/i, '');
  const { data: caller } = await supabase.auth.getUser(token);
  if (!caller?.user) {
    return new Response(JSON.stringify({ error: 'Sesión no válida.' }), {
      status: 401,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }

  const [{ data: store }, { data: courier }] = await Promise.all([
    supabase.from('stores').select('id,slug,name,logo_url').eq('id', storeId).single(),
    supabase.from('couriers').select('id,name,store_id').eq('id', courierId).eq('store_id', storeId).single()
  ]);
  if (!store || !courier) {
    return new Response(JSON.stringify({ error: 'Invitación fuera del store_id activo.' }), {
      status: 403,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }

  const html = `<!doctype html><html lang="es"><body style="margin:0;background:#f4f6f8;font-family:Arial,sans-serif;color:#172033;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f4f6f8;padding:28px 12px;"><tr><td align="center">
  <table role="presentation" width="600" cellspacing="0" cellpadding="0" style="max-width:600px;width:100%;background:#fff;border:1px solid #dde3ec;border-radius:16px;overflow:hidden;">
  <tr><td style="background:#08101e;padding:22px;text-align:center;color:#fff;">
  ${store.logo_url ? `<img src="${store.logo_url}" width="64" height="64" alt="${store.name}" style="max-width:64px;max-height:64px;border-radius:12px;background:#fff;">` : ''}
  <div style="margin-top:9px;font-size:18px;font-weight:700;">${store.name}</div></td></tr>
  <tr><td style="padding:28px;"><p style="font-size:16px;">Hola ${courier.name},</p><p style="line-height:1.55;font-size:14px;">Has sido invitado al panel de domiciliarios de ${store.name}.</p><p style="line-height:1.55;font-size:14px;">Activa tu cuenta y crea tu contraseña desde el siguiente botón.</p><p style="text-align:center;padding:10px 0 20px;"><a href="${activationUrl}" style="display:inline-block;padding:14px 24px;border-radius:10px;background:#5b21b6;color:#fff;text-decoration:none;font-weight:700;">Activar mi cuenta y crear contraseña</a></p><p style="background:#f7f8fb;border:1px solid #e5e9f2;border-radius:10px;padding:12px;color:#657187;font-size:12px;line-height:1.5;">Este enlace es de un solo uso y tiene vigencia acotada. Tu vínculo quedará fijo a esta tienda hasta que se suspenda o revoque.</p></td></tr>
  </table></td></tr></table></body></html>`;

  const resendResponse = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${resendKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      from: resendFrom,
      to: [email],
      subject: `Activa tu cuenta de domiciliario · ${store.name}`,
      html
    })
  });
  const resendData = await resendResponse.json().catch(() => ({}));
  if (!resendResponse.ok) {
    return new Response(JSON.stringify({ error: resendData.message || 'No se pudo enviar el correo.' }), {
      status: 502,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
  return new Response(JSON.stringify({ sent: true, id: resendData.id || null }), {
    status: 200,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' }
  });
});
