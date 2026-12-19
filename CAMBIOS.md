# Cambios

Cada versión nueva se apunta arriba del todo, con el formato `## X.Y.Z · AAAA-MM-DD`.
Al publicar la etiqueta `vX.Y.Z`, GitHub usa ese apartado como notas de la versión.

## 1.0.0 · 2026-12-19

- Primera versión para servidor propio, independiente de Claude.
- Acceso con correo y contraseña: invitaciones por correo, recuperar la contraseña y cambiarla desde el menú del usuario.
- Proyectos, tableros, calendarios, plantillas y usuarios con roles (Lector, Editor y Administrador). Los proyectos privados solo los ven sus miembros.
- Avisos en la campana de la app y por correo, con la configuración de cada persona en «Configurar mis avisos».
- Base de datos PostgreSQL aparte de la app, y copias de seguridad diarias, en cada arranque y antes de cualquier cambio de estructura.
