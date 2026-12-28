# Impresión POS y puente local opcional

## Impresión web

El POS usa el diálogo de impresión del navegador como ruta predeterminada. En `Mi Recibo` se puede escoger papel de 58 mm u 80 mm; el perfil afecta solo la impresión del comprobante. Para usarlo, conecta la impresora, selecciónala en el diálogo del navegador y configura el tamaño de papel en el controlador.

## Puente ESC/POS

No se incluye ni se despliega un servicio local: una página estática no puede instalar ni abrir por sí sola un servicio en el computador. Si se integra un puente en el futuro, debe ser un programa local que el comerciante instale y autorice. Requisitos mínimos:

- Escuchar exclusivamente en `127.0.0.1`, nunca en una interfaz de red pública.
- Exponer un endpoint de salud y un contrato versionado de impresión con validación de tamaño y contenido.
- Rechazar solicitudes desde orígenes no autorizados y no aceptar órdenes de cajón sin confirmación explícita.
- No recibir contraseñas, tokens Supabase, datos de tarjeta ni comprobantes de pago.
- Permitir el flujo normal de impresión del navegador cuando el puente no esté disponible.

Se requiere una impresora térmica ESC/POS conectada al equipo y un instalador firmado para el sistema operativo objetivo. La impresión desde navegador es compatible sin hardware adicional más allá de la impresora.
