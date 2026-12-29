# Vercel + GitHub Pages + Supabase

## Propósito

Mantener GitHub Pages como despliegue público principal y Vercel como entorno de preview/prueba y futuro backend de pagos.

## Configuración de Vercel

1. Importar `nicotheworldoficial-ai/nico-the-world-pos`.
2. Framework preset: `Other`.
3. Build command: `npm run build`.
4. Output directory: `public`.
5. Install command: `npm install`.
6. Branch de producción: `main`.
7. Dominio: `nico-the-world-pos.vercel.app`.

`vercel.json` ya declara rutas estáticas, caché del Service Worker y encabezados de seguridad.

## Variables públicas

Configurar solamente variables públicas en Vercel:

- `SUPABASE_URL`
- `SUPABASE_ANON_KEY` o el publishable key publicado.

No configurar `SUPABASE_SERVICE_ROLE_KEY`, claves privadas de pasarela ni secretos HMAC en variables con prefijo público.

El frontend actual también puede reutilizar `assets/js/supabase-config.js` mientras se separa la configuración de entorno.

## Supabase Auth

Agregar ambos hosts a Authentication → URL Configuration:

- `https://nicotheworldoficial-ai.github.io/nico-the-world-pos/`
- `https://nico-the-world-pos.vercel.app/`

Las redirect URLs deben incluir las rutas necesarias:

- `/admin/`
- `/ingreso/`
- `/perfil/`
- `/catalogo/`

## Pagos Pro

No habilitar cobros desde el navegador con una clave secreta.

Arquitectura recomendada:

1. El usuario elige mensual/anual y confirma.
2. Una Edge Function crea la suscripción/enlace en la pasarela elegida.
3. El frontend recibe únicamente una URL pública de checkout.
4. La pasarela firma el webhook con HMAC/secret del entorno.
5. La Edge Function verifica firma, idempotencia y evento.
6. La base actualiza `plan`, `plan_status`, `trial_ends_at`, `current_period_end`, `grace_until` y el identificador de pasarela.
7. Supabase Realtime o recarga de `/admin/` refleja el estado.

Secretos:

- no están en GitHub Pages ni Vercel frontend;
- se guardan en Supabase Edge Function secrets o variables privadas de Vercel;
- nunca se incluyen en logs, SQL público o archivos `.env` versionados.

## Validación

Comprobar en ambos hosts:

- `/`
- `/ingreso/`
- `/admin/`
- `/domicilios/`
- `/seguimiento/`
- `/catalogo/`

Comprobar también que el Service Worker registra alcance `/` en Vercel y no conserva cachés de GitHub Pages.
