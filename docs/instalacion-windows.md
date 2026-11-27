# Instalación de Sonqo en Windows

**Sonqo — Tu música, sin cortes**

Esta guía cubre Windows 10/11 x64 y WebView2. La app está pensada para WebView2; un navegador genérico no sustituye la verificación del wrapper, los atajos globales ni la bandeja.

## 1. Requisitos

### Sistema y WebView2

1. Usa una cuenta de Windows con permisos para instalar aplicaciones de escritorio.
2. Instala **Microsoft Edge WebView2 Evergreen Runtime** si aún no está presente. Muchos equipos ya lo traen.
3. No ejecutes la app como administrador salvo que exista una razón concreta.

### Node.js y npm

Instala una versión LTS de Node.js. Se recomienda Node 22 o 24 para desarrollo; el lockfile contiene dependencias que requieren Node 20 o superior. Evita mezclar instalaciones de Node en el `PATH`.

```powershell
node --version
npm --version
```

### Python

Para desarrollo, usa Python 3.12 x64. Marca la opción de añadir Python al `PATH` o activa siempre el entorno virtual antes de iniciar Tauri.

```powershell
py -3.12 --version
python --version
```

Las dependencias de ejecución están declaradas en `requirements.txt`: `ytmusicapi`, `yt-dlp` e `imageio-ffmpeg`. `requirements-build.txt` añade PyInstaller y se usa para compilar el sidecar y reproducir CI.

### Rust y Visual Studio

Instala Rust mediante `rustup` con el toolchain MSVC y Visual Studio Build Tools con:

- «Desarrollo de escritorio con C++».
- Windows SDK apropiado para la versión de Windows.
- Herramientas de compilación MSVC x64.

```powershell
rustup default stable-msvc
rustc --version
cargo --version
```

### FFmpeg

El análisis de transiciones y el proxy actual obtienen FFmpeg mediante `imageio-ffmpeg`; por eso no es obligatorio añadir `ffmpeg` al `PATH`. Si necesitas una instalación de sistema para diagnóstico o para una integración futura, instala un build oficial y verifica:

```powershell
ffmpeg -version
```

No confundas «FFmpeg no está en `PATH`» con «el binario de `imageio-ffmpeg` no está disponible». La primera puede ser normal; la segunda impide el análisis y el proxy.

## 2. Preparar el repositorio

Clona el repositorio o abre una copia local. No copies `node_modules`, `dist`, `src-tauri/target`, entornos virtuales ni archivos de sesión desde otro equipo.

```powershell
git clone https://github.com/rodrigomaldonadov/sonqo-music-player.git
Set-Location sonqo-music-player
npm ci
```

`npm ci` usa `package-lock.json` y falla si el lockfile no coincide con `package.json`. No uses `npm install` para reproducir CI.

## 3. Entorno Python

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
python -m pip install -r requirements-build.txt
```

Si PowerShell bloquea la activación, no desactives la política de ejecución de todo el sistema. Puedes invocar el intérprete directamente:

```powershell
.\.venv\Scripts\python.exe -m pip install -r requirements-build.txt
.\.venv\Scripts\python.exe -m unittest discover -s tests -p "test_*.py" -v
```

Para `npm run tauri dev`, Rust busca el comando `python`. Si usas el intérprete directo, añade `.venv\Scripts` al `PATH` de esa terminal o activa el entorno.

## 4. Ejecutar en desarrollo

En el primer inicio de un clon limpio, construye el sidecar declarado en `externalBin`:

```powershell
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File scripts/build-python-sidecar.ps1 -TargetTriple x86_64-pc-windows-msvc
npm run tauri dev
```

Qué esperar:

- Vite se inicia en `http://localhost:1421`.
- Se abre la ventana principal de 1180×760, mínima 860×600.
- El cierre de la ventana principal la oculta; «Salir» en la bandeja termina la app.
- Las teclas multimedia de reproducir/pausar, anterior y siguiente están registradas globalmente.
- La ventana `login` carga YouTube Music y permanece oculta hasta abrir el inicio de sesión.

`npm run dev` solo sirve el frontend. En un navegador, las llamadas `invoke` de Tauri no funcionan y no es una prueba válida de la app de escritorio.

## 5. Compilar

```powershell
npm run build
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File scripts/build-python-sidecar.ps1 -TargetTriple x86_64-pc-windows-msvc
cargo check --locked --manifest-path src-tauri/Cargo.toml
cargo test --locked --manifest-path src-tauri/Cargo.toml
npm run tauri build
```

El script de PyInstaller es necesario antes de Cargo porque `externalBin` exige que el archivo exista durante la compilación. `npm run tauri build` vuelve a ejecutarlo mediante `beforeBuildCommand`.

El bundle se genera normalmente bajo `src-tauri/target/release/bundle/`. Los instaladores concretos dependen de los targets configurados en `tauri.conf.json`.

## 6. Instalar un build empaquetado

Antes de instalar un release:

1. Comprueba que la versión y el checksum coincidan con la fuente de distribución.
2. Verifica la firma digital si el release la incluye.
3. Revisa que el sidecar `ytm-bridge.exe` esté junto al ejecutable o que el instalador lo haya colocado allí.
4. Conserva el instalador anterior y exporta un respaldo.

La configuración actual no incluye un updater ni una firma obligatoria. Un release sin sidecar puede necesitar Python y las dependencias instaladas manualmente. Consulta [Sidecar PyInstaller](pyinstaller-sidecar.md) y [Publicación](publicacion.md).

## 7. Primer inicio de sesión

1. Abre **Iniciar sesión** en la app.
2. Completa el acceso de Google/YouTube Music en la ventana integrada.
3. Pulsa **Ya inicié sesión**.
4. Si no se detecta la cuenta, espera a que termine la carga y vuelve a pulsar.

La app guarda cookies de dominios YouTube/Google en su carpeta de datos. También acepta una ruta a un `cookies.txt` propio en formato Netscape. No pegues cookies en incidencias públicas.

**Compatibilidad Sonqo:** el identifier sigue siendo `com.ytmusicme.player`. No lo cambies por el nombre comercial o Windows buscará `state.json`, cookies y datos de WebView2 en otra carpeta.

## 8. Desinstalar sin perder datos por accidente

Exporta un respaldo antes de desinstalar. Los instaladores de Windows no garantizan el borrado de `%APPDATA%\com.ytmusicme.player`; revisa esa carpeta manualmente si quieres eliminar también:

- `state.json` y respaldos ubicados allí.
- `cookies.txt` y `cookies.txt.auth.json`.
- `debug.log` y `debug.log.1`.
- Archivos `state.json.corrupt-*` o `state.json.tmp`.

Cierra sesión en YouTube/Google y elimina los datos de WebView2 si necesitas revocar la sesión local por completo.
