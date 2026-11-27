# Solución de problemas de Sonqo

**Sonqo — Tu música, sin cortes**

## Antes de diagnosticar

1. Anota la versión, edición/arquitectura de Windows y si el fallo ocurre en desarrollo o en un instalador.
2. Reproduce el problema con la app real en WebView2, no solo con `npm run dev`.
3. Exporta un diagnóstico desde la app si está disponible.
4. Revisa el diagnóstico antes de compartirlo. No adjuntes cookies, `state.json`, backups, URLs firmadas ni tokens.

## Instalación y arranque

| Síntoma | Causa probable | Solución |
|---|---|---|
| `python` no se reconoce en `tauri dev` | Entorno virtual no activado o Python fuera del `PATH` | Activa `.venv\Scripts\Activate.ps1` en la misma terminal y comprueba `python --version` |
| El release dice que no puede ejecutar el puente | Falta `ytm-bridge.exe` junto al `.exe` | Reconstruye/instala el sidecar; consulta [PyInstaller](pyinstaller-sidecar.md) |
| WebView2 no se inicia | Runtime ausente o dañado | Instala/repara WebView2 Evergreen y reinicia Windows |
| Vite falla por puerto 1421 | Otra app usa el puerto | Cierra el proceso que lo ocupa; no cambies el puerto sin revisar `devUrl` |
| Error de compilación MSVC | Faltan C++ o Windows SDK | Instala «Desarrollo de escritorio con C++» y el SDK |
| `npm ci` falla | `package.json` y lockfile difieren | Restaura ambos desde la misma revisión; no uses `npm install` para CI |
| Node demasiado antiguo | Una dependencia requiere Node 20+ | Usa Node LTS 22/24 y abre una terminal nueva |

## Cuenta y biblioteca

| Síntoma | Causa probable | Solución |
|---|---|---|
| «Aún no detectamos la sesión» | Login incompleto o cookies aún no disponibles | Termina el login, espera la carga y pulsa **Ya inicié sesión** otra vez |
| Biblioteca vacía | Sin sesión, cookies caducas o consulta web fallida | Reautentica; revisa conexión; prueba de nuevo |
| «Desconectar» no borra archivos | Permisos, OneDrive o un fallo de escritura | Revisa `cookies.txt` y `.auth.json`, permisos y espacio; vuelve a intentar desde Privacidad y datos |
| La ruta propia no se guarda | El archivo no existe o no es accesible | Usa una ruta absoluta existente; no pegues el contenido en la app |
| «Me gusta» vacío tras importar | El backup no lo incluye o la consulta falló | Exporta con sesión válida y revisa el campo `liked` |

## Reproducción y streams

| Síntoma | Causa probable | Solución |
|---|---|---|
| «Vídeo no disponible» | Contenido retirado, privado o restringido | Usa una alternativa ofrecida; no reintentes en bucle |
| «Restricción de edad» o «exclusivo para miembros» | La cuenta no tiene acceso | Inicia sesión con una cuenta autorizada |
| «Manifiesto HLS/DASH no reproducible» | yt-dlp solo devolvió manifiesto | Actualiza yt-dlp; prueba el proxy/EQ cuando esté integrado |
| Stream caducado | URL firmada temporal | Pulsa **Reintentar**; el reproductor también intenta renovarla y conservar la posición |
| Error temporal repetido | Cambio de formato de YouTube o yt-dlp desactualizado | Comprueba red y actualiza yt-dlp; el puente limita los reintentos automáticos |
| Sin sonido | Volumen/dispositivo, bloqueo de autoplay o proxy detenido | Comprueba volumen, selecciona dispositivo y vuelve a reproducir |
| El seek falla con proxy | El proxy MP3 no implementa `Range` | Reinicia la pista o usa el modo directo si está disponible |

## Proxy FFmpeg/EQ

| Síntoma | Causa probable | Solución |
|---|---|---|
| El EQ no cambia el audio | El elemento usa la URL directa | Comprueba que `audio.src` apunta a `http://127.0.0.1:` |
| HTTP 404 | Token obsoleto o proxy reiniciado | Solicita una URL nueva y actualiza el elemento |
| HTTP 503 | FFmpeg no pudo iniciar | Revisa binario, `libmp3lame` y formato de fuente |
| No se encuentra FFmpeg | `imageio-ffmpeg` no tiene un binario utilizable | Reinstala la dependencia en un entorno limpio; en sidecar, revisa su recolección |
| Latencia inicial alta | Conexión y recodificación MP3 | Espera el primer bloque; no es un fallo de la UI |
| FFmpeg queda en el Administrador de tareas | Cierre anormal del puente Python | Cierra la app y termina solo el proceso FFmpeg identificado de esta app |
| Firewall bloquea | El proxy intenta un vínculo no local | Debe escuchar en `127.0.0.1`; no abras el puerto al exterior |

Pruebas:

```powershell
python -m unittest tests.test_audio_proxy -v
cargo test --locked --manifest-path src-tauri/Cargo.toml audio_proxy
```

## Respaldos y estado

| Síntoma | Causa probable | Solución |
|---|---|---|
| «Formato de respaldo no válido» | Versión distinta de 1/2 o falta `state.queue` | Restaura un backup original; no cambies la versión a mano |
| No se puede escribir el respaldo | Ruta inexistente, permisos o OneDrive bloqueado | Elige una carpeta local escribible y vuelve a exportar |
| Se perdió la cola tras iniciar | `state.json` corrupto o guardado interrumpido | Busca `state.json.tmp`, `state.json.corrupt-*` y un respaldo JSON |
| Las estadísticas reaparecen por defecto | Estado no recuperable | Importa un respaldo; los archivos corruptos se conservan para inspección |
| Faltan puntos A-B o cues tras restaurar | No forman parte del respaldo JSON | Son datos de `localStorage`; expórtalos por separado si se añade soporte |

## Logs y diagnóstico

Archivos habituales:

```text
%APPDATA%\com.ytmusicme.player\debug.log
%APPDATA%\com.ytmusicme.player\debug.log.1
```

El log rota alrededor de 1 MiB. El diagnóstico incluye como máximo los últimos 5000 eventos y aplica saneado, pero puede contener búsquedas, títulos e IDs. Aunque la UI sugiere una extensión `.json`, el backend escribe un informe de texto, no un documento JSON. Si hay un error de escritura, comprueba permisos y espacio en disco.

## Actualizaciones

- La app puede comprobar/actualizar yt-dlp en desarrollo mediante pip. En un sidecar congelado no invoca pip y muestra que yt-dlp se actualiza con Sonqo.
- Si «Me gusta» falla solo en release, `liked` aún puede estar invocando yt-dlp como módulo del intérprete; usa desarrollo hasta migrar esa ruta.
- No hay un updater de la aplicación habilitado. La ausencia de «Buscar actualizaciones» es esperada.
- Para actualizar la app, descarga una release verificada y sigue el procedimiento de [Publicación y rollback](publicacion.md).

## Recopilar información útil

Incluye, sin secretos:

- Versión de la app y commit revisado.
- Comando exacto que falla y hora aproximada.
- Sistema/arquitectura y modo debug/release.
- Pasos mínimos para reproducir.
- Mensaje de error saneado.
- Resultado de `node --version`, `npm --version`, `python --version`, `rustc --version`.
- Si el fallo es de audio: origen directo/proxy, banda de EQ y resultado de las pruebas.

No incluyas tokens, cabeceras `Cookie`/`Authorization`, contenido de `cookies.txt`, URLs `googlevideo` completas ni archivos de respaldo.
