const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};
const paymentReferencePattern = /^NTW-SALE-[0-9a-f-]{36}$/i;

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

function validReturnUrl(value: string) {
  try {
    const url = new URL(value);
    const allowedHosts = new Set(['nicotheworldoficial-ai.github.io', 'nico-the-world-pos.vercel.app']);
    return url.protocol === 'https:'
      && allowedHosts.has(url.hostname)
      && /\/seguimiento\/?$/.test(url.pathname);
  } catch {
    return false;
  }
}

function amountInCents(value: unknown) {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0 || amount > 999999999) return 0;
  return Math.round(amount * 100);
}

async function requestJson(url: string, key: string, path: string, init: RequestInit = {}) {
  const response = await fetch(`${url}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      ...(init.headers || {})
    }
  });
  const body = await response.json().catch(() => null);
  return { response, body };
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Método no permitido.' }, 405);

  const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') || '';
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  const authorization = req.headers.get('Authorization') || '';
  if (!supabaseUrl || !anonKey || !serviceRoleKey) return json({ error: 'Configuración de servicio incompleta.' }, 503);
  if (!authorization.startsWith('Bearer ')) return json({ error: 'Inicia sesión para pagar.' }, 401);

  let payload: Record<string, unknown>;
  try {
    const body = await req.json();
    payload = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  } catch {
    return json({ error: 'Solicitud de pago inválida.' }, 400);
  }

  const trackingCode = String(payload.trackingCode || '').trim().toUpperCase();
  const redirectUrl = String(payload.redirectUrl || '').trim();
  if (!/^NTW-[A-Z0-9]{12,32}$/.test(trackingCode)) return json({ error: 'Código de pedido no válido.' }, 400);
  if (!validReturnUrl(redirectUrl)) return json({ error: 'URL de retorno no autorizada.' }, 400);

  const userResponse = await fetch(`${supabaseUrl}/auth/v1/user`, {
    headers: { apikey: anonKey, Authorization: authorization }
  });
  if (!userResponse.ok) return json({ error: 'La sesión venció. Inicia sesión de nuevo.' }, 401);
  const user = await userResponse.json();

  const deliveryParams = new URLSearchParams({
    tracking_code: `eq.${trackingCode}`,
    customer_user_id: `eq.${user.id}`,
    payment_method: 'eq.wompi',
    payment_status: 'eq.pending',
    select: 'id,store_id,order_total,estimated_fee,final_fee,agreed_fee,payment_status',
    limit: '1'
  });
  const { response: deliveryResponse, body: deliveries } = await requestJson(
    supabaseUrl, serviceRoleKey, `deliveries?${deliveryParams}`
  );
  if (!deliveryResponse.ok) return json({ error: 'No se pudo validar el pedido.' }, 502);
  const delivery = Array.isArray(deliveries) ? deliveries[0] : null;
  if (!delivery?.id) return json({ error: 'El pedido no está pendiente de pago Wompi o no pertenece a esta sesión.' }, 404);

  const storeParams = new URLSearchParams({
    id: `eq.${delivery.store_id}`,
    select: 'id,slug,payment_provider,payment_config,active,ecosystem_status',
    limit: '1'
  });
  const { response: storeResponse, body: stores } = await requestJson(
    supabaseUrl, serviceRoleKey, `stores?${storeParams}`
  );
  if (!storeResponse.ok) return json({ error: 'No se pudo validar la configuración de la tienda.' }, 502);
  const store = Array.isArray(stores) ? stores[0] : null;
  if (!store?.id || store.payment_provider !== 'wompi' || store.active !== true || store.ecosystem_status !== 'active') {
    return json({ error: 'Wompi no está habilitado para ventas de esta tienda.' }, 409);
  }

  const { response: credentialsResponse, body: credentialsRows } = await requestJson(
    supabaseUrl,
    serviceRoleKey,
    'rpc/get_store_wompi_credentials',
    { method: 'POST', body: JSON.stringify({ p_store_id: store.id }) }
  );
  const credentials = Array.isArray(credentialsRows) ? credentialsRows[0] : null;
  if (!credentialsResponse.ok || !credentials?.public_key || !credentials?.integrity_secret) {
    return json({ error: 'La pasarela Wompi de esta tienda no está configurada por completo.' }, 409);
  }

  const { response: existingResponse, body: existingRows } = await requestJson(
    supabaseUrl,
    serviceRoleKey,
    `store_payment_transactions?delivery_id=eq.${encodeURIComponent(delivery.id)}&status=eq.pending&select=payment_reference,amount_in_cents,fee_in_cents&limit=1`
  );
  if (!existingResponse.ok) return json({ error: 'No se pudo reservar el checkout de este pedido.' }, 502);

  let reference = '';
  let totalInCents = 0;
  let feeInCents = 0;
  const existing = Array.isArray(existingRows) ? existingRows[0] : null;
  if (existing?.payment_reference) {
    reference = String(existing.payment_reference);
    totalInCents = Number(existing.amount_in_cents) || 0;
    feeInCents = Number(existing.fee_in_cents) || 0;
  } else {
    const config = store.payment_config && typeof store.payment_config === 'object' ? store.payment_config : {};
    const subtotalInCents = amountInCents(delivery.order_total);
    const deliveryFeeInCents = amountInCents(delivery.final_fee ?? delivery.agreed_fee ?? delivery.estimated_fee);
    if (!subtotalInCents) return json({ error: 'El pedido no tiene un total válido para cobrar.' }, 409);
    const baseInCents = subtotalInCents + deliveryFeeInCents;
    const percent = Number(config.online_fee_percent) || 0;
    const fixedCop = Number(config.online_fee_fixed_cop) || 0;
    if (!Number.isFinite(percent) || percent < 0 || percent > 20
      || !Number.isFinite(fixedCop) || fixedCop < 0 || fixedCop > 100000) {
      return json({ error: 'La tarifa estimada de pago virtual de la tienda no es válida.' }, 409);
    }
    feeInCents = Math.round(baseInCents * percent / 10000) * 100 + Math.round(fixedCop * 100);
    totalInCents = baseInCents + feeInCents;
    if (totalInCents <= 0 || totalInCents > 999999999) {
      return json({ error: 'El total del pedido está fuera del rango aceptado por Wompi.' }, 409);
    }
    reference = `NTW-SALE-${crypto.randomUUID()}`;
    const { response: insertResponse } = await requestJson(
      supabaseUrl,
      serviceRoleKey,
      'store_payment_transactions',
      {
        method: 'POST',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({
          store_id: store.id,
          delivery_id: delivery.id,
          provider: 'wompi',
          payment_reference: reference,
          amount_in_cents: totalInCents,
          fee_in_cents: feeInCents,
          currency: 'COP',
          status: 'pending'
        })
      }
    );
    if (!insertResponse.ok) {
      return json({ error: 'No se pudo reservar el pago. Actualiza el seguimiento antes de volver a intentarlo.' }, 409);
    }
  }

  if (!paymentReferencePattern.test(reference) || totalInCents <= 0) {
    return json({ error: 'La reserva del pago quedó inconsistente. Contacta a la tienda antes de pagar.' }, 409);
  }
  const currency = 'COP';
  const integrity = await sha256(`${reference}${totalInCents}${currency}${credentials.integrity_secret}`);
  const query = new URLSearchParams({
    'public-key': credentials.public_key,
    currency,
    'amount-in-cents': String(totalInCents),
    reference,
    'signature:integrity': integrity,
    'redirect-url': redirectUrl
  });
  return json({
    checkoutUrl: `https://checkout.wompi.co/p/?${query}`,
    amountInCents: totalInCents,
    feeInCents,
    currency,
    reference
  });
});
