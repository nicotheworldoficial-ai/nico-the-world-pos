# Nico the World · Tienda, catálogo y POS

Sistema estático en español para venta al detal y por mayor en Colombia. El frontend se puede alojar gratis y Google Sheets funciona como fuente de datos.

## Accesos de operación NTW

Sitio público publicado en GitHub Pages:

- **Tienda:** https://nicotheworldoficial-ai.github.io/nico-the-world-pos/
- **Admin:** https://nicotheworldoficial-ai.github.io/nico-the-world-pos/admin/
- **Catálogo:** https://nicotheworldoficial-ai.github.io/nico-the-world-pos/catalogo/
- **Privacidad:** https://nicotheworldoficial-ai.github.io/nico-the-world-pos/privacidad.html
- **Términos:** https://nicotheworldoficial-ai.github.io/nico-the-world-pos/terminos.html

La raíz del proyecto operativo es `C:\Users\-\Desktop\catalogo`; los accesos directos `NTW - 01` a `NTW - 05` están allí.

- **Base de datos activa:** [copia nueva LISTA DE PRECIOS NTW](https://docs.google.com/spreadsheets/d/1gv2BpdNTB3j26A3tW7P2q_nnV_90fWf389EueZt_jQQ/edit). El libro anterior no es la fuente conectada.
- **Apps Script:** [editor del backend vinculado](https://script.google.com/u/0/home/projects/1XOAnju7faMuSzFM2CQT8ckbgfSGhu-gyRkPlltP6qBJwRTQlldMxQF9W/edit); [Web App publicada](https://script.google.com/macros/s/AKfycbzAK6o2gG8LJmy_H60v6-CAC_bBpt4kJQUR5NRePjzykOe98hF8CQ_jnrmfLLD4VDOO/exec).
- **POS/Admin local:** `http://127.0.0.1:8770/admin/`.
- **Catálogo local:** `http://127.0.0.1:8770/catalogo/`. Las URL `127.0.0.1` solo abren en este equipo; el frontend aún no está publicado en un dominio público.

Operación en una línea: productos/precios/inventario en `Productos` o POS → Inventario; fotos desde el formulario del producto (se guardan en Drive en `Nico the World - Imágenes`); ventas y créditos en POS → Punto de venta/Cartera; configuración en POS → Configuración.

El backend está publicado, pero el onboarding aún no se ha completado: `ADMIN_SETUP_KEY` y una cuenta administradora son requisitos previos a cargar productos, subir imágenes o registrar ventas. Por tanto, las URL locales requieren que el servidor HTTP esté ejecutándose; el frontend necesita publicarse por separado para obtener un enlace público. La prueba real de venta todavía está pendiente.

## Estructura

```text
Code.gs
index.html
catalogo/
  index.html
admin/
  index.html
assets/
  css/styles.css
  js/config.js
  js/api.js
  js/tienda.js
  js/catalogo.js
  js/admin.js
README.md
```

## Conectar Google Sheets

1. En tu hoja abre **Extensiones → Apps Script**, pega el contenido de `Code.gs` y guarda.
2. Ejecuta `inicializarHojas()` y autoriza. Crea las seis pestañas requeridas (`Productos`, `Ventas`, `Clientes_Credito`, `Abonos`, `Movimientos`, `Configuracion`) sin borrar las pestañas actuales. Si existe una pestaña heredada llamada `VENTAS` con mayúsculas, se conserva su contenido y se renombra `VENTAS_ANTERIORES` (o un nombre libre con sufijo) para dejar disponible `Ventas`. Al migrar `Configuracion`, se añaden las columnas NTW y se vacía el campo de PIN heredado.
3. En **Configuración del proyecto → Propiedades del script**, crea `ADMIN_SETUP_KEY` con una clave aleatoria larga (32 caracteres o más). No la escribas en `Code.gs` ni la compartas. El onboarding la elimina al completarse.
4. Selecciona **Implementar → Nueva implementación → Aplicación web**, con **Ejecutar como: Yo** y acceso **Cualquier usuario**. Autoriza los permisos solicitados y copia la URL `/exec`.
5. Pega esa URL en `assets/js/config.js`, propiedad `apiUrl`, y publica el proyecto estático en Netlify, Vercel o GitHub Pages.
6. Abre `/admin/`, completa el onboarding con la misma clave inicial, registra el correo administrador y crea una contraseña de al menos 12 caracteres. Luego inicia sesión con esos datos.

La autenticación guarda el correo permitido, un salt y un hash iterado HMAC-SHA-256 en Script Properties; no guarda la contraseña en texto plano. La clave inicial se elimina tras el primer registro. El acceso admite Google Sign-In opcional: configura el OAuth Client ID de tipo web y sus orígenes autorizados en Google Cloud, y luego pégalo en **Configuración** del panel. Correo y contraseña siguen disponibles como alternativa.

`Configuracion` conserva las primeras seis columnas antiguas para migrar hojas existentes. `PIN_Admin` se vacía y no se utiliza para autenticar. Las columnas NTW adicionales son `Siglas`, `Correo_Admin`, `Google_Client_ID`, `Tema`, `Layout_Catalogo`, `Color_Primario`, `Color_Acento` y `Onboarding_Completado`.

## Demostración local

Mientras `apiUrl` esté vacío, la aplicación utiliza datos de ejemplo en el `localStorage` del navegador. En `/admin/` se puede registrar un correo y contraseña de prueba (mínimo 12 caracteres); se conserva un hash PBKDF2 local, no la contraseña. Los datos de muestra y los cambios quedan en ese navegador. Configura la URL real para pasar a producción.

Usa un servidor HTTP local para probar (no abras los archivos con `file://`). Ejemplo con Python desde la carpeta del proyecto: `python -m http.server 8000`.

## Módulos

- **Tienda:** solo muestra productos `Activo`, búsqueda, filtros por categoría y marca, variantes, cantidades, carrito y pedido detallado por WhatsApp. Incluye chat flotante con consultas rápidas de mayorista, sabores y envíos.
- **Catálogo:** muestra Mayorista + Sugerido, Detal o disponibilidad; ofrece layouts Tarjetas NTW, Tabla Mayorista e Impresión/PDF. La URL compartida conserva modo y layout; los productos y configuración se actualizan automáticamente cada 30 segundos. Imprimir permite guardar como PDF.
- **POS:** panel con ventas, ganancia, ticket promedio, rotación estimada, stock bajo, cartera por cobrar/vencida y margen bruto; inventario con costos y margen, importación CSV/Excel, ventas, créditos, abonos, movimientos y configuración.
- **Imágenes:** producto admite JPG, PNG, WebP y GIF; el logo requiere PNG. Seleccionar archivo conserva los bytes originales y la transparencia; límite de 2 MB. También se puede pegar una URL. Las cargas se guardan en Drive y se comparten mediante enlace para mostrarlas públicamente.

## Pestañas y encabezados

- `Productos`: `ID_SKU`, `Nombre`, `Marca`, `Categoria`, `Sabores_Variantes`, `Stock`, `Stock_Minimo`, `Imagen_URL`, `Precio_Proveedor`, `Precio_Mayorista`, `Precio_Detal`, `Precio_Sugerido_Reventa`, `Estado`.
- `Ventas`: `ID_Venta`, `Fecha`, `Cliente`, `Telefono`, `Tipo_Venta`, `Metodo_Pago`, `Productos_JSON`, `Total`, `Costo_Total`, `Ganancia_Neta`, `Estado_Pago`.
- `Clientes_Credito`: `ID_Cliente`, `Nombre`, `Telefono`, `Cupo_Credito`, `Saldo_Pendiente`, `Fecha_Limite`, `Notas`.
- `Abonos`: `ID_Abono`, `ID_Cliente`, `Nombre_Cliente`, `Fecha`, `Monto`, `Metodo_Pago`, `Saldo_Restante`.
- `Movimientos`: `Fecha`, `Tipo`, `SKU`, `Producto`, `Cantidad`, `Detalle`.
- `Configuracion`: columnas originales seguidas de `Siglas`, `Correo_Admin`, `Google_Client_ID`, `Tema`, `Layout_Catalogo`, `Color_Primario`, `Color_Acento` y `Onboarding_Completado`.

## Seguridad y privacidad

Apps Script no permite configurar encabezados arbitrarios ni responder `OPTIONS`. Por eso GET usa JSONP y POST usa `text/plain` en modo opaco, seguido de una consulta de estado. Cada POST exige un `requestId` UUID de un solo uso, limita tamaño y tipos de datos y se bloquea contra reenvío. Las sesiones viven en `CacheService` con expiración de seis horas; salir las revoca. Ocho fallos de acceso activan un bloqueo temporal de 15 minutos por correo.

El endpoint público excluye `Precio_Proveedor`, clientes, ventas, abonos y correo administrador. Los datos con costos solo se entregan al panel con sesión vigente. Google Sign-In se verifica en Apps Script contra el OAuth Client ID y el correo autorizado. El endpoint de la aplicación web es accesible para permitir la tienda; limita quién puede editar/desplegar el script y la hoja. Los costos y márgenes son solo internos.

## Referencia visual

El enlace de Canva compartido pide iniciar sesión y no permite ver el diseño en esta sesión. El catálogo queda preparado con tokens de color, tema, layouts y estilos NTW editables. Para reproducir con fidelidad la referencia, comparte una exportación o captura accesible.
