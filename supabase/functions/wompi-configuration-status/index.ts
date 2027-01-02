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
  if (req.method !== 'POST') return json({ error: 'Método no permitido' }, 405);

  const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') || '';
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    return json({ error: 'No se pudo validar la configuración del servidor.' }, 503);
  }

  const authorization = req.headers.get('Authorization') || '';
  if (!authorization.startsWith('Bearer ')) return json({ error: 'Inicia sesión para continuar.' }, 401);

  const userResponse = await fetch(`${supabaseUrl}/auth/v1/user`, {
    headers: { apikey: anonKey, Authorization: authorization }
  });
  if (!userResponse.ok) return json({ error: 'Sesión vencida.' }, 401);
  const user = await userResponse.json();
  if (String(user.email || '').trim().toLowerCase() !== 'nicotheworldoficial@gmail.com') {
    return json({ error: 'Solo la cuenta maestra puede consultar este estado.' }, 403);
  }

  const rootResponse = await fetch(
    `${supabaseUrl}/rest/v1/stores?slug=eq.nico-the-world&select=id&limit=1`,
    {
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        Accept: 'application/json'
      }
    }
  );
  if (!rootResponse.ok) return json({ error: 'No se pudo validar la tienda maestra.' }, 502);
  const rootStores = await rootResponse.json();
  const rootStoreId = Array.isArray(rootStores) ? rootStores[0]?.id : null;
  if (!rootStoreId) return json({ error: 'No se encontró la tienda maestra.' }, 503);

  const ownerResponse = await fetch(
    `${supabaseUrl}/rest/v1/store_members?store_id=eq.${rootStoreId}&user_id=eq.${encodeURIComponent(user.id)}&role=eq.owner&select=user_id&limit=1`,
    {
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        Accept: 'application/json'
      }
    }
  );
  if (!ownerResponse.ok) return json({ error: 'No se pudo validar el rol de la cuenta maestra.' }, 502);
  const owners = await ownerResponse.json();
  if (!Array.isArray(owners) || owners.length !== 1) {
    return json({ error: 'Solo la cuenta maestra puede consultar este estado.' }, 403);
  }

  const configured = Boolean(
    Deno.env.get('WOMPI_PUBLIC_KEY')
      && Deno.env.get('WOMPI_INTEGRITY_SECRET')
      && Deno.env.get('WOMPI_WEBHOOK_SECRET')
  );

  return json({
    configured,
    recurringPaymentsSupported: false,
    message: configured
      ? 'La configuración del servidor está presente. No se han validado transacciones reales y el cobro recurrente no está habilitado.'
      : 'La configuración del servidor está incompleta. No se expusieron credenciales.'
  });
});
