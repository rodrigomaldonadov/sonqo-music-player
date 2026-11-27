# Publicación, firma, updater y rollback de Sonqo

**Sonqo — Tu música, sin cortes**

## Identidad que no debe cambiar

Sonqo es el nombre visible y el wordmark. Para conservar datos existentes, mantén:

- Identifier Tauri: `com.ytmusicme.player`.
- Repositorio: `yt-music-player`.
- Paquetes Node/Rust y nombres técnicos actuales.
- Claves de `localStorage` y nombres de archivos de sesión.

Cambiar el identifier puede hacer que Windows use otra carpeta de datos y que la app parezca perder `state.json`, cookies o datos de WebView2. Un cambio de identificador requeriría una migración explícita y pruebas; no forma parte de 0.2.0.

## Estado de distribución

- No hay credenciales de firma Authenticode configuradas.
- No hay clave pública/privada de updater ni endpoints de actualización.
- La feature Rust `updater` existe pero está desactivada.
- `tauri-plugin-process` no sustituye un updater.
- El sidecar PyInstaller ya se declara en `externalBin`, pero requiere resolver la ruta congelada de «Me gusta» y verificar el bundle completo.
- No existe un workflow de release con secretos en este repositorio.

La publicación actual es manual. No se inventarán servicios de hosting, URLs de descarga, certificados ni secretos para completar el flujo.

## Preparación de una versión

1. Cierra funcionalidad y documentación de la versión.
2. Verifica que coincidan:
   - `package.json`.
   - `src-tauri/Cargo.toml`.
   - `src-tauri/tauri.conf.json`.
   - `CHANGELOG.md`.
3. Ejecuta CI Windows y revisa las auditorías informativas.
4. Resuelve los bloqueos de [Sidecar PyInstaller](pyinstaller-sidecar.md).
5. Revisa [Proxy FFmpeg/EQ](audio-proxy-eq.md) y su integración.
6. Prueba en una VM limpia sin Python ni Node si se distribuye sidecar.
7. Exporta un respaldo de una cuenta de prueba y pruébalo en la versión anterior y en la nueva.

## Construcción

Con el entorno de release preparado:

```powershell
npm ci
python -m pip install -r requirements-build.txt
npm run build
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File scripts/build-python-sidecar.ps1 -TargetTriple x86_64-pc-windows-msvc
cargo test --locked --manifest-path src-tauri/Cargo.toml
npm run tauri build
```

Los artefactos se generan normalmente en `src-tauri/target/release/bundle/`. Conserva el `.exe`, instaladores, sidecar y cualquier archivo auxiliar que el bundle requiera.

No publiques un release como autónomo si el sidecar no está junto al ejecutable. Tampoco publiques un release como actualizable si la feature y los endpoints no están configurados.

## Prueba del instalador

En Windows limpio:

- [ ] Instalación y desinstalación sin permisos de administrador innecesarios.
- [ ] La app conserva `%APPDATA%\com.ytmusicme.player` entre versiones.
- [ ] Inicio de sesión y cierre de sesión real.
- [ ] Búsqueda, biblioteca, reproducción y recuperación de streams.
- [ ] Proxy/EQ, crossfade y normalización cuando corresponda.
- [ ] Sin ventanas de consola ni procesos FFmpeg/Python huérfanos.
- [ ] Bandeja, mini reproductor y atajos multimedia.
- [ ] Teclado, foco, zoom 200 %, movimiento reducido y errores de red.
- [ ] Respaldo e importación.
- [ ] Diagnóstico sin secretos.

## Hashes y evidencia

Genera SHA-256 de cada artefacto:

```powershell
Get-FileHash .\ruta\instalador.exe -Algorithm SHA256
Get-FileHash .\ruta\yt-music-player.exe -Algorithm SHA256
Get-FileHash .\ruta\ytm-bridge-x86_64-pc-windows-msvc.exe -Algorithm SHA256
```

Publica los hashes junto a los archivos y conserva:

- Commit y versión.
- Fecha de construcción.
- Herramientas y versiones relevantes.
- Resultado de pruebas.
- Inventario de dependencias/licencias.
- Resultado de las auditorías, incluso si son informativas.

## Firma digital — pendiente de credenciales

La firma Authenticode requiere un certificado válido y un procedimiento aprobado. Puede estar en un archivo PFX o en un servicio HSM; este repositorio no elige ninguno.

Antes de firmar:

1. Obtén el certificado por un canal autorizado.
2. Guarda la clave privada y la contraseña fuera del repositorio.
3. Configura secretos o credenciales de máquina solo cuando exista un owner y una política de rotación.
4. Firma instalador, ejecutable principal y sidecar.
5. Aplica sellado de tiempo con una URL de timestamp autorizada.
6. Verifica la firma y publica el resultado.

No uses contraseñas de certificados directamente en un comando versionado ni en logs de CI. Hasta que existan credenciales, los artefactos son **sin firmar** y deben describirse como tales.

## Updater — pendiente de credenciales y endpoints

Para habilitar actualizaciones automáticas hacen falta:

- Plugin Tauri updater configurado en la ventana/proceso correcto.
- Feature `updater` activada en el build.
- Clave pública de verificación en la configuración.
- Clave privada de firma guardada fuera del repositorio.
- Endpoints estables para manifiesto y paquetes.
- Alojamiento con control de acceso y política de retención.
- Estrategia de rollback y canales de actualización.
- Pruebas de firma, manifiesto, instalación y reversión.

No se define ninguno de esos valores en la documentación porque no existen credenciales ni servicios acordados. `cargo check` sin la feature no demuestra que un updater configurado funcione.

Un sidecar PyInstaller tampoco debe intentar actualizarse con `pip` dentro de su propio ejecutable. La actualización de la app debe reemplazar el bundle completo, incluido el sidecar, mediante un mecanismo verificado.

## Procedimiento manual de release

1. Ejecuta la preparación y construcción.
2. Prueba el instalador.
3. Genera hashes y evidencia.
4. Firma si hay credenciales; si no, declara el release sin firmar.
5. Revisa que ningún artefacto contenga cookies, backups, diagnósticos o secretos.
6. Publica los archivos y hashes en el canal de distribución elegido por el mantenedor.
7. Publica las notas de 0.2.0 desde `CHANGELOG.md`.
8. Conserva el release anterior y su evidencia.
9. No anuncies actualización automática hasta habilitar y probar el updater.
10. Monitorea fallos de instalación/reproducción sin recopilar telemetría propia no declarada.

## Rollback

### Antes de instalar

- Conserva el instalador anterior.
- Exporta un respaldo.
- Comprueba versión y hash.
- Si el instalador nuevo no está firmado y el anterior sí, no degrades la garantía sin aprobación.

### Si la nueva versión falla

1. Cierra Sonqo desde la bandeja.
2. No borres `%APPDATA%\com.ytmusicme.player`.
3. Exporta un respaldo si la app aún abre.
4. Desinstala solo la versión nueva.
5. Instala el release anterior verificado.
6. Abre Sonqo y comprueba que sigue viendo cola, cookies y estadísticas.
7. Si el nuevo formato de estado no es compatible, restaura el respaldo previo.
8. Documenta el fallo con diagnóstico saneado y retira el release problemático del canal.

### Consideraciones de datos

- El identifier debe permanecer igual para que el rollback encuentre los datos.
- Las migraciones de `state.json` deben ser compatibles hacia atrás o tener copia de seguridad.
- No sobrescribas `state.json.corrupt-*`: puede ser la única evidencia recuperable.
- Los cambios remotos de «Me gusta» o playlists no se revierten importando un backup local.
- Un rollback de sidecar debe conservar el nombre y target triple esperados por Rust.

## Criterios de cierre

- [ ] CI Windows en verde.
- [ ] Auditorías revisadas.
- [ ] Sidecar autónomo y probado sin Python.
- [ ] Instalador probado en Windows limpio.
- [ ] Hashes publicados.
- [ ] Firma realizada o ausencia de firma declarada.
- [ ] Updater deshabilitado o configuración/credenciales validadas.
- [ ] Rollback probado sin perder `state.json` ni cookies.
- [ ] Documentación y changelog coherentes con **Sonqo — Tu música, sin cortes**.
