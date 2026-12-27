import { postAction } from './api.js';

function $(selector) { return document.querySelector(selector); }

export function initAudienceUI({ storeSlug, adminHref, homeHref, defaultAudience = 'personas' }) {
  const params = new URLSearchParams(location.search);
  const audienceKey = `ntw-audience-v1:${storeSlug}`;
  const accountKey = `ntw-person-session-v1:${storeSlug}`;
  let audience = params.get('audiencia') === 'negocios'
    ? 'negocios'
    : params.get('audiencia') === 'personas'
      ? 'personas'
      : sessionStorage.getItem(audienceKey) || defaultAudience;

  function setAudience(value) {
    audience = value === 'negocios' ? 'negocios' : 'personas';
    document.documentElement.dataset.audience = audience;
    sessionStorage.setItem(audienceKey, audience);
    document.querySelectorAll('[data-audience-mode]').forEach(button => {
      const selected = button.dataset.audienceMode === audience;
      button.classList.toggle('selected', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
    document.querySelectorAll('[data-business-only]').forEach(node => {
      node.classList.toggle('hidden', audience !== 'negocios');
    });
    document.querySelectorAll('[data-account-action]').forEach(node => {
      const action = node.dataset.accountAction === 'register' ? 'registro' : 'login';
      const destination = audience === 'negocios'
        ? `${adminHref}${action === 'registro' ? '?registro=negocio' : ''}`
        : `${homeHref}?acceso=${action}&audiencia=personas&tienda=${encodeURIComponent(storeSlug)}`;
      if (node instanceof HTMLAnchorElement) node.href = destination;
    });
  }

  function showCustomerProfile(profile) {
    document.querySelectorAll('[data-account-action="login"]').forEach(node => {
      node.textContent = `Hola, ${profile.name}`;
      node.setAttribute('aria-label', `Cuenta de ${profile.name}`);
    });
    window.dispatchEvent(new CustomEvent('ntw:customer-auth', { detail: profile }));
  }

  function setAuthMode(mode) {
    const register = mode === 'register';
    const form = $('#account-auth-form');
    if (!form) return;
    form.dataset.mode = register ? 'register' : 'login';
    $('#account-dialog-title').textContent = register ? 'Crea tu cuenta de cliente' : 'Inicia sesión';
    $('#account-submit').textContent = register ? 'Crear cuenta' : 'Iniciar sesión';
    document.querySelectorAll('[data-auth-mode]').forEach(button => {
      const selected = button.dataset.authMode === (register ? 'register' : 'login');
      button.classList.toggle('selected', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
    document.querySelectorAll('[data-account-register-only]').forEach(node => node.classList.toggle('hidden', !register));
    form.elements.name.required = register;
    form.elements.phone.required = false;
    form.elements.consentAccepted.required = register;
    document.querySelectorAll('[data-account-consent]').forEach(node => node.classList.toggle('hidden', !register));
    form.elements.password.autocomplete = register ? 'new-password' : 'current-password';
    $('#account-auth-note').textContent = '';
  }

  function openAccount(mode = 'login') {
    const dialog = $('#account-dialog');
    if (!dialog) return;
    setAuthMode(mode);
    dialog.showModal();
    dialog.querySelector('[name="email"]').focus();
  }

  document.querySelectorAll('[data-audience-mode]').forEach(button => {
    button.addEventListener('click', () => setAudience(button.dataset.audienceMode));
  });

  const accountForm = $('#account-auth-form');
  if (accountForm) {
    document.querySelectorAll('[data-account-action]').forEach(button => {
      button.addEventListener('click', event => {
        if (audience === 'negocios') {
          if (!(button instanceof HTMLAnchorElement)) {
            event.preventDefault();
            location.assign(`${adminHref}${button.dataset.accountAction === 'register' ? '?registro=negocio' : ''}`);
          }
          return;
        }
        event.preventDefault();
        openAccount(button.dataset.accountAction === 'register' ? 'register' : 'login');
      });
    });
    document.querySelectorAll('[data-auth-mode]').forEach(button => {
      button.addEventListener('click', () => setAuthMode(button.dataset.authMode));
    });
    document.querySelectorAll('[data-close-account]').forEach(button => {
      button.addEventListener('click', () => $('#account-dialog').close());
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
          redirectTo: new URL(adminHref, location.href).href
        });
        note.textContent = 'Si el correo tiene una cuenta, recibirás instrucciones para recuperar el acceso.';
      } catch (error) {
        note.textContent = error.message;
      }
    });
    $('#account-logout').addEventListener('click', async () => {
      const token = sessionStorage.getItem(accountKey);
      if (token) {
        try {
          await postAction({ action: 'logout', token });
        } catch (error) {
          $('#account-auth-note').textContent = `No se pudo cerrar la sesión en el servidor: ${error.message}`;
          return;
        }
      }
      sessionStorage.removeItem(accountKey);
      $('#account-session-status').classList.add('hidden');
      accountForm.classList.remove('hidden');
      document.querySelectorAll('[data-account-action="login"]').forEach(node => {
        node.textContent = 'Iniciar sesión';
        node.removeAttribute('aria-label');
      });
      $('#account-dialog').close();
      window.dispatchEvent(new CustomEvent('ntw:customer-logout'));
    });
    accountForm.addEventListener('submit', async event => {
      event.preventDefault();
      const submit = $('#account-submit');
      const mode = accountForm.dataset.mode || 'login';
      const note = $('#account-auth-note');
      if (mode === 'register' && !accountForm.elements.consentAccepted.checked) {
        note.textContent = 'Acepta términos y aviso de privacidad para crear la cuenta.';
        return;
      }
      const request = mode === 'register'
        ? {
          action: 'registerCustomer',
          storeSlug,
          name: accountForm.elements.name.value.trim(),
          phone: accountForm.elements.phone.value.trim(),
          consentAccepted: accountForm.elements.consentAccepted.checked,
          email: accountForm.elements.email.value.trim(),
          password: accountForm.elements.password.value
        }
        : {
          action: 'customerLogin',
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
        sessionStorage.setItem(accountKey, result.token);
        showCustomerProfile(result.profile);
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

  const storedToken = sessionStorage.getItem(accountKey);
  if (storedToken && accountForm) {
    postAction({ action: 'customerSession', token: storedToken, storeSlug })
      .then(result => {
        showCustomerProfile(result.profile);
        accountForm.classList.add('hidden');
        $('#account-session-name').textContent = result.profile.name;
        $('#account-session-status').classList.remove('hidden');
      })
      .catch(error => {
        sessionStorage.removeItem(accountKey);
        $('#account-auth-note').textContent = `La sesión de cliente venció. Inicia sesión nuevamente.`;
        console.warn('No se pudo restaurar la sesión de cliente.', error);
      });
  }

  setAudience(audience);
  if (accountForm) {
    const requestedAccess = params.get('acceso');
    if (requestedAccess === 'login' || requestedAccess === 'registro') {
      setAudience('personas');
      openAccount(requestedAccess === 'registro' ? 'register' : 'login');
    }
  }
  return { setAudience, getAudience: () => audience, openAccount };
}
