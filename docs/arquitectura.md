# Arquitectura de Sonqo

## Visión general

**Sonqo — Tu música, sin cortes** es una aplicación de escritorio local. El nombre comercial no sustituye los identificadores técnicos: el repositorio y el paquete siguen siendo `yt-music-player`, y el identifier Tauri sigue siendo `com.ytmusicme.player` para no perder `state.json`, cookies ni datos de WebView2. No tiene servidor propio, base de datos remota ni sistema de cuentas. Rust posee el proceso y las ventanas; TypeScript controla la interfaz; Python consulta YouTube Music/YouTube y prepara el audio.

```mermaid
flowchart LR
    UI[Frontend TypeScript / WebView2] -->|invoke JSON| RUST[Tauri / Rust]
    RUST -->|comandos y argumentos| PY[ytm_bridge.py]
    PY --> YTM[ytmusicapi / YouTube Music]
    PY --> YDL[yt-dlp / YouTube]
    PY -->|stdin JSON| PROXY[audio_proxy.py]
    PROXY -->|URL loopback con token| UI
    PROXY --> FF[FFmpeg]
    FF -->|MP3 por stdout| PROXY
    RUST --> STATE[(state.json)]
    RUST --> LOG[(debug.log)]
    RUST --> LOGIN[Ventana WebView2 de YouTube Music]
```

## Componentes

| Capa | Archivos | Responsabilidad |
|---|---|---|
| UI | `src/main.ts`, `src/style.css` | Vistas, modales, búsqueda, biblioteca, ahora suena, atajos visuales y estado de carga/error |
| Reproductor | `src/player.ts` | Cola, `Audio`, precarga, recuperación, alternativas, crossfade, volumen, estadísticas y persistencia |
| Contrato TS | `src/api.ts`, `src/types.ts` | Nombres de comandos Tauri y tipos de datos |
| Shell | `src-tauri/src/lib.rs`, `main.rs` | Ventanas, bandeja, instancia única, atajos globales, cookies, estado y despacho IPC |
| Persistencia | `src-tauri/src/storage.rs` | Escritura atómica, lectura de `.tmp` y cuarentena de JSON corrupto |
| Diagnóstico | `debug_log.rs`, `diagnostics.rs` | Rotación de logs y generación de un informe saneado |
| Proxy Rust | `src-tauri/src/audio_proxy.rs` | Validación, proceso Python persistente, URL local y parada controlada |
| Puente Python | `ytm_bridge.py` | Normalización de metadatos, biblioteca, letras, streams, alternativas y mantenimiento |
| Proxy Python | `audio_proxy.py` | Servidor HTTP loopback, token, filtro EQ y proceso FFmpeg |
| Empaquetado | `tauri.conf.json`, `Cargo.toml`, `package.json` | Ventanas, recursos, targets, versión y scripts |

## Flujo de una búsqueda

1. La UI llama a `api.search(query)`.
2. Rust recibe el comando `search` y lo ejecuta en `spawn_blocking`.
3. Se inicia `ytm_bridge.py search <query> [cookies]`.
4. Python usa `ytmusicapi`, normaliza los resultados y escribe JSON por stdout.
5. Rust comprueba el código de salida, parsea JSON y convierte el resultado a `Vec<Track>`.
6. La UI renderiza los resultados.

Cada invocación del puente es un proceso independiente. No existe un servicio Python residente salvo el proxy de audio, que permanece vivo mientras lo indique Rust.

## Flujo de reproducción directa

1. `player.ts` solicita `resolve_stream`.
2. Python prueba formatos de audio directo con yt-dlp; primero sin cookies y después con ellas si hay una ruta válida.
3. Si solo aparece un manifiesto HLS/DASH, el puente lo rechaza para el flujo directo porque WebView2 no lo reproduce de forma fiable en esta integración.
4. La URL firmada se mantiene temporalmente en memoria y se asigna a un `HTMLAudioElement`; no se persiste en `state.json`.
5. Si caduca, el reproductor vuelve a resolverla e intenta conservar la posición.
6. Si la canción no está disponible, busca alternativas con título, artistas y duración coincidentes; puede aplicar una alternativa inequívoca o pedir elección.

## Flujo de proxy FFmpeg/EQ

El módulo `audio_proxy.py` resuelve la fuente, inicia un servidor en `127.0.0.1` con puerto aleatorio y devuelve una URL local con token. Cada petición autorizada inicia FFmpeg, aplica diez filtros `equalizer`, codifica MP3 a 192 kb/s por stdout y lo transmite sin escribir audio en disco.

Rust mantiene como máximo un proceso de proxy. Al cerrar su stdin, Python detiene FFmpeg y el servidor; Rust usa `kill` solo como respaldo. La UI no debe recibir la URL firmada original cuando usa este flujo.

El reproductor y la UI activan el proxy, lo reinician al cambiar ganancias y vuelven al stream directo si falla. La CSP permite loopback, las frecuencias están alineadas y los ajustes se persisten. El flujo se verificó con el sidecar release; queda pendiente una prueba en una Windows limpia. Las limitaciones de seek y la verificación se describen en [Proxy FFmpeg y EQ](audio-proxy-eq.md).

## Estado y datos locales

`state.json` está en el directorio de datos de Tauri, normalmente:

```text
%APPDATA%\com.ytmusicme.player\state.json
```

Contiene, entre otros campos:

- Cola, índice actual, volumen y canciones recientes.
- Ruta de cookies, no el contenido de las cookies.
- Caché temporal de URLs de stream firmadas solo en memoria; el campo legacy `streamCache` se purga al iniciar y no se vuelve a guardar.
- Velocidad, normalización LUFS y modo de crossfade.
- Estadísticas de escucha.
- Playlists locales y identificador de dispositivo de salida cuando el frontend los utiliza.

La escritura usa un archivo `.tmp`, `sync_all` y renombrado atómico. Si `state.json` no se puede leer, se intenta recuperar `.tmp`; un archivo principal corrupto se renombra a `state.json.corrupt-<timestamp>` para no sobrescribir la evidencia.

`localStorage` guarda datos complementarios del WebView:

- `ytm.recentQueries`.
- `ytm.abPoints`.
- `ytm.dj`.
- `ytm.transitionPlans.v2`.
- `ytm.trackAliases.v1`.

No todos estos datos se incluyen en el respaldo JSON. Consulta [Cookies y respaldos](cookies-y-respaldos.md).

## Cookies y cuenta

La ventana `login` carga YouTube Music sin rediseñarlo. Al finalizar el login, Rust lee las cookies del WebView y guarda en `cookies.txt` solo dominios YouTube/Google. Python genera un archivo derivado `cookies.txt.auth.json` para `ytmusicapi`.

El backend expone `clear_cookies` para borrar ambos archivos y limpiar la ruta del estado. La UI debe invocar ese comando para que «Desconectar cuenta» signifique borrado real.

## Logs y diagnóstico

El frontend emite eventos `debug`; Rust los añade a `debug.log`. El archivo rota al aproximarse a 1 MiB y conserva una generación anterior como `debug.log.1`.

`export_diagnostics` crea un informe con versión, sistema, tamaños de estado y los últimos 5000 eventos saneados. El saneado elimina consultas de URLs firmadas, cabeceras de autorización/cookies y valores de claves sensibles. Aun así, el informe puede contener títulos, IDs de canción, búsquedas y rutas de respaldo: revísalo antes de compartirlo.

## Sidecar y actualizaciones

- **Debug:** `python ytm_bridge.py`.
- **Release:** `ytm-bridge-x86_64-pc-windows-msvc.exe` declarado en `externalBin` y junto al ejecutable; el nombre sin target triple se usa como alternativa en desarrollo.
- **Updater:** dependencia opcional `tauri-plugin-updater`, feature `updater` desactivada por defecto. No hay clave pública ni endpoints configurados.
- **Proceso:** `tauri-plugin-process` está disponible para integración de salida/rellanzo, pero no constituye un updater.

La habilitación del updater y la firma Authenticode requieren credenciales y procedimientos externos que no están definidos. La configuración ya incluye CSP y separa permisos de la ventana `login`, pero deben probarse en WebView2 con reproducción, imágenes y login real. Ver [Seguridad](../SECURITY.md) y [Publicación](publicacion.md).

## Límites de confianza

- El frontend local es código confiable, pero un compromiso del WebView tendría acceso a los comandos IPC expuestos.
- Los datos devueltos por YouTube son no confiables: se normalizan y escapan antes de renderizarse.
- Las URLs de stream son secretos temporales.
- Las cookies y el archivo de autorización derivado permiten acciones sobre la cuenta.
- El proxy escucha solo loopback, pero su token es accesible a otros procesos locales que lo obtengan.
- Las dependencias Python y Rust se descargan de sus registros; una release reproducible debe fijar versiones y revisar avisos.

## Decisiones de compatibilidad

- Windows/WebView2 es la única plataforma verificada.
- No se inyectan estilos ni lógica visual en la ventana de YouTube Music.
- El protocolo Rust/Python es JSON por stdout; stderr y logs no deben contener secretos.
- yt-dlp puede requerir Node para su runtime JavaScript; el puente lo detecta en `PATH`.
- El proxy usa MP3 para simplificar la reproducción en WebView2, a costa de recodificación y seek limitado.
