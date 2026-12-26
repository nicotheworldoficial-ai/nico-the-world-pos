# Nico the World · Tienda, catálogo y POS sobre Supabase

Aplicación web estática, responsive y multi-tenant. El frontend se publica en GitHub Pages y usa Supabase para Auth, PostgreSQL, RLS y Storage.

## Accesos

- Tienda: https://nicotheworldoficial-ai.github.io/nico-the-world-pos/
- Catálogo: https://nicotheworldoficial-ai.github.io/nico-the-world-pos/catalogo/
- Admin/POS: https://nicotheworldoficial-ai.github.io/nico-the-world-pos/admin/

## Arquitectura

- `assets/js/api.js`: único adaptador de datos. No usa Apps Script, JSONP ni fallback local.
- `assets/js/supabase-config.js`: URL pública del proyecto y publishable key. No contiene service_role.
- `supabase/schema.sql`: esquema base multi-tenant.
- `supabase/migrations/20261226000000_harden_multi_tenant.sql`: migración idempotente de endurecimiento.
- `supabase/`: tablas `stores`, `store_members`, `products`, `customers`, `cash_sessions`, `sales`, `sale_items`, `payments` e `inventory_movements`.
- `public.get_public_catalog(text)`: RPC pública controlada sin costo proveedor.
- `public.public_catalog`: vista `security_invoker=true`, sin permisos públicos directos.

## Seguridad

- RLS por `store_id` y membresía `owner/admin/staff`.
- `supplier_cost` solo queda disponible en consultas privadas autenticadas.
- `get_public_catalog` publica únicamente catálogo activo, configuración pública y cobro manual.
- `handle_new_user` crea tienda y owner automáticamente sin mezclar tenants.
- `register_sale_atomic` valida stock, registra venta/items/movimientos y descuenta inventario en una transacción.
- `product-images` usa ruta `<store_id>/<archivo>` y políticas de membresía.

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
