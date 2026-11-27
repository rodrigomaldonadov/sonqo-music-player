# Seguridad de Sonqo

**Sonqo — Tu música, sin cortes**

## Versiones compatibles

| Versión | Estado de seguridad |
|---|---|
| 0.2.x | En preparación; recibe correcciones durante esta línea |
| Anteriores | Sin declaración de soporte de seguridad en este documento |

## Notificar una vulnerabilidad

No publiques cookies, tokens, URLs firmadas, `state.json`, respaldos ni datos de cuentas en una incidencia pública.

Usa un canal privado acordado con el mantenedor. Este repositorio no define todavía una dirección de correo ni un servicio de reporte; no se inventará una en este documento. Si no existe un canal privado, solicita uno sin adjuntar material sensible.

Incluye, si es posible:

- Versión de Sonqo y commit revisado.
- Windows/arquitectura y modo debug o release.
- Descripción del impacto y pasos mínimos para reproducir.
- Evidencia saneada que no contenga secretos.
- Alcance conocido: local, cuenta de YouTube, red o distribución.

No hay un acuerdo de recompensa ni un tiempo de respuesta garantizado declarado.

## Identidad técnica y compatibilidad

El nombre visible es **Sonqo**, pero el identifier Tauri permanece en `com.ytmusicme.player`. Cambiarlo podría hacer que la app busque datos en otra carpeta y parezca perder `state.json`, cookies o datos de WebView2. El nombre del repositorio, el paquete y las claves de almacenamiento tampoco deben cambiarse como parte de un renombrado comercial.

## Modelo de amenazas

Sonqo es una app local sin backend propio. Los límites relevantes son:

- **Usuario y sistema Windows:** la app se ejecuta con los permisos del usuario.
- **WebView2:** el frontend local accede a comandos IPC; la ventana de login carga contenido remoto de YouTube.
- **YouTube/Google:** respuestas, cookies y streams son datos no confiables y cambiantes.
- **Procesos locales:** otros programas pueden inspeccionar argumentos, archivos y puertos loopback.
- **Dependencias:** npm, Cargo, PyPI y componentes remotos de yt-dlp introducen riesgo de cadena de suministro.
- **Distribución:** un instalador o actualización manipulada tendría el alcance de una aplicación de escritorio.

## Controles implementados o previstos en 0.2.0

- Validación de ID de vídeo y de diez ganancias EQ finitas antes de iniciar audio.
- Proxy HTTP vinculado solo a `127.0.0.1`, puerto aleatorio y token de ruta.
- Comparación del token con `hmac.compare_digest`.
- Sin archivos de audio temporales en el proxy; salida MP3 por stdout.
- Invocación de FFmpeg y Python mediante argumentos, no mediante shell.
- Saneado de URLs en errores del puente y pruebas que buscan fugas de URLs firmadas.
- Escritura atómica de `state.json` y recuperación/cuarentena de JSON corrupto.
- Rotación de `debug.log` y generación de diagnósticos con redacción de cookies, autorización y consultas de URLs.
- CSP y `devCsp` definidas; permisos mínimos para `main` y ninguno para la ventana remota `login`.
- Updater opcional y desactivado por defecto hasta disponer de clave pública y endpoints.
- Auditorías de dependencias sin credenciales en CI, informativas y no bloqueantes.

Estos controles no convierten la app en un sistema de alta seguridad ni sustituyen la revisión del release.

## Riesgos y trabajo pendiente

### Prioridad alta antes de publicar

1. **CSP por ajustar y validar en runtime.** Ya existe una CSP, pero `media-src` debe permitir el proxy `http://127.0.0.1:*`. Debe probarse en WebView2 con reproducción, imágenes, IPC y login. Revisar especialmente `unsafe-inline` en estilos y que la ventana `login` no reciba permisos innecesarios.
2. **Rutas arbitrarias desde IPC.** Exportación de respaldo y diagnóstico aceptan rutas del frontend. Acotar a diálogos/directorios autorizados y validar en Rust.
3. **Inyección en la ventana de login.** `account_action` construye JavaScript con valores interpolados. Usar una allowlist estricta para `action` y serialización segura para los datos; no concatenar JavaScript.
4. **Sidecar todavía incompleto.** Los streams congelados ya usan la API de yt-dlp y `update` no invoca pip, pero `liked` aún usa `sys.executable -m yt_dlp`. Resolver esa ruta antes de publicar.
5. **Firma y actualización.** No hay credenciales de firma, clave pública de updater ni endpoints. Un release no debe presentarse como firmado o actualizable.

### Riesgos aceptados o en seguimiento

- Las cookies y el archivo de autorización derivado se guardan sin cifrado propio. Dependen de los permisos del perfil de Windows; no se usa DPAPI actualmente.
- `debug.log` se rota, pero no toda escritura se sanea en origen. Puede contener búsquedas, IDs, títulos y rutas.
- Las URLs firmadas viven solo en memoria. Un `state.json` antiguo puede contener el campo legacy `streamCache` hasta que la versión actual lo purga; también puede contener rutas personales.
- El proxy loopback no es una frontera frente a otros procesos del mismo usuario. El token reduce accesos accidentales, pero no sustituye aislamiento.
- La URL firmada se pasa a FFmpeg como argumento y puede aparecer en herramientas de inspección de procesos.
- El proxy MP3 no implementa `Range`; no está diseñado para seek preciso.
- La actualización de yt-dlp mediante pip y el componente remoto `ejs:github` amplían la cadena de suministro. Una release congelada necesita una estrategia propia y verificable.
- El backend de YouTube es frágil. No se deben insertar datos remotos en JavaScript, HTML, rutas o comandos sin escapar/validar.

## Manejo de secretos

Nunca versiones ni adjuntes:

- `cookies.txt`, `*.auth.json`, `.env`, `.pem`, `.p12`, `.pfx` o claves privadas.
- Contraseñas de certificados o tokens de GitHub.
- URLs completas de `googlevideo` con parámetros de firma.
- `state.json`, backups y diagnósticos sin revisar.

El workflow de CI usa permisos de solo lectura y no configura secretos. Las auditorías usan consultas públicas de dependencias. La comprobación de nombres sensibles versionados es una medida de higiene, no un escáner completo de secretos.

## Lista de verificación de seguridad para release

- [ ] Revisar dependencias y avisos de npm, pip-audit y cargo audit.
- [ ] Ejecutar todas las pruebas y el build en Windows.
- [ ] Probar sin Python/Node si se distribuye sidecar.
- [ ] Verificar que no haya procesos FFmpeg huérfanos.
- [ ] Revisar permisos Tauri y comandos IPC.
- [ ] Validar la CSP existente y comprobar que la ventana de login sigue funcionando sin permisos Tauri.
- [ ] Comprobar borrado real de cookies al desconectar.
- [ ] Generar hashes SHA-256 de los artefactos.
- [ ] Firmar instalador y ejecutables cuando existan credenciales aprobadas.
- [ ] Conservar el release anterior y probar rollback con datos reales de una cuenta de prueba.
- [ ] No habilitar updater sin clave pública, endpoints, firma y procedimiento de reversión.
