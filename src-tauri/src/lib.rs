mod audio_proxy;
mod debug_log;
mod diagnostics;
mod storage;

use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Component, Path, PathBuf},
    process::Command,
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use tauri::{
    menu::{Menu, MenuItem},
    Listener,
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_global_shortcut::{
    Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState,
};

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TrackArtist {
    pub name: String,
    pub id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub artists: Option<Vec<TrackArtist>>,
    pub duration: String,
    pub thumbnail: String,
    pub album: Option<String>,
    pub artist_id: Option<String>,
    pub album_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Playlist {
    pub id: String,
    pub title: String,
    pub count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LyricLine {
    pub time: f64,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct CachedStream {
    pub url: String,
    pub at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Lyrics {
    #[serde(default)]
    pub lines: Vec<LyricLine>,
    #[serde(default)]
    pub synced: bool,
    pub source: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LocalPlaylist {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub tracks: Vec<Track>,
    #[serde(default)]
    pub created_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PersistedState {
    pub queue: Vec<Track>,
    pub current_index: usize,
    pub volume: f64,
    pub cookies_path: Option<String>,
    #[serde(default)]
    pub recent: Vec<Track>,
    #[serde(default)]
    pub stream_cache: std::collections::HashMap<String, CachedStream>,
    #[serde(default)]
    pub playback_rate: Option<f64>,
    #[serde(default)]
    pub listening_stats: Option<serde_json::Value>,
    #[serde(default)]
    pub normalization_lufs: Option<f64>,
    #[serde(default)]
    pub crossfade_mode: Option<serde_json::Value>,
    #[serde(default)]
    pub local_playlists: Option<Vec<LocalPlaylist>>,
    #[serde(default)]
    pub output_device_id: Option<String>,
}

static STATE_LOCK: Mutex<()> = Mutex::new(());
static LOGIN_WINDOW_LOCK: Mutex<()> = Mutex::new(());

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|e| e.to_string())
}

fn state_path(app: &AppHandle) -> Result<PathBuf, String> {
    data_dir(app).map(|dir| dir.join("state.json"))
}

fn read_state(app: &AppHandle) -> PersistedState {
    let Ok(path) = state_path(app) else {
        return PersistedState::default();
    };
    let _guard = STATE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    storage::read_json_recovering::<PersistedState>(&path).unwrap_or_else(|| PersistedState {
        volume: 0.8,
        ..Default::default()
    })
}

fn write_state(app: &AppHandle, state: &PersistedState) -> Result<(), String> {
    let path = state_path(app)?;
    let json = serde_json::to_string_pretty(state).map_err(|e| e.to_string())?;
    let _guard = STATE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    storage::write_atomic(&path, json.as_bytes())
        .map_err(|e| format!("No se pudo guardar el estado: {e}"))
}

fn bridge_path(app: &AppHandle) -> PathBuf {
    let candidates = [
        app.path()
            .resource_dir()
            .ok()
            .map(|p| p.join("ytm_bridge.py")),
        Some(PathBuf::from("../ytm_bridge.py")),
        Some(PathBuf::from("ytm_bridge.py")),
    ];
    candidates
        .into_iter()
        .flatten()
        .find(|p| p.exists())
        .unwrap_or_else(|| PathBuf::from("../ytm_bridge.py"))
}

fn sidecar_path() -> PathBuf {
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf))
        .unwrap_or_default();
    let suffix = std::env::consts::EXE_SUFFIX;
    let plain = exe_dir.join(format!("ytm-bridge{suffix}"));
    let with_triple = exe_dir.join(format!("ytm-bridge-{}{suffix}", target_triple()));
    [plain.clone(), with_triple]
        .into_iter()
        .find(|p| p.exists())
        .unwrap_or(plain)
}

fn target_triple() -> &'static str {
    if cfg!(target_arch = "aarch64") {
        "aarch64-pc-windows-msvc"
    } else {
        "x86_64-pc-windows-msvc"
    }
}

pub(crate) fn bridge_command(app: &AppHandle, args: &[&str]) -> Command {
    let mut cmd = if cfg!(debug_assertions) {
        let mut cmd = Command::new("python");
        cmd.arg(bridge_path(app));
        cmd
    } else {
        Command::new(sidecar_path())
    };
    cmd.args(args);
    // Evita que Windows abra una ventana de consola por cada llamada al puente.
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    cmd
}

fn run_bridge_with(
    app: &AppHandle,
    args: &[&str],
    use_cookies: bool,
) -> Result<serde_json::Value, String> {
    let mut cmd = bridge_command(app, args);
    if use_cookies {
        if let Some(cookies) = read_state(app).cookies_path {
            if Path::new(&cookies).exists() {
                cmd.arg(cookies);
            }
        }
    }
    let output = cmd
        .output()
        .map_err(|e| format!("No se pudo ejecutar el puente de YouTube Music: {e}"))?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let value: serde_json::Value =
        serde_json::from_str(stdout.trim()).map_err(|e| format!("Respuesta inválida: {e}"))?;
    if let Some(error) = value.get("error").and_then(|v| v.as_str()) {
        return Err(error.to_string());
    }
    Ok(value)
}

fn run_bridge(app: &AppHandle, args: &[&str]) -> Result<serde_json::Value, String> {
    run_bridge_with(app, args, true)
}

#[tauri::command]
fn get_state(app: AppHandle) -> PersistedState {
    read_state(&app)
}

#[tauri::command]
fn save_state(app: AppHandle, mut state: PersistedState) -> Result<(), String> {
    let existing = read_state(&app);
    if state.local_playlists.is_none() {
        state.local_playlists = existing.local_playlists;
    }
    if state.output_device_id.is_none() {
        state.output_device_id = existing.output_device_id;
    }
    write_state(&app, &state)
}

#[tauri::command]
fn set_cookies(app: AppHandle, path: Option<String>) -> Result<(), String> {
    let mut state = read_state(&app);
    state.cookies_path = path.filter(|p| Path::new(p).exists());
    write_state(&app, &state)
}

fn is_inside_dir(file: &Path, dir: &Path) -> bool {
    match (fs::canonicalize(file), fs::canonicalize(dir)) {
        (Ok(file), Ok(dir)) => file.starts_with(dir),
        _ => false,
    }
}

fn remove_regular_file(path: &Path) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() => fs::remove_file(path)
            .map_err(|e| format!("No se pudo borrar {}: {e}", path.display())),
        Ok(_) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("No se pudo revisar {}: {e}", path.display())),
    }
}

/// Borra solo los archivos de cookies que la app genera dentro de `dir`.
/// `linked` (la cookies_path del estado) se borra únicamente si está dentro de `dir`;
/// un archivo elegido manualmente fuera de la carpeta de datos se desvincula, nunca se borra.
fn remove_cookie_artifacts(dir: &Path, linked: Option<&str>) -> Result<(), String> {
    for name in ["cookies.txt", "cookies.txt.auth.json"] {
        remove_regular_file(&dir.join(name))?;
    }
    if let Some(linked) = linked {
        let linked = Path::new(linked);
        if is_inside_dir(linked, dir) {
            remove_regular_file(linked)?;
        }
    }
    Ok(())
}

/// Borra `cookies.txt` y `cookies.txt.auth.json` de la carpeta de datos y desvincula `cookies_path`.
/// Las cookies elegidas manualmente fuera de la carpeta de datos no se borran.
#[tauri::command]
fn clear_cookies(app: AppHandle) -> Result<(), String> {
    let dir = data_dir(&app)?;
    let mut state = read_state(&app);
    remove_cookie_artifacts(&dir, state.cookies_path.as_deref())?;
    state.cookies_path = None;
    write_state(&app, &state)
}

#[tauri::command]
fn export_diagnostics(app: AppHandle, path: String) -> Result<(), String> {
    let path = validate_user_path(&path, &["txt", "log"])?;
    let state = read_state(&app);
    let log = debug_log::read_all(&data_dir(&app)?);
    let report = diagnostics::build_report(
        env!("CARGO_PKG_VERSION"),
        &format!("{} {}", std::env::consts::OS, std::env::consts::ARCH),
        &state,
        &log,
        now_secs(),
    );
    prepare_write_target(&path)?;
    storage::write_atomic(&path, report.as_bytes())
        .map_err(|e| format!("No se pudo escribir el diagnóstico: {e}"))
}

#[tauri::command]
async fn search(app: AppHandle, query: String) -> Result<Vec<Track>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let value = run_bridge(&app, &["search", &query])?;
        serde_json::from_value(value).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn resolve_stream(app: AppHandle, id: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let value = run_bridge(&app, &["stream", &id])?;
        value
            .get("url")
            .and_then(|v| v.as_str())
            .map(str::to_string)
            .ok_or_else(|| "El puente no devolvió una URL".to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn find_alternatives(
    app: AppHandle,
    video_id: String,
    title: String,
    artist: String,
    duration: String,
    album: Option<String>,
) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let album = album.unwrap_or_default();
        run_bridge(&app, &["alternatives", &video_id, &title, &artist, &duration, &album])
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn update_ytdlp(app: AppHandle, force: Option<bool>) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut args = vec!["update"];
        if force.unwrap_or(false) {
            args.push("force");
        }
        run_bridge_with(&app, &args, false)
    })
    .await
    .map_err(|e| e.to_string())?
}

const MAX_BACKUP_BYTES: u64 = 32 * 1024 * 1024;
const MIB: u64 = 1024 * 1024;

/// Valida una ruta escrita por el usuario: absoluta, sin `..`, con una de las extensiones permitidas.
fn validate_user_path(raw: &str, extensions: &[&str]) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Escribe la ruta del archivo".to_string());
    }
    if trimmed.len() > 1024 || trimmed.contains('\0') {
        return Err("La ruta no es válida".to_string());
    }
    let path = PathBuf::from(trimmed);
    if !path.is_absolute() {
        return Err("Usa una ruta completa, por ejemplo C:\\Usuarios\\tu\\respaldo.json".to_string());
    }
    if path.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err("La ruta no puede contener \"..\"; escribe la ruta completa del archivo".to_string());
    }
    let ext_ok = path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| extensions.iter().any(|x| x.eq_ignore_ascii_case(e)));
    if !ext_ok {
        let list = extensions
            .iter()
            .map(|e| format!(".{e}"))
            .collect::<Vec<_>>()
            .join(" o ");
        return Err(format!("El archivo debe terminar en {list}"));
    }
    Ok(path)
}

/// Comprueba el destino de escritura: la carpeta debe existir y la ruta no puede ser
/// un directorio, un enlace simbólico ni otro tipo de entrada especial.
fn prepare_write_target(path: &Path) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        if !parent.is_dir() {
            return Err(format!("La carpeta no existe: {}", parent.display()));
        }
    }
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() => Ok(()),
        Ok(_) => Err(format!(
            "{} ya existe y no es un archivo normal; elige otro nombre",
            path.display()
        )),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("No se pudo revisar {}: {e}", path.display())),
    }
}

fn read_user_file(path: &Path, max_bytes: u64) -> Result<String, String> {
    let meta = fs::metadata(path).map_err(|_| {
        format!("No se encontró el archivo {}; revisa la ruta", path.display())
    })?;
    if !meta.is_file() {
        return Err(format!("{} no es un archivo", path.display()));
    }
    if meta.len() > max_bytes {
        return Err(format!(
            "El archivo supera el límite de {} MiB",
            max_bytes / MIB
        ));
    }
    fs::read_to_string(path)
        .map_err(|e| format!("No se pudo leer {} como texto UTF-8: {e}", path.display()))
}

#[tauri::command]
fn backup_export(path: String, json: String) -> Result<(), String> {
    let path = validate_user_path(&path, &["json"])?;
    if json.len() as u64 > MAX_BACKUP_BYTES {
        return Err(format!(
            "El respaldo supera el límite de {} MiB",
            MAX_BACKUP_BYTES / MIB
        ));
    }
    serde_json::from_str::<serde_json::Value>(&json)
        .map_err(|e| format!("El contenido del respaldo no es JSON válido: {e}"))?;
    prepare_write_target(&path)?;
    storage::write_atomic(&path, json.as_bytes())
        .map_err(|e| format!("No se pudo escribir el respaldo: {e}"))
}

#[tauri::command]
fn backup_import(path: String) -> Result<String, String> {
    let path = validate_user_path(&path, &["json"])?;
    let text = read_user_file(&path, MAX_BACKUP_BYTES)?;
    serde_json::from_str::<serde_json::Value>(&text)
        .map_err(|e| format!("El archivo no es un respaldo JSON válido: {e}"))?;
    Ok(text)
}

#[tauri::command]
async fn artist_page(app: AppHandle, browse_id: String) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || run_bridge(&app, &["artist", &browse_id]))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn resolve_artist(app: AppHandle, name: String) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || run_bridge(&app, &["resolve_artist", &name]))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn resolve_album(app: AppHandle, video_id: String, title: String, artist: String) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || run_bridge(&app, &["resolve_album", &video_id, &title, &artist]))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn album_page(app: AppHandle, browse_id: String) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || run_bridge(&app, &["album", &browse_id]))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn playlists(app: AppHandle) -> Result<Vec<Playlist>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let value = run_bridge(&app, &["playlists"])?;
        serde_json::from_value(value).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn playlist_tracks(app: AppHandle, id: String) -> Result<Vec<Track>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let value = run_bridge(&app, &["playlist", &id])?;
        serde_json::from_value(value).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn history(app: AppHandle) -> Result<Vec<Track>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let value = run_bridge(&app, &["history"])?;
        serde_json::from_value(value).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn liked(app: AppHandle) -> Result<Vec<Track>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let value = run_bridge(&app, &["liked"])?;
        serde_json::from_value(value).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn lyrics(app: AppHandle, id: String) -> Result<Lyrics, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let value = run_bridge(&app, &["lyrics", &id])?;
        serde_json::from_value(value).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn track_loudness(app: AppHandle, id: String) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || run_bridge(&app, &["loudness", &id]))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn analyze_transition(app: AppHandle, id: String) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || run_bridge(&app, &["transition", &id]))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn rate_track(app: AppHandle, id: String, rating: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        run_bridge(&app, &["rate", &id, &rating])?;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn suggestions(app: AppHandle, id: String) -> Result<Vec<Track>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let value = run_bridge(&app, &["suggestions", &id])?;
        serde_json::from_value(value).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn validate_account_input(action: &str, video_id: &str) -> Result<(), String> {
    match action {
        "playlists" => Ok(()),
        "like" | "dislike" | "remove" => {
            let valid = !video_id.is_empty()
                && video_id.len() <= 32
                && video_id
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
            if valid {
                Ok(())
            } else {
                Err("El identificador de la canción no es válido".to_string())
            }
        }
        _ => Err(format!("Acción de cuenta no soportada: {action}")),
    }
}

fn js_string_literal(value: &str) -> Result<String, String> {
    serde_json::to_string(value).map_err(|e| e.to_string())
}

#[tauri::command]
async fn account_action(
    app: AppHandle,
    action: String,
    video_id: Option<String>,
) -> Result<String, String> {
    let video_id = video_id.unwrap_or_default();
    validate_account_input(&action, &video_id)?;
    let existing = app.get_webview_window("login");
    // Las playlists al arrancar usan el puente si la ventana no está abierta: así no se carga YouTube Music.
    if action == "playlists" && existing.is_none() {
        return Err("La ventana de cuenta no está abierta".to_string());
    }
    let auth_json = run_bridge_with(&app, &["auth"], true)?;
    let auth = auth_json
        .get("authorization")
        .and_then(|value| value.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if auth.is_empty() {
        return Err("No hay sesión activa en YouTube Music. Inicia sesión e inténtalo de nuevo".to_string());
    }
    let created = existing.is_none();
    let window = match existing {
        Some(window) => window,
        None => {
            let app_for_window = app.clone();
            tauri::async_runtime::spawn_blocking(move || ensure_login_window(&app_for_window))
                .await
                .map_err(|e| e.to_string())??
        }
    };
    let result = run_account_request(window.clone(), action, video_id, auth).await;
    // Solo se destruye la ventana que esta acción creó; una ventana de login abierta por el usuario se conserva.
    if created {
        let _ = window.destroy();
    }
    result
}

async fn run_account_request(
    window: WebviewWindow,
    action: String,
    video_id: String,
    auth: String,
) -> Result<String, String> {
    use std::sync::mpsc;
    use std::time::Duration;

    let action_js = js_string_literal(&action)?;
    let video_js = js_string_literal(&video_id)?;
    let auth_js = js_string_literal(&auth)?;
    let result_key = format!(
        "__ytResult_{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    );

    let js = format!(
        r#"
window.{key} = '';
(async () => {{
  try {{
    for (let attempt = 0; attempt < 300 && typeof ytcfg === 'undefined'; attempt += 1) {{
      await new Promise((resolve) => setTimeout(resolve, 100));
    }}
    if (typeof ytcfg === 'undefined') throw new Error('ytcfg no disponible');
    const key = ytcfg.get('INNERTUBE_API_KEY');
    const ctx = ytcfg.get('INNERTUBE_CONTEXT');
    const action = {action};
    let out;
    if (action === 'playlists') {{
      const response = await fetch('https://music.youtube.com/youtubei/v1/browse?key=' + key,
        {{ method: 'POST', headers: {{ 'Content-Type': 'application/json', 'Authorization': {auth}, 'X-Goog-AuthUser': '0', 'Origin': 'https://music.youtube.com' }},
          body: JSON.stringify({{ context: ctx, browseId: 'FEmusic_liked_playlists' }}) }});
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const json = await response.json();
      const found = [];
      const walk = (node) => {{
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) {{ node.forEach(walk); return; }}
        if (node.playlistId && node.title && node.title.runs && node.title.runs[0]) {{
          const secondary = ((node.secondaryText && node.secondaryText.runs) || []).map((r) => r.text).join(' ');
          const count = parseInt((secondary.match(/\d+/) || [0])[0], 10);
          found.push({{ id: node.playlistId, title: node.title.runs[0].text, count: count || 0 }});
        }}
        Object.values(node).forEach(walk);
      }};
      walk(json);
      out = found.slice(0, 30);
    }} else {{
      const endpoint = action === 'like' ? 'like/like'
        : action === 'dislike' ? 'like/dislike' : 'like/removelike';
      const response = await fetch('https://music.youtube.com/youtubei/v1/' + endpoint + '?key=' + key,
        {{ method: 'POST', headers: {{ 'Content-Type': 'application/json', 'Authorization': {auth}, 'X-Goog-AuthUser': '0', 'Origin': 'https://music.youtube.com' }},
          body: JSON.stringify({{ context: ctx, target: {{ videoId: {video_id} }} }}) }});
      if (!response.ok) throw new Error('HTTP ' + response.status);
      out = {{ ok: true }};
    }}
    window.{key} = JSON.stringify(out);
  }} catch (error) {{
    window.{key} = JSON.stringify({{ error: String(error) }});
  }}
}})();
"#,
        key = result_key,
        action = action_js,
        video_id = video_js,
        auth = auth_js,
    );
    window.eval(js).map_err(|e| e.to_string())?;

    let poll = format!("window.{} || ''", result_key);
    for _ in 0..60 {
        tauri::async_runtime::spawn_blocking(|| std::thread::sleep(Duration::from_millis(200)))
            .await
            .map_err(|e| e.to_string())?;
        let (sender, receiver) = mpsc::channel();
        let target = window.clone();
        target
            .eval_with_callback(poll.clone(), move |value| {
                let _ = sender.send(value);
            })
            .map_err(|e| e.to_string())?;
        let received = tauri::async_runtime::spawn_blocking(move || {
            receiver.recv_timeout(Duration::from_millis(500))
        })
        .await;
        if let Ok(Ok(value)) = received {
            let decoded: String = serde_json::from_str(&value).unwrap_or_default();
            if !decoded.is_empty() {
                let _ = window.eval(format!("delete window.{}", result_key));
                return Ok(decoded);
            }
        }
    }
    Err("Tiempo de espera agotado al consultar la cuenta".to_string())
}

/// Devuelve la ventana de inicio de sesión, creándola con la configuración de tauri.conf.json si no existe.
/// YouTube Music solo se carga cuando hace falta; al destruir la ventana se libera su WebView2.
fn ensure_login_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    let _guard = LOGIN_WINDOW_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(window) = app.get_webview_window("login") {
        return Ok(window);
    }
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == "login")
        .ok_or_else(|| "Falta la configuración de la ventana de inicio de sesión".to_string())?;
    let builder = WebviewWindowBuilder::from_config(app, config)
        .map_err(|e| format!("No se pudo preparar la ventana de inicio de sesión: {e}"))?;
    builder
        .build()
        .map_err(|e| format!("No se pudo abrir la ventana de inicio de sesión: {e}"))
}

#[tauri::command]
fn close_login(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("login") {
        window.destroy().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
async fn open_login(app: AppHandle) -> Result<(), String> {
    let app_for_window = app.clone();
    let window = tauri::async_runtime::spawn_blocking(move || ensure_login_window(&app_for_window))
        .await
        .map_err(|e| e.to_string())??;
    window.show().map_err(|e| e.to_string())?;
    window.set_focus().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
async fn finish_login(app: AppHandle) -> Result<bool, String> {
    let window = app
        .get_webview_window("login")
        .ok_or_else(|| "La ventana de inicio de sesión no está disponible".to_string())?;
    let window_for_cookies = window.clone();
    let cookies = tauri::async_runtime::spawn_blocking(move || window_for_cookies.cookies())
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;

    let authenticated = cookies.iter().any(|cookie| {
        cookie.name() == "SID" && cookie.domain().is_some_and(|d| d.contains("youtube.com"))
    });
    if !authenticated {
        return Ok(false);
    }

    let path = state_path(&app)?
        .parent()
        .ok_or_else(|| "No se pudo obtener la carpeta de datos".to_string())?
        .join("cookies.txt");
    let mut lines = vec![
        "# Netscape HTTP Cookie File".to_string(),
        "# Generado por yt-music-player. No editar.".to_string(),
        String::new(),
    ];
    for cookie in cookies {
        let domain = cookie.domain().unwrap_or("");
        if !domain.contains("youtube.com") && !domain.contains("google.com") {
            continue;
        }
        let expiry = match cookie.expires() {
            Some(cookie::Expiration::DateTime(time)) => time.unix_timestamp(),
            _ => 0,
        };
        lines.push(
            [
                domain,
                if domain.starts_with('.') { "TRUE" } else { "FALSE" },
                cookie.path().unwrap_or("/"),
                if cookie.secure().unwrap_or(false) { "TRUE" } else { "FALSE" },
                &expiry.to_string(),
                cookie.name(),
                cookie.value(),
            ]
            .join("\t"),
        );
    }
    fs::write(&path, lines.join("\n") + "\n").map_err(|e| e.to_string())?;

    let mut state = read_state(&app);
    state.cookies_path = Some(path.to_string_lossy().to_string());
    write_state(&app, &state)?;
    let _ = window.destroy();
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_state_without_new_fields_still_loads() {
        let json = r#"{"queue":[],"currentIndex":2,"volume":0.5,"cookiesPath":null}"#;
        let state: PersistedState = serde_json::from_str(json).unwrap();
        assert_eq!(state.current_index, 2);
        assert_eq!(state.volume, 0.5);
        assert!(state.local_playlists.is_none());
        assert!(state.output_device_id.is_none());
    }

    #[test]
    fn output_device_id_round_trips() {
        let json = r#"{"queue":[],"currentIndex":0,"volume":0.8,"cookiesPath":null,"outputDeviceId":"dev-1"}"#;
        let state: PersistedState = serde_json::from_str(json).unwrap();
        assert_eq!(state.output_device_id.as_deref(), Some("dev-1"));
        let saved = serde_json::to_string(&state).unwrap();
        assert!(saved.contains("\"outputDeviceId\":\"dev-1\""));
    }

    #[test]
    fn local_playlists_deserialize_from_camel_case() {
        let json = r#"{"queue":[],"currentIndex":0,"volume":0.8,"cookiesPath":null,
            "localPlaylists":[{"id":"p1","title":"Mix","tracks":[],"createdAt":1700000000000}]}"#;
        let state: PersistedState = serde_json::from_str(json).unwrap();
        let playlists = state.local_playlists.unwrap();
        assert_eq!(playlists.len(), 1);
        assert_eq!(playlists[0].title, "Mix");
        assert_eq!(playlists[0].created_at, 1_700_000_000_000);
    }
}

#[cfg(test)]
mod hardening_tests {
    use super::*;
    use crate::storage::test_dir;

    #[test]
    fn user_paths_must_be_absolute_without_parent_dirs_and_with_extension() {
        let abs = std::env::temp_dir().join("respaldo.json");
        let abs = abs.to_string_lossy().to_string();
        assert!(validate_user_path(&abs, &["json"]).is_ok());
        assert!(validate_user_path("respaldo.json", &["json"]).is_err());
        assert!(validate_user_path("", &["json"]).is_err());
        assert!(validate_user_path("C:\\tmp\\..\\..\\x.json", &["json"]).is_err());
        assert!(validate_user_path("C:\\tmp\\a\0b.json", &["json"]).is_err());
        let wrong_ext = format!("{}.exe", abs.trim_end_matches(".json"));
        assert!(validate_user_path(&wrong_ext, &["json"]).is_err());
        assert!(validate_user_path(&abs.replace(".json", ".JSON"), &["json"]).is_ok());
    }

    #[test]
    fn write_target_rejects_directories_and_missing_parents() {
        let dir = test_dir("target");
        assert!(prepare_write_target(&dir).is_err());
        assert!(prepare_write_target(&dir.join("nuevo.json")).is_ok());
        assert!(prepare_write_target(&dir.join("no-existe").join("x.json")).is_err());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn account_input_is_whitelisted() {
        assert!(validate_account_input("playlists", "").is_ok());
        assert!(validate_account_input("like", "dQw4w9WgXcQ").is_ok());
        assert!(validate_account_input("remove", "abc-_123").is_ok());
        assert!(validate_account_input("like", "").is_err());
        assert!(validate_account_input("like", "x\"); alert(1); (\"").is_err());
        assert!(validate_account_input("delete", "abc").is_err());
    }

    #[test]
    fn js_literal_escapes_quotes_and_breaks() {
        let lit = js_string_literal("a'\"\\b\n").unwrap();
        assert_eq!(lit, "\"a'\\\"\\\\b\\n\"");
    }

    #[test]
    fn clear_cookies_removes_app_files_only() {
        let dir = test_dir("cookies-app");
        let outside = test_dir("cookies-outside");
        fs::write(dir.join("cookies.txt"), "x").unwrap();
        fs::write(dir.join("cookies.txt.auth.json"), "x").unwrap();
        let manual = outside.join("mis-cookies.txt");
        fs::write(&manual, "y").unwrap();

        remove_cookie_artifacts(&dir, Some(manual.to_string_lossy().as_ref())).unwrap();
        assert!(!dir.join("cookies.txt").exists());
        assert!(!dir.join("cookies.txt.auth.json").exists());
        assert!(manual.exists(), "las cookies elegidas manualmente no se borran");

        let linked = dir.join("linked.txt");
        fs::write(&linked, "z").unwrap();
        remove_cookie_artifacts(&dir, Some(linked.to_string_lossy().as_ref())).unwrap();
        assert!(!linked.exists(), "un archivo dentro de app data sí se borra");

        let _ = fs::remove_dir_all(dir);
        let _ = fs::remove_dir_all(outside);
    }
}

fn toggle_window(handle: &AppHandle) {
    if let Some(window) = handle.get_webview_window("main") {
        if window.is_visible().unwrap_or(false) {
            let _ = window.hide();
        } else {
            let _ = window.show();
            let _ = window.set_focus();
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build());
    #[cfg(windows)]
    let builder = builder.plugin(tauri_plugin_process::init());
    #[cfg(all(windows, feature = "updater"))]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    builder
        .manage(audio_proxy::AudioProxyState::default())
        .invoke_handler(tauri::generate_handler![
            get_state,
            save_state,
            set_cookies,
            clear_cookies,
            export_diagnostics,
            search,
            resolve_stream,
            find_alternatives,
            audio_proxy::start_audio_proxy,
            audio_proxy::stop_audio_proxy,
            update_ytdlp,
            backup_export,
            backup_import,
            artist_page,
            resolve_artist,
            resolve_album,
            album_page,
            playlists,
            playlist_tracks,
            history,
            liked,
            lyrics,
            track_loudness,
            analyze_transition,
            rate_track,
            suggestions,
            account_action,
            close_login,
            open_login,
            finish_login
        ])
        .setup(|app| {
            // Puente de depuración: el frontend emite `debug` y lo guardamos en debug.log
            let debug_handle = app.handle().clone();
            app.listen("debug", move |event| {
                if let Ok(dir) = debug_handle.path().app_data_dir() {
                    let line = format!("{} {}", now_secs(), event.payload());
                    let _ = debug_log::append_line(&dir, &line);
                }
            });

            let show = MenuItem::with_id(app, "toggle", "Mostrar / Ocultar", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Salir", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &quit])?;
            let icon = app
                .default_window_icon()
                .expect("no hay icono por defecto")
                .clone();

            let _tray = TrayIconBuilder::new()
                .icon(icon)
                .tooltip("Sonqo")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "toggle" => toggle_window(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        toggle_window(tray.app_handle());
                    }
                })
                .build(app)?;

            if let Some(window) = app.get_webview_window("main") {
                let window_to_hide = window.clone();
                window.on_window_event(move |event| {
                    if let WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                        let _ = window_to_hide.hide();
                    }
                });
            }

            let shortcuts = [
                (Code::MediaPlayPause, "playpause"),
                (Code::MediaTrackNext, "next"),
                (Code::MediaTrackPrevious, "prev"),
            ];
            for (code, action) in shortcuts {
                let shortcut = Shortcut::new(Some(Modifiers::empty()), code);
                app.global_shortcut().on_shortcut(shortcut, move |app, _s, event| {
                    if event.state == ShortcutState::Pressed {
                        let _ = app.emit("media-control", action);
                    }
                })?;
            }

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error al ejecutar la aplicación");
}
