# Desarrollo de Sonqo, pruebas y build

**Nombre visible y wordmark:** Sonqo. **Eslogan:** Tu música, sin cortes.

El repositorio, el paquete y el identifier `com.ytmusicme.player` no cambian.

## Mapa del repositorio

```text
.
├── src/                         Frontend TypeScript/Vite
│   ├── main.ts                  UI, vistas, modales y eventos
│   ├── player.ts                Cola, reproducción, recuperación y persistencia
│   ├── api.ts                   Contrato de comandos Tauri
│   ├── covers.ts / waveform.ts  Portadas y onda decorativa
│   └── types.ts                 Tipos compartidos del frontend
├── src-tauri/
│   ├── src/lib.rs               App, ventanas, bandeja, estado, cookies y comandos
│   ├── src/main.rs              Entry point del ejecutable
│   ├── src/audio_proxy.rs       Ciclo de vida Rust del proxy de audio
│   ├── src/storage.rs           Escritura atómica y recuperación de estado
│   ├── src/debug_log.rs         Rotación de logs
│   ├── src/diagnostics.rs       Informe diagnóstico saneado
│   ├── capabilities/            Permisos Tauri
│   ├── Cargo.toml / Cargo.lock  Dependencias Rust
│   └── tauri.conf.json          Ventanas, bundle y recursos
├── ytm_bridge.py                Protocolo JSON y lógica Python principal
├── audio_proxy.py               Proxy loopback + FFmpeg + EQ
├── tests/                       Pruebas Python y Node
├── requirements.txt             Dependencias Python de ejecución
├── requirements-build.txt      Ejecución + PyInstaller
├── scripts/build-python-sidecar.ps1  Construcción del sidecar
├── package.json                 Scripts y dependencias Node
└── package-lock.json            Resolución reproducible de npm
```

No edites `dist`, `src-tauri/target`, `src-tauri/gen`, `node_modules`, `__pycache__` ni archivos generados.

## Preparación

Sigue [Instalación en Windows](instalacion-windows.md). Para desarrollo necesitas Node, Python, Rust/MSVC y WebView2. FFmpeg lo resuelve `imageio-ffmpeg`.

```powershell
npm ci
py -3.12 -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
python -m pip install -r requirements-build.txt
```

## Ciclo diario

En un clon limpio, construye primero el sidecar:

```powershell
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File scripts/build-python-sidecar.ps1 -TargetTriple x86_64-pc-windows-msvc
npm run tauri dev
```

- `beforeDevCommand` ejecuta `npm run dev`.
- Vite usa el puerto fijo `1421`; si está ocupado, libera ese puerto en lugar de cambiarlo silenciosamente.
- En debug, Rust ejecuta `python ytm_bridge.py …` con el Python del `PATH`.
- Los cambios de TypeScript se recargan mediante Vite. Los cambios Rust o en la configuración Tauri requieren reiniciar `tauri dev`.

## Pruebas

### Python

```powershell
python -m unittest discover -s tests -p "test_*.py" -v
```

Una sola prueba:

```powershell
python -m unittest tests.test_audio_proxy.FilterTests.test_builds_one_equalizer_per_band -v
```

Las pruebas cubren metadatos, resolución de artistas/álbumes, alternativas, streams, actualización de yt-dlp, análisis de transición y proxy FFmpeg/EQ. Red, FFmpeg y procesos se simulan cuando corresponde; no uses credenciales reales.

### Node

```powershell
npm run test:recovery
```

El runner de Node transpila `src/player.ts` en memoria y ejecuta el reproductor con un `Audio` falso. Cubre recuperación, URLs caducadas, precarga, alias y elección de alternativas.

### Rust

Tauri declara `externalBin`, así que Cargo necesita el sidecar incluso en un clon limpio:

```powershell
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File scripts/build-python-sidecar.ps1 -TargetTriple x86_64-pc-windows-msvc
cargo check --locked --manifest-path src-tauri/Cargo.toml
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

Las pruebas Rust incluyen serialización del estado, escritura atómica, cuarentena de JSON corrupto, rotación de logs y saneado de diagnósticos.

Una prueba concreta, desde `src-tauri`:

```powershell
cargo test --locked corrupt_file_is_quarantined_and_returns_none
```

### Build frontend

```powershell
npm run build
```

Ejecuta `tsc` en modo estricto y después Vite. Un error de TypeScript impide publicar el bundle.

## Probar el puente Python manualmente

Con el entorno virtual activo:

```powershell
python ytm_bridge.py auth
python ytm_bridge.py search "nombre de canción"
python ytm_bridge.py loudness dQw4w9WgXcQ
```

El comando imprime una sola respuesta JSON. Para funciones privadas, añade como último argumento una ruta existente a `cookies.txt`. No compartas la salida de `auth`, URLs de stream ni contenido de cookies.

Comandos disponibles:

- Búsqueda y metadatos: `search`, `artist`, `album`, `resolve_artist`, `resolve_album`.
- Biblioteca: `playlists`, `playlist`, `liked`, `history`, `suggestions`.
- Reproducción: `stream`, `audio_proxy`, `loudness`, `transition`, `alternatives`.
- Cuenta: `auth`, `rate`.
- Mantenimiento: `update [force]`.
- Legado: `login <ruta>`; no es el flujo principal de la app.

## Build de escritorio

```powershell
npm run tauri build
```

`beforeBuildCommand` ejecuta el frontend y `scripts/build-python-sidecar.ps1`. El script genera `src-tauri/binaries/ytm-bridge-<target-triple>.exe`, declarado mediante `externalBin`. El perfil debug usa Python y el perfil release busca el sidecar junto al ejecutable. Consulta [Sidecar PyInstaller](pyinstaller-sidecar.md) antes de dar por válido un release.

## Verificación manual en WebView2

Una compilación correcta no sustituye esta comprobación:

1. Ventana principal, búsqueda, biblioteca, detalle de artista/álbum y letras.
2. Login en la ventana separada; no inyectar estilos ni scripts visuales en YouTube Music.
3. Reproducción, pausa, siguiente, anterior, volumen, seek y atajos multimedia.
4. Proxy/EQ; cambiar ganancias, pista y dispositivo no debe dejar FFmpeg huérfano ni bloquear la reproducción.
5. Crossfade, loops, cues y normalización.
6. Exportar/importar un respaldo en una ruta temporal.
7. Desconectar cuenta y comprobar el borrado real de archivos de sesión.
8. Bandeja: mostrar/ocultar y salir.
9. Teclado, foco visible, zoom al 200 %, textos largos, estados vacío/error y sin conexión.
10. `prefers-reduced-motion` y carátulas claras/oscuras.

## CI

El workflow de Windows ejecuta pruebas Python, `npm run test:recovery`, validación de JSON, `npm run build`, construcción y prueba de humo del sidecar, `cargo check` y `cargo test`. Las auditorías de dependencias son informativas y no requieren secretos. Detalles en [CI Windows](ci.md).
