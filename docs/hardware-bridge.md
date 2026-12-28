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

El panel cuenta con un cliente de referencia que solo intenta los orígenes fijos `127.0.0.1:8765` y `localhost:8765`, usa `credentials: omit`, limita la espera y solo envía líneas, cantidades y total de venta. Imprimir por el puente es una acción independiente; abrir el cajón exige un botón propio y nunca se ejecuta automáticamente al cobrar. El puente debe implementar `POST /v1/print` y `POST /v1/cash-drawer/open` con CORS/origen validado. Si la impresión del puente falla o no está encendido, se usa el diálogo web configurado a 58/80 mm.

Se requiere una impresora térmica ESC/POS y cajón monedero compatible conectados al equipo, además de un instalador local firmado para el sistema operativo objetivo. El repositorio incluye el cliente web, no el daemon/instalador que accede a los puertos USB/serial; no se puede imprimir ni abrir físicamente el cajón hasta instalar ese componente de confianza.
