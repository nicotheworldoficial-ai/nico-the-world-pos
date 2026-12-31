const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' }
  });
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Método no permitido.' }, 405);

  const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') || '';
  const authorization = req.headers.get('Authorization') || '';
  if (!supabaseUrl || !anonKey) return json({ error: 'Configuración de servicio incompleta.' }, 503);
  if (!authorization.startsWith('Bearer ')) return json({ error: 'Inicia sesión para continuar.' }, 401);

  const userResponse = await fetch(`${supabaseUrl}/auth/v1/user`, {
    headers: { apikey: anonKey, Authorization: authorization }
  });
  if (!userResponse.ok) return json({ error: 'La sesión venció. Inicia sesión de nuevo.' }, 401);

  let payload: Record<string, unknown>;
  try {
    const body = await req.json();
    payload = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  } catch {
    return json({ error: 'Solicitud inválida.' }, 400);
  }

  const storeId = String(payload.storeId || '').trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(storeId)) {
    return json({ error: 'No se pudo identificar la tienda activa.' }, 400);
  }
  const action = String(payload.action || '').trim();
  if (action === 'status') {
    const response = await fetch(`${supabaseUrl}/rest/v1/rpc/get_store_wompi_configuration_status`, {
      method: 'POST',
      headers: {
        apikey: anonKey,
        Authorization: authorization,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ p_store_id: storeId })
    });
    const result = await response.json().catch(() => null);
    if (!response.ok) return json({ error: 'No se pudo consultar la configuración de cobro de esta tienda.' }, response.status);
    const row = Array.isArray(result) ? result[0] : result;
    return json({
      provider: 'wompi',
      configured: row?.configured === true,
      webhookUrl: `${supabaseUrl}/functions/v1/store-wompi-webhook`
    });
  }

  if (action !== 'save') return json({ error: 'Acción de configuración no válida.' }, 400);
  const publicKey = String(payload.publicKey || '').trim();
  const integritySecret = String(payload.integritySecret || '');
  const webhookSecret = String(payload.webhookSecret || '');
  if (!/^pub_(test|prod)_[A-Za-z0-9_-]+$/.test(publicKey)) {
    return json({ error: 'Ingresa una clave pública válida de Wompi.' }, 400);
  }

  const response = await fetch(`${supabaseUrl}/rest/v1/rpc/save_store_wompi_credentials`, {
    method: 'POST',
    headers: {
      apikey: anonKey,
      Authorization: authorization,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      p_store_id: storeId,
      p_public_key: publicKey,
      p_integrity_secret: integritySecret,
      p_webhook_secret: webhookSecret
    })
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    const message = result?.message || result?.error || 'No se pudieron guardar las credenciales de esta tienda.';
    return json({ error: message }, response.status);
  }
  return json({
    provider: 'wompi',
    configured: true,
    webhookUrl: `${supabaseUrl}/functions/v1/store-wompi-webhook`
  });
});
