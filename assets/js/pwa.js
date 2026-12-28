if ('serviceWorker' in navigator && window.isSecureContext) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(new URL('../../service-worker.js', import.meta.url))
      .catch(error => console.error('No se pudo registrar la aplicación instalable:', error));
  }, { once: true });
}
