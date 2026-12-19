# Proyecto en marcha

[![Comprobaciones](https://github.com/rreg-sketch/planificador/actions/workflows/comprobar.yml/badge.svg)](https://github.com/rreg-sketch/planificador/actions/workflows/comprobar.yml)

Proyectos, tableros, calendarios, usuarios con roles y avisos por correo para un equipo. Funciona en tu propio servidor, con la base de datos aparte de la app.

## Cómo está montado

| Pieza | Qué hace | Dónde guarda las cosas |
|---|---|---|
| **Base de datos PostgreSQL** | Guarda todos los proyectos, tarjetas, usuarios y avisos | Su propio contenedor y su propia carpeta (`datos/postgres`) |
| **App** (Node.js) | Sirve la web, gestiona el acceso, aplica los permisos y envía los correos | No guarda datos propios: se puede sustituir cuando quieras |
| **Copias de seguridad** | Una al día (3:00), otra cada vez que arranca la app y otra antes de cualquier cambio de estructura | `datos/copias`, con 30 días de histórico |

Actualizar la app solo sustituye su contenedor. La base de datos y las copias no se tocan.

### Por qué los datos no se pierden al actualizar

- **La base de datos va aparte.** Es otro servicio con su propio disco. Subir una versión nueva no la reinicia ni la borra.
- **Los datos son documentos.** Cada proyecto, tarjeta o usuario es un documento, así que las versiones nuevas pueden añadir campos sin transformar lo que ya existe.
- **Los cambios de estructura solo añaden.** Si algún día hacen falta, se aplican en orden y antes se guarda una copia. Ninguno borra datos.
- **Antes de arrancar, siempre una copia.** Cada vez que arranca una versión nueva, se guarda una copia completa.
- **Cada cambio se prueba antes.** GitHub arranca la app con una base de datos de prueba y comprueba que los datos sobreviven a un reinicio y que una copia se restaura bien.

## Cómo funciona este repositorio

- **`main` es la versión buena.** Lo que hay en `main` es lo que se instala en el servidor.
- **Comprobaciones automáticas.** Con cada cambio, GitHub (pestaña **Actions**):
  - arranca la app con una PostgreSQL de prueba;
  - entra como administrador, crea un proyecto y una tarjeta, e invita a un lector;
  - comprueba que el lector no puede editar;
  - reinicia y mira que todo sigue ahí;
  - hace una copia, borra la tarjeta y la recupera restaurando;
  - envía una invitación de verdad por un servidor de correo de pruebas, con TLS y usuario y contraseña;
  - construye la imagen Docker y arranca todo con `docker compose`.

  Si algo falla, sale en rojo y GitHub te avisa por correo. No instales en el servidor un cambio en rojo.
- **Versiones.** Cuando una mejora está lista para el equipo, se sube el número de `version` en `package.json` y se apuntan los cambios en [CAMBIOS.md](CAMBIOS.md). Si las comprobaciones salen en verde, GitHub crea sola la etiqueta `vX.Y.Z` y publica la versión en **Releases** con sus notas. Claude puede hacer todo esto por ti.
- **Nada se pierde.** Git guarda cada cambio y cada versión, así que siempre puedes volver a una anterior. `main` y las versiones (`v*`) están protegidas: nadie puede borrarlas ni reescribirlas (ver [ajustes del repositorio](#ajustes-del-repositorio-una-sola-vez)).
- **El repositorio es público.** Cualquiera puede ver el código, pero no tus datos ni tus contraseñas, que viven en el servidor. Nunca subas el archivo `.env` (ya está excluido), las copias de seguridad ni contraseñas.

## Ajustes del repositorio (una sola vez)

Ya están hechos (19-12-2026). Quedan aquí por si hay que revisarlos o repetirlos en otro repositorio. En GitHub, dentro del repositorio, abre la pestaña **Settings**:

1. **Proteger `main`.** Rules → Rulesets → New ruleset → New branch ruleset.
   - Nombre: «Proteger main». Enforcement status: **Active**.
   - Target branches → Add target → **Include default branch**.
   - Marca **Restrict deletions** y **Block force pushes**, y pulsa Create.
2. **Proteger las versiones.** New ruleset → New tag ruleset.
   - Nombre: «Proteger versiones». Enforcement status: **Active**.
   - Add target → Include by pattern → `v*`.
   - Marca **Restrict deletions**, **Restrict updates** y **Block force pushes**.
3. **Avisos de seguridad.** En el apartado de seguridad (según la cuenta se llama «Code security» o «Advanced Security»):
   - Activa **Dependabot alerts** y **Dependabot security updates**. Si una dependencia tiene un fallo de seguridad conocido, GitHub propone el arreglo y las comprobaciones lo prueban.
   - En la misma página, activa **Secret Protection** y **Push protection**, si no lo están.
4. **Descripción.** En la página principal del repositorio, pulsa la rueda junto a «About», pon una descripción y desmarca Wikis y Projects si no los vas a usar.

## Antes de empezar: contraseña de aplicación de Gmail

Los correos (invitaciones, recuperar contraseña y avisos) salen de la cuenta de Gmail del departamento. Google no deja usar la contraseña normal: hace falta una **contraseña de aplicación**.

1. Entra en esa cuenta de Gmail y activa la **verificación en dos pasos** (Cuenta de Google → Seguridad).
2. Ve a <https://myaccount.google.com/apppasswords>, crea una con el nombre «Proyecto en marcha» y copia las 16 letras.
3. En el archivo `.env` del servidor, pon la dirección de la cuenta en `SMTP_USER` y en `MAIL_FROM`, y las 16 letras en `SMTP_PASS`, sin espacios.

Gmail permite unos 500 correos al día desde una cuenta normal, de sobra para un equipo. Si el equipo crece mucho, cambia los datos `SMTP_*` por un servicio de envíos como Brevo o Resend.

## Opción A · Tu propio servidor (recomendada)

Sirve cualquier servidor Linux con Docker: un VPS de Hetzner, OVH, DigitalOcean o similar (2 GB de RAM bastan), o un servidor de la empresa.

1. **Instala Docker y git** en el servidor: <https://docs.docker.com/engine/install/>.
2. **Descarga el código**:
   ```bash
   git clone https://github.com/rreg-sketch/planificador.git /opt/proyecto-en-marcha
   ```
3. **Prepara la configuración**:
   ```bash
   cd /opt/proyecto-en-marcha
   cp .env.example .env
   nano .env        # rellena BASE_URL, DB_PASSWORD, ADMIN_EMAIL, SMTP_USER, SMTP_PASS y MAIL_FROM
   ```
4. **Arranca**:
   - Con dominio y HTTPS automático: apunta el dominio (registro A) a la IP del servidor, pon `DOMINIO`, `BASE_URL=https://tu-dominio` y `TRUST_PROXY=true` en `.env`, y ejecuta:
     ```bash
     docker compose --profile https up -d
     ```
   - Sin dominio, para probar: pon `BASE_URL=http://IP-DEL-SERVIDOR:3000` y ejecuta:
     ```bash
     docker compose up -d
     ```
5. **Entra**: abre la dirección de `BASE_URL`.
   - Si pusiste `ADMIN_CLAVE`, entra con `ADMIN_EMAIL` y esa contraseña, y luego bórrala del `.env`.
   - Si la dejaste vacía, te llegará un correo para crearla.
6. **Da de alta al equipo** en Usuarios → «Añadir usuario». A cada persona le llega un enlace para crear su contraseña.

Para ver qué está pasando: `docker compose logs -f app`.

> Si algún día haces el repositorio privado, el servidor necesitará permiso para descargarlo: crea un *token* de solo lectura en GitHub (Settings → Developer settings → Fine-grained tokens, con acceso a este repositorio) y úsalo como contraseña la primera vez que hagas `git clone`.

## Opción B · Un servicio en la nube

Para no administrar ningún servidor:

1. **Base de datos gestionada.** Crea una PostgreSQL en Neon, Supabase, Render o Railway. Todas hacen sus propias copias automáticas.
2. **Servicio web.** En Render o Railway, crea un servicio a partir de este repositorio de GitHub. Detectarán el `Dockerfile`.
3. **Configuración.** Pon las mismas variables que en `.env.example` y, además:
   - `DATABASE_URL`: la dirección que te da el proveedor de la base de datos. Añade `DATABASE_SSL=true` si te piden SSL, como en Neon o Supabase.
   - `BACKUP_DIR`: una carpeta en un disco persistente, si el servicio lo ofrece. Si no, cuenta con las copias del proveedor y con «Descargar copia de seguridad» desde la app.
4. **Despliegue.** Por defecto, cada cambio en `main` se instala solo. Si prefieres decidir tú cuándo, desactiva el despliegue automático y despliega a mano cuando publiques una versión.
5. **Una sola instancia.** Deja la app con una sola instancia: no está preparada para varias a la vez.

## Subir una versión nueva

```bash
cd /opt/proyecto-en-marcha
git pull                          # lo último de main
# o una versión concreta:  git fetch --tags && git checkout v1.1.0
docker compose up -d --build app
```

Solo se reconstruye la app. Al arrancar, guarda una copia (`copia-…-arranque-vX.Y.Z.json.gz`) y aplica los cambios de estructura que haya, si los hay. `.env` y la carpeta `datos` no están en el repositorio, así que `git pull` no los toca.

**Volver a una versión anterior**: `git checkout v1.0.0 && docker compose up -d --build app`. Funciona siempre que la versión nueva no haya cambiado la estructura de la base de datos. Si la cambió, la app antigua no arranca y lo dice en el registro; en ese caso, restaura la copia `…-antes-de-estructura-N` (ver más abajo).

> **Importante:** nunca borres la carpeta `datos` ni uses `docker compose down -v`. Ahí viven la base de datos y las copias.

## Copias de seguridad

- **Automáticas**: en `datos/copias` (diarias a las 3:00, en cada arranque y antes de restaurar). Se guardan 30 días y siempre al menos las 10 últimas.
- **Manual desde el servidor**: `docker compose exec -u node app node server.js --copia`
- **Desde la app**: un administrador pulsa en su foto → «Descargar copia de seguridad». Esa copia no incluye contraseñas.
- **Fuera del servidor**: copia de vez en cuando `datos/copias` a otro sitio (tu ordenador, un disco o una nube). Si el servidor se rompe, es lo que te salva.

Las copias automáticas incluyen las contraseñas cifradas de los usuarios. Guárdalas en un sitio seguro y nunca las subas a GitHub.

### Restaurar una copia

```bash
docker compose stop app
docker compose run --rm app node server.js --restaurar /copias/copia-AAAAMMDD-HHMMSS-diaria.json.gz --forzar
docker compose start app
```

Antes de sustituir nada, se guarda una copia de lo que hay en ese momento (`…-antes-de-restaurar`). Al restaurar se cierran todas las sesiones. Si restauras una copia descargada desde la app, que no lleva contraseñas, cada persona entra pidiendo un enlace con «¿Has olvidado la contraseña?».

## Configuración (.env)

| Variable | Para qué |
|---|---|
| `BASE_URL` | Dirección pública de la app, que se usa en los enlaces de los correos |
| `DB_PASSWORD` | Contraseña de la base de datos, solo con letras, números y guiones |
| `ADMIN_EMAIL`, `ADMIN_NOMBRE`, `ADMIN_CLAVE` | Primer administrador; solo se usan con la base de datos vacía |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` | Correo de salida. Sin SMTP, los correos se guardan como archivos en `datos/copias/correos-de-prueba` |
| `SMTP_SECURE` | Opcional. `true` para TLS directo y `false` para STARTTLS. Si no se pone, se usa TLS directo solo en el puerto 465 (lo correcto para Gmail) |
| `DOMINIO`, `TRUST_PROXY` | Solo con el HTTPS incluido (perfil `https`) |
| `PUERTO` | Puerto del servidor donde escucha la app (por defecto, 3000) |
| `DATABASE_URL`, `DATABASE_SSL` | Solo si usas una base de datos fuera de este docker compose |

## Problemas frecuentes

- **No llegan los correos**: revisa `docker compose logs app`. Al arrancar dice «SMTP listo» o explica el error. Casi siempre es la contraseña de aplicación. Mira también la carpeta de spam.
- **Alguien no puede entrar**: que pulse «¿Has olvidado la contraseña?». También puedes abrir su ficha en Usuarios y pulsar «Reenviar la invitación».
- **La sesión se cierra sola al usar `http://`**: con un dominio, usa HTTPS (perfil `https`).
- **Los avisos llegan a una hora rara**: el servidor revisa los avisos cada hora en punto y dos minutos, de 8:00 a 20:00, hora de Madrid.

## Para quien desarrolle la app

- `server.js`: servidor HTTP, acceso, rutas y cambios en vivo (Server-Sent Events).
- `lib/store.js`: almacén de documentos en PostgreSQL, con copia en memoria y escritura confirmada. **Los cambios de estructura se añaden al final de `MIGRATIONS` y nunca se modifican los anteriores.**
- `lib/access.js`: permisos por rol y proyectos privados, aplicados en el servidor.
- `lib/avisos.js`: envío de avisos (frecuencia, vacaciones, fechas límite y entregas).
- `lib/backup.js`: copias y restauración.
- `public/index.html`: la app. `public/runtime.js` la conecta con el servidor. `public/acceso.html`: entrar, crear y recuperar la contraseña.
- `test/`: `sintaxis.js` revisa todo el JavaScript, también el de las páginas; `correo.js` envía correos reales por un servidor SMTP de pruebas (`npm run prueba-correo`, no necesita base de datos); `humo.js` arranca la app de verdad y repasa lo básico.
- Para probar en local: `npm ci`, y luego `PRUEBA_DATABASE_URL=postgres://usuario:clave@localhost:5432/pruebas npm test`. La prueba trabaja en un esquema temporal que borra al terminar.
- Para arrancarla en local: define `DATABASE_URL` con una PostgreSQL y ejecuta `npm start`.
- No edites la base de datos a mano con la app en marcha: la app guarda una copia en memoria y no vería el cambio hasta reiniciarla.
- [CLAUDE.md](CLAUDE.md) resume las reglas que hay que respetar al hacer cambios.
