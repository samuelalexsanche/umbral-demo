# Pendientes para salir a producción

Actualizado el 7-dic-2026 (token de Banxico listo). Lo que se puede hacer sin decisiones de Alex o del cliente ya está hecho (ver `docs/seguridad.md`). Esto es lo que falta, ordenado por quién lo resuelve.

## Alex (cuentas y llaves: Claude no inicia sesión ni teclea llaves)

Hecho el 11-dic-2026: proyecto de Supabase `jwzcnqtcpysmsqbeibcv` con las 3 migraciones, prueba de permisos 51/51, función `admin-users`, primer administrador, variables en GitHub y en el Worker, y datos iniciales cargados. Cuando haya dominio: cambiar `ALLOWED_ORIGIN`, Site URL de Supabase y agregar `ALLOWED_ORIGINS` al Worker.

1. **Recomendado:** una regla de *Rate Limiting* de Cloudflare sobre `umbral-agente.mattera.workers.dev/chat` (por ejemplo, 30 por minuto por IP). El freno actual vive en la memoria del Worker y se reinicia.
2. **Recomendado:** activar MFA (TOTP) para las cuentas de administrador en Supabase Auth.

## César / Umbral (decisiones del cliente)

1. **Dominio** del sitio. De ahí salen `ALLOWED_ORIGIN`, `ALLOWED_ORIGINS`, `NEXT_PUBLIC_SITE_URL`, `BASE_PATH` vacío y el `robots` (hoy el sitio está en `noindex` a propósito).
2. **Hosting de producción.** Recomendado: Cloudflare Pages, porque respeta `public/_headers` (HSTS, anti-clickjacking, Permissions-Policy). GitHub Pages no manda cabeceras de seguridad.
3. **Quién edita inventario:** hoy pueden el administrador y la desarrolladora dueña; los asesores nunca. Confirmar.
4. **Crédito directo:** en qué proyectos de Grupo Casillas aplica. No se marcó ninguno para no inventar.
5. **Datos de Grupo Casillas** pendientes (lista completa en `docs/produccion.md`): precios vigentes, inventario real, direcciones, fechas de entrega, contacto, logo en vector, brochures, historia, criterios del Sello verde y tasas bancarias reales.
6. **Aviso de privacidad** (LFPDPPP): los formularios guardan nombre, teléfono y correo. Hace falta el texto del aviso y quién es el responsable de los datos; la liga se agrega al pie y junto a cada formulario.
7. **Logotipo:** se aplicó una propuesta (puerta en arco con la cerradura de dos piezas, colores de la paleta). Si César manda su versión final en vector, se reemplaza en `src/components/ui.tsx` y `public/icon.svg`.
8. **Fotos propias de las ciudades**, si las tienen, para quitar las de Wikimedia y su crédito.
9. **Los 4 desarrollos extra** (Punta Norte, Altos del Parque, Altos Las Praderas, Punta Foresta) y la sincronización del inventario (hoy es una foto del 9-nov).

## Sabido y aceptado

- En Supabase local, Kong responde CORS `*` para las funciones; en Supabase en la nube manda el que pone la función (`ALLOWED_ORIGIN`). Como la función exige la sesión del administrador en el encabezado `Authorization`, CORS no es la defensa principal.
- `'unsafe-inline'` en la CSP de scripts es obligatorio con la exportación estática de Next.
- La desarrolladora ve nombre, correo y teléfono de los asesores (para saber quién atiende sus prospectos). Si el cliente quiere restringirlo, se cambia la política `profiles_read`.
