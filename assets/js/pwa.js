if ('serviceWorker' in navigator && window.isSecureContext) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(new URL('../../service-worker.js', import.meta.url), { scope: '../../' })
      .catch(error => console.error('No se pudo registrar la aplicación instalable:', error));
  }, { once: true });
}
