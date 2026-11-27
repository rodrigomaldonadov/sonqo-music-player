# CI Windows de Sonqo

**Sonqo — Tu música, sin cortes**

El workflow `.github/workflows/ci.yml` se ejecuta en `windows-latest` al hacer push, abrir una pull request o ejecutarlo manualmente. No usa secretos ni credenciales de publicación.

## Validaciones bloqueantes

El job `validaciones-windows` instala Node 22, Python 3.12 y Rust estable, y ejecuta:

1. `npm ci`.
2. `python -m pip install -r requirements-build.txt`.
3. Pruebas Python con `unittest discover`.
4. `npm run test:recovery`.
5. Validación de todos los JSON versionados mediante `git ls-files`.
6. Comprobación de que no haya nombres de archivos sensibles versionados.
7. `npm run build`.
8. Construcción real del sidecar con `scripts/build-python-sidecar.ps1`.
9. Prueba de humo del sidecar con `auth` y validación de `audio_proxy` sin red.
10. `cargo check --locked --manifest-path src-tauri/Cargo.toml`.
11. `cargo test --locked --manifest-path src-tauri/Cargo.toml`.

Cualquier fallo de estos pasos bloquea la verificación. FFmpeg y WebView2 no se usan en las pruebas automatizadas actuales: los procesos y la red se simulan cuando corresponde. La prueba manual en WebView2 sigue siendo obligatoria para un release.

## Auditorías informativas

El job `auditorias` también usa Windows y no requiere secretos:

- `npm audit --audit-level=high`.
- `pip-audit` sobre `requirements-build.txt`, que incluye las dependencias de ejecución y PyInstaller.
- Instalación de `cargo-audit` y ejecución de `cargo audit` contra `src-tauri/Cargo.lock`.

Tanto el job como sus pasos de auditoría están marcados para no bloquear. Un aviso debe revisarse y documentarse; no se oculta convirtiendo la auditoría en una comprobación verde. La instalación de una herramienta de auditoría también puede fallar por disponibilidad de red o por cambios en sus requisitos.

## Higiene de secretos

El workflow comprueba que no estén versionados nombres como:

- `.env` y variantes, salvo `.env.example`.
- `cookies.txt`, `*.auth.json`.
- `.pem`, `.p12`, `.pfx`, `.key`.
- `id_rsa` y `id_ed25519`.

Esto no detecta todo tipo de secreto dentro de un archivo. Es una red de seguridad mínima, no un sustituto de revisión ni de un escáner dedicado.

## Permisos

```yaml
permissions:
  contents: read
```

`checkout` no conserva credenciales. No se publican artefactos, no se ejecutan comandos de release y no se habilitan updater ni firma. Las ejecuciones concurrentes de la misma referencia se cancelan para ahorrar recursos.

## Ejecutar en local

```powershell
npm ci
python -m pip install -r requirements-build.txt
python -m unittest discover -s tests -p "test_*.py" -v
npm run test:recovery
npm run build
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File scripts/build-python-sidecar.ps1 -TargetTriple x86_64-pc-windows-msvc
cargo check --locked --manifest-path src-tauri/Cargo.toml
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

Auditorías opcionales:

```powershell
npm audit --audit-level=high
python -m pip install pip-audit
python -m pip_audit --requirement requirements-build.txt --progress-spinner off
cargo install cargo-audit --locked
Set-Location src-tauri
cargo audit
```

## Añadir una validación nueva

- Prefiere una prueba existente antes de añadir otro servicio.
- Debe poder ejecutarse sin cuenta, cookies, certificados ni tokens.
- Usa datos ficticios y URLs `.invalid`.
- Si necesita red, debe ser informativa o tener una justificación revisada.
- No imprimas secretos si una prueba falla.
- Mantén el nombre visible **Sonqo** en el workflow; no cambies `com.ytmusicme.player`, `yt-music-player` ni nombres de paquetes por el renombrado comercial.
