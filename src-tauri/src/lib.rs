use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::Command,
};
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use tauri::{
    menu::{Menu, MenuItem},
    Listener,
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, WindowEvent,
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
}

fn state_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join("state.json"))
        .map_err(|e| e.to_string())
}

fn read_state(app: &AppHandle) -> PersistedState {
    let Ok(path) = state_path(app) else {
        return PersistedState::default();
    };
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_else(|| PersistedState {
            volume: 0.8,
            ..Default::default()
        })
}

fn write_state(app: &AppHandle, state: &PersistedState) -> Result<(), String> {
    let path = state_path(app)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(path, serde_json::to_string_pretty(state).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())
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

fn run_bridge_with(
    app: &AppHandle,
    args: &[&str],
    use_cookies: bool,
) -> Result<serde_json::Value, String> {
    let script = bridge_path(app);
    let mut cmd = Command::new("python");
    cmd.arg(&script).args(args);
    if use_cookies {
        if let Some(cookies) = read_state(app).cookies_path {
            if Path::new(&cookies).exists() {
                cmd.arg(cookies);
            }
        }
    }
    // Evita que Windows abra una ventana de consola por cada llamada a Python.
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let output = cmd
        .output()
        .map_err(|e| format!("No se pudo ejecutar Python: {e}"))?;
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
fn save_state(app: AppHandle, state: PersistedState) -> Result<(), String> {
    write_state(&app, &state)
}

#[tauri::command]
fn set_cookies(app: AppHandle, path: Option<String>) -> Result<(), String> {
    let mut state = read_state(&app);
    state.cookies_path = path.filter(|p| Path::new(p).exists());
    write_state(&app, &state)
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

#[tauri::command]
fn backup_export(path: String, json: String) -> Result<(), String> {
    let path = PathBuf::from(path);
    std::fs::write(path, json).map_err(|e| format!("No se pudo escribir el respaldo: {e}"))
}

#[tauri::command]
fn backup_import(path: String) -> Result<String, String> {
    let path = PathBuf::from(path);
    std::fs::read_to_string(path).map_err(|e| format!("No se pudo leer el respaldo: {e}"))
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

#[tauri::command]
async fn account_action(
    app: AppHandle,
    action: String,
    video_id: Option<String>,
) -> Result<String, String> {
    use std::sync::mpsc;
    use std::time::Duration;

    let mut window = app.get_webview_window("login");
    for _ in 0..10 {
        if window.is_some() {
            break;
        }
        tauri::async_runtime::spawn_blocking(|| std::thread::sleep(Duration::from_millis(200)))
            .await
            .map_err(|e| e.to_string())?;
        window = app.get_webview_window("login");
    }
    let window = window.ok_or_else(|| "La ventana de cuenta no está disponible".to_string())?;
    let video_id = video_id.unwrap_or_default().replace(['"', '\'', '\\'], "");
    let auth_json = run_bridge_with(&app, &["auth"], true)?;
    let auth = auth_json
        .get("authorization")
        .and_then(|value| value.as_str())
        .unwrap_or("")
        .replace('"', "\\\"");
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
    for (let attempt = 0; attempt < 50 && typeof ytcfg === 'undefined'; attempt += 1) {{
      await new Promise((resolve) => setTimeout(resolve, 100));
    }}
    if (typeof ytcfg === 'undefined') throw new Error('ytcfg no disponible');
    const key = ytcfg.get('INNERTUBE_API_KEY');
    const ctx = ytcfg.get('INNERTUBE_CONTEXT');
    const action = '{action}';
    let out;
    if (action === 'playlists') {{
      const response = await fetch('https://music.youtube.com/youtubei/v1/browse?key=' + key,
        {{ method: 'POST', headers: {{ 'Content-Type': 'application/json', 'Authorization': '{auth}', 'X-Goog-AuthUser': '0', 'Origin': 'https://music.youtube.com' }},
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
        {{ method: 'POST', headers: {{ 'Content-Type': 'application/json', 'Authorization': '{auth}', 'X-Goog-AuthUser': '0', 'Origin': 'https://music.youtube.com' }},
          body: JSON.stringify({{ context: ctx, target: {{ videoId: '{video_id}' }} }}) }});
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
        action = action,
        video_id = video_id,
        auth = auth,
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

#[tauri::command]
fn close_login(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("login") {
        window.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn open_login(app: AppHandle) -> Result<(), String> {
    let window = app
        .get_webview_window("login")
        .ok_or_else(|| "No se pudo abrir la ventana de inicio de sesión".to_string())?;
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
    let _ = window.hide();
    Ok(true)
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
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            get_state,
            save_state,
            set_cookies,
            search,
            resolve_stream,
            find_alternatives,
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
                    let _ = fs::create_dir_all(&dir);
                    let stamp = std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map(|d| d.as_secs())
                        .unwrap_or(0);
                    let line = format!("{} {}\n", stamp, event.payload());
                    if let Ok(mut file) = fs::OpenOptions::new()
                        .create(true)
                        .append(true)
                        .open(dir.join("debug.log"))
                    {
                        let _ = file.write_all(line.as_bytes());
                    }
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
                .tooltip("yt music player")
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
