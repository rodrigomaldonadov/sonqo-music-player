# Registro de cambios de Sonqo

**Sonqo — Tu música, sin cortes**

Este registro sigue el estilo de Keep a Changelog. Las versiones se marcan como publicadas solo cuando existen artefactos y notas de release verificables.

## [Sin publicar]

### Pendiente antes de publicar

- Probar el instalador y el sidecar en una Windows limpia.
- Configurar firma Authenticode y updater cuando existan credenciales y endpoints.
- Revisar manualmente contraste con carátulas reales y estados translúcidos.

## [0.2.0] — En preparación

Registro actualizado el 26 de noviembre de 2026. No se declara publicación ni disponibilidad de un instalador firmado.

### Añadido

- Nombre comercial y wordmark **Sonqo**, con eslogan «Tu música, sin cortes».
- Interfaz propia en español con búsqueda, biblioteca, artistas, álbumes, letras y now playing.
- Ventana de login WebView2 independiente y soporte para `cookies.txt` propio.
- Cola, precarga, recuperación de streams caducados y selección de alternativas reproducibles.
- Alias de canciones para recordar sustituciones e incluirlos en respaldos.
- Crossfade automático con análisis de entrada/salida mediante FFmpeg.
- Normalización de volumen basada en loudness declarada por YouTube.
- Controles DJ de loops, hot cues, velocidad y estadísticas locales.
- Respaldo/importación JSON versión 2 y aceptación de respaldos versión 1.
- Proxy loopback FFmpeg con ecualizador de diez bandas, preajustes y límites de ±12 dB.
- Selección de dispositivo de salida y playlists locales.
- Panel de privacidad para borrar historial, cookies y caché, y exportar diagnóstico.
- Escritura atómica del estado, recuperación de `.tmp` y cuarentena de JSON corrupto.
- Rotación de `debug.log` e informe diagnóstico con saneado de secretos.
- CI Windows con pruebas Python, Node, build, JSON, Rust y auditorías sin secretos.
- Documentación completa de instalación, arquitectura, privacidad, seguridad, publicación y rollback.

### Cambiado

- El nombre visible pasa a Sonqo y el repositorio público es `rodrigomaldonadov/sonqo-music-player`; el identifier `com.ytmusicme.player` y los identificadores técnicos permanecen sin cambios para conservar datos.
- La resolución de streams prioriza URLs directas y utiliza Node cuando está disponible para el runtime JavaScript de yt-dlp.
- `colorthief` y Preline se cargan de forma diferida para reducir el bundle inicial.
- Los respaldos incluyen alias de canciones.

### Corregido

- Recuperación visible cuando un stream renovado sigue fallando.
- Invalidación de precargas caducadas al forzar reproducción.
- Uso de una alternativa inequívoca sin abrir el selector.
- Portada local de respaldo cuando falla la red.
- Prevención de URLs firmadas en errores de stream y salida del proxy.
- Parada controlada del proxy y de sus procesos FFmpeg.
- Conservación de campos nuevos al guardar estado desde clientes antiguos.

### Seguridad y privacidad

- Proxy limitado a `127.0.0.1`, con puerto aleatorio, token y respuestas `no-store`.
- Validación de IDs y ganancias antes de ejecutar FFmpeg.
- URLs firmadas de stream solo en memoria; se purga el campo legacy y se excluye de respaldos.
- Diagnóstico sin ruta de cookies y con redacción de autorización, cookies y consultas de URLs.
- Dependencia opcional de updater desactivada hasta configurar credenciales y endpoints.
- Documentados los riesgos de CSP, rutas IPC, cookies locales y cadena de suministro.

### Conocido

- El proxy MP3 no ofrece seek preciso mediante `Range`.
- La auditoría automática queda en 0 violaciones; 194 comprobaciones de contraste requieren revisión manual.
- El build de debug requiere Python; el release requiere un sidecar correctamente empaquetado.
- La app no tiene firma digital ni actualización automática habilitadas.
