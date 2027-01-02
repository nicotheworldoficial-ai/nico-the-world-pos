import { initAudienceUI } from './audience.js?v=20270101r53';
import { loadStoreTheme } from './store-theme.js?v=20270101r53';
import { getPublicData } from './api.js?v=20270104r55';

const params = new URLSearchParams(location.search);
const storeSlug = params.get('tienda') || params.get('store') || 'nico-the-world';
const themeReady = loadStoreTheme(storeSlug).catch(error => {
  console.error('No se pudo cargar el tema público de la tienda:', error);
});
const publicDataReady = getPublicData(storeSlug).then(async data => {
  const registrationData = storeSlug.toLowerCase() === 'nico-the-world'
    ? data
    : await getPublicData('nico-the-world');
  const publicContent = registrationData?.config?.publicHomeContent || {};
  const showcase = publicContent.registrationShowcase || {};
  const qr = publicContent.proPaymentQr || '';
  const instructions = publicContent.proPaymentInstructions || '';
  if (qr) {
    const qrImage = document.querySelector('[data-pro-payment-qr]');
    if (qrImage) {
      qrImage.src = qr;
      qrImage.hidden = false;
    }
  }
  if (instructions) {
    const instruction = document.querySelector('[data-pro-payment-instructions]');
    if (instruction) instruction.textContent = instructions;
  }
  const slotClasses = {
    standard: {
      dashboard: 'entry-benefit-dashboard', pos: 'entry-benefit-pos', inventory: 'entry-benefit-stock',
      suppliers: 'entry-benefit-suppliers', crm: 'entry-benefit-crm', promotions: 'entry-benefit-promotions',
      storefront: 'entry-benefit-store', catalog: 'entry-benefit-invoice'
    },
    pro: {
      cash: 'entry-benefit-cash', finances: 'entry-benefit-finances', team: 'entry-benefit-team',
      deliveries: 'entry-benefit-delivery', profile: 'entry-benefit-profile', settings: 'entry-benefit-settings',
      tracking: 'entry-benefit-warranty'
    }
  };
  for (const plan of ['standard', 'pro']) {
    for (const [slot, className] of Object.entries(slotClasses[plan])) {
      const url = showcase[plan]?.[slot];
      if (!url) continue;
      document.querySelectorAll(`.${className}`).forEach(image => {
        image.style.backgroundImage = `url("${url.replaceAll('"', '%22')}")`;
      });
    }
  }
}).catch(error => {
  console.error('No se pudo cargar el contenido público y las imágenes del registro:', error);
});
const audienceUI = initAudienceUI({
  storeSlug,
  adminHref: new URL('../admin/', location.href).href,
  homeHref: new URL('../', location.href).href,
  defaultAudience: 'personas'
});

function waitForCriticalAssets(timeout = 5000) {
  const criticalImages = [...document.querySelectorAll(
    '.entry-header img:not([hidden]), [data-entry-store-logo]:not([hidden])'
  )].filter(image => !image.classList.contains('hidden'));
  const readyForImages = criticalImages.length
    ? Promise.all(criticalImages.map(image => {
        if (image.complete && image.naturalWidth > 0) return Promise.resolve();
        return new Promise(resolve => {
          image.addEventListener('load', resolve, { once: true });
          image.addEventListener('error', resolve, { once: true });
        });
      }))
    : Promise.resolve();
  return Promise.race([
    Promise.all([document.readyState === 'complete'
      ? Promise.resolve()
      : new Promise(resolve => window.addEventListener('load', resolve, { once: true })),
      readyForImages,
      audienceUI.sessionReady,
      themeReady,
      publicDataReady
    ]),
    new Promise(resolve => window.setTimeout(resolve, timeout))
  ]);
}

waitForCriticalAssets().finally(() => window.ntwHideAppLoader?.());

const requestedAccess = params.get('acceso');
if (requestedAccess === 'login' || requestedAccess === 'registro') {
  document.body.classList.add('entry-auth-active');
  document.documentElement.dataset.entryMode = requestedAccess === 'registro' ? 'register' : 'login';
}

document.querySelectorAll('[data-auth-mode]').forEach(button => {
  button.addEventListener('click', () => {
    const mode = button.dataset.authMode === 'register' ? 'registro' : 'login';
    const next = new URL(location.href);
    next.searchParams.set('acceso', mode);
    history.replaceState({}, '', next);
    document.body.classList.add('entry-auth-active');
    document.documentElement.dataset.entryMode = mode;
  });
});

const cancel = document.querySelector('#account-cancel');
cancel?.addEventListener('click', () => {
  document.body.classList.remove('entry-auth-active');
  delete document.documentElement.dataset.entryMode;
  const next = new URL(location.href);
  next.searchParams.delete('acceso');
  history.replaceState({}, '', next);
  document.querySelector('.entry-intro')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
});

const businessBillingPicker = document.querySelector('#business-billing-picker');
const standardShowcase = document.querySelector('#entry-plan-standard');
const proShowcase = document.querySelector('#entry-plan-pro');

function setPaymentMethod(method) {
  const normalized = method === 'virtual' ? 'virtual' : 'manual_qr';
  const proSelected = document.querySelector('[name="requestedPlan"]:checked')?.value === 'pro';
  if (!proSelected) {
    document.querySelector('#business-qr-payment')?.classList.add('hidden');
    return;
  }
  document.querySelector('#business-qr-payment')?.classList.toggle('hidden', normalized !== 'manual_qr');
  document.querySelectorAll('[name="paymentMethod"]').forEach(input => {
    input.closest('label')?.classList.toggle('selected', input.value === normalized);
  });
  if (normalized === 'virtual') {
    document.querySelector('#business-payment-stage')?.classList.add('hidden');
  }
}

document.querySelectorAll('[name="paymentMethod"]').forEach(input => {
  input.addEventListener('change', () => setPaymentMethod(input.value));
});

function setBusinessPlan(plan) {
  const normalized = plan === 'pro' ? 'pro' : 'standard';
  standardShowcase?.classList.toggle('hidden', normalized !== 'standard');
  proShowcase?.classList.toggle('hidden', normalized !== 'pro');
  businessBillingPicker?.classList.toggle('hidden', normalized !== 'pro');
  document.querySelector('#business-payment-method-picker')?.classList.toggle('hidden', normalized !== 'pro');
  setPaymentMethod(document.querySelector('[name="paymentMethod"]:checked')?.value || 'manual_qr');
  const activeTrack = normalized === 'pro'
    ? proShowcase?.querySelector('[data-benefit-track]')
    : standardShowcase?.querySelector('[data-benefit-track]');
  if (activeTrack) {
    const slides = [...activeTrack.querySelectorAll('.entry-benefit-slide')];
    slides.forEach((slide, index) => {
      slide.classList.toggle('active', index === 0);
      slide.setAttribute('aria-hidden', String(index !== 0));
    });
    const counter = activeTrack.parentElement?.querySelector('[data-gallery-counter]');
    if (counter) counter.textContent = `1 / ${slides.length}`;
  }
  document.querySelectorAll('[name="requestedPlan"]').forEach(input => {
    input.closest('label')?.classList.toggle('selected', input.value === normalized);
  });
  document.querySelector('#business-payment-stage')?.classList.add('hidden');
  const continueButton = document.querySelector('#register-business-continue');
  continueButton?.classList.remove('hidden');
  if (continueButton) {
    continueButton.textContent = normalized === 'standard'
      ? 'Completar registro →'
      : 'Continuar con el pago →';
  }
}

document.querySelectorAll('[name="requestedPlan"]').forEach(input => {
  input.addEventListener('change', () => setBusinessPlan(input.value));
});
setBusinessPlan(document.querySelector('[name="requestedPlan"]:checked')?.value || 'standard');

function setupBenefitGallery(track) {
  if (!track) return;
  const slides = [...track.querySelectorAll('.entry-benefit-slide')];
  const nav = track.parentElement?.querySelector('[data-gallery-dots]');
  const wrapper = track.parentElement;
  let index = 0;
  let timer = 0;

  slides.forEach((slide, slideIndex) => {
    const dot = document.createElement('button');
    dot.type = 'button';
    dot.setAttribute('aria-label', `Ver beneficio ${slideIndex + 1}`);
    dot.classList.toggle('active', slideIndex === 0);
    dot.addEventListener('click', () => show(slideIndex));
    nav?.append(dot);
  });

  function show(nextIndex) {
    index = (nextIndex + slides.length) % slides.length;
    const target = slides[index];
    const targetImage = target?.querySelector('.entry-benefit-image');
    const background = targetImage ? getComputedStyle(targetImage).backgroundImage : '';
    const matches = background.match(/url\(["']?(.*?)["']?\)/);
    if (matches?.[1]) {
      const image = new Image();
      image.onload = () => commit(index);
      image.onerror = () => commit(index);
      image.src = matches[1];
      return;
    }
    commit(index);
  }

  function commit(nextIndex) {
    index = (nextIndex + slides.length) % slides.length;
    slides.forEach((slide, slideIndex) => {
      slide.classList.toggle('active', slideIndex === index);
      slide.setAttribute('aria-hidden', String(slideIndex !== index));
    });
    const counter = wrapper?.querySelector('[data-gallery-counter]');
    if (counter) counter.textContent = `${index + 1} / ${slides.length}`;
    wrapper?.querySelectorAll('[data-gallery-dots] button').forEach((dot, dotIndex) => {
      dot.classList.toggle('active', dotIndex === index);
    });
  }

  function restart() {
    clearInterval(timer);
    timer = setInterval(() => show(index + 1), 6000);
  }

  wrapper?.querySelector('[data-gallery-prev]')?.addEventListener('click', () => {
    show(index - 1);
    restart();
  });
  wrapper?.querySelector('[data-gallery-next]')?.addEventListener('click', () => {
    show(index + 1);
    restart();
  });
  track.addEventListener('mouseenter', () => clearInterval(timer));
  track.addEventListener('mouseleave', restart);
  track.addEventListener('focusin', () => clearInterval(timer));
  track.addEventListener('focusout', restart);
  track.addEventListener('touchstart', () => clearInterval(timer), { passive: true });
  track.addEventListener('touchend', restart, { passive: true });
  track.addEventListener('keydown', event => {
    if (event.key === 'ArrowLeft') show(index - 1);
    if (event.key === 'ArrowRight') show(index + 1);
  });
  restart();
}

document.querySelectorAll('[data-benefit-track]').forEach(setupBenefitGallery);
