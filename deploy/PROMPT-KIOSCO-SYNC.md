# Prompt para implementar la recepción en el kiosco Windows

Trabaja en ESTE proyecto del kiosco. La web Monster Gym ya prepara un archivo
`monster-web-<fecha UTC>.sqlite`, que el administrador descarga o comparte desde
Android por Bluetooth. Windows recibe el archivo; el administrador lo selecciona
manualmente en el kiosco. Implementa la importación por combinación descrita aquí.
No reemplaces la base local ni borres los ingresos que el kiosco ya registró.

## Contrato de la web, versión 2

Para actualizar un kiosco que ya sincroniza, empieza por
`PROMPT-KIOSCO-CODIGO-4-DIGITOS.md`. El código manual ahora es `access_code`;
`member_code` se conserva exclusivamente como dato interno heredado.

- Es SQLite real, con una instantánea consistente que incluye datos confirmados
  del WAL. No requiere un archivo `-wal` o `-shm` adicional.
- `sync_manifest` tiene una fila: `version=2`, `export_id` UUID nuevo por archivo,
  `origin_id` UUID estable de la web, `exported_at` ISO UTC, `mode='merge'`.
- Conserva las tablas `clients`, `activities`, `plans`, `memberships`, `payments`,
  `settings`, `store_products`, `cash_receipts` y sus columnas anteriores.
- `clients.access_code` TEXT: código manual de exactamente cuatro dígitos, único
  y permanente. Web: `0000–8999`; un kiosco offline: `9000–9999`. Conserva ceros
  iniciales. `sync_access_codes(code,client_id)` conserva reservas tras eliminar.
  Este valor aparece en la tarjeta y en el ingreso manual, no el UUID ni el código largo.
- `clients.member_code` TEXT: código INTERNO de ocho dígitos, único, estable. La web
  asigna 10000001 a 19999999, sin reutilizar códigos de clientes eliminados.
  `sync_member_codes(code PRIMARY KEY, client_id UNIQUE)` conserva esas reservas.
  `clients.id` y `clients.token` siguen siendo los UUID originales; el QR no cambió.
- `clients.profile_updated_at` ISO UTC: fecha de migración inicial representada
  por `created_at`, luego fecha de edición de nombre, teléfono, foto, suspensión o
  género. No cambia por una visita. No es una revisión de pagos ni membresías.
- `activities.id` es el identificador estable del evento. `visita` y `premio`
  representan UN ingreso cada uno; `registro` NO cuenta como ingreso. Un premio
  reemplaza el tipo de la décima visita, no es una segunda visita.
- `activities.origin_id` identifica el origen; `membership_id` relaciona el
  ingreso con su período. En eventos nuevos de la web siempre se establece.
  En eventos históricos se infiere por fechas y puede quedar NULL: no inventes
  una asociación si hay ambigüedad.
- `sync_legacy_baselines(entity_type,entity_id,missing_visits)` conserva el
  desfase al migrar entre contadores antiguos y eventos disponibles; tipos
  `client` y `membership`. Una entidad nueva sin fila tiene base cero. No son
  eventos nuevos ni se deben sumar otra vez en cada importación.
- `sync_deleted_clients(client_id,deleted_at,member_code)` registra eliminaciones
  realizadas en la web después de esta actualización. La ausencia de un cliente
  en el archivo NO es una orden de eliminación.
- `sync_assets(path PRIMARY KEY,bytes BLOB)` contiene imágenes referenciadas por
  `/uploads/...` (fotos, vouchers, QR de cobro). Fotos guardadas como data URL
  permanecen directamente en `clients.photo`. No se requiere internet para ellas.
- La exportación contiene TODOS los eventos conservados en la base, sin el
  límite de 1000 que tiene `/api/state`. No uses `/api/state` como exportación.

## Implementación requerida

1. Inspecciona el almacenamiento actual y la importación del kiosco. Haz una copia
   de seguridad consistente de su base antes de migrar o importar. Prueba primero
   con copias. Usa lectura SQLite de solo lectura para el archivo recibido.
   Valida encabezado, integridad, versión, relaciones, tipos y límites de tamaño.
   No ejecutes SQL, triggers o scripts provenientes del archivo: lee tablas
   conocidas y escribe con consultas parametrizadas en el esquema local propio.
2. Muestra una vista previa: clientes nuevos/actualizados, ingresos nuevos,
   repetidos, conflictos y eliminaciones. Importa de forma transaccional; ante un
   error revierte. No anuncies éxito ni marques `export_id` aplicado antes del
   commit. Un archivo inválido no debe modificar la base.
3. Empareja clientes por UUID `clients.id`; verifica token y código. Conserva
   UUID, token y código al importar. No emparejes automáticamente por nombre o
   teléfono. Si la versión anterior del kiosco regeneró IDs, solicita resolver
   las correspondencias una sola vez y almacena el mapa. No crees duplicados.
4. Los ingresos nuevos del kiosco necesitan su propio UUID persistido al
   registrarlos, fecha ISO UTC, client_id, membership_id y origin_id LOCAL estable.
   Genera una identidad propia del kiosco: no copies `sync_identity` de la web.
   Migra los eventos locales anteriores una sola vez y conserva sus nuevos IDs.
5. Importa eventos por `activities.id` con restricción UNIQUE. Mismo ID y mismos
   datos: omitir. Mismo ID con cliente/fecha/tipo/membresía diferentes: conflicto,
   no sobrescribir. El nombre descriptivo puede variar al editar un cliente.
   Importar un archivo dos veces, o dos exportaciones que contienen los mismos
   eventos, no agrega ingresos. No dedupliques por día, cliente o fecha: pueden
   existir visitas legítimas distintas. Evita registrar dos veces un mismo intento
   de ingreso local mediante una clave idempotente persistente.
6. Recalcula visitas con la unión de eventos únicos y una base histórica
   reconciliada. NUNCA sumes `clients.visits` de los dos archivos ni sobrescribas
   el contador local con el remoto. Cinco eventos locales distintos y cinco de
   la web deben producir diez. Repetir la importación debe mantener diez.
   Si faltan eventos antiguos o provienen de una copia inicial compartida,
   conserva esa base una sola vez; no sumes dos bases que podrían solaparse.
   Muestra un conflicto de reconciliación cuando no puedas saberlo.
7. Recalcula `last_visit` como máximo de las fechas de ingreso. La web actual
   satura sellos en 10 y `visit_history` guarda solo los primeros sellos, NO el
   historial completo. Conserva esa regla: máximo 10 sellos, sin emitir premios
   nuevos por una reimportación. Calcula `sessions_used` por membership_id, con
   la base histórica reconciliada; no asignes visitas del plan anterior al actual.
8. Guarda la última versión remota aplicada por entidad para una comparación de
   tres versiones (anterior remoto, actual local, nuevo remoto). Aplica cambios
   remotos si no hay edición local conflictiva. Si ambos cambiaron un campo de
   forma diferente, presenta resolución. No uses el reloj como único árbitro:
   el Windows desconectado puede tener una hora incorrecta. No permitas que una
   exportación antigua revierta perfiles, suspensión, planes o renovaciones.
   Para membresías y pagos compara datos e IDs, no `profile_updated_at`.
9. Mantén pagos, membresías y recibos por sus IDs, respetando relaciones. Pagos
   y recibos de caja pueden representar el mismo cobro en vistas distintas: no
   sumes ambas tablas como ingresos nuevos. No revivas un plan anterior como
   actual. Respeta bloqueo por deuda, vencimiento, suspensión y sesiones agotadas.
10. Ante una eliminación remota, pide resolver su efecto; conserva ingresos y
    cobros locales y una marca de eliminación para no resucitar clientes con un
    archivo viejo. No ejecutes DELETE en cascada sobre el historial del kiosco.
11. Extrae imágenes en el directorio de archivos del kiosco, validando rutas,
    tamaño y contenido. Rechaza `..`, rutas absolutas, enlaces y escapes de carpeta.
    Adapta las URLs locales. No copies la configuración interna de secuencias o
    identidad de la web sobre la configuración propia del kiosco.
12. Permite ingresar por `access_code` EXACTO de cuatro dígitos o QR original. No uses
    coincidencias parciales de teléfono/token. Si el kiosco crea clientes offline,
    reserva para ESTE kiosco el rango de acceso 9000..9999 y un registro duradero;
    otro kiosco necesitará una partición coordinada. Nunca asignes 0000..8999.
    Si aún genera `member_code` interno, conserva su rango 20000001..29999999.
    Detecta conflictos y conserva reservas incluso al eliminar clientes.

## Pruebas de aceptación

- 5 ingresos locales + 5 remotos distintos = 10; importar de nuevo sigue en 10.
- Un evento presente en ambos lados cuenta una sola vez.
- Una segunda exportación completa no repite eventos del día anterior.
- Clientes nuevos conservan código y QR; actualizar no cambia sus identificadores.
- Se preservan datos locales ante un archivo antiguo, incompleto o corrupto.
- Conflictos de identidad, ediciones simultáneas y bases históricas se muestran.
- Se mantienen deuda, membresías, sesiones, fotos y vouchers sin internet.
- Eliminación remota no destruye ingresos locales ni reutiliza códigos.
- Un error a mitad de importación revierte todos los cambios.

Al terminar, informa qué cambiaste y qué pruebas ejecutaste. Esta fase es
WEB → KIOSCO. La web todavía no tiene un importador de datos de retorno; no
prometas sincronización bidireccional hasta implementar y probar esa otra fase.

## Activación de la web en el VPS

Estos cambios se activan al desplegar el código actualizado y reiniciar el
servicio existente siguiendo `deploy/README.md`. Antes, realiza un backup SQLite
consistente y de `uploads`. La migración ocurre al abrir la base y conserva los
datos anteriores. No sustituyas la base productiva por el archivo de ejemplo ni
por una base vacía. Este documento no implica que el despliegue ya se realizó.
