# Impresión POS y puente local opcional

## Impresión web

El POS usa el diálogo de impresión del navegador como ruta predeterminada. En `Mi Recibo` se puede escoger papel de 58 mm u 80 mm; el perfil afecta solo la impresión del comprobante. Para usarlo, conecta la impresora, selecciónala en el diálogo del navegador y configura el tamaño de papel en el controlador.

## Puente ESC/POS

El repositorio incluye un daemon Node.js sin dependencias externas en `hardware-bridge/`. Recibe solicitudes solo en `127.0.0.1:8765`; admite impresoras ESC/POS de red configuradas con IPv4 privada y puerto RAW (normalmente `9100`). No usa USB/serial directamente; para impresoras exclusivamente USB hará falta un adaptador firmado específico del sistema operativo.

### Instalación de desarrollo en Windows

1. Instala Node.js LTS desde su distribución oficial y copia `config.example.json` como `config.json` dentro de `hardware-bridge/`.
2. Edita `config.json`: cambia `printer.host` por la IPv4 privada de la impresora, confirma puerto, rollo (`58`/`80`) y pin del cajón (`0`/`1`). Mantén la allowlist con orígenes exactos, sin rutas ni comodines.
3. En PowerShell ejecuta `cd hardware-bridge`, `npm test` y `npm start`. Para registrar una tarea de inicio de sesión del usuario, después de configurar el archivo, ejecuta `.\install.ps1`; requiere Node instalado. El script conserva el `config.json` existente.
4. Comprueba `GET http://127.0.0.1:8765/health` desde el origen permitido. El navegador puede solicitar permiso de acceso a la red local; si se deniega o el puente no responde, el POS conserva la impresión web.

`POST /v1/print` acepta JSON versión 1 con recibo, ancho, folio, total y líneas limitadas; el daemon genera los bytes ESC/POS y no acepta comandos crudos desde el navegador. `POST /v1/cash-drawer/open` requiere `{ "version": 1, "action": "open" }` y solo se invoca desde el botón explícito; nunca se abre automáticamente al cobrar. Ambos POST requieren origen exacto en allowlist, CORS aprobado y el encabezado `X-NTW-Bridge-Request: v1`; no se envían credenciales Supabase, tarjeta ni vouchers. El encabezado/CORS detiene páginas web de otros orígenes, no es una frontera contra otros procesos locales ejecutados por el mismo usuario. El listener nunca se enlaza a `0.0.0.0`.

El cliente hace primero `GET /health` y solo envía una impresión a `127.0.0.1`. Si el puente está apagado o no se puede autorizar, abre automáticamente el diálogo web. Si el daemon ya recibió la orden pero no puede confirmar si el papel salió, no hace una segunda impresión automática: muestra un aviso para verificar la impresora y evitar duplicados.

### Firma y empaquetado antes de producción

El repositorio entrega el código fuente y `install.ps1`, no un binario firmado ni un certificado. Antes de distribuirlo, compila un paquete reproducible con `server.mjs`, `escpos.mjs`, `install.ps1` y `config.example.json`; incluye Node LTS oficial o documenta su instalación, y no empaquetes el `config.json` local. Firma el instalador/script con un certificado de firma de código confiable para los equipos objetivo, verifica la firma tras descargar y publica el hash del paquete. No ejecutes scripts con política de firma desactivada ni distribuyas un certificado privado.

Las pruebas automáticas `npm test` cubren allowlist, contrato de impresión y apertura explícita con transporte simulado. Las pruebas físicas siguen pendientes: alineación real de 58/80 mm, representación de acentos según el modelo, corte, pin y duración del pulso del cajón, recuperación de conexión y fallback web con el daemon apagado. No marques un recibo como impreso hasta probar el modelo y el rollo instalados.

## Escáner para caja

La opción más compatible es un lector USB o Bluetooth configurado como teclado HID (modo *keyboard wedge*) y con sufijo Enter. El POS recibe el SKU/EAN en el campo de búsqueda enfocado y Enter agrega el producto; también permite buscar por nombre y elegirlo en el catálogo. Esto no requiere permisos especiales del navegador.

La cámara es una alternativa, no un requisito: el escáner web depende de `BarcodeDetector`, cámara autorizada y HTTPS. Esa API todavía tiene soporte limitado entre navegadores; si no está disponible, se puede escribir el código o usar el lector HID. [MDN: BarcodeDetector](https://developer.mozilla.org/en-US/docs/Web/API/BarcodeDetector)

No se recomienda hacer obligatorio WebHID, WebUSB o Web Serial: dependen de soporte del navegador, permisos explícitos del usuario y, según la API, contexto seguro. [MDN: WebHID](https://developer.mozilla.org/en-US/docs/Web/API/WebHID_API) · [MDN: WebUSB](https://developer.mozilla.org/en-US/docs/Web/API/WebUSB_API) · [MDN: Web Serial](https://developer.mozilla.org/en-US/docs/Web/API/Web_Serial_API)

## Impresora y cajón

Para apertura física, selecciona una impresora térmica compatible con ESC/POS que tenga salida *cash-drawer kick* y un cajón compatible con esa conexión. La orden se manda al daemon local mediante una acción separada y confirmada; nunca se dispara automáticamente al confirmar una venta. Hasta configurar e instalar un paquete firmado y probarlo con el hardware real, el navegador debe seguir usando su diálogo normal de impresión.

## Equipo anunciado y cobros con datáfono

En publicaciones públicas de Mysinventarios se anuncia un combo con pantalla táctil de 15 pulgadas, mini PC, impresora térmica y cajón monedero; otra publicación anuncia cobros desde POS con Bold Smart Pro, envío del valor de venta al terminal y confirmación del pago antes de registrar la venta. Son descripciones comerciales, no una especificación de compatibilidad ni documentación de API. NTW no tiene actualmente un conector Bold ni un daemon ESC/POS instalado.

Para una caja NTW básica se puede reutilizar un computador con navegador moderno, añadir un lector USB/Bluetooth HID y una impresora térmica 58/80 mm. El cajón debe ser compatible con la salida de apertura de la impresora. La pantalla táctil/mini PC son opciones, no requisitos para ejecutar la web. El panel de inventario imprime etiquetas 50 × 30 mm desde el navegador para códigos EAN-13 existentes con dígito de control válido; no crea códigos nuevos ni imprime Code 128/QR. Se requiere una impresora de etiquetas y un controlador configurado a ese tamaño. La compatibilidad física y la alineación del rollo deben validarse con el modelo real antes de operar en volumen.

No conectar un Bold Smart Pro solo a partir de la publicación de Facebook. Antes de desarrollar se necesitan cuenta de comercio y terminal habilitados, documentación oficial vigente del flujo de integración, credenciales de pruebas/producción y aprobación de Bold sobre el método de conexión. Debe confirmarse cómo se autentica el terminal, cómo se correlaciona una venta, cómo se reciben aprobación/cancelación/timeout y cómo se reconcilian pagos QR/tarjeta. Los secretos no deben ir en el frontend estático; la integración, si el proveedor lo permite, debe residir en un componente servidor autorizado. Mientras esos requisitos no existan, usar los métodos manuales actuales y no marcar el cobro como conciliado sin verificación.
