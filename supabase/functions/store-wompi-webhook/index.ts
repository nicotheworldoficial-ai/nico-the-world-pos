const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-event-checksum, x-timestamp',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' }
  });
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function hex(bytes: ArrayBuffer) {
  return [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

async function sha256(text: string) {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

function timingSafeEqual(left: string, right: string) {
  if (!left || left.length !== right.length) return false;
  let mismatch = 0;
  for (let index = 0; index < left.length; index += 1) {
    mismatch |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return mismatch === 0;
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

function signatureValue(property: string, transaction: Record<string, unknown>, timestamp: string, payload: Record<string, unknown>) {
  if (property === 'timestamp') return String(payload.timestamp || timestamp || '');
  if (property.startsWith('transaction.')) return String(transaction[property.slice('transaction.'.length)] || '');
  return '';
}

async function verifySignature(req: Request, payload: Record<string, unknown>, transaction: Record<string, unknown>, webhookSecret: string) {
  const signature = asObject(payload.signature);
  const checksum = String(signature.checksum || req.headers.get('x-event-checksum') || '').trim().toLowerCase();
  const timestamp = req.headers.get('x-timestamp') || '';
  if (!checksum || !webhookSecret) return false;
  const properties = Array.isArray(signature.properties) ? signature.properties.map(String) : [];
  const values = properties.length
    ? properties.map(property => signatureValue(property, transaction, timestamp, payload))
    : [
        String(transaction.id || ''),
        String(transaction.status || ''),
        String(transaction.amount_in_cents || ''),
        String(payload.timestamp || timestamp || '')
      ];
  const calculated = await sha256(`${values.join('')}${webhookSecret}`);
  const legacy = transaction.id && timestamp
    ? await sha256(`${transaction.id}${timestamp}${webhookSecret}`)
    : '';
  return timingSafeEqual(calculated, checksum) || (legacy ? timingSafeEqual(legacy, checksum) : false);
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Método no permitido.' }, 405);

  const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  if (!supabaseUrl || !serviceRoleKey) return json({ error: 'Configuración de servicio incompleta.' }, 503);

  const rawBody = await req.text();
  let payload: Record<string, unknown>;
  try {
    const body = JSON.parse(rawBody);
    payload = asObject(body);
  } catch {
    return json({ error: 'Payload JSON inválido.' }, 400);
  }
  const transaction = asObject(asObject(payload.data).transaction);
  const reference = String(transaction.reference || '').trim();
  if (!reference) return json({ error: 'Referencia de pago faltante.' }, 400);

  const transactionParams = new URLSearchParams({
    payment_reference: `eq.${reference}`,
    provider: 'eq.wompi',
    select: 'store_id,amount_in_cents,currency,status',
    limit: '1'
  });
  const { response: transactionResponse, body: paymentRows } = await requestJson(
    supabaseUrl, serviceRoleKey, `store_payment_transactions?${transactionParams}`
  );
  if (!transactionResponse.ok) return json({ error: 'No se pudo resolver el pago de la tienda.' }, 502);
  const payment = Array.isArray(paymentRows) ? paymentRows[0] : null;
  if (!payment?.store_id) return json({ received: true, reconciled: false, ignored: true });

  const { response: credentialsResponse, body: credentialsRows } = await requestJson(
    supabaseUrl,
    serviceRoleKey,
    'rpc/get_store_wompi_credentials',
    { method: 'POST', body: JSON.stringify({ p_store_id: payment.store_id }) }
  );
  const credentials = Array.isArray(credentialsRows) ? credentialsRows[0] : null;
  if (!credentialsResponse.ok || !credentials?.webhook_secret) {
    return json({ error: 'No está disponible la configuración de eventos de esta tienda.' }, 503);
  }
  if (!await verifySignature(req, payload, transaction, credentials.webhook_secret)) {
    return json({ error: 'Firma inválida.' }, 401);
  }

  const status = String(transaction.status || '').toLowerCase();
  const finalStatus = status === 'approved' ? 'approved'
    : ['declined', 'error', 'failed', 'rejected'].includes(status) ? 'rejected'
      : ['voided', 'cancelled', 'canceled'].includes(status) ? 'voided'
        : status === 'expired' ? 'expired'
          : '';
  if (!finalStatus) return json({ received: true, reconciled: false, pending: true });

  const amountInCents = Number(transaction.amount_in_cents);
  const currency = String(transaction.currency || '').toUpperCase();
  if (amountInCents !== Number(payment.amount_in_cents) || currency !== payment.currency) {
    return json({ error: 'Monto o moneda del pago no coincide con la reserva.' }, 409);
  }
  const rawBodyHash = await sha256(rawBody);
  const { response: reconcileResponse, body: reconcileRows } = await requestJson(
    supabaseUrl,
    serviceRoleKey,
    'rpc/reconcile_store_wompi_payment',
    {
      method: 'POST',
      body: JSON.stringify({
        p_payment_reference: reference,
        p_provider_transaction_id: String(transaction.id || ''),
        p_amount_in_cents: amountInCents,
        p_currency: currency,
        p_status: finalStatus,
        p_raw_payload_hash: rawBodyHash
      })
    }
  );
  if (!reconcileResponse.ok) return json({ error: 'No se pudo conciliar el pago de la tienda.' }, 502);
  const result = Array.isArray(reconcileRows) ? reconcileRows[0] : reconcileRows;
  return json({
    received: true,
    reconciled: result?.applied === true,
    status: result?.payment_status || finalStatus
  });
});
