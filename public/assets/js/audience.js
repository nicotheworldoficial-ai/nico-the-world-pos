import { getPlatformSubscriptionSettings, postAction, uploadRegistrationVoucher } from './api.js?v=20270104r55';

function $(selector) { return document.querySelector(selector); }

const PENDING_VOUCHER_DB = 'ntw-pending-registration-vouchers-v2';

function openPendingVoucherDb() {
  if (!('indexedDB' in window)) throw new Error('Este navegador no permite conservar el comprobante hasta confirmar el correo.');
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(PENDING_VOUCHER_DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('vouchers', { keyPath: 'key' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('No se pudo abrir el almacenamiento local del comprobante.'));
  });
}

async function savePendingVoucher(record) {
  const db = await openPendingVoucherDb();
  await new Promise((resolve, reject) => {
    const transaction = db.transaction('vouchers', 'readwrite');
    transaction.objectStore('vouchers').put(record);
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error || new Error('No se pudo conservar el comprobante.'));
    transaction.onabort = () => reject(transaction.error || new Error('Se canceló el guardado local del comprobante.'));
  }).finally(() => db.close());
}

async function getPendingVoucher(key) {
  const db = await openPendingVoucherDb();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('vouchers', 'readonly');
    const request = transaction.objectStore('vouchers').get(key);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error || new Error('No se pudo recuperar el comprobante conservado.'));
    transaction.oncomplete = () => db.close();
    transaction.onabort = () => {
      db.close();
      reject(transaction.error || new Error('Se canceló la lectura del comprobante.'));
    };
  });
}

async function deletePendingVoucher(key) {
  const db = await openPendingVoucherDb();
  await new Promise((resolve, reject) => {
    const transaction = db.transaction('vouchers', 'readwrite');
    transaction.objectStore('vouchers').delete(key);
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error || new Error('No se pudo limpiar el comprobante local.'));
    transaction.onabort = () => reject(transaction.error || new Error('Se canceló la limpieza del comprobante local.'));
  }).finally(() => db.close());
}

async function pendingVoucherKey(email) {
  if (!window.crypto?.subtle) throw new Error('No se puede proteger la referencia local del comprobante en este navegador.');
  const normalizedEmail = String(email || '').trim().toLowerCase();
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalizedEmail));
  const hash = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return `email-${hash}`;
}

async function uploadPendingManualQrVoucher(token, expectedStoreSlug, email) {
  const emailKey = await pendingVoucherKey(email);
  let pending = await getPendingVoucher(emailKey);
  if (!pending && expectedStoreSlug) pending = await getPendingVoucher(expectedStoreSlug);
  if (!pending) return false;

  const account = await postAction({ action: 'resolveAccountContext', token });
  if (account.accountType !== 'business' || !account.storeId
    || account.storeSlug !== expectedStoreSlug
    || (pending.storeSlug && pending.storeSlug !== account.storeSlug)) {
    throw new Error('Inicia sesión con el correo del negocio que adjuntó el comprobante para completar la carga privada.');
  }
  const file = new File([pending.file], pending.fileName, { type: pending.fileType });
  await uploadRegistrationVoucher({
    token,
    storeId: account.storeId,
    file,
    reference: pending.reference
  });
  await deletePendingVoucher(pending.key);
  return true;
}

export function initAudienceUI({ storeSlug, adminHref, homeHref, defaultAudience = 'personas' }) {
  const params = new URLSearchParams(location.search);
  const audienceKey = `ntw-audience-v1:${storeSlug}`;
  const accountKey = `ntw-person-session-v1:${storeSlug}`;
  const businessTokenKey = 'ntw-admin-session-v3';
  let audience = defaultAudience === 'negocios' ? 'negocios' : 'personas';
  let registerType = 'person';
  let accountSession = null;
  let recoveryToken = '';
  let resolveSessionReady;
  const sessionReady = new Promise(resolve => { resolveSessionReady = resolve; });

  function setAudience(value) {
    audience = value === 'negocios' ? 'negocios' : 'personas';
    document.documentElement.dataset.audience = audience;
    sessionStorage.setItem(audienceKey, audience);
    document.querySelectorAll('[data-business-only]').forEach(node => {
      node.classList.toggle('hidden', audience !== 'negocios' || !accountSession || accountSession.accountType !== 'business');
    });
    document.documentElement.dataset.accountType = accountSession?.accountType || '';
  }

  function showCustomerProfile(profile) {
    document.querySelectorAll('[data-account-action="login"]').forEach(node => {
      node.textContent = `Hola, ${profile.name}`;
      node.setAttribute('aria-label', `Cuenta de ${profile.name}`);
    });
    window.dispatchEvent(new CustomEvent('ntw:customer-auth', { detail: profile }));
  }

  function setAccountSession(session) {
    accountSession = session;
    document.querySelectorAll('[data-account-action="register"]').forEach(node => {
      node.classList.toggle('hidden', Boolean(session));
    });
    document.querySelectorAll('[data-account-action="login"]').forEach(node => {
      node.textContent = session
        ? session.accountType === 'business' ? 'Administración' : `Hola, ${session.profile?.name || 'Cliente'}`
        : 'Iniciar sesión';
      node.setAttribute('aria-label', session ? `Cuenta ${session.accountType}` : 'Iniciar sesión');
      if (node instanceof HTMLAnchorElement) {
        const entryBase = homeHref.endsWith('ingreso/')
          ? new URL(homeHref, location.href)
          : new URL('ingreso/', new URL(homeHref, location.href));
        node.href = session?.accountType === 'business'
          ? adminHref
          : `${entryBase.href}?acceso=login&tienda=${encodeURIComponent(storeSlug)}`;
      }
    });
    setAudience(session?.accountType === 'business' ? 'negocios' : 'personas');
    window.dispatchEvent(new CustomEvent('ntw:account-auth', { detail: session }));
  }

  function chooseRegisterType(type) {
    registerType = type === 'business' ? 'business' : 'person';
    const registering = $('#account-auth-form').dataset.mode === 'register';
    $('#account-auth-form').dataset.registerType = registerType;
    document.querySelectorAll('[data-register-type]').forEach(button => {
      const selected = button.dataset.registerType === registerType;
      button.classList.toggle('selected', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
    document.querySelectorAll('[data-register-person-only]').forEach(node => {
      node.classList.toggle('hidden', !registering || registerType !== 'person');
    });
    document.querySelectorAll('[data-register-business-only]').forEach(node => {
      node.classList.toggle('hidden', !registering || registerType !== 'business');
    });
    $('#account-submit').classList.toggle('hidden', registerType !== 'person');
    $('#register-business-continue')?.classList.toggle('hidden', !registering || registerType !== 'business');
    $('#account-auth-form').elements.name.required = registering && registerType === 'person';
    $('#account-auth-form').elements.consentAccepted.required = registering && registerType === 'person';
    if (registerType === 'business') {
      const plan = $('#account-auth-form').elements.requestedPlan?.value || 'standard';
      document.querySelectorAll('[data-plan-showcase]').forEach(node => {
        node.classList.toggle('hidden', node.dataset.planShowcase !== plan);
      });
      $('#business-billing-picker')?.classList.toggle('hidden', plan !== 'pro');
    }
  }

  function setAuthMode(mode) {
    const register = mode === 'register';
    const form = $('#account-auth-form');
    if (!form) return;
    form.dataset.mode = register ? 'register' : 'login';
    $('#account-dialog-title').textContent = register ? 'Crea tu cuenta' : 'Inicia sesión';
    $('#account-submit').textContent = register ? 'Crear cuenta de Cliente' : 'Iniciar sesión';
    document.querySelectorAll('[data-auth-mode]').forEach(button => {
      const selected = button.dataset.authMode === (register ? 'register' : 'login');
      button.classList.toggle('selected', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
    document.querySelectorAll('[data-account-register-only]').forEach(node => node.classList.toggle('hidden', !register));
    form.elements.name.required = false;
    form.elements.phone.required = false;
    form.elements.consentAccepted.required = false;
    form.elements.name.closest('label')?.classList.toggle('hidden', !register);
    form.elements.phone.closest('label')?.classList.toggle('hidden', !register);
    document.querySelectorAll('[data-account-consent]').forEach(node => node.classList.toggle('hidden', !register));
    $('#account-reset').classList.toggle('hidden', register);
    $('#account-resend-confirmation')?.classList.add('hidden');
    chooseRegisterType('person');
    if (!register) $('#register-business-continue')?.classList.add('hidden');
    form.elements.password.autocomplete = register ? 'new-password' : 'current-password';
    $('#account-auth-note').textContent = '';
  }

  function openAccount(mode = 'login') {
    const panel = $('#account-dialog');
    if (!panel) return;
    setAuthMode(mode);
    document.body.classList.add('entry-auth-active');
    panel.classList.remove('hidden');
    panel.querySelector('[name="email"]')?.focus();
    panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  getPlatformSubscriptionSettings().then(settings => {
    window.__ntwSubscriptionSettings = settings;
    const money = value => new Intl.NumberFormat('es-CO', {
      style: 'currency',
      currency: settings.currency || 'COP',
      maximumFractionDigits: 0
    }).format(Number(value) || 0);
    const monthly = $('#monthly-plan-price');
    const annual = $('#annual-plan-price');
    if (monthly) monthly.textContent = `${money(settings.monthlyPrice)} / mes`;
    if (annual) annual.textContent = `${money(settings.annualPrice)} / año`;
  }).catch(() => {});

  const accountForm = $('#account-auth-form');
  if (accountForm) {
    document.querySelectorAll('[data-account-action]').forEach(button => {
      button.addEventListener('click', event => {
        event.preventDefault();
        if (accountSession?.accountType === 'business' && button.dataset.accountAction === 'login') {
          location.assign(adminHref);
          return;
        }
        if (accountSession?.accountType === 'person' && button.dataset.accountAction === 'login') {
          const profileBase = new URL(homeHref, location.href);
          location.assign(new URL('perfil/', profileBase).href);
          return;
        }
        const mode = button.dataset.accountAction === 'register' ? 'registro' : 'login';
        const entryBase = homeHref.endsWith('ingreso/')
          ? new URL(homeHref, location.href)
          : new URL('ingreso/', new URL(homeHref, location.href));
        const entry = new URL(entryBase);
        entry.searchParams.set('acceso', mode);
        entry.searchParams.set('tienda', storeSlug);
        location.assign(entry.href);
        return;
        openAccount(button.dataset.accountAction === 'register' ? 'register' : 'login');
      });
    });
    document.querySelectorAll('[data-register-type]').forEach(button => {
      button.addEventListener('click', () => chooseRegisterType(button.dataset.registerType));
    });
    const startWompiCheckout = async (billingCycle, checkoutStoreSlug) => {
      const checkout = await postAction({
        action: 'createWompiCheckout',
        token: sessionStorage.getItem(businessTokenKey) || '',
        storeSlug: checkoutStoreSlug || storeSlug,
        billingCycle,
        redirectUrl: new URL(location.pathname, location.origin).href
          + `?acceso=login&tienda=${encodeURIComponent(checkoutStoreSlug || storeSlug)}`
      });
      if (!checkout.checkoutUrl) throw new Error('Wompi no devolvió un enlace de checkout.');
      location.assign(checkout.checkoutUrl);
    };
    const continueBusinessRegistration = async () => {
      const form = $('#account-auth-form');
      const plan = form.elements.requestedPlan?.value || 'standard';
      const businessName = form.elements.businessName?.value.trim() || '';
      const taxIdType = form.elements.taxIdType?.value || 'nit';
      const taxId = form.elements.taxId?.value.trim() || '';
      const businessPhone = form.elements.businessPhone?.value.trim() || '';
      const businessAddress = form.elements.businessAddress?.value.trim() || '';
      const email = form.elements.email?.value.trim() || '';
      const password = form.elements.password?.value || '';
      const billingCycle = form.elements.billingCycle?.value || 'monthly';
      const paymentMethod = form.elements.paymentMethod?.value || 'manual_qr';
      const paymentReference = form.elements.paymentReference?.value.trim() || '';
      const voucherFile = form.elements.paymentVoucherFile?.files?.[0] || null;
      if (!businessName || !taxId || !businessPhone || !businessAddress) {
        const note = $('#account-auth-note');
        if (note) note.textContent = 'Completa nombre del negocio, identificación, WhatsApp y dirección de sede.';
        return;
      }
      if (!email.includes('@') || password.length < 12) {
        const note = $('#account-auth-note');
        if (note) note.textContent = 'Ingresa un correo válido y una contraseña de al menos 12 caracteres.';
        return;
      }
      if (!form.elements.businessConsentAccepted?.checked) {
        const note = $('#account-auth-note');
        if (note) note.textContent = 'Acepta términos y aviso de privacidad para registrar el negocio.';
        return;
      }
      if (plan === 'pro' && paymentMethod === 'manual_qr' && !voucherFile) {
        const note = $('#account-auth-note');
        if (note) note.textContent = 'Adjunta el comprobante de la consignación para enviar la solicitud manual.';
        return;
      }
      const note = $('#account-auth-note');
      const submit = $('#register-business-continue');
      if (submit) submit.disabled = true;
      if (note) note.textContent = 'Reservando el registro del negocio…';
      try {
        let deferredVoucherKey = '';
        if (plan === 'pro' && paymentMethod === 'manual_qr' && voucherFile) {
          deferredVoucherKey = await pendingVoucherKey(email);
          await savePendingVoucher({
            key: deferredVoucherKey,
            storeSlug: '',
            parentStoreSlug: storeSlug,
            file: voucherFile,
            fileName: voucherFile.name,
            fileType: voucherFile.type,
            reference: paymentReference,
            createdAt: new Date().toISOString()
          });
        }
        const result = await postAction({
          action: 'onboard',
          config: {
            storeName: businessName,
            initials: 'NTW',
            adminEmail: email,
            password,
            whatsapp: businessPhone,
            currency: 'COP',
            requestedPlan: plan,
            billingCycle,
            paymentMethod,
            paymentReference,
            taxIdType,
            taxId,
            mainAddress: businessAddress,
            parentStoreSlug: storeSlug,
            consentAccepted: true
          }
        });
        if (result.confirmationRequired) {
          if (plan === 'pro' && paymentMethod === 'manual_qr' && voucherFile) {
            const pending = await getPendingVoucher(deferredVoucherKey);
            if (!pending) throw new Error('El registro se creó, pero no se pudo recuperar el comprobante conservado.');
            if (note) note.textContent = 'Negocio registrado. Confirma el correo y luego inicia sesión: el comprobante sigue protegido en este navegador y se subirá al bucket privado al validar la cuenta.';
          } else if (plan === 'pro' && paymentMethod === 'virtual') {
            if (note) note.textContent = 'Negocio registrado. Confirma el correo y luego inicia sesión para continuar al checkout seguro de Wompi.';
          } else if (note) {
            note.textContent = 'Negocio registrado en Estándar sin cobro. Confirma el correo para continuar con la revisión de la cuenta.';
          }
          return;
        }
        if (result.token) sessionStorage.setItem(businessTokenKey, result.token);
        if (plan === 'pro' && paymentMethod === 'manual_qr' && result.storeId && voucherFile) {
          await uploadRegistrationVoucher({
            token: result.token,
            storeId: result.storeId,
            file: voucherFile,
            reference: paymentReference
          });
          await deletePendingVoucher(deferredVoucherKey);
        }
      } catch (error) {
        if (note) note.textContent = error.message;
        if (submit) submit.disabled = false;
        return;
      }
      if (plan === 'pro') {
        document.querySelector('#register-business-continue')?.classList.add('hidden');
        if (paymentMethod === 'manual_qr') {
          if (note) note.textContent = 'Registro Pro reservado por QR. La solicitud está en pending_approval y será activada manualmente después de verificar el comprobante.';
          return;
        }
        const stage = document.querySelector('#business-payment-stage');
        if (stage) stage.classList.remove('hidden');
        const checkoutButton = document.querySelector('#business-payment-continue');
        if (checkoutButton) checkoutButton.disabled = false;
        const summary = document.querySelector('#business-payment-summary');
        if (summary) {
          const settings = window.__ntwSubscriptionSettings || { monthlyPrice: 49000, annualPrice: 210000, trialDays: 14 };
          const price = billingCycle === 'annual' ? settings.annualPrice : settings.monthlyPrice;
          const money = new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(price);
          summary.textContent = `${billingCycle === 'annual' ? 'Plan anual' : 'Plan mensual'} Pro · ${money}. Tras confirmar el pago, la solicitud pasa a conciliación y queda en espera de activación manual del administrador; nunca se activa automáticamente.`;
        }
        if (paymentMethod === 'virtual') {
          if (note) note.textContent = 'Abriendo checkout seguro de Wompi…';
          try {
            await startWompiCheckout(billingCycle, result.storeSlug || storeSlug);
          } catch (error) {
            if (note) note.textContent = `No se pudo abrir el pago de membresía Pro: ${error.message}. El registro sigue pendiente y no se ha realizado ningún cobro; puedes reintentar después de validar la configuración.`;
            if (checkoutButton) checkoutButton.disabled = false;
          }
        }
        return;
      }
      if (result.ecosystemStatus === 'pending') {
        setAccountSession({ accountType: 'business', storeSlug: result.storeSlug || '' });
        accountForm.classList.add('hidden');
        $('#account-session-status').classList.remove('hidden');
        $('#account-session-name').textContent = result.storeSlug || businessName;
        const sessionNote = $('#account-session-note');
        if (sessionNote) sessionNote.textContent = 'El registro Estándar quedó guardado sin cobro y está pendiente de aprobación de la cuenta maestra.';
        return;
      }
      location.assign(adminHref);
    };
    $('#register-business-continue')?.addEventListener('click', continueBusinessRegistration);
    $('#business-payment-continue')?.addEventListener('click', async () => {
      const button = $('#business-payment-continue');
      const note = $('#account-auth-note');
      const billingCycle = accountForm.elements.billingCycle?.value || 'monthly';
      button.disabled = true;
      if (note) note.textContent = 'Abriendo checkout seguro de Wompi…';
      try {
        const token = sessionStorage.getItem(businessTokenKey);
        const checkout = await postAction({
          action: 'createWompiCheckout',
          token: token || '',
          storeSlug: accountSession?.storeSlug || storeSlug,
          billingCycle,
          redirectUrl: new URL(location.pathname, location.origin).href + `?acceso=login&tienda=${encodeURIComponent(storeSlug)}`
        });
        if (!checkout.checkoutUrl) throw new Error('Wompi no devolvió un enlace de checkout.');
        location.assign(checkout.checkoutUrl);
      } catch (error) {
        if (note) note.textContent = error.message;
        button.disabled = false;
      }
    });
    document.querySelectorAll('[data-auth-mode]').forEach(button => {
      button.addEventListener('click', () => setAuthMode(button.dataset.authMode));
    });
    document.querySelectorAll('[data-close-account]').forEach(button => {
      button.addEventListener('click', () => {
        const panel = $('#account-dialog');
        if (typeof panel?.close === 'function') panel.close();
      });
    });
    $('#account-reset').addEventListener('click', async () => {
      const note = $('#account-auth-note');
      const email = accountForm.elements.email.value.trim();
      if (!email) {
        note.textContent = 'Escribe tu correo para enviarte el enlace de recuperación.';
        return;
      }
      note.textContent = 'Solicitando el enlace…';
      try {
        const recoveryUrl = new URL(location.pathname, location.origin);
        recoveryUrl.searchParams.set('acceso', 'login');
        recoveryUrl.searchParams.set('tienda', storeSlug);
        await postAction({
          action: 'requestPasswordReset',
          email,
          redirectTo: recoveryUrl.href
        });
        note.textContent = 'Si el correo tiene una cuenta, recibirás instrucciones para recuperar el acceso.';
      } catch (error) {
        note.textContent = error.message;
      }
    });
    $('#account-logout').addEventListener('click', async () => {
      const token = sessionStorage.getItem(accountKey) || sessionStorage.getItem(businessTokenKey);
      if (token) {
        try {
          await postAction({ action: 'logout', token });
        } catch (error) {
          $('#account-auth-note').textContent = `No se pudo cerrar la sesión en el servidor: ${error.message}`;
          return;
        }
      }
      sessionStorage.removeItem(accountKey);
      sessionStorage.removeItem(businessTokenKey);
      $('#account-session-status').classList.add('hidden');
      accountForm.classList.remove('hidden');
      setAccountSession(null);
      const panel = $('#account-dialog');
      if (typeof panel?.close === 'function') panel.close();
      window.dispatchEvent(new CustomEvent('ntw:customer-logout'));
    });
    accountForm.addEventListener('submit', async event => {
      event.preventDefault();
      const submit = $('#account-submit');
      const mode = accountForm.dataset.mode || 'login';
      const note = $('#account-auth-note');
      if (mode === 'register' && registerType === 'person' && !accountForm.elements.consentAccepted.checked) {
        note.textContent = 'Acepta términos y aviso de privacidad para crear la cuenta.';
        return;
      }
      if (mode === 'register' && registerType === 'business') {
        continueBusinessRegistration();
        return;
      }
      const request = mode === 'register'
        ? {
          action: 'registerCustomer',
          storeSlug,
          name: accountForm.elements.name.value.trim(),
          phone: accountForm.elements.phone.value.trim(),
          address: accountForm.elements.address?.value.trim() || '',
          consentAccepted: accountForm.elements.consentAccepted.checked,
          email: accountForm.elements.email.value.trim(),
          password: accountForm.elements.password.value
        }
        : {
          action: 'login',
          storeSlug,
          email: accountForm.elements.email.value.trim(),
          password: accountForm.elements.password.value
        };
      submit.disabled = true;
      note.textContent = mode === 'register' ? 'Creando cuenta…' : 'Verificando acceso…';
      try {
        const result = await postAction(request);
        if (result.confirmationRequired) {
          note.textContent = 'Cuenta creada. Confirma tu correo y luego inicia sesión para continuar.';
          setAuthMode('login');
          return;
        }
        if (result.accountType === 'business') {
          sessionStorage.setItem(businessTokenKey, result.token);
          setAccountSession({
            accountType: 'business',
            isRoot: result.isRoot === true,
            storeSlug: result.storeSlug || '',
            planStatus: result.planStatus,
            requestedPlan: result.requestedPlan
          });
          await uploadPendingManualQrVoucher(
            result.token,
            result.storeSlug || '',
            result.email || accountForm.elements.email.value.trim()
          );
          const sessionNote = $('#account-session-note');
          if (!result.isRoot && result.planStatus === 'pending_payment' && result.requestedPlan === 'pro') {
            accountForm.classList.add('hidden');
            $('#account-session-status').classList.remove('hidden');
            $('#account-session-name').textContent = result.storeSlug || 'Negocio Pro';
            if (sessionNote) sessionNote.textContent = 'Correo confirmado. Continúa al checkout seguro para registrar el pago de Pro.';
            const stage = $('#business-payment-stage');
            if (stage) stage.classList.remove('hidden');
            const continueButton = $('#business-payment-continue');
            if (continueButton) continueButton.disabled = false;
            return;
          }
          if (!result.isRoot && result.planStatus === 'pending_approval') {
            accountForm.classList.add('hidden');
            $('#account-session-status').classList.remove('hidden');
            $('#account-session-name').textContent = result.storeSlug || 'Negocio';
            if (sessionNote) sessionNote.textContent = 'La solicitud está pendiente de revisión de la cuenta maestra. No se realizará un cobro automático.';
            return;
          }
          if (!result.isRoot && result.ecosystemStatus === 'pending') {
            accountForm.classList.add('hidden');
            $('#account-session-status').classList.remove('hidden');
            $('#account-session-name').textContent = result.storeSlug || 'Negocio';
            if (sessionNote) sessionNote.textContent = 'El registro Estándar quedó guardado sin cobro y está pendiente de aprobación de la cuenta maestra.';
            return;
          }
          const next = params.get('next');
          const nextUrl = next ? new URL(next, location.href) : null;
          location.assign(nextUrl?.origin === location.origin ? nextUrl.href : adminHref);
          return;
        }
        sessionStorage.setItem(accountKey, result.token);
        showCustomerProfile(result.profile);
        setAccountSession({ accountType: 'person', profile: result.profile });
        accountForm.classList.add('hidden');
        $('#account-session-name').textContent = result.profile.name;
        $('#account-session-status').classList.remove('hidden');
        note.textContent = '';
      } catch (error) {
        const needsConfirmation = /email not confirmed|correo no confirmado/i.test(error.message);
        note.textContent = needsConfirmation
          ? 'Tu correo aún no está confirmado. Revisa bandeja de entrada y Spam, o solicita un nuevo enlace.'
          : error.message;
        $('#account-resend-confirmation')?.classList.toggle('hidden', !needsConfirmation);
      } finally {
        submit.disabled = false;
      }
    });
    $('#account-resend-confirmation')?.addEventListener('click', async () => {
      const email = accountForm.elements.email.value.trim();
      const note = $('#account-auth-note');
      if (!email) {
        note.textContent = 'Escribe tu correo para reenviar la confirmación.';
        return;
      }
      note.textContent = 'Reenviando confirmación…';
      try {
        await postAction({ action: 'resendConfirmation', email });
        note.textContent = 'Correo de confirmación reenviado. Revisa bandeja de entrada y Spam.';
      } catch (error) {
        note.textContent = error.message;
      }
    });
  }

  const businessToken = sessionStorage.getItem(businessTokenKey);
  const storedToken = sessionStorage.getItem(accountKey);
  if (businessToken) {
    postAction({ action: 'resolveAccountContext', token: businessToken })
      .then(result => {
        if (result.accountType !== 'business') throw new Error('La sesión no pertenece a una cuenta de Negocio.');
        setAccountSession({
          accountType: 'business',
          isRoot: result.isRoot === true,
          storeSlug: result.storeSlug || '',
          planStatus: result.planStatus,
          requestedPlan: result.requestedPlan
        });
        return uploadPendingManualQrVoucher(businessToken, result.storeSlug || '', result.email || '')
          .catch(error => {
            const note = $('#account-auth-note');
            if (note) note.textContent = `Sesión válida; el comprobante sigue conservado y no pudo subirse todavía: ${error.message}`;
            console.warn('No se pudo completar la carga privada del comprobante QR.', error);
          })
          .then(() => {
            if (result.isRoot) return;
            const sessionNote = $('#account-session-note');
            if (result.planStatus === 'pending_payment' && result.requestedPlan === 'pro') {
              accountForm.classList.add('hidden');
              $('#account-session-status').classList.remove('hidden');
              $('#account-session-name').textContent = result.storeSlug || 'Negocio Pro';
              if (sessionNote) sessionNote.textContent = 'Continúa al checkout seguro para registrar el pago de Pro.';
              $('#business-payment-stage')?.classList.remove('hidden');
              $('#business-payment-continue').disabled = false;
            } else if (result.planStatus === 'pending_approval') {
              accountForm.classList.add('hidden');
              $('#account-session-status').classList.remove('hidden');
              $('#account-session-name').textContent = result.storeSlug || 'Negocio';
              if (sessionNote) sessionNote.textContent = 'La solicitud está pendiente de revisión de la cuenta maestra. No se realizará un cobro automático.';
            } else if (result.ecosystemStatus === 'pending') {
              accountForm.classList.add('hidden');
              $('#account-session-status').classList.remove('hidden');
              $('#account-session-name').textContent = result.storeSlug || 'Negocio';
              if (sessionNote) sessionNote.textContent = 'El registro Estándar quedó guardado sin cobro y está pendiente de aprobación de la cuenta maestra.';
            }
          });
      })
      .catch(error => {
        sessionStorage.removeItem(businessTokenKey);
        console.warn('No se pudo restaurar la sesión de negocio.', error);
      })
      .finally(() => resolveSessionReady());
  } else if (storedToken) {
    postAction({ action: 'customerSession', token: storedToken, storeSlug })
      .then(result => {
        showCustomerProfile(result.profile);
        setAccountSession({ accountType: 'person', profile: result.profile });
        accountForm.classList.add('hidden');
        $('#account-session-name').textContent = result.profile.name;
        $('#account-session-status').classList.remove('hidden');
      })
      .catch(error => {
        sessionStorage.removeItem(accountKey);
        console.warn('No se pudo restaurar la sesión de cliente.', error);
      })
      .finally(() => resolveSessionReady());
  } else {
    resolveSessionReady();
  }

  setAudience(audience);
  const recoveryParams = new URLSearchParams(location.hash.startsWith('#') ? location.hash.slice(1) : location.hash);
  if (recoveryParams.get('type') === 'recovery') {
    recoveryToken = recoveryParams.get('access_token') || '';
    if (recoveryToken) {
      accountForm?.classList.add('hidden');
      $('#account-session-status')?.classList.add('hidden');
      $('#account-password-recovery')?.classList.remove('hidden');
      document.body.classList.add('entry-auth-active');
      document.documentElement.dataset.entryMode = 'login';
      const resetForm = $('#account-password-recovery-form');
      resetForm?.addEventListener('submit', async event => {
        event.preventDefault();
        const password = resetForm.elements.password.value;
        const confirmation = resetForm.elements.confirmation.value;
        const note = $('#account-password-recovery-note');
        if (password.length < 12) {
          note.textContent = 'La contraseña debe tener al menos 12 caracteres.';
          return;
        }
        if (password !== confirmation) {
          note.textContent = 'Las contraseñas no coinciden.';
          return;
        }
        const submit = resetForm.querySelector('button[type="submit"]');
        submit.disabled = true;
        note.textContent = 'Guardando contraseña…';
        try {
          await postAction({ action: 'updatePassword', token: recoveryToken, password });
          recoveryToken = '';
          history.replaceState(null, '', `${location.pathname}${location.search}`);
          $('#account-password-recovery')?.classList.add('hidden');
          accountForm?.classList.remove('hidden');
          $('#account-auth-note').textContent = 'Contraseña actualizada. Ya puedes iniciar sesión.';
          note.textContent = 'Contraseña actualizada. Ya puedes iniciar sesión.';
          setAuthMode('login');
        } catch (error) {
          note.textContent = error.message;
        } finally {
          submit.disabled = false;
        }
      });
    }
  }
  if (accountForm) {
    const requestedAccess = params.get('acceso');
    if (requestedAccess === 'login' || requestedAccess === 'registro') {
      openAccount(requestedAccess === 'registro' ? 'register' : 'login');
      const redirectNotice = params.get('nota');
      if (redirectNotice && requestedAccess === 'login') {
        $('#account-auth-note').textContent = `No se pudo abrir el panel: ${redirectNotice.slice(0, 600)}`;
      }
    }
  }
  return { setAudience, getAudience: () => audience, openAccount, setAccountSession, sessionReady };
}
