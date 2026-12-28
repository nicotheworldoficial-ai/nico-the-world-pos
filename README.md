# Nico the World · Tienda, catálogo y POS sobre Supabase

Aplicación web estática, responsive y multi-tenant. El frontend se publica en GitHub Pages y usa Supabase para Auth, PostgreSQL, RLS y Storage.

Google Sheets y Apps Script ya no son el motor activo; cualquier copia heredada se conserva únicamente como respaldo histórico archivado.

## Accesos

- Tienda: https://nicotheworldoficial-ai.github.io/nico-the-world-pos/
- Catálogo: https://nicotheworldoficial-ai.github.io/nico-the-world-pos/catalogo/
- Admin/POS: https://nicotheworldoficial-ai.github.io/nico-the-world-pos/admin/

## Arquitectura

- `assets/js/api.js`: único adaptador de datos. No usa Apps Script, JSONP ni fallback local.
- `assets/js/supabase-config.js`: URL pública del proyecto y publishable key. No contiene service_role.
- `supabase/schema.sql`: esquema base multi-tenant.
- `supabase/migrations/20261226000000_harden_multi_tenant.sql`: migración idempotente de endurecimiento.
- `supabase/migrations/20261226020000_store_branding_layout.sql`: columnas públicas de marca y catálogo.
- `supabase/migrations/20261226030000_security_crm_quotes.sql`: hardening, leads y cotizaciones aislados.
- `supabase/migrations/20261226040000_store_promotions.sql`: promociones independientes y Storage `store-media`.
- `supabase/migrations/20261226050000_store_deliveries.sql`: zonas, domiciliarios, pedidos y seguimiento.
- `supabase/migrations/20261228104446_store_pickup_profile_customer_tracking.sql`: sedes, perfil comercial, checkout con ubicación, pagos y tracking por pedido.
- `supabase/migrations/20261228132000_store_commercial_modes_promotions_purchases.sql`: modalidades comerciales, precios por caja, snapshots, compras y validación de cotizaciones.
- `supabase/migrations/20261228140000_product_metadata_print_pwa.sql`: atributos multi-rubro por producto, garantía congelada en líneas de venta y catálogo público sin campos internos.
- `supabase/migrations/20261228150000_location_inventory_pos_payments.sql`: inventario/kardex por sede, caja y venta vinculadas a sede, traslados, pagos manuales y próximos ingresos.
- `supabase/migrations/20261228160000_public_upcoming_rpc_permissions.sql`: permisos explícitos de lectura pública para la RPC segura de próximos ingresos.
- `supabase/migrations/20261228170000_qualify_pickup_point_default_flag.sql`: corrige el guardado de sedes calificando la columna del indicador predeterminado.
- `supabase/`: tablas `stores`, `store_members`, `products`, `customers`, `cash_sessions`, `sales`, `sale_items`, `payments` e `inventory_movements`.
- `service-worker.js` y `assets/js/pwa.js`: instalación PWA y caché limitada a recursos estáticos; Auth y API de Supabase nunca se cachean.
- `docs/hardware-bridge.md`: requisitos de seguridad y operación para una futura integración con puente local ESC/POS.
- `domicilios/`: acceso móvil para cuentas de domiciliarios vinculadas por el administrador.
- `seguimiento/`: consulta pública por código, sin dirección ni teléfono del cliente.
- `public.get_public_catalog(text)`: RPC pública controlada sin costo proveedor.
- `public.public_catalog`: vista `security_invoker=true`, sin permisos públicos directos.

## Seguridad

- RLS por `store_id` y membresía `owner/admin/staff`.
- `supplier_cost` solo queda disponible en consultas privadas autenticadas.
- `get_public_catalog` publica únicamente catálogo activo, configuración pública y cobro manual.
- `handle_new_user` crea tienda y owner automáticamente sin mezclar tenants.
- `register_sale_atomic` valida stock, registra venta/items/movimientos y descuenta inventario en una transacción.
- `product-images` usa ruta `<store_id>/<archivo>` y políticas de membresía.
- Las promociones usan una tabla y precios independientes; no alteran los precios del catálogo.
- Las cotizaciones y entregas quedan aisladas por `store_id`; el tracking público devuelve solo estado, zona y ubicación compartida del domiciliario.

## Operación local

```powershell
python -m http.server 8770 --bind 127.0.0.1
```

Abrir `http://127.0.0.1:8770/`, `/catalogo/` y `/admin/`.

## Despliegue GitHub Pages

El repositorio `nicotheworldoficial-ai/nico-the-world-pos` publica desde `origin/main`. El flujo normal es commit, push y verificar GitHub Pages.

No subir `CREDENCIALES_*.txt`, claves service_role, contraseñas ni archivos de backup. El `.gitignore` excluye credenciales y `backups/`.

## Pruebas mínimas

1. Login owner de `nico-the-world`.
2. Crear/editar producto y subir imagen.
3. Abrir caja, registrar venta y comprobar stock/movimiento.
4. Crear cuenta de prueba y comprobar que no ve datos de Nico the World.
5. Consultar `get_public_catalog` y confirmar ausencia de `supplier_cost`.
6. Revisar tienda, catálogo y panel en móvil y escritorio.

## Migraciones de promociones y domicilios

Aplicar en Supabase en este orden: `20261226020000`, `20261226030000`, `20261226040000` y `20261226050000`. No publicar el frontend que depende de esas RPC/tablas hasta confirmar que todas quedaron aplicadas y probar las rutas de tienda, panel, catálogo, domicilios y seguimiento. Los archivos `CREDENCIALES_*.txt`, `backups/` y `.clasp*` no forman parte del proyecto publicable.

La migración `20261228104446_store_pickup_profile_customer_tracking.sql` agrega sedes asociadas a cada tienda, perfil comercial, checkout con ubicación/WhatsApp, pedidos visibles solo para la cuenta cliente autenticada y eventos de seguimiento. Ejecutarla en Supabase Studio → SQL Editor antes de usar las nuevas vistas de perfil, sedes y pedidos; las tablas privadas no permiten escrituras directas desde roles cliente. GitHub Pages se actualiza al hacer push y no se requiere redesplegar una Edge Function para estos cambios.

Para habilitar un domiciliario, genera y comparte su invitación desde `/admin/` → Domicilios. El panel del repartidor y el seguimiento siguen limitados a la tienda y pedido vinculados; el cliente solo ve ubicación reciente del repartidor asignado mientras su pedido está en camino.

La migración `20261228132000_store_commercial_modes_promotions_purchases.sql` agrega toggles independientes de venta al detal y por cajas, precios regulares separados de escalas promocionales, registro de compras por empaque y snapshots contables. Ejecutarla en Supabase Studio → SQL Editor después de las migraciones anteriores y antes de publicar el frontend correspondiente. Las cotizaciones conservan sus datos contables para el panel privado; las respuestas de cotización, entrega y catálogo público no incluyen costo ni ganancia interna.

La migración `20261228140000_product_metadata_print_pwa.sql` agrega barcode único por tienda, garantía, puffs/capacidad, volumen, lote y serial/IMEI. El serial permanece privado; el catálogo solo expone atributos comerciales permitidos. Ejecutarla en Supabase Studio → SQL Editor antes de usar los campos nuevos del formulario. También amplía el contrato de `get_public_catalog`; no requiere desplegar Edge Functions.

La PWA conserva únicamente archivos estáticos del mismo origen y no almacena respuestas de Auth, REST ni Functions. Los recibos pueden usar perfil de 58 mm u 80 mm desde `Mi Recibo`; si la impresora o el navegador ignoran el tamaño de página CSS, seleccionar el rollo correcto en el controlador. `hardware-bridge/` contiene un daemon ESC/POS de red para loopback, allowlist de origen, recibos y apertura explícita de cajón, pruebas automatizadas y script de tarea de inicio. No incluye binario firmado ni adaptador USB/serial; consulta `docs/hardware-bridge.md` y prueba físicamente el modelo antes de operar.

La migración `20261228150000_location_inventory_pos_payments.sql` agrega existencias y kardex por sede con backfill idempotente, caja/ventas atadas a sedes, traslados y despacho entre sedes, conciliación de pagos manuales y próximos ingresos. También asigna cada compra por lote a una sede, en vez de asumir la sede principal. Ejecutarla en Supabase Studio → SQL Editor después de `20261228140000_product_metadata_print_pwa.sql` y antes de publicar este frontend. No se modificaron ni se requieren redesplegar Edge Functions.

La migración `20261228180000_cash_register_movements_reconciliation.sql` agrega entradas/retiros de efectivo ligados a una sesión y sede, claves de idempotencia para reintentos, y arqueo calculado en Supabase con ventas en efectivo, gastos pagados en efectivo y movimientos manuales. No registres como movimiento manual un gasto/compra que ya descuenta caja. Aplícala en Supabase Studio → SQL Editor después de `20261228150000_location_inventory_pos_payments.sql` y las correcciones/permisos posteriores `20261228160000_public_upcoming_rpc_permissions.sql` y `20261228170000_qualify_pickup_point_default_flag.sql`, verifica los RPC/RLS antes de publicar este frontend. No requiere desplegar Edge Functions.

La migración `20261228190000_open_cash_session_authorization.sql` valida la membresía de la tienda antes de que el RPC legado de apertura pueda crear una sede predeterminada. Ejecútala después de `20261228180000_cash_register_movements_reconciliation.sql`; no requiere desplegar Edge Functions.

La migración `20261228200000_supplier_mapped_quotes.sql` agrega cotizaciones privadas trazables desde mapeos SKU de tiendas proveedoras vinculadas. Calcula un precio mínimo de venta con el mayorista del proveedor más el recargo, congela snapshots internos con RLS de administrador y no reserva existencias. Por ahora admite cotización desde `parent_supplier_stock`; los proveedores externos requieren una fuente de disponibilidad verificable antes de cotizar. Ejecutarla después de `20261228190000_open_cash_session_authorization.sql`; las cotizaciones quedan disponibles cuando el vínculo mayorista y el stock del proveedor estén vigentes.

Pendientes diferidos, no implementados: integración real de Bold hasta contar con habilitación, documentación y credenciales; facturación electrónica DIAN hasta solicitud formal y proveedor autorizado; y cola offline transaccional hasta definir resolución segura de conflictos e idempotencia. No se simulan esas integraciones ni se almacenan sus credenciales en el frontend.

El inventario también permite preparar e imprimir desde navegador etiquetas de 50 × 30 mm para EAN-13 existentes cuyo dígito de control sea válido; no asigna códigos nuevos ni admite por ahora Code 128/QR. Requiere una impresora de etiquetas y configurar el papel en su controlador; confirma la alineación con el equipo físico antes de impresión masiva.
