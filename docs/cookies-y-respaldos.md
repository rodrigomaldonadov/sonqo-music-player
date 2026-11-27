# Cookies, privacidad y respaldos de Sonqo

**Sonqo — Tu música, sin cortes**

El identifier `com.ytmusicme.player` se mantiene para que el nombre comercial no cambie la ubicación de `state.json`, cookies ni datos de WebView2.

## Inicio de sesión integrado

1. La app abre la ventana Tauri `login`, que carga `https://music.youtube.com`.
2. El usuario inicia sesión con Google/YouTube Music.
3. Rust lee las cookies del WebView y comprueba una cookie `SID` de un dominio YouTube.
4. Se guarda un archivo Netscape `cookies.txt` con cookies de dominios YouTube/Google.
5. `state.json` guarda únicamente la ruta del archivo.
6. Python genera `cookies.txt.auth.json` cuando necesita autenticar `ytmusicapi`.

La app no muestra ni solicita al desarrollador la contraseña de Google. El archivo de cookies sí permite actuar con la sesión y debe protegerse como una credencial.

## Archivos sensibles

Directorio de datos habitual en Windows:

```text
%APPDATA%\com.ytmusicme.player\
```

| Archivo | Contenido | Tratamiento |
|---|---|---|
| `cookies.txt` | Cookies de sesión en formato Netscape | Secreto; no compartir ni versionar |
| `cookies.txt.auth.json` | Cabeceras de autorización derivadas | Secreto; no compartir ni versionar |
| `state.json` | Cola, ajustes, estadísticas, rutas y playlists locales | Dato personal local; el campo legacy `streamCache` se purga al iniciar |
| `debug.log`, `debug.log.1` | Eventos de diagnóstico | Revisar antes de compartir |
| `yt-music-backup.json` | Instantánea de datos locales sin URLs firmadas de stream | Puede incluir rutas y datos de escucha |
| `state.json.corrupt-*` | Estado corrupto conservado | Puede contener datos personales |

Los datos de WebView2 y `localStorage` se almacenan por separado. Eliminar `cookies.txt` no necesariamente elimina la sesión del WebView ni todos los datos del sitio.

## Desconectar la cuenta

El backend y `api.ts` exponen `clear_cookies`, que borra `cookies.txt` y `cookies.txt.auth.json`, y limpia `cookiesPath` del estado. Tanto «Desconectar cuenta» como **Privacidad y datos → Borrar cookies** llaman a ese comando.

Para una desconexión completa:

1. Usa «Desconectar cuenta» en la app.
2. Cierra la app.
3. Borra manualmente `cookies.txt` y `cookies.txt.auth.json` si siguen existiendo.
4. Cierra sesión de Google/YouTube en la ventana de login y borra los datos del sitio si quieres revocar la sesión del WebView.
5. Comprueba que el backup no se haya compartido.

## Respaldo JSON

### Exportar

En **Ajustes → Respaldo**, escribe una ruta `.json` y pulsa **Exportar datos**. La app obtiene el estado actual y una instantánea de «Me gusta»; si esa consulta falla, puede exportar una lista vacía.

Formato actual, versión 2:

```json
{
  "version": 2,
  "exportedAt": "2026-11-26T00:00:00.000Z",
  "state": {},
  "liked": [],
  "playlists": [],
  "aliases": {}
}
```

Campos:

- `version`: 2 al exportar; el importador también acepta 1.
- `exportedAt`: fecha UTC de exportación.
- `state`: cola, índice, volumen, recientes, velocidad, normalización, crossfade, estadísticas y playlists locales/dispositivo de salida si están presentes. `streamCache` se excluye al exportar.
- `liked`: instantánea local de canciones marcadas como «Me gusta».
- `playlists`: instantánea de playlists cargadas en la UI.
- `aliases`: sustituciones de canciones usadas para recuperación.

### Qué no incluye

- No incluye el contenido de `cookies.txt` ni `cookies.txt.auth.json`.
- No incluye `state.streamCache`; el exportador elimina las URLs firmadas antes de escribir.
- No incluye necesariamente `ytm.recentQueries`, `ytm.abPoints`, `ytm.dj` ni `ytm.transitionPlans.v2`.
- No garantiza una copia de los datos internos de WebView2.
- No es una copia de seguridad de la cuenta de YouTube ni sincroniza cambios con ella.

La ruta de cookies y los datos de escucha pueden aparecer en el respaldo. Trátalo como un archivo privado, aunque no contenga cookies ni URLs firmadas de stream.

### Importar y restaurar

1. Exporta primero un respaldo del estado actual.
2. Copia el archivo de origen a una ubicación privada.
3. En **Ajustes → Respaldo**, escribe la ruta y pulsa **Importar datos**.
4. Espera el reinicio de la app.
5. Vuelve a iniciar sesión si la ruta de cookies del otro equipo ya no existe.
6. Comprueba cola, recientes, playlists, estadísticas y alias.

El importador exige `version` 1 o 2 y `state.queue` como array. No hay una migración completa de todos los campos opcionales ni una transacción que revierta todos los cambios si algo falla. Por eso el respaldo previo es obligatorio antes de importar.

La escritura de `state.json` es atómica, pero la exportación de respaldo y la restauración de alias/localStorage son operaciones separadas. No uses el mismo archivo como único respaldo y como destino de una importación experimental.

## Recuperación de estado corrupto

Al leer `state.json`, Rust:

1. Intenta leer el archivo principal.
2. Si falta o está corrupto, intenta recuperar `state.json.tmp`.
3. Si existe un principal corrupto, lo renombra a `state.json.corrupt-<timestamp>`.
4. Si no hay recuperación válida, carga valores por defecto, incluido volumen 0.8.

No borres los archivos `corrupt-*` hasta revisar si contienen datos que quieras rescatar. No edites manualmente un respaldo para forzar una versión no soportada.

## Diagnóstico para soporte

**Privacidad y datos → Exportar diagnóstico** genera un informe saneado con:

- Versión y arquitectura/sistema.
- Tamaño de cola, recientes, caché y playlists locales.
- Si hay cookies configuradas, sin mostrar su ruta.
- Últimos eventos de log, con URLs firmadas y credenciales redactadas.

Aun así, el informe puede incluir búsquedas, títulos, IDs y rutas de respaldo. Revísalo y elimina datos que no quieras compartir. No adjuntes `state.json`, backups ni cookies a una incidencia pública. El archivo es texto aunque la UI sugiera `.json`.

## Controles de privacidad

- **Borrar historial:** elimina recientes, estadísticas de escucha y búsquedas recientes. Conserva playlists, favoritos y la cola actual.
- **Borrar cookies:** elimina los dos archivos de sesión y desconecta la cuenta. Conserva playlists locales e historial.
- **Borrar caché:** elimina streams pendientes/cacheados, precargas, análisis de transición, alias y planes guardados. También puede afectar a la recuperación de canciones sustituidas; exporta un respaldo antes.
- **Exportar diagnóstico:** escribe el informe saneado en la ruta indicada.

Las playlists locales y las preferencias no se eliminan con estos controles salvo que formen parte de la caché descrita. Para un borrado total usa la carpeta de datos y los datos de WebView2.

## Retención y borrado

No hay una retención remota definida porque no hay backend propio. La conservación depende de los archivos locales y de los datos que YouTube/Google mantienen bajo sus propias políticas.

Para eliminar los datos locales de la app:

1. Exporta un respaldo solo si quieres conservarlos.
2. Desconecta la cuenta y cierra la app.
3. Borra la carpeta `%APPDATA%\com.ytmusicme.player`.
4. Borra los datos de WebView2/localStorage asociados si es necesario.
5. Los marcadores de actualización también pueden estar en `%USERPROFILE%\.ytmusicme`.

Más detalles sobre destinos de red y datos en [PRIVACY.md](../PRIVACY.md).
