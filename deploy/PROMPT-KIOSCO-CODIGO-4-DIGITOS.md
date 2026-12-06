# Actualizar el kiosco: código manual de cuatro dígitos

La sincronización web → kiosco ya funciona. Modifica este proyecto local para
adoptar el nuevo código manual de 4 dígitos sin romper su importación por
combinación, borrar visitas ni regenerar clientes. Trabaja primero con backup
y pruebas sobre una copia de la base local.

## Lo que cambió en la web

- La identidad sigue siendo `clients.id` (UUID). `clients.token` y el QR NO cambian.
- `clients.member_code`, como `10000027`, permanece sin cambios como dato interno
  heredado. Ya NO se muestra en la tarjeta ni se usa para ingreso manual.
- Se agregó `clients.access_code` TEXT, exactamente 4 dígitos. Ejemplo: `0427`.
  En la API se llama `accessCode`. La tarjeta muestra `CÓDIGO 0427`.
- A cada cliente existente se le asigna una sola vez al abrir la base actualizada.
  Los clientes nuevos lo reciben al crearse. Es aleatorio, único y permanente.
  NO es el final del UUID ni los últimos 4 dígitos de `member_code`.
- La web mantiene `sync_access_codes(code TEXT PRIMARY KEY, client_id TEXT UNIQUE)`.
  El código debe cumplir longitud 4 y contener solo dígitos ASCII. El registro
  permanece cuando se elimina al cliente, para que el código no se reutilice.
- La web usa `0000–8999` (9000 asignaciones durante la vida de la instalación).
  `9000–9999` queda reservado para UN kiosco que cree clientes sin internet.
  El generador comprueba disponibilidad y, al agotarse, cancela el alta completa
  con un error claro; nunca duplica códigos ni salta al rango de otra instalación.
- El archivo exportado sigue siendo SQLite, con `sync_manifest.version=2` y
  `mode='merge'`. Incluye la nueva columna y las reservas. Las demás tablas,
  IDs de eventos, fotos y reglas de combinación no cambian.

## Cambios requeridos aquí

1. Inspecciona el código actual. Agrega una migración local para `access_code`
   TEXT y el registro de reservas. No cambies id, token, member_code, membresías,
   pagos, visitas, sellos o historial. No copies triggers desde el SQLite remoto.
2. Acepta explícitamente la versión 2 del formato; rechaza versiones futuras
   desconocidas. Si sigues aceptando versión 1, no borres ni reemplaces códigos
   de 4 dígitos ya asignados y no conviertas el código largo truncándolo.
3. Importa `access_code` emparejando por `clients.id`, con la correspondencia
   persistida existente si ya migraste IDs antiguos. Conserva exactamente el
   valor de la web, incluidos ceros iniciales. No crees una persona nueva por
   agregar este campo ni generes otro código para alguien procedente de la web.
4. Importa todas las reservas `sync_access_codes`, incluidas las de clientes
   eliminados. Exige código único y cliente único. Reimportar el mismo par es
   inocuo. Mismo código para diferente cliente, o diferente código para un cliente
   con código ya asignado, es conflicto: no sobrescribas ni reasignes en silencio.
   Valida todo y aplica de forma transaccional; ante un conflicto revierte.
5. Clientes existentes del kiosco que provienen de la web: hasta recibir la
   exportación v2, muestra «Código pendiente de sincronización». No les generes
   un código independiente. Mantén su QR funcional. Asigna códigos 9000–9999
   únicamente a clientes realmente nuevos creados offline en ESTE kiosco.
   Para clientes antiguos solo locales, ofrece una migración explícita al rango
   del kiosco tras verificar que no sean duplicados de clientes web.
6. En tarjeta, detalle, listado y descarga PNG muestra solo `CÓDIGO <access_code>`
   como identificador manual. Elimina el antiguo ID abreviado y el código largo
   de esos lugares. No cambies el contenido del QR. Las imágenes de tarjetas ya
   enviadas no se actualizan solas: permite generar y descargar tarjetas nuevas.
7. Cambia «Ingresar código»: campo de texto (NO number), teclado numérico,
   longitud máxima 4, validación `^[0-9]{4}$`, búsqueda EXACTA de access_code.
   `0427` es válido y debe conservarse; `427` no lo es. No busques por fragmentos
   de teléfono, UUID, token o member_code. Elimina espacios externos únicamente.
8. Tras identificar al cliente, conserva los controles de vencimiento, deuda,
   suspensión y sesiones. El código identifica al cliente, no reemplaza la
   contraseña del administrador ni elimina las reglas de acceso.
9. Mantén la combinación idempotente de ingresos: cinco locales distintos más
   cinco remotos son diez. Repetir importación sigue dando diez. Agregar el código
   corto no genera ingresos ni cambia los IDs de las actividades.
10. El límite total de cuatro dígitos es 10000 códigos. No reutilices reservas ni
    cambies códigos existentes al agotar un rango. Si hay más kioscos, coordina
    rangos antes de habilitar altas offline; no compartan todos 9000–9999.

## Pruebas necesarias

- Importar v2 asigna el mismo código mostrado en la tarjeta web.
- `0042` se guarda, se muestra y se busca con sus cuatro caracteres.
- Dos clientes no pueden compartir código; conflicto revierte toda la importación.
- Reimportar no cambia códigos ni duplica clientes, visitas o pagos.
- Código largo, UUID, tres dígitos, letras y coincidencias parciales se rechazan.
- Un cliente bloqueado sigue bloqueado tanto por código como por QR.
- El QR original sigue funcionando después de la migración.
- Eliminar un cliente no libera su código; agotar el rango produce un error sin
  dejar un cliente incompleto.
- Importar v1 después de v2 no borra ni modifica los códigos cortos.
- Tarjeta en pantalla y PNG muestran el mismo CÓDIGO de 4 dígitos, sin ID antiguo.

Al terminar, informa qué archivos cambiaste, cómo migraste los datos y qué pruebas
pasaron. No modifiques el VPS, GitHub de la web ni Copetín. Usa un SQLite NUEVO
exportado por la web después de desplegar esta actualización para probar v2.
