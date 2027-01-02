import { canStartWompiCheckout, getWompiAmountInCents } from '../_shared/wompi-validation.ts';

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

function isAllowedMembershipReturnUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:'
      && !url.username
      && !url.password
      && (
        (url.origin === 'https://nico-the-world-pos.vercel.app'
          && ['/ingreso', '/ingreso/'].includes(url.pathname))
        || (url.origin === 'https://nicotheworldoficial-ai.github.io'
          && ['/nico-the-world-pos/ingreso', '/nico-the-world-pos/ingreso/'].includes(url.pathname))
      );
  } catch {
    return false;
  }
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
  if (!authorization.startsWith('Bearer ')) return json({ error: 'Inicia sesión para continuar.' }, 401);

  let payload: Record<string, unknown>;
  try {
    payload = await req.json();
  } catch {
    return json({ error: 'Payload inválido.' }, 400);
  }

  const userResponse = await fetch(`${supabaseUrl}/auth/v1/user`, {
    headers: {
      apikey: anonKey,
      Authorization: authorization
    }
  });
  if (!userResponse.ok) return json({ error: 'Sesión vencida.' }, 401);
  const user = await userResponse.json();
  const storeSlug = String(payload.storeSlug || '').trim().toLowerCase();
  const billingCycle = String(payload.billingCycle || '').toLowerCase();
  const amountInCents = getWompiAmountInCents(billingCycle);
  if (!amountInCents) return json({ error: 'Ciclo de facturación inválido.' }, 400);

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
  if (!rootResponse.ok) return json({ error: 'No se pudo validar la cuenta maestra.' }, 502);
  const rootStores = await rootResponse.json();
  const rootStoreId = Array.isArray(rootStores) ? rootStores[0]?.id : null;
  if (!rootStoreId) return json({ error: 'No se encontró la cuenta maestra.' }, 503);

  const storeResponse = await fetch(
    `${supabaseUrl}/rest/v1/stores?slug=eq.${encodeURIComponent(storeSlug)}&select=id,slug,name,requested_plan,ecosystem_status,ecosystem_parent_store_id,plan_status,billing_cycle&limit=1`,
    {
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        Accept: 'application/json'
      }
    }
  );
  if (!storeResponse.ok) return json({ error: 'No se pudo consultar el negocio.' }, 502);
  const stores = await storeResponse.json();
  const store = Array.isArray(stores) ? stores[0] : stores;
  if (!store?.id) return json({ error: 'Negocio no encontrado.' }, 404);
  if (store.ecosystem_parent_store_id !== rootStoreId) {
    return json({ error: 'Los pagos de membresía Pro se administran desde el ecosistema maestro.' }, 403);
  }
  if (!canStartWompiCheckout(store, billingCycle)) {
    return json({ error: 'La tienda no tiene una solicitud Pro pendiente para ese ciclo.' }, 409);
  }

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
  if (!memberResponse.ok) return json({ error: 'No se pudo validar el propietario del negocio.' }, 502);
  const members = await memberResponse.json();
  if (!Array.isArray(members) || !members[0] || members[0].role !== 'owner') {
    return json({ error: 'Solo el propietario puede iniciar el pago.' }, 403);
  }

  const reference = `NTW-${store.slug}-${billingCycle}-${crypto.randomUUID()}`;
  const currency = 'COP';
  const integrity = await sha256(`${reference}${amountInCents}${currency}${integritySecret}`);
  const redirectUrl = String(payload.redirectUrl || '').trim();
  if (!redirectUrl || !isAllowedMembershipReturnUrl(redirectUrl)) {
    return json({ error: 'URL de retorno inválida.' }, 400);
  }

  const updateParams = new URLSearchParams({
    id: `eq.${store.id}`,
    requested_plan: 'eq.pro',
    plan_status: 'eq.pending_payment',
    billing_cycle: `eq.${billingCycle}`
  });
  const updateResponse = await fetch(
    `${supabaseUrl}/rest/v1/stores?${updateParams}`,
    {
      method: 'PATCH',
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        'Content-Type': 'application/json',
        Prefer: 'return=representation'
      },
      body: JSON.stringify({
        plan_status: 'pending_payment',
        subscription_payment_provider: 'wompi',
        payment_provider_ref: reference,
        billing_cycle: billingCycle,
        subscription_updated_at: new Date().toISOString()
      })
    }
  );
  if (!updateResponse.ok) return json({ error: 'No se pudo reservar el pago.' }, 502);
  const updatedStores = await updateResponse.json();
  if (!Array.isArray(updatedStores) || updatedStores.length !== 1) {
    return json({ error: 'La solicitud de pago cambió; vuelve a intentarlo.' }, 409);
  }

  const persistedParams = new URLSearchParams({
    payment_provider_ref: `eq.${reference}`,
    select: 'id,slug,requested_plan,plan_status,subscription_payment_provider,payment_provider_ref,billing_cycle',
    limit: '2'
  });
  const persistedResponse = await fetch(`${supabaseUrl}/rest/v1/stores?${persistedParams}`, {
    headers: {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
      Accept: 'application/json'
    }
  });
  if (!persistedResponse.ok) return json({ error: 'No se pudo confirmar la referencia del pago.' }, 502);
  const persistedStores = await persistedResponse.json();
  const persistedStore = Array.isArray(persistedStores) ? persistedStores[0] : null;
  if (persistedStores.length !== 1 || persistedStore?.id !== store.id
      || persistedStore.subscription_payment_provider !== 'wompi'
      || persistedStore.plan_status !== 'pending_payment'
      || persistedStore.billing_cycle !== billingCycle
      || persistedStore.payment_provider_ref !== reference) {
    return json({ error: 'No se pudo confirmar la referencia del pago.' }, 409);
  }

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
