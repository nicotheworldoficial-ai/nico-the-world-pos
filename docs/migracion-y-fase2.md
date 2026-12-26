# NTW: migracion propuesta y Fase 2

Este documento es de diseno. No cambia Code.gs, la hoja, el endpoint ni la tienda.

## Estado observado

- La copia nueva tiene dos fuentes heredadas legibles por CSV: `COSTOS CLIENTE` y `COSTOS NTW`, ambas con 36 filas de productos y sin columna SKU.
- La hoja POS `Productos` conserva el esquema actual de 13 columnas. `Code.gs` entrega `wholesale`, `retail`, `resale` y `cost`; la API publica no incluye `cost`.
- La consolidación actual usa Supabase Auth; no hay dependencia operativa de Apps Script ni `ADMIN_SETUP_KEY`.
- No se ha importado ni editado ningun registro heredado.

## Mapeo candidato

| Productos / concepto | COSTOS CLIENTE | COSTOS NTW | Regla |
|---|---|---|---|
| `Nombre` | `PRODUCTO` | `PRODUCTO` | Coincidir por nombre normalizado y revisar duplicados antes de asignar SKU. |
| `Categoria` | `CATEGORIA` | `CATEGORIA` | Si difieren, detener esa fila para conciliacion. |
| `Descripcion` (columna nueva) | `DESCRIPCION` | — | Agregar al final de `Productos`, no insertar ni mover columnas actuales. |
| `Imagen_URL` | `IMAGEN` | — | Importar solo si es URL directa publica; de otro modo dejar pendiente. |
| `Stock` | `DISPONIBLES X MAYOR` | `INVENTARIO` | Usar `INVENTARIO` solo despues de validar que sea cantidad numerica. No interpretar disponibilidad como cantidad. |
| `Precio_Mayorista` | `UNIDAD AL X MAYOR (CAJA X10)` | `X MAYOR` | Guardar el precio unitario de CLIENTE. En NTW, `X MAYOR` parece total por caja; usarlo solo como control de consistencia. |
| `Precio_Mayorista_Super` (columna nueva) | `UNIDAD AL SUPER MAYORISTA` | `SUPER` | Guardar el precio unitario de CLIENTE. `SUPER` en NTW parece total por caja; usarlo solo como control. |
| `Precio_Detal` | — | `DETAL SUGERIDO` | Precio al detal de la fuente NTW. |
| `Precio_Sugerido_Reventa` | `PRECIO SUGERIDO` | — | Mantener separado de detal y de los niveles mayoristas. |
| Costo interno | — | `EN BRUTO`, `NETO` | Recomiendo `NETO` solo si coincide con el costo efectivamente pagado en factura; conservar `EN BRUTO` en auditoria. |

La lectura actual confirma 36 nombres unicos y coincidentes en las dos fuentes, sin SKU. En `COSTOS CLIENTE`, el precio unitario multiplicado por 10 coincide con el `NETO ...` de caja en 36/36 filas. Ese total de caja coincide con `COSTOS NTW.X MAYOR` y `COSTOS NTW.SUPER` en 33/36 filas por nivel; las otras 3 deben conciliarse. `PRECIO SUGERIDO` y `DETAL SUGERIDO` coinciden en 33/36 filas. El dry-run registra estas discrepancias sin mostrar los montos en el resumen.

Los encabezados `NETO X MAYOR (CAJA X10)` y `NETO SUPER MAYORISTA DE 3 CAJAS EN ADELANTE` representan importes de caja que se conservan para auditoria; no deben sustituir el precio por unidad cobrado por el POS. Ninguno de los dos libros ofrece SKU. Recomiendo un SKU automatico estable `NTW-` + 8 caracteres hexadecimales derivados del nombre normalizado; el dry-run lo muestra como candidato, revisa colisiones y no lo escribe ni lo aprueba. Para el costo, recomiendo `NETO` unicamente si coincide con el valor pagado al proveedor; `EN BRUTO` queda como referencia hasta contrastar una factura.

El mapeo conserva el contrato actual: los campos existentes (`sku`, `name`, `category`, `stock`, `wholesale`, `retail`, `resale`, `cost`) no cambian. `description` y el segundo mayorista se agregarian como campos opcionales, manteniendo las posiciones actuales de columnas y sin exponer costo. El POS actual factura solo con `wholesale` o `retail`; usar el segundo nivel necesita una decision funcional y un cambio posterior aprobado.

Al aprobar la migracion, los cambios minimos serian: anexar `Precio_Mayorista_Super` y `Descripcion` al final de `Productos`; adaptar `Code.gs` para leer/guardar esos campos; adaptar el formulario y la importacion en `admin/index.html` y `assets/js/admin.js`; y anadir propiedades opcionales a los datos demo en `assets/js/api.js`. Mantener intactos `wholesale`, `retail`, `resale` y `cost`. `assets/js/tienda.js` y `assets/js/catalogo.js` solo cambiarian si se decide mostrar la descripcion o el segundo precio publicamente; `Precio_Proveedor` nunca se agrega a la respuesta publica.

## Dry-run

`tools/migration_dry_run.py` lee las dos pestañas por CSV, normaliza nombres, calcula coincidencias, duplicados, filas sin pareja y conflictos de categoria/precios; tambien propone SKU estables sin aprobarlos. El resultado actual encuentra 36/36 nombres emparejados, pero ninguna fila lista para importar: faltan aprobar los SKU, confirmar el costo proveedor y resolver las 3 discrepancias por nivel y las 3 de precio sugerido. Solo imprime un resumen; nunca envia POST ni escribe en la hoja.

```powershell
python .\tools\migration_dry_run.py
```

Para guardar un informe local detallado (incluye precios y valores heredados internos), usa una ruta local y no compartas ese JSON:

```powershell
python .\tools\migration_dry_run.py --preview-json .\migration-preview.local.json
```

No ejecutar una importacion en lote hasta revisar el informe, decidir el costo, confirmar SKU y resolver todos los conflictos.

## Fase 2: checklist de diseno, no implementado

### Aislamiento por negocio

- [ ] Preferir un Spreadsheet separado por tenant y un registro central privado `Tenants` que asocie `tenantId`, slug, `spreadsheetId`, estado y plan.
- [ ] Resolver el tenant en servidor desde el slug publico; nunca aceptar un `spreadsheetId` arbitrario enviado por el navegador. Ligar el tenant del admin al token de sesion del servidor.
- [ ] Dar al propietario del proyecto acceso explicito a cada hoja tenant. Mantener el libro NTW como primer tenant y no migrar ni compartir el libro anterior.
- [ ] Separar la hoja central de control de las seis pestañas operativas de cada tenant, con backup y procedimiento de baja/exportacion.

### Usuarios y roles

- [ ] Agregar registro `Usuarios` ligado a `tenantId`, correo normalizado, rol y estado.
- [ ] Definir `owner`, `admin` y `staff`; comprobar cada permiso en `Code.gs`, no solo ocultar botones.
- [ ] Ligar sesiones a tenant, usuario, rol y version de credenciales; revocar al desactivar usuario o tenant.

### Planes y comprobantes

- [ ] Crear el registro central `Planes` para Gratis y Membresia mensual/anual, con limites y funciones habilitadas.
- [ ] Crear `Suscripciones` con tenant, plan, periodo, inicio, vencimiento, estado, referencia privada del comprobante y auditoria de quien verifico.
- [ ] Implementar primero el flujo manual: comprobante a Drive privado, revision humana y activacion. Nunca habilitar un plan pagado desde un dato del cliente.
- [ ] Acordar limites de productos, usuarios, ventas mensuales y almacenamiento, incluidos los valores del plan Gratis.

### Validacion en servidor

- [ ] En `Code.gs`, resolver tenant y comprobar estado/plan en cada escritura; revisar limites dentro del mismo lock que protege la mutacion.
- [ ] Definir comportamiento al vencer: lectura publica, POS en solo lectura o bloqueo; avisar antes y mantener exportacion de datos.
- [ ] No exponer secretos, recibos ni propiedades de tenant en respuestas publicas.
- [ ] Agregar pruebas de aislamiento entre dos hojas y de vencimiento/limites antes de desplegar.

### Cierre de la transición

Las tareas antiguas de Apps Script/Sheets de esta guía son referencia histórica y no forman parte del backend operativo actual. Supabase es la única fuente de datos activa; aplicar primero las migraciones documentadas antes de publicar cambios que dependan de ellas.

## Fase de base de datos: diseño entregado

El archivo local `supabase/schema.sql` contiene una propuesta inicial, lista para revisar antes de ejecutar.

- Tablas: `stores`, `store_members`, `products`, `sales`, `sale_items`, `customers`, `payments`, `inventory_movements` y `cash_sessions`.
- Roles: `owner`, `admin` y `staff`, ligados a `tenant_id/store_id`.
- RLS en todas las tablas operativas.
- Vista `public_catalog` solo para catálogo público: tienda activa, producto activo y precios públicos; no incluye costo proveedor, clientes, ventas, abonos, movimientos ni correo.
- Trigger `on_auth_user_created`: crea una tienda nueva y asigna al usuario el rol `owner` sin seleccionar una cuenta específica.
- RPC `register_sale_atomic`: valida membresía y plan activo, bloquea producto por venta, descuenta stock, registra movimientos, guarda venta y actualiza saldo de crédito dentro de una sola transacción.

`schema.sql` y la migración idempotente se aplicaron al proyecto Supabase actual. No se modificaron hojas históricas.

### Storage de imágenes

Checklist antes de ejecutar el esquema o cargar imágenes:

- [ ] Crear el bucket publico `product-images`, si no existe.
- [ ] Guardar objetos con ruta `<store_id>/<archivo>`.
- [ ] Permitir lectura pública del catálogo.
- [ ] Permitir carga/edición/borrado solo a usuarios miembros del tenant correspondiente.
- [ ] Limitar tipos a JPG, PNG, WebP y GIF.
- [ ] Limitar tamaño de producto a 2 MB y logo a 1 MB o menos.
- [ ] No publicar imágenes privadas de clientes, comprobantes ni recibos en este bucket.
- [ ] Conservar nombres originales solo si son seguros; preferir UUID y extensión validada.

El esquema incluye las políticas básicas de Storage, pero el bucket debe existir en el proyecto Supabase antes de intentar cargar archivos.

### Registro inicial de Nico the World

No importar automáticamente el sheet anterior. Antes de crear el registro inicial:

- [ ] Tener listo el nombre publico, slug, WhatsApp `3212325713`, moneda `COP`, logo publico y colores.
- [ ] Crear el usuario propietario real en Supabase Auth.
- [ ] Permitir que el trigger cree `stores` y `store_members`; revisar la tienda creada y ajustar el slug si el usuario requiere uno legible.
- [ ] Importar primero los productos desde un preview seco aprobado.
- [ ] Separar costo proveedor interno de precios mayorista/detal/sugerido.
- [ ] Asignar SKU aprobados sin colisiones.
- [ ] Verificar que `supplier_cost` nunca se exponga en `public_catalog`.
- [ ] Ejecutar una venta de prueba en el tenant NTW y revertirla o marcarla claramente como QA.

### Exportacion CSV/XLSX por tienda

- [ ] Exportar productos con costo proveedor solo para owner/admin autenticado.
- [ ] Exportar ventas y movimientos con filtro obligatorio por `store_id`.
- [ ] Exportar clientes y abonos solo para owner/admin; no incluir en el catálogo publico.
- [ ] Generar archivos desde el servidor con nombre `<slug>-inventario-YYYY-MM-DD.xlsx`.
- [ ] Registrar cada exportacion en auditoría antes de entregar el archivo.
- [ ] Probar una exportacion vacia y una con datos sin mezclar tenants.

### Corte entre Sheets y Supabase

- [ ] Congelar la hoja actual y exportar un backup local.
- [ ] Ejecutar dry-run de productos, clientes y stock.
- [ ] Crear ambos sistemas en paralelo durante la migracion.
- [x] Retirar Apps Script como fallback después de completar el ciclo de venta real.
- [x] Eliminar `assets/js/config.js` y dejar Supabase como único adaptador.
- [ ] Verificar que el dominio publico siga funcionando en tienda, catálogo y admin.
- [ ] Eliminar dependencias de Sheets solo despues de que el POS pruebe stock, ventas, movimientos y abonos en Supabase.

## Consolidación Supabase aplicada

- El frontend operativo usa solo `assets/js/api.js` + `assets/js/supabase-config.js`.
- `supabase/schema.sql` y `supabase/migrations/20261226000000_harden_multi_tenant.sql` contienen el esquema y la migración idempotente.
- `public.public_catalog` usa `security_invoker=true`; la lectura pública se realiza por `public.get_public_catalog(text)`, una RPC controlada que no devuelve `supplier_cost`, correos ni datos privados. La migración `20261226010000_limit_public_payment_config.sql` limita además la configuración pública a los datos de pago manual y excluye el identificador de Stripe.
- Los helpers `is_store_*`, `create_store`, `handle_new_user` y `register_sale_atomic` tienen permisos de ejecución restringidos.
- `cash_sessions` tiene políticas SELECT/INSERT/UPDATE/DELETE por membresía y rol.
- Aplicar también la migración `20261226010000_limit_public_payment_config.sql` en Supabase antes de publicar para que la RPC activa deje de devolver la configuración interna de Stripe.

### Storage `product-images`

- Revisar en Supabase Dashboard → Storage → Buckets que `product-images` sea público solo para lectura.
- Confirmar que los objetos siguen la ruta `<store_id>/<archivo>`.
- Mantener políticas de inserción/actualización/borrado solo para miembros del tenant.
- No cargar comprobantes, recibos ni datos privados de clientes en este bucket.
- Revisar el listado público y eliminar objetos antiguos que no correspondan al tenant.

### Leaked Password Protection

- Abrir Supabase Dashboard → Authentication → Policies / Password Protection.
- Activar **Leaked Password Protection** si la opción está disponible en el plan actual.
- En planes que no incluyan el control, el ajuste debe habilitarse mediante el plan correspondiente o queda pendiente como aviso de dashboard.
- No activar ni editar otros controles de Auth fuera del alcance solicitado.
