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

async function sha256(text: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Método no permitido' }, 405);

  const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') || '';
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  const publicKey = Deno.env.get('WOMPI_PUBLIC_KEY') || '';
  const integritySecret = Deno.env.get('WOMPI_INTEGRITY_SECRET') || '';
  if (!supabaseUrl || !anonKey || !serviceRoleKey || !publicKey || !integritySecret) {
    return json({ error: 'Wompi no está configurado en el servidor.' }, 503);
  }

  const authorization = req.headers.get('Authorization') || '';

  let payload: Record<string, unknown>;
  try {
    payload = await req.json();
  } catch {
    return json({ error: 'Payload inválido.' }, 400);
  }

  let user = null;
  if (authorization.startsWith('Bearer ')) {
    const userResponse = await fetch(`${supabaseUrl}/auth/v1/user`, {
      headers: {
        apikey: anonKey,
        Authorization: authorization
      }
    });
    if (!userResponse.ok) return json({ error: 'Sesión vencida.' }, 401);
    user = await userResponse.json();
  }
  const storeSlug = String(payload.storeSlug || '').trim().toLowerCase();
  const billingCycle = payload.billingCycle === 'annual' ? 'annual' : 'monthly';
  const amountInCents = billingCycle === 'annual' ? 21000000 : 4900000;

  const storeResponse = await fetch(
    `${supabaseUrl}/rest/v1/stores?slug=eq.${encodeURIComponent(storeSlug)}&select=id,slug,name,requested_plan,ecosystem_status,plan_status&limit=1`,
    {
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        Accept: 'application/json'
      }
    }
  );
  const stores = await storeResponse.json();
  const store = Array.isArray(stores) ? stores[0] : stores;
  if (!store?.id) return json({ error: 'Negocio no encontrado.' }, 404);
  if (store.requested_plan !== 'pro') return json({ error: 'La tienda no tiene una solicitud Pro.' }, 409);

  if (user) {
    const memberResponse = await fetch(
      `${supabaseUrl}/rest/v1/store_members?store_id=eq.${store.id}&user_id=eq.${encodeURIComponent(user.id)}&select=role&limit=1`,
      {
        headers: {
          apikey: serviceRoleKey,
          Authorization: `Bearer ${serviceRoleKey}`,
          Accept: 'application/json'
        }
      }
    );
    const members = await memberResponse.json();
    if (!Array.isArray(members) || !members[0] || !['owner','admin'].includes(members[0].role)) {
      return json({ error: 'Solo el propietario puede iniciar el pago.' }, 403);
    }
  }

  const reference = `NTW-${store.slug}-${billingCycle}-${crypto.randomUUID()}`;
  const currency = 'COP';
  const integrity = await sha256(`${reference}${amountInCents}${currency}${integritySecret}`);
  const redirectUrl = String(payload.redirectUrl || '').trim();
  if (!redirectUrl || !/^https?:\/\//i.test(redirectUrl)) {
    return json({ error: 'URL de retorno inválida.' }, 400);
  }

  const updateResponse = await fetch(
    `${supabaseUrl}/rest/v1/stores?id=eq.${store.id}`,
    {
      method: 'PATCH',
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        'Content-Type': 'application/json',
        Prefer: 'return=minimal'
      },
      body: JSON.stringify({
        plan_status: 'pending_payment',
        payment_provider: 'wompi',
        payment_provider_ref: reference,
        billing_cycle: billingCycle,
        subscription_updated_at: new Date().toISOString()
      })
    }
  );
  if (!updateResponse.ok) return json({ error: 'No se pudo reservar el pago.' }, 502);

  const query = new URLSearchParams({
    'public-key': publicKey,
    currency,
    'amount-in-cents': String(amountInCents),
    reference,
    'signature:integrity': integrity,
    'redirect-url': redirectUrl
  });
  return json({
    publicKey,
    reference,
    amountInCents,
    currency,
    integrity,
    redirectUrl,
    checkoutUrl: `https://checkout.wompi.co/p/?${query}`,
    expirationTime: null
  });
});
