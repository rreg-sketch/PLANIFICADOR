# Proyecto en marcha · notas para Claude

App de proyectos y tableros para un equipo (Node.js sin framework + PostgreSQL). El dueño es Raúl, escribe en español y no es programador: explícale los cambios en palabras sencillas y en español.

## Lo que no se puede romper

- **Los datos no se pierden nunca.** La base de datos va aparte de la app y cada versión nueva tiene que funcionar con los datos que ya existen.
- **`MIGRATIONS` en `lib/store.js` solo crece.** Para cambiar la estructura, añade una entrada al final. No modifiques ni borres las anteriores, y ninguna puede borrar datos ni columnas en uso.
- **Los documentos son JSON flexibles.** Si una versión nueva necesita un campo, léelo con un valor por defecto cuando falte. No reescribas en bloque los documentos antiguos.
- **No cambies la versión mayor de PostgreSQL** (`postgres:16-alpine` en `docker-compose.yml`) sin un plan de volcado y restauración: el formato del disco cambia entre versiones mayores.
- **No pongas contraseñas, el correo real del departamento ni datos personales** en el repositorio: es público. Todo eso va en el `.env` del servidor.
- **Los permisos se aplican en el servidor** (`lib/access.js`). Lo que oculta la interfaz no basta.

## Dónde está cada cosa

- `server.js`: rutas, acceso, cambios en vivo (SSE), copias al arrancar y órdenes `--copia` y `--restaurar`.
- `lib/store.js`: almacén de documentos con caché en memoria; `lib/auth.js`: cuentas y sesiones; `lib/access.js`: permisos; `lib/avisos.js`: avisos por correo; `lib/backup.js`: copias.
- `public/index.html`: toda la app (un solo archivo). Habla con el servidor solo a través de `window.plataforma` (`public/runtime.js`).
- `public/acceso.html`: entrar, crear y recuperar la contraseña.

## Antes de subir un cambio

1. `npm test` con una PostgreSQL de pruebas: `PRUEBA_DATABASE_URL=postgres://… npm test`. Usa un esquema temporal y no toca los datos que haya.
2. Si añades algo importante (una ruta, un permiso, una migración), amplía `test/humo.js`. Si tocas el envío de correo, `test/correo.js` lo prueba con un servidor SMTP real.
   Al actualizar dependencias, elige versiones publicadas hace al menos dos semanas y fija la versión exacta.
3. Para publicar una versión: sube `version` en `package.json`, apunta los cambios arriba de `CAMBIOS.md` (`## X.Y.Z · fecha`) y súbelo a `main`. Cuando «Comprobaciones» sale en verde, el flujo «Publicar versión» crea la etiqueta `vX.Y.Z` y la versión en GitHub. No hace falta crear etiquetas a mano.
4. Comprueba que «Comprobaciones», en la pestaña Actions, sale en verde.
