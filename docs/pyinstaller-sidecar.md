# Sidecar PyInstaller de Sonqo

**Nombre visible:** Sonqo. El ejecutable técnico del sidecar conserva el nombre `ytm-bridge`.

## Modos de ejecución

Rust selecciona el modo según el perfil de compilación:

| Modo | Ejecutable | Requisitos |
|---|---|---|
| Debug | `python ytm_bridge.py …` | Python y `requirements.txt` en el entorno activo |
| Release | `ytm-bridge.exe` o `ytm-bridge-x86_64-pc-windows-msvc.exe` | Sidecar junto al ejecutable principal |

El sidecar se busca en el directorio de `current_exe()`. No se busca en el directorio de trabajo ni en el `PATH` para releases.

La configuración actual de Tauri declara `externalBin: ["binaries/ytm-bridge"]` y `beforeBuildCommand` ejecuta el script de PyInstaller. El archivo debe existir antes de compilar Rust; un clon limpio falla en `cargo check/test` si todavía no se ha construido.

## Preparar un entorno limpio

No construyas PyInstaller desde un entorno con paquetes de desarrollo innecesarios. Usa una máquina o entorno dedicado:

```powershell
py -3.12 -m venv .venv-sidecar
.\.venv-sidecar\Scripts\Activate.ps1
python -m pip install --upgrade pip
python -m pip install -r requirements-build.txt
```

Revisa y actualiza los archivos de requisitos cuando corresponda. El repositorio usa rangos, no un hash lockfile; para releases reproducibles, registra las versiones exactas y hashes aprobados en el procedimiento de build.

## Construcción canónica

Usa el script del repositorio desde la raíz:

```powershell
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File scripts/build-python-sidecar.ps1 -TargetTriple x86_64-pc-windows-msvc
```

El script:

- Intenta obtener el target triple de `rustc` o acepta `-TargetTriple`. CI pasa el target explícito para Windows x64.
- Comprueba que Python y el target tengan la misma arquitectura.
- No instala paquetes: exige `requirements-build.txt`.
- Ejecuta PyInstaller en `onefile`, sin UPX y con consola para stdout.
- Recolecta submódulos y datos de `ytmusicapi`, `yt_dlp` e `imageio_ffmpeg`.
- Genera `src-tauri/binaries/ytm-bridge-<target-triple>.exe`.

Para otro intérprete:

```powershell
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File scripts/build-python-sidecar.ps1 -Python .\.venv-sidecar\Scripts\python.exe
```

Un build ARM64 usa `aarch64-pc-windows-msvc`, pero no se ha verificado en este proyecto.

## Integración con Tauri

`src-tauri/tauri.conf.json` declara:

```json
"externalBin": ["binaries/ytm-bridge"]
```

El archivo físico para Windows x64 es `ytm-bridge-x86_64-pc-windows-msvc.exe`. `beforeBuildCommand` ejecuta el script después de `npm run build`, de modo que `npm run tauri build` prepara e incluye el sidecar.

Para `cargo check/test` desde un clon limpio, ejecuta antes el script manualmente. No copies binarios de otra arquitectura ni construyas de forma cruzada: PyInstaller no lo permite.

## Bloqueos actuales de un sidecar funcional

El sidecar ya se genera y supera pruebas de humo, pero aún hay que cerrar estos puntos:

1. **«Me gusta» congelado.** `_resolve_stream` ya usa la API de yt-dlp dentro del proceso cuando `sys.frozen` es verdadero. `liked` todavía usa `sys.executable -m yt_dlp`, por lo que esa ruta falla en PyInstaller y debe migrarse a la API interna.
2. **Actualización de yt-dlp.** `update_ytdlp` ya detecta el modo congelado y devuelve un mensaje para actualizar Sonqo, sin invocar pip. Falta validar el procedimiento completo de release y que la UI presente ese mensaje correctamente.
3. **Dependencias dinámicas.** Hay que comprobar en Windows limpio que ytmusicapi, yt-dlp, sus componentes remotos y FFmpeg funcionan desde el bundle.
4. **Ciclo de vida.** El sidecar debe responder a stdin EOF y no dejar procesos FFmpeg hijos.

No se debe volver a introducir `pip` dentro del ejecutable congelado. La actualización debe reemplazar el bundle completo de Sonqo mediante un mecanismo verificado.

## Pruebas de humo del sidecar

Desde la raíz del repositorio:

```powershell
.\src-tauri\binaries\ytm-bridge-x86_64-pc-windows-msvc.exe auth
.\src-tauri\binaries\ytm-bridge-x86_64-pc-windows-msvc.exe search "prueba"
```

Comprueba:

- Una sola línea JSON por invocación.
- Código de salida correcto.
- Búsqueda sin cookies y búsqueda privada con una cuenta de prueba.
- Resolución de un stream público sin filtrar la URL.
- Proxy EQ con una canción pública y reproducción desde la URL loopback.
- Borrado del proceso al cerrar stdin.
- Funcionamiento con el equipo sin Python instalado.
- Ausencia de ventanas de consola emergentes.

Para una prueba aislada, usa una VM o perfil de Windows sin Python en `PATH`. No uses tu cuenta principal ni guardes cookies de prueba en el repositorio.

## Firmas y licencias del bundle

PyInstaller combina código y binarios de terceros. El release debe conservar los avisos y licencias de Python, ytmusicapi, yt-dlp, imageio-ffmpeg/FFmpeg y las bibliotecas nativas que se incluyan. Verifica el inventario real del bundle; no supongas que una herramienta lo genera automáticamente.

La firma Authenticode del instalador y del sidecar es un paso posterior y está pendiente de credenciales. No incrustes contraseñas de certificados en comandos versionados ni en el workflow.

## Criterios de aceptación

- [ ] `tauri build` coloca el sidecar junto al ejecutable sin pasos manuales.
- [ ] El sidecar incluye `audio_proxy.py` y un FFmpeg con `libmp3lame`.
- [ ] Todas las rutas de yt-dlp, incluida `liked`, funcionan sin invocar `sys.executable -m`.
- [ ] La actualización de yt-dlp tiene una estrategia explícita para releases congelados.
- [ ] La app funciona en Windows sin Python ni Node instalados.
- [ ] No quedan procesos hijos al cerrar la app.
- [ ] Se genera inventario de dependencias, licencias y hashes.
- [ ] Instalador y ejecutables se firman cuando existan credenciales aprobadas.
