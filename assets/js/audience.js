import { getPlatformSubscriptionSettings, postAction } from './api.js?v=20261228r10';

function $(selector) { return document.querySelector(selector); }

export function initAudienceUI({ storeSlug, adminHref, homeHref, defaultAudience = 'personas' }) {
  const params = new URLSearchParams(location.search);
  const audienceKey = `ntw-audience-v1:${storeSlug}`;
  const accountKey = `ntw-person-session-v1:${storeSlug}`;
  const businessTokenKey = 'ntw-admin-session-v3';
  let audience = defaultAudience === 'negocios' ? 'negocios' : 'personas';
  let registerType = 'person';
  let accountSession = null;

  function updateBusinessPlanUI() {
    const form = $('#account-auth-form');
    if (!form) return;
    const plan = form.elements.requestedPlan?.value || 'standard';
    const billing = $('.business-billing-picker');
    const continueButton = $('#register-business-continue');
    billing?.classList.toggle('hidden', plan !== 'pro');
    continueButton?.classList.toggle('button-lime', plan === 'pro');
    if (continueButton) {
      continueButton.textContent = plan === 'pro'
        ? 'Elegir ciclo y continuar con Pro →'
        : 'Crear negocio con Estándar →';
    }
    document.querySelectorAll('[data-plan-card]').forEach(card => {
      card.classList.toggle('selected', card.dataset.planCard === plan);
    });
  }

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
    document.body.classList.toggle('entry-business-register-active', registerType === 'business');
    const planComparison = $('.entry-plan-comparison');
    planComparison?.classList.toggle('hidden', !registering || registerType !== 'business');
    if (registerType === 'business') {
      updateBusinessPlanUI();
    }
    $('#account-auth-form').elements.name.required = registering && registerType === 'person';
    $('#account-auth-form').elements.consentAccepted.required = registering && registerType === 'person';
  }

  function setAuthMode(mode) {
    const register = mode === 'register';
    const form = $('#account-auth-form');
    if (!form) return;
    if (form.closest('.entry-account-dialog')) {
      document.body.classList.toggle('entry-auth-active', true);
      document.body.classList.toggle('entry-register-active', register);
      document.body.classList.remove('entry-business-register-active');
    }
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
    chooseRegisterType('person');
    form.elements.password.autocomplete = register ? 'new-password' : 'current-password';
    $('#account-auth-note').textContent = '';
  }

  function openAccount(mode = 'login') {
    const dialog = $('#account-dialog');
    if (!dialog) return;
    setAuthMode(mode);
    if (dialog.classList.contains('entry-account-dialog')) {
      document.body.classList.toggle('entry-auth-active', true);
      document.body.classList.toggle('entry-register-active', mode === 'register');
      dialog.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else {
      dialog.showModal();
    }
    dialog.querySelector('[name="email"]')?.focus();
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
    const trial = $('#trial-plan-note');
    if (monthly) monthly.textContent = `${money(settings.monthlyPrice)} / mes`;
    if (annual) annual.textContent = `${money(settings.annualPrice)} / año`;
    if (trial) trial.textContent = `Incluye ${settings.trialDays} días de prueba al vincular un medio de pago.`;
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
    document.querySelectorAll('[name="requestedPlan"]').forEach(radio => {
      radio.addEventListener('change', updateBusinessPlanUI);
    });
    const continueBusinessRegistration = () => {
      const next = new URLSearchParams(location.search).get('next');
      const params = new URLSearchParams({ registro: 'negocio', ecosistema: storeSlug });
      if (next) params.set('next', next);
      const form = $('#account-auth-form');
      const plan = form.elements.requestedPlan?.value || 'standard';
      const businessName = form.elements.businessName?.value.trim() || '';
      const taxIdType = form.elements.taxIdType?.value || 'nit';
      const taxId = form.elements.taxId?.value.trim() || '';
      const businessPhone = form.elements.businessPhone?.value.trim() || '';
      const businessAddress = form.elements.businessAddress?.value.trim() || '';
      const email = form.elements.email?.value.trim() || '';
      const billingCycle = form.elements.billingCycle?.value || 'monthly';
      params.set('plan', plan);
      params.set('billing', billingCycle);
      if (businessName) params.set('negocio', businessName);
      if (taxIdType) params.set('tipo_documento', taxIdType);
      if (taxId) params.set('documento', taxId);
      if (businessPhone) params.set('whatsapp', businessPhone);
      if (businessAddress) params.set('direccion', businessAddress);
      if (email) params.set('email', email);
      if (!businessName || !taxId || !businessPhone || !businessAddress) {
        const note = $('#account-auth-note');
        if (note) note.textContent = 'Completa nombre del negocio, identificación, WhatsApp y dirección de sede.';
        return;
      }
      if (plan === 'pro') {
        document.querySelector('#register-business-continue')?.classList.add('hidden');
        const stage = document.querySelector('#business-payment-stage');
        if (stage) stage.classList.remove('hidden');
        const summary = document.querySelector('#business-payment-summary');
        if (summary) {
          const settings = window.__ntwSubscriptionSettings || { monthlyPrice: 49000, annualPrice: 490000, trialDays: 14 };
          const price = billingCycle === 'annual' ? settings.annualPrice : settings.monthlyPrice;
          const money = new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(price);
          summary.textContent = `${billingCycle === 'annual' ? 'Plan anual' : 'Plan mensual'} Pro · ${money}. Se activa después de confirmar el proveedor de pagos y mantener ${settings.trialDays} días de prueba vinculados.`;
        }
        return;
      }
      location.assign(`${adminHref}?${params}`);
    };
    $('#register-business-continue')?.addEventListener('click', continueBusinessRegistration);
    $('#business-payment-standard')?.addEventListener('click', () => {
      const next = new URLSearchParams(location.search).get('next');
      const params = new URLSearchParams({ registro: 'negocio', ecosistema: storeSlug, plan: 'standard' });
      if (next) params.set('next', next);
      location.assign(`${adminHref}?${params}`);
    });
    document.querySelectorAll('[data-auth-mode]').forEach(button => {
      button.addEventListener('click', () => setAuthMode(button.dataset.authMode));
    });
    document.querySelectorAll('[data-close-account]').forEach(button => {
      button.addEventListener('click', () => {
        const dialog = $('#account-dialog');
        if (dialog.classList.contains('entry-account-dialog')) {
          document.body.classList.remove('entry-auth-active', 'entry-register-active', 'entry-business-register-active');
          const next = new URL(location.href);
          next.searchParams.delete('acceso');
          history.replaceState({}, '', next);
        } else {
          dialog.close();
        }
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
        await postAction({
          action: 'requestPasswordReset',
          email,
          redirectTo: new URL(homeHref, location.href).href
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
      const dialog = $('#account-dialog');
      if (dialog.classList.contains('entry-account-dialog')) {
        document.body.classList.remove('entry-auth-active', 'entry-register-active', 'entry-business-register-active');
      } else {
        dialog.close();
      }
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
          setAccountSession({ accountType: 'business', isRoot: result.isRoot === true, storeSlug: result.storeSlug || '' });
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
        note.textContent = error.message;
      } finally {
        submit.disabled = false;
      }
    });
  }

  const businessToken = sessionStorage.getItem(businessTokenKey);
  const storedToken = sessionStorage.getItem(accountKey);
  if (businessToken) {
    postAction({ action: 'resolveAccountContext', token: businessToken })
      .then(result => {
        if (result.accountType !== 'business') throw new Error('La sesión no pertenece a una cuenta de Negocio.');
        setAccountSession({ accountType: 'business', isRoot: result.isRoot === true, storeSlug: result.storeSlug || '' });
      })
      .catch(error => {
        sessionStorage.removeItem(businessTokenKey);
        console.warn('No se pudo restaurar la sesión de negocio.', error);
      });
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
      });
  }

  setAudience(audience);
  if (accountForm) {
    const requestedAccess = params.get('acceso');
    if (requestedAccess === 'login' || requestedAccess === 'registro') {
      openAccount(requestedAccess === 'registro' ? 'register' : 'login');
    }
  }
  return { setAudience, getAudience: () => audience, openAccount, setAccountSession };
}
