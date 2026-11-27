use std::{
    fs,
    io::{BufRead, BufReader},
    path::Path,
    process::{Child, Stdio},
    sync::Mutex,
    time::Duration,
};
use tauri::{AppHandle, Manager};

const EQ_BANDS: usize = 10;
const LOCAL_PREFIX: &str = "http://127.0.0.1:";

#[derive(Default)]
pub struct AudioProxyState(pub Mutex<Option<Child>>);

fn validate_request(video_id: &str, gains: &[f64]) -> Result<String, String> {
    let valid_id = !video_id.is_empty()
        && video_id.len() <= 32
        && video_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if !valid_id {
        return Err("Identificador de vídeo no válido".to_string());
    }
    if gains.len() != EQ_BANDS || gains.iter().any(|gain| !gain.is_finite()) {
        return Err("El ecualizador necesita 10 ganancias finitas".to_string());
    }
    Ok(gains
        .iter()
        .map(|gain| format!("{gain:.2}"))
        .collect::<Vec<_>>()
        .join(","))
}

fn read_url(child: &mut Child) -> Result<String, String> {
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "El proxy de audio no devolvió salida".to_string())?;
    let mut reader = BufReader::new(stdout);
    let mut line = String::new();
    reader
        .read_line(&mut line)
        .map_err(|e| format!("No se pudo leer el proxy de audio: {e}"))?;
    child.stdout = Some(reader.into_inner());

    let value: serde_json::Value = serde_json::from_str(line.trim())
        .map_err(|_| "Respuesta del proxy de audio inválida".to_string())?;
    if let Some(error) = value.get("error").and_then(|v| v.as_str()) {
        return Err(error.to_string());
    }
    value
        .get("url")
        .and_then(|v| v.as_str())
        .filter(|url| url.starts_with(LOCAL_PREFIX))
        .map(str::to_string)
        .ok_or_else(|| "El proxy de audio no devolvió una URL local".to_string())
}

// Cerrar stdin avisa al proceso Python para que detenga su FFmpeg; kill solo como último recurso.
fn stop_child(mut child: Child) {
    drop(child.stdin.take());
    for _ in 0..20 {
        if matches!(child.try_wait(), Ok(Some(_))) {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    let _ = child.kill();
    let _ = child.wait();
}

fn take_current(app: &AppHandle) -> Option<Child> {
    app.state::<AudioProxyState>().0.lock().ok()?.take()
}

// Misma fuente que `run_bridge_with`: cookiesPath de state.json, solo si el archivo existe.
fn cookies_path(app: &AppHandle) -> Option<String> {
    let path = app.path().app_data_dir().ok()?.join("state.json");
    let state: serde_json::Value = serde_json::from_str(&fs::read_to_string(path).ok()?).ok()?;
    let cookies = state.get("cookiesPath")?.as_str()?.to_string();
    Path::new(&cookies).exists().then_some(cookies)
}

fn start_blocking(app: &AppHandle, video_id: &str, gains_csv: &str) -> Result<String, String> {
    if let Some(previous) = take_current(app) {
        stop_child(previous);
    }

    let cookies = cookies_path(app);
    let mut args = vec!["audio_proxy", video_id, gains_csv];
    if let Some(path) = cookies.as_deref() {
        args.push(path);
    }
    let mut command = crate::bridge_command(app, &args);
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());

    let mut child = command
        .spawn()
        .map_err(|e| format!("No se pudo iniciar el proxy de audio: {e}"))?;
    let url = match read_url(&mut child) {
        Ok(url) => url,
        Err(error) => {
            stop_child(child);
            return Err(error);
        }
    };

    match app.state::<AudioProxyState>().0.lock() {
        Ok(mut slot) => {
            if let Some(previous) = slot.replace(child) {
                stop_child(previous);
            }
        }
        Err(_) => {
            stop_child(child);
            return Err("Estado del proxy de audio bloqueado".to_string());
        }
    }
    Ok(url)
}

#[tauri::command]
pub async fn start_audio_proxy(
    app: AppHandle,
    video_id: String,
    gains: Vec<f64>,
) -> Result<String, String> {
    let gains_csv = validate_request(&video_id, &gains)?;
    tauri::async_runtime::spawn_blocking(move || start_blocking(&app, &video_id, &gains_csv))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn stop_audio_proxy(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(child) = take_current(&app) {
            stop_child(child);
        }
    })
    .await
    .map_err(|e| e.to_string())
}
