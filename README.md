# Sonqo

**Tu música, sin cortes**

Sonqo es un reproductor de escritorio para YouTube Music, construido con **Tauri 2**, **Rust**, **TypeScript/Vite** y un puente **Python**. La interfaz es propia, en español y con tema oscuro; el inicio de sesión se realiza en una ventana WebView2 independiente que carga `https://music.youtube.com`.

- **Nombre visible y wordmark:** Sonqo.
- **Versión documentada:** 0.2.0, en preparación.
- **Plataforma objetivo:** Windows x64 con WebView2. No se afirma compatibilidad con macOS o Linux.

> **Compatibilidad de datos:** el identifier de Tauri sigue siendo `com.ytmusicme.player`. No debe cambiarse por el nombre comercial: Tauri lo utiliza para localizar datos de la app y ayudaría a conservar `state.json`, cookies y datos de WebView2 entre versiones. El repositorio público es `rodrigomaldonadov/sonqo-music-player`; el paquete Rust/Node, las rutas internas y las claves de almacenamiento existentes permanecen sin cambios.

> Proyecto independiente no afiliado a YouTube ni a Google. La interfaz de terceros puede cambiar sin previo aviso; algunas funciones dependen de detalles internos de YouTube Music.

## Qué incluye

- Interfaz propia con búsqueda, biblioteca, artistas, álbumes, letras y portadas.
- Cola, reproductor, precarga, repetición, aleatorio, velocidad y atajos multimedia globales.
- Inicio de sesión integrado y soporte para una ruta propia de `cookies.txt`.
- Recuperación de streams caducados y alternativas cuando una canción deja de estar disponible.
- Crossfade automático, análisis de entrada/salida y normalización de volumen basada en loudness declarada.
- Controles DJ de loops, hot cues y estadísticas locales de escucha.
- Respaldo e importación JSON, incluyendo alias de canciones.
- Bandeja del sistema, mini reproductor y ventana principal sin decoraciones nativas.
- Diagnóstico saneado, escritura atómica del estado y recuperación de archivos temporulares.

### Estado de audio procesado y distribución

La rama 0.2.0 contiene el flujo de **proxy local FFmpeg + ecualizador de 10 bandas**, integrado en el reproductor y en la UI, y un sidecar PyInstaller para builds de release. La CSP, las frecuencias y el sidecar se validaron en la build release; queda pendiente una prueba en una Windows limpia. Consulta [proxy FFmpeg/EQ](docs/audio-proxy-eq.md) y [sidecar PyInstaller](docs/pyinstaller-sidecar.md).

El build de depuración ejecuta `ytm_bridge.py` con el Python del entorno. `tauri build` construye el sidecar y lo declara en `externalBin`; debe quedar junto al ejecutable. El repositorio no define un proceso automático de firma ni de actualización.

## Requisitos de Windows

| Componente | Requisito |
|---|---|
| Sistema | Windows 10/11 x64 |
| WebView2 | Evergreen Runtime instalado |
| Node.js | LTS compatible; se recomienda Node 22 o 24 |
| npm | Incluido con Node.js; usar `npm ci` con el lockfile |
| Python | Python 3.12 x64 recomendado para desarrollo |
| Rust | estable con toolchain MSVC |
| Visual Studio | Build Tools con «Desarrollo de escritorio con C++» y Windows SDK |
| FFmpeg | Lo proporciona `imageio-ffmpeg`; no tiene que estar en `PATH` para el flujo actual |

Guía detallada: [Instalación en Windows](docs/instalacion-windows.md).

## Inicio rápido para desarrollo

Desde la raíz del repositorio, en PowerShell:

```powershell
npm ci

py -3.12 -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
python -m pip install -r requirements-build.txt
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File scripts/build-python-sidecar.ps1 -TargetTriple x86_64-pc-windows-msvc

npm run tauri dev
```

Mantén activo el entorno virtual en la misma terminal: en depuración, Rust ejecuta `python` desde el `PATH`. La aplicación abre la ventana principal y Vite usa el puerto fijo `1421`.

Para solo compilar el frontend:

```powershell
npm run build
```

Para generar un bundle de escritorio:

```powershell
npm run tauri build
```

`tauri build` ejecuta el script de PyInstaller antes de empaquetar. Para ejecutar `cargo check/test` desde un clon limpio, construye antes el sidecar; de lo contrario Tauri no encuentra `src-tauri/binaries/ytm-bridge-<target-triple>.exe`. El sidecar resuelve streams y «Me gusta» en modo congelado, y no intenta actualizarse con pip. Consulta [Sidecar PyInstaller](docs/pyinstaller-sidecar.md) y [Publicación y rollback](docs/publicacion.md).

## Comandos principales

| Comando | Uso |
|---|---|
| `npm run dev` | Servidor Vite del frontend; sin comandos Tauri |
| `npm run tauri dev` | App real en WebView2 y puente Python |
| `npm run build` | TypeScript estricto + bundle Vite |
| `npm run test:recovery` | Pruebas Node del reproductor y su recuperación |
| `python -m unittest discover -s tests -p "test_*.py" -v` | Pruebas Python |
| `cargo check --locked --manifest-path src-tauri/Cargo.toml` | Comprobación Rust |
| `cargo test --locked --manifest-path src-tauri/Cargo.toml` | Pruebas Rust |
| `npm run tauri build` | Bundle de escritorio Tauri |

Las pruebas actuales usan mocks para red y FFmpeg; no requieren cookies ni credenciales.

## Documentación

- [Instalación en Windows](docs/instalacion-windows.md)
- [Desarrollo, pruebas y build](docs/desarrollo.md)
- [Arquitectura Rust/TypeScript/Python](docs/arquitectura.md)
- [Proxy FFmpeg y ecualizador](docs/audio-proxy-eq.md)
- [Sidecar PyInstaller](docs/pyinstaller-sidecar.md)
- [Cookies, privacidad y respaldos](docs/cookies-y-respaldos.md)
- [Solución de problemas](docs/solucion-de-problemas.md)
- [CI Windows](docs/ci.md)
- [Publicación, firma, updater y rollback](docs/publicacion.md)
- [Política de privacidad](PRIVACY.md)
- [Seguridad](SECURITY.md)
- [Cambios por versión](CHANGELOG.md)

## Datos y seguridad

La app no incluye un backend propio ni telemetría. Los datos de reproducción y configuración se guardan localmente; las cookies permiten acceder a funciones de la cuenta y deben tratarse como secretos.

No publiques `cookies.txt`, `cookies.txt.auth.json`, `state.json`, `debug.log`, respaldos, certificados ni URLs firmadas. «Desconectar cuenta» elimina los archivos de sesión; el panel **Privacidad y datos** también permite borrar historial y caché. Consulta [Cookies y respaldos](docs/cookies-y-respaldos.md).

La firma Authenticode y el updater están **pendientes de credenciales y configuración**. No se inventan endpoints, claves públicas, servicios de hosting ni secretos en este repositorio.

## Verificación recomendada

Además de las pruebas automatizadas, prueba el instalador y la app en Windows/WebView2 real: inicio de sesión, reproducción, proxy/EQ y su fallback, atajos, bandeja, cierre a bandeja, respaldo/restauración, desconexión, zoom al 200 %, navegación por teclado y `prefers-reduced-motion`.
