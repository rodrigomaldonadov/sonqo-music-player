# Proxy FFmpeg y ecualizador de Sonqo

**Sonqo — Tu música, sin cortes**

## Estado actual

La rama 0.2.0 incorpora estos módulos:

- `audio_proxy.py`: resuelve el audio, levanta un servidor loopback y ejecuta FFmpeg.
- `src-tauri/src/audio_proxy.rs`: valida la petición, mantiene el proceso Python y lo detiene.
- `ytm_bridge.py`: despacha `audio_proxy <video_id> <gains_csv> [cookies]`.
- `tests/test_audio_proxy.py`: prueba ganancias, filtros, token, ciclo de vida y errores.

El comando Rust está registrado, `player.ts` usa la URL loopback cuando el EQ está activo y `main.ts` expone diez controles con preajustes, reinicio y estados de carga/error. El reproductor desactiva precarga/crossfade en ese modo, reinicia el proxy al cambiar ganancias y vuelve al stream directo si falla. La CSP permite loopback, las frecuencias coinciden con Python y los ajustes se persisten. El sidecar release se verificó con audio real; queda pendiente una prueba en una Windows limpia.

## Flujo

1. El frontend solicita diez ganancias y un identificador de canción.
2. Rust exige exactamente 10 números finitos y un ID de vídeo ASCII de 1 a 32 caracteres.
3. Rust inicia el puente con stdin, stdout y stderr controlados.
4. Python obtiene una URL directa mediante yt-dlp y localiza FFmpeg con `imageio-ffmpeg`.
5. Python abre un servidor HTTP en `127.0.0.1:<puerto aleatorio>`.
6. La ruta incluye un token aleatorio de 24 bytes; solo esa ruta devuelve audio.
7. La UI reproduce `http://127.0.0.1:<puerto>/audio/<token>.mp3`.
8. Cada GET autorizado inicia FFmpeg y transmite MP3 por stdout.
9. Al detener el proxy, Python mata los procesos FFmpeg pendientes y cierra el servidor.

La URL firmada de YouTube no se devuelve al frontend en este flujo y el proxy no registra peticiones HTTP.

## Ecualizador

Bandas, en Hz:

```text
31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000
```

Cada ganancia está limitada a **±12 dB**. Los valores no numéricos, `NaN`, infinitos o una cantidad distinta de diez se rechazan antes de iniciar FFmpeg. El filtro se construye con argumentos tipados, no con una cadena de shell:

```text
equalizer=f=<hz>:width_type=o:width=1:g=<db>
```

Los diez filtros se encadenan con comas. Actualmente el frontend usa `60, 170, 310, 600, 1000, 3000, 6000, 10000, 14000, 20000` Hz, mientras Python usa `31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000` Hz. Deben unificarse o la etiqueta de cada control no representará el filtro real. Para fuentes HTTP(S), FFmpeg añade opciones de reconexión. La salida es:

```text
-c:a libmp3lame -b:a 192k -f mp3 pipe:1
```

No se escribe ningún archivo de audio. El MP3 se recodifica, por lo que hay pérdida de calidad, latencia inicial y uso adicional de CPU.

## Seguridad del transporte local

- Enlace exclusivamente a `127.0.0.1`, nunca a `0.0.0.0`.
- Puerto aleatorio elegido por el sistema operativo.
- Token impredecible por petición de proxy y comparación con `hmac.compare_digest`.
- Rutas incorrectas devuelven 404 sin iniciar FFmpeg.
- Respuestas con `Cache-Control: no-store`.
- Sin logs de URL firmada en la salida JSON.
- Errores saneados sustituyendo URLs HTTP(S) por `<url>`.
- Un único proxy activo en el estado Rust; iniciar otro detiene el anterior.

El token no es autenticación de usuario. Cualquier proceso local que conozca la URL puede solicitar audio mientras el proxy esté vivo. No expongas la URL fuera de la app ni la guardes en un respaldo.

## Limitaciones conocidas

- **Seek:** el servidor no implementa `Range` ni un mapa de duración. El seek puede ser impreciso o provocar una nueva transferencia desde el inicio.
- **Inicio:** FFmpeg debe conectarse, decodificar y producir el primer bloque MP3; puede haber un retraso.
- **Crossfade y precarga:** el reproductor los desactiva mientras el EQ/proxy está activo para evitar mezclar una fuente procesada con clones de streams directos.
- **Cambios de EQ:** exigen reiniciar el proxy; no se filtran en caliente. Los valores y el estado activado no se persisten actualmente entre reinicios.
- **Una sesión:** Rust sustituye el proceso anterior si se inicia otro proxy.
- **Recodificación:** MP3 192 kb/s no es transparente para audiófilos ni adecuado para producción.
- **Proceso:** la URL firmada se pasa a FFmpeg como argumento y puede ser visible para herramientas locales de inspección de procesos.
- **Dependencia:** `libmp3lame` debe estar incluido en el binario FFmpeg distribuido.
- **CSP:** `media-src` debe permitir explícitamente `http://127.0.0.1:*`; `'self'` no garantiza que el origen Tauri acepte el proxy loopback. La configuración actual debe ajustarse y probarse en WebView2.

## Requisitos y fallos frecuentes

`imageio-ffmpeg` debe poder localizar un ejecutable válido. No es necesario que `ffmpeg` esté en `PATH`. Si el binario no incluye `libmp3lame`, el proxy fallará al codificar.

| Síntoma | Causa probable | Acción |
|---|---|---|
| 404 al reproducir | Token/ruta incorrecta o proxy reiniciado | Solicitar una URL nueva y actualizar `audio.src` |
| 503 | FFmpeg no pudo iniciar | Revisar binario, formato de fuente y dependencias |
| Audio corto o sin duración | Salida MP3 progresiva sin `Range` | No usar seek preciso; reiniciar la pista |
| No se oye el cambio de EQ | UI usando stream directo | Comprobar que `audio.src` apunta a `127.0.0.1` |
| FFmpeg queda abierto | Proceso Python no terminó | Cerrar stdin y comprobar `stop_audio_proxy`; matar solo el huérfano identificado |
| Firewall alerta | Intento de escuchar fuera de loopback | Corregir el vínculo a `127.0.0.1`; no abrir puertos en el router |

## Pruebas

```powershell
python -m unittest tests.test_audio_proxy -v
cargo test --locked --manifest-path src-tauri/Cargo.toml audio_proxy
```

Las pruebas no abren puertos hacia la red ni usan URLs reales. Simulan FFmpeg y la resolución de stream.

## Criterios de aceptación para integrarlo en UI

- [x] El comando Rust está declarado en `mod audio_proxy` y en `invoke_handler`.
- [ ] `audio_proxy.py` se incluye y funciona dentro del sidecar de release.
- [ ] La UI crea y detiene el proxy al cambiar/detener la pista.
- [ ] Los diez controles tienen etiquetas, estado accesible, valores persistentes y frecuencias alineadas con el backend.
- [ ] El elemento de audio usa la URL loopback cuando el EQ/proxy está activo y la CSP lo permite.
- [ ] Un error del proxy ofrece reintentar o volver al stream directo sin bloquear la app.
- [ ] No queda FFmpeg ni servidor loopback al salir.
- [ ] Se prueba reproducción, pausa, seek, cambio de pista y crossfade en WebView2 real.
- [ ] No aparecen URLs firmadas ni cookies en `debug.log` ni en el diagnóstico.
