# Privacidad de Sonqo

**Sonqo — Tu música, sin cortes**

Última actualización de este documento: 26 de noviembre de 2026.

## Resumen

Sonqo es una aplicación de escritorio local para Windows. No incluye un backend propio, cuentas de Sonqo, analítica, publicidad ni telemetría. Para funcionar, se conecta a servicios de YouTube/Google y usa bibliotecas de terceros.

El nombre comercial es Sonqo. El identifier técnico sigue siendo `com.ytmusicme.player` para conservar la ubicación de `state.json`, cookies y datos de WebView2. El repositorio y los nombres internos no cambian.

## Datos que se guardan localmente

| Dato | Ubicación habitual | Finalidad |
|---|---|---|
| Cola, canción actual, recientes y volumen | `state.json` | Restaurar la reproducción |
| Velocidad, normalización y crossfade | `state.json` | Preferencias de audio |
| Estadísticas de escucha | `state.json` | Resumen local |
| Playlists locales y salida de audio | `state.json` | Organización y preferencia de dispositivo |
| URLs temporales de streams | Memoria del reproductor | Evitar resolver de nuevo una URL vigente; no se guardan en estado ni respaldos |
| Ruta del archivo de cookies | `state.json` | Localizar la sesión; no guarda el contenido |
| Búsquedas recientes, puntos A-B, cues y planes de mezcla | `localStorage` | Funciones del reproductor |
| Alias de canciones | `localStorage` y respaldos | Sustituir versiones no disponibles |
| Cookies de YouTube/Google | `cookies.txt` en datos de la app | Inicio de sesión y funciones privadas |
| Autorización derivada | `cookies.txt.auth.json` | Autenticar `ytmusicapi` |
| Eventos de diagnóstico | `debug.log`, `debug.log.1` | Diagnóstico local |
| Respaldos | Ruta elegida por el usuario | Exportar/restaurar datos |

Directorio de datos habitual en Windows:

```text
%APPDATA%\com.ytmusicme.player
```

No cambies este identifier por el nombre comercial: podría crear una carpeta nueva y hacer parecer que se perdieron datos. Las versiones antiguas podían guardar `streamCache` en `state.json`; la versión actual purga ese campo al iniciar y deja las URLs firmadas solo en memoria.

## Datos de cuenta y cookies

La ventana de login carga `https://music.youtube.com`. Sonqo no recibe tu contraseña de Google. Al confirmar el inicio de sesión, la app lee cookies del WebView y guarda las correspondientes a dominios YouTube/Google en un archivo Netscape.

Python puede derivar cabeceras de autorización, incluido un hash `SAPISIDHASH`, para consultar la cuenta. Estos archivos permiten usar la sesión y deben tratarse como credenciales.

El backend borra `cookies.txt` y `cookies.txt.auth.json` y limpia la ruta del estado. «Desconectar cuenta» y **Privacidad y datos → Borrar cookies** usan esa operación. Para revocar también la sesión del WebView, cierra sesión en Google/YouTube y borra los datos del sitio.

## Destinos de red

Sonqo no declara un servidor de recopilación propio. Según la función utilizada, puede comunicarse con:

| Destino | Motivo |
|---|---|
| `music.youtube.com` y `youtube.com` | Login, metadatos, biblioteca, letras, valoraciones y resolución de audio |
| Dominios de stream de YouTube, como `googlevideo` | Reproducción y análisis de fragmentos |
| `i.ytimg.com`, `googleusercontent.com` y `ggpht.com` | Portadas e imágenes |
| GitHub | Componente remoto de yt-dlp (`ejs:github`) cuando se utiliza |
| PyPI | Actualización de yt-dlp mediante pip en el flujo que lo permite |
| Fuente configurada por `imageio-ffmpeg` | Obtención de un binario FFmpeg si el paquete no dispone de uno local |

Durante el desarrollo también se usan los registros de npm y Cargo para instalar y compilar dependencias. No son servicios de analítica de Sonqo.

Las URLs de stream pueden incluir parámetros temporales de autorización. El proxy local integrado evita entregar esa URL al frontend cuando el EQ está activo, pero FFmpeg la recibe como argumento local. Su reproducción aún debe validarse con la CSP de WebView2.

## Proxy de audio

El proxy escucha únicamente en `127.0.0.1`, usa un puerto aleatorio y una ruta con token. Transmite MP3 hacia el WebView y no escribe audio en disco. No registra peticiones HTTP ni URLs firmadas.

Otros procesos locales que conozcan la URL podrían acceder mientras el proxy esté activo. La URL no debe exportarse ni compartirse.

## Logs y diagnóstico

Los eventos de depuración se rotan alrededor de 1 MiB. Pueden incluir búsquedas, identificadores de canciones, títulos, rutas y errores.

El informe diagnóstico aplica redacción a cabeceras sensibles y parámetros de URLs firmadas, pero no garantiza que todo dato personal desaparezca. Revísalo antes de enviarlo. Es un archivo de texto aunque la UI sugiera `.json`. No compartas cookies, `state.json`, backups ni logs sin sanear.

## Respaldos

Un respaldo JSON puede contener la cola, recientes, estadísticas, rutas de cookies, listas de «Me gusta», playlists y alias. No incluye el contenido de `cookies.txt` y el exportador elimina `state.streamCache` para no guardar URLs firmadas. Sigue siendo un archivo privado.

El respaldo no es una copia de tu cuenta de YouTube ni sincroniza cambios con Google. Los puntos A-B, cues y algunos datos de `localStorage` no se exportan actualmente.

Consulta [Cookies y respaldos](docs/cookies-y-respaldos.md) para el procedimiento.

## Controles de privacidad

En **Privacidad y datos** puedes:

- Borrar historial de escucha, estadísticas y búsquedas recientes.
- Borrar cookies y desconectar la cuenta.
- Borrar caché de streams, precargas, análisis, alias y planes de mezcla.
- Exportar un diagnóstico saneado.

Borrar caché puede eliminar alias usados para recuperar canciones. Las playlists locales y preferencias se conservan salvo que pertenezcan a los datos borrados. Para una eliminación total, usa los pasos siguientes.

## Conservación y eliminación

No hay una retención remota definida por Sonqo. Los datos permanecen en el equipo hasta que se eliminen, o según las políticas independientes de YouTube/Google.

Para eliminar los datos locales:

1. Exporta un respaldo solo si deseas conservarlo.
2. Desconecta la cuenta y cierra Sonqo.
3. Borra `%APPDATA%\com.ytmusicme.player`.
4. Borra los datos de WebView2/localStorage asociados si quieres eliminar también la sesión del sitio.
5. Revisa `%USERPROFILE%\.ytmusicme` para los marcadores de actualización de yt-dlp.
6. Conserva o destruye los respaldos externos según tu decisión.

Desinstalar el programa no garantiza que Windows borre la carpeta de datos.

## Menores y terceros

Sonqo no está diseñado como un servicio con perfiles infantiles ni con controles parentales propios. El acceso a contenidos depende de la cuenta y de los ajustes de YouTube/Google.

## Cambios en esta política

Si se añaden telemetría, sincronización, crash reporting o actualizaciones automáticas, este documento debe actualizarse antes de habilitarlos. No se presupone ninguno de esos servicios en la versión actual.

## Contacto

No hay una dirección de privacidad configurada en este repositorio. Para consultas sobre datos, utiliza un canal privado acordado con el mantenedor y no envíes secretos ni archivos de sesión.
