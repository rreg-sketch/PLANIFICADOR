# Cambios

Cada versión nueva se apunta arriba del todo, con el formato `## X.Y.Z · AAAA-MM-DD`.
Cuando un cambio con un número de versión nuevo llega a `main` y las comprobaciones salen en verde, GitHub crea la etiqueta `vX.Y.Z` y usa ese apartado como notas de la versión.

## 1.1.0 · 2026-12-19

- Calendarios: además de las barras de los proyectos, cada tarea con fecha aparece el día que vence, con el color de su proyecto. Las terminadas salen tachadas, las vencidas en rojo y las que vencen en menos de un día en amarillo. Las tareas que solo tienen fecha de inicio aparecen ese día.
- Al pulsar una tarea del calendario se abre en su proyecto.
- También aparecen las tareas de los proyectos que no tienen inicio ni entrega.
- En «Próximos 6 meses», solo las tareas de ese periodo. En el móvil, las tareas salen en una agenda por días.

## 1.0.1 · 2026-12-19

- Seguridad: actualizada la librería de envío de correo (nodemailer 6.10.1 → 10.6.3), que tenía 22 fallos de seguridad conocidos.
- Nueva prueba automática de correo: envía una invitación de verdad por un servidor SMTP de pruebas, con TLS directo (como Gmail) y con STARTTLS, y comprueba que una contraseña mala no entra.
- Nueva opción `SMTP_SECURE` para servidores de correo que usan TLS directo en un puerto distinto del 465. Con Gmail no hace falta tocarla.

## 1.0.0 · 2026-12-19

- Primera versión para servidor propio, independiente de Claude.
- Acceso con correo y contraseña: invitaciones por correo, recuperar la contraseña y cambiarla desde el menú del usuario.
- Proyectos, tableros, calendarios, plantillas y usuarios con roles (Lector, Editor y Administrador). Los proyectos privados solo los ven sus miembros.
- Avisos en la campana de la app y por correo, con la configuración de cada persona en «Configurar mis avisos».
- Base de datos PostgreSQL aparte de la app, y copias de seguridad diarias, en cada arranque y antes de cualquier cambio de estructura.
