import { matchesPendingWompiPayment, matchesWompiPayment } from '../_shared/wompi-validation.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-event-checksum, x-timestamp, x-bold-signature, x-signature, x-request-id',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' }
  });
}

function hex(bytes: ArrayBuffer) {
  return [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

async function sha256(text: string) {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

async function hmacSha256(secret: string, text: string) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  return hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(text)));
}

function timingSafeEqual(left: string, right: string) {
  if (!left || left.length !== right.length) return false;
  let mismatch = 0;
  for (let index = 0; index < left.length; index += 1) {
    mismatch |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return mismatch === 0;
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function findValue(payload: Record<string, unknown>, keys: string[]) {
  const queue: unknown[] = [payload];
  while (queue.length) {
    const current = queue.shift();
    if (!current || typeof current !== 'object') continue;
    for (const [key, value] of Object.entries(current as Record<string, unknown>)) {
      if (keys.includes(key) && typeof value !== 'object') return String(value || '').trim();
      if (value && typeof value === 'object') queue.push(value);
    }
  }
  return '';
}

function parseProvider(url: URL, req: Request, payload: Record<string, unknown>) {
  const queryProvider = url.searchParams.get('provider')?.toLowerCase();
  if (queryProvider) return queryProvider;
  if (req.headers.has('x-event-checksum') || req.headers.has('x-timestamp')) return 'wompi';
  if (req.headers.has('x-bold-signature')) return 'bold';
  if (req.headers.has('x-signature') && req.headers.has('x-request-id')) return 'mercado_pago';
  if (typeof payload.event === 'string' && payload.event.toString().startsWith('subscription.')) return 'bold';
  return 'unknown';
}

async function verifySignature(provider: string, req: Request, rawBody: string, payload: Record<string, unknown>) {
  if (provider === 'wompi') {
    const secret = Deno.env.get('WOMPI_WEBHOOK_SECRET') || '';
    const signature = asObject(payload.signature);
    const checksum = String(signature.checksum || req.headers.get('x-event-checksum') || '').trim().toLowerCase();
    const timestamp = req.headers.get('x-timestamp') || '';
    const transaction = asObject(asObject(payload.data).transaction);
    if (!secret || !checksum) return false;
    const properties = Array.isArray(signature.properties) ? signature.properties.map(String) : [];
    const values = properties.length
      ? properties.map(property => {
          if (property === 'transaction.id') return String(transaction.id || '');
          if (property === 'transaction.status') return String(transaction.status || '');
          if (property === 'transaction.amount_in_cents') return String(transaction.amount_in_cents || '');
          if (property === 'timestamp') return String(payload.timestamp || timestamp || '');
          return findValue(payload, [property.replace('transaction.', '')]) || '';
        })
      : [
          String(transaction.id || findValue(payload, ['id', 'transaction_id']) || ''),
          String(transaction.status || findValue(payload, ['status','transaction_status']) || ''),
          String(transaction.amount_in_cents || ''),
          String(payload.timestamp || timestamp || '')
        ];
    const calculated = await sha256(`${values.join('')}${secret}`);
    const eventId = String(transaction.id || findValue(payload, ['id', 'transaction_id']) || '');
    const legacyCalculated = eventId && timestamp
      ? await sha256(`${eventId}${timestamp}${secret}`)
      : '';
    return timingSafeEqual(calculated, checksum)
      || (legacyCalculated ? timingSafeEqual(legacyCalculated, checksum) : false);
  }
  if (provider === 'bold') {
    const secret = Deno.env.get('BOLD_WEBHOOK_SECRET') || '';
    const signature = (req.headers.get('x-bold-signature') || req.headers.get('x-signature') || '').replace(/^sha256=/i, '');
    if (!secret || !signature) return false;
    const calculated = await hmacSha256(secret, rawBody);
    return timingSafeEqual(calculated, String(signature || '').toLowerCase());
  }
  if (provider === 'mercado_pago') {
    const secret = Deno.env.get('MP_WEBHOOK_SECRET') || '';
    const signatureHeader = req.headers.get('x-signature') || '';
    const requestId = req.headers.get('x-request-id') || '';
    const dataId = findValue(payload, ['id', 'data_id']) || '';
    const parts = Object.fromEntries(signatureHeader.split(',').map(part => {
      const [key, value] = part.split('=').map(valuePart => valuePart.trim());
      return [key, value];
    }));
    const timestamp = parts.ts || '';
    const signature = (parts.v1 || '').replace(/^sha256=/i, '');
    if (!secret || !timestamp || !signature) return false;
    const candidates = [
      `id:${dataId};request-id:${requestId};ts:${timestamp};`,
      `${timestamp}.${requestId}.${dataId}`,
      `${timestamp}${requestId}${dataId}`
    ];
    for (const candidate of candidates) {
      const calculated = await hmacSha256(secret, candidate);
      if (timingSafeEqual(calculated, String(signature || '').toLowerCase())) return true;
    }
  }
  return false;
}

Deno.serve(async req => {
  try {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders });
    if (req.method !== 'POST') return json({ error: 'Método no permitido' }, 405);

  const rawBody = await req.text();
  let payload: Record<string, unknown>;
  try {
    payload = asObject(JSON.parse(rawBody));
  } catch {
    return json({ error: 'Payload JSON inválido' }, 400);
  }

  const provider = parseProvider(new URL(req.url), req, payload);
  if (!['wompi','bold','mercado_pago'].includes(provider)) {
    return json({ error: 'Proveedor no reconocido' }, 400);
  }
  if (!await verifySignature(provider, req, rawBody, payload)) {
    return json({ error: 'Firma inválida' }, 401);
  }

  const statusText = String(findValue(payload, ['status','state','transaction_status']) || '').toLowerCase();
  const wompiTransaction = asObject(asObject(payload.data).transaction);
  const eventId = provider === 'wompi'
    ? String(wompiTransaction.id || findValue(payload, ['event_id','eventId','id','transaction_id']) || await sha256(rawBody))
    : findValue(payload, ['event_id','eventId','id','transaction_id']) || await sha256(rawBody);
  const rawPayloadHash = await sha256(rawBody);
  const approved = statusText === 'approved'
    || statusText === 'paid'
    || statusText === 'succeeded'
    || statusText === 'aprobado';

  if (provider === 'wompi') {
    const wompiStatus = String(wompiTransaction.status || '').toLowerCase();
    const wompiApproved = ['approved','paid','succeeded','aprobado'].includes(wompiStatus);
    const wompiRejected = ['declined','error','voided','cancelled','canceled','expired','failed','rejected'].includes(wompiStatus);
    if (!wompiApproved && !wompiRejected) return json({ received: true, reconciled: false });

    const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
    if (!supabaseUrl || !serviceRoleKey) return json({ error: 'Configuración de servicio incompleta' }, 500);

    const paymentReference = String(wompiTransaction.reference || '').trim();
    const payment = {
      reference: paymentReference,
      amountInCents: Number(wompiTransaction.amount_in_cents),
      currency: String(wompiTransaction.currency || '')
    };
    if (!payment.reference) return json({ error: 'Referencia de pago faltante' }, 400);

    const storeParams = new URLSearchParams({
      payment_provider_ref: `eq.${payment.reference}`,
      select: 'id,slug,requested_plan,plan_status,payment_provider,payment_provider_ref,billing_cycle',
      limit: '2'
    });
    const storeResponse = await fetch(`${supabaseUrl}/rest/v1/stores?${storeParams}`, {
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        Accept: 'application/json'
      }
    });
    if (!storeResponse.ok) return json({ error: 'No se pudo resolver la referencia del pago' }, 502);
    const stores = await storeResponse.json();
    if (!Array.isArray(stores) || stores.length !== 1) {
      return json({ error: 'Referencia de pago no encontrada' }, 404);
    }
    const store = stores[0];
    const claimedStoreId = findValue(payload, ['store_id','storeId']);
    const payloadCycle = String(findValue(payload, ['billing_cycle','billingCycle','cycle']) || '').toLowerCase();
    if ((claimedStoreId && claimedStoreId !== String(store.id))
        || (payloadCycle && payloadCycle !== store.billing_cycle)
        || !matchesWompiPayment(store, payment)) {
      return json({ error: 'Referencia, ciclo, estado o monto del pago no coincide' }, 409);
    }
    if (!matchesPendingWompiPayment(store, payment)) {
      return json({ received: true, reconciled: false, stale: true });
    }

    const billingCycle = store.billing_cycle;
    const amountCop = payment.amountInCents / 100;
    if (wompiRejected) {
      const eventResponse = await fetch(`${supabaseUrl}/rest/v1/subscription_payment_events`, {
        method: 'POST',
        headers: {
          apikey: serviceRoleKey,
          Authorization: `Bearer ${serviceRoleKey}`,
          'Content-Type': 'application/json',
          Prefer: 'resolution=ignore-duplicates'
        },
        body: JSON.stringify({
          event_id: eventId,
          store_id: store.id,
          provider: 'wompi',
          billing_cycle: billingCycle,
          payment_reference: payment.reference,
          amount_cop: amountCop,
          status: wompiStatus === 'expired' ? 'expired' : 'failed',
          raw_payload_hash: rawPayloadHash,
          reconciled_at: null
        })
      });
      if (!eventResponse.ok) return json({ error: 'No se pudo registrar el rechazo del pago' }, 502);

      const updateParams = new URLSearchParams({
        id: `eq.${store.id}`,
        requested_plan: 'eq.pro',
        plan_status: 'eq.pending_payment',
        payment_provider: 'eq.wompi',
        payment_provider_ref: `eq.${payment.reference}`,
        billing_cycle: `eq.${billingCycle}`
      });
      const updateResponse = await fetch(`${supabaseUrl}/rest/v1/stores?${updateParams}`, {
        method: 'PATCH',
        headers: {
          apikey: serviceRoleKey,
          Authorization: `Bearer ${serviceRoleKey}`,
          'Content-Type': 'application/json',
          Prefer: 'return=representation'
        },
        body: JSON.stringify({
          plan_status: 'cancelled',
          subscription_updated_at: new Date().toISOString()
        })
      });
      if (!updateResponse.ok) return json({ error: 'No se pudo cancelar la solicitud rechazada' }, 502);
      const updatedStores = await updateResponse.json();
      if (!Array.isArray(updatedStores) || updatedStores.length !== 1) {
        return json({ received: true, reconciled: false, stale: true });
      }
      return json({ received: true, reconciled: false, cancelled: true });
    }

    const rpcResponse = await fetch(`${supabaseUrl}/rest/v1/rpc/register_subscription_payment_event`, {
      method: 'POST',
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        p_store_id: store.id,
        p_provider: 'wompi',
        p_billing_cycle: billingCycle,
        p_amount_cop: amountCop,
        p_event_id: eventId,
        p_payment_reference: payment.reference,
        p_raw_payload_hash: rawPayloadHash
      })
    });
    if (rpcResponse.status === 409) return json({ received: true, reconciled: true, duplicate: true });
    if (!rpcResponse.ok) {
      const errorText = await rpcResponse.text();
      return json({ error: 'No se pudo conciliar el pago', detail: errorText }, 502);
    }
    const result = await rpcResponse.json();
    return json({
      received: true,
      reconciled: true,
      duplicate: Array.isArray(result) ? result[0]?.duplicate === true : false
    });
  }

  if (!approved) {
    const rejected = ['declined','error','voided','cancelled','canceled','expired','failed','rejected'].includes(statusText);
    if (!rejected) return json({ received: true, reconciled: false });
    const storeId = findValue(payload, ['store_id','storeId']);
    const storeSlug = findValue(payload, ['store_slug','storeSlug','external_reference','externalReference','reference']);
    if (!storeId && !storeSlug) return json({ received: true, reconciled: false });
    const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
    if (!supabaseUrl || !serviceRoleKey) return json({ error: 'Configuración de servicio incompleta' }, 500);
    let resolvedStoreId = storeId;
    let rejectedBillingCycle = 'monthly';
    if (!resolvedStoreId) {
      const response = await fetch(`${supabaseUrl}/rest/v1/stores?slug=eq.${encodeURIComponent(storeSlug)}&select=id,billing_cycle&limit=1`, {
        headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` }
      });
      const stores = await response.json();
      resolvedStoreId = Array.isArray(stores) ? stores[0]?.id || '' : '';
      rejectedBillingCycle = Array.isArray(stores) && stores[0]?.billing_cycle === 'annual' ? 'annual' : 'monthly';
    }
    if (!resolvedStoreId) return json({ received: true, reconciled: false });
    await fetch(`${supabaseUrl}/rest/v1/stores?id=eq.${resolvedStoreId}`, {
      method: 'PATCH',
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        'Content-Type': 'application/json',
        Prefer: 'return=minimal'
      },
      body: JSON.stringify({
        plan_status: 'cancelled',
        subscription_updated_at: new Date().toISOString()
      })
    });
    await fetch(`${supabaseUrl}/rest/v1/subscription_payment_events`, {
      method: 'POST',
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        'Content-Type': 'application/json',
        Prefer: 'resolution=ignore-duplicates'
      },
      body: JSON.stringify({
        event_id: eventId,
        store_id: resolvedStoreId,
        provider: 'wompi',
        billing_cycle: rejectedBillingCycle,
        payment_reference: findValue(payload, ['payment_reference','paymentReference','reference','external_reference','externalReference','id','transaction_id']) || '',
        amount_cop: 0,
        status: statusText === 'expired' ? 'expired' : 'failed',
        raw_payload_hash: rawPayloadHash,
        reconciled_at: null
      })
    });
    return json({ received: true, reconciled: false, cancelled: true });
  }

  const storeId = findValue(payload, ['store_id','storeId']);
  const storeSlug = findValue(payload, ['store_slug','storeSlug','external_reference','externalReference','reference']);
  if (!storeId && !storeSlug) return json({ error: 'Referencia de tienda faltante' }, 400);

  const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  if (!supabaseUrl || !serviceRoleKey) return json({ error: 'Configuración de servicio incompleta' }, 500);

  const payloadBillingCycle = String(findValue(payload, ['billing_cycle','billingCycle','cycle']) || '').toLowerCase();
  const amountRaw = Number(findValue(payload, ['amount_cop','amount','transaction_amount','amount_in_cents']));
  const amountCop = provider === 'wompi' && Number.isFinite(amountRaw)
    ? amountRaw / 100
    : Number.isFinite(amountRaw) ? amountRaw : 0;
  let resolvedStoreId = storeId;
  let resolvedBillingCycle = payloadBillingCycle === 'annual' ? 'annual' : 'monthly';
  if (!resolvedStoreId) {
    const filter = `slug=eq.${encodeURIComponent(storeSlug)}&select=id,billing_cycle`;
    const storeResponse = await fetch(`${supabaseUrl}/rest/v1/stores?${filter}`, {
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        Accept: 'application/json'
      }
    });
    if (!storeResponse.ok) return json({ error: 'No se pudo resolver la tienda' }, 400);
    const stores = await storeResponse.json();
    resolvedStoreId = Array.isArray(stores) && stores[0]?.id ? String(stores[0].id) : '';
    resolvedBillingCycle = Array.isArray(stores) && stores[0]?.billing_cycle === 'annual'
      ? 'annual'
      : resolvedBillingCycle;
  }
  if (!resolvedStoreId) return json({ error: 'Tienda no encontrada' }, 404);

  if (!resolvedBillingCycle) resolvedBillingCycle = 'monthly';
  const expectedAmountCop = resolvedBillingCycle === 'annual' ? 210000 : 49000;
  const actualAmountCop = amountCop;
  if (actualAmountCop !== expectedAmountCop) {
    return json({ error: 'El monto no coincide con el plan solicitado.' }, 400);
  }

  const cycle = resolvedBillingCycle;
  const paymentReference = findValue(payload, ['payment_reference','paymentReference','reference','external_reference','externalReference','id','transaction_id'])
    || `provider:${provider}`;

  const rpcResponse = await fetch(`${supabaseUrl}/rest/v1/rpc/register_subscription_payment_event`, {
    method: 'POST',
    headers: {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      p_store_id: resolvedStoreId,
      p_provider: provider,
      p_billing_cycle: cycle,
      p_amount_cop: amountCop,
      p_event_id: eventId,
      p_payment_reference: paymentReference,
      p_raw_payload_hash: rawPayloadHash
    })
  });
  if (rpcResponse.status === 409) return json({ received: true, reconciled: true, duplicate: true });
  if (!rpcResponse.ok) {
    const errorText = await rpcResponse.text();
    return json({ error: 'No se pudo conciliar el pago', detail: errorText }, 502);
  }
  const result = await rpcResponse.json();
  return json({ received: true, reconciled: true, duplicate: Array.isArray(result) ? result[0]?.duplicate === true : false });
  } catch {
    return json({ error: 'Error interno del webhook' }, 500);
  }
});
