use crate::PersistedState;

const REDACTED: &str = "[redactado]";
const MAX_LOG_LINES: usize = 5000;

pub fn build_report(
    version: &str,
    os: &str,
    state: &PersistedState,
    log: &str,
    generated_at: u64,
) -> String {
    let mut lines = vec![
        "Diagnóstico de yt-music-player".to_string(),
        format!("Versión: {version}"),
        format!("Sistema: {os}"),
        format!("Generado (epoch s): {generated_at}"),
        String::new(),
        "[Estado]".to_string(),
        format!(
            "Cola: {} canciones (índice {})",
            state.queue.len(),
            state.current_index
        ),
        format!("Volumen: {}", state.volume),
        format!(
            "Cookies configuradas: {}",
            if state.cookies_path.is_some() { "sí" } else { "no" }
        ),
        format!("Recientes: {}", state.recent.len()),
        format!("Caché de streams: {}", state.stream_cache.len()),
        format!(
            "Playlists locales: {}",
            state.local_playlists.as_ref().map_or(0, Vec::len)
        ),
        format!("Velocidad: {:?}", state.playback_rate),
        format!("Normalización LUFS: {:?}", state.normalization_lufs),
        String::new(),
        "[debug.log saneado]".to_string(),
    ];
    lines.extend(sanitize_log(log).lines().map(str::to_string));
    lines.join("\n") + "\n"
}

pub fn sanitize_log(text: &str) -> String {
    let all: Vec<&str> = text.lines().collect();
    let start = all.len().saturating_sub(MAX_LOG_LINES);
    all[start..]
        .iter()
        .map(|line| sanitize_line(line))
        .collect::<Vec<_>>()
        .join("\n")
}

pub fn sanitize_line(line: &str) -> String {
    let lower = line.trim_start().to_ascii_lowercase();
    if lower.starts_with("cookie:")
        || lower.starts_with("set-cookie:")
        || lower.starts_with("authorization:")
        || line.matches('\t').count() >= 6
    {
        return "[línea sensible redactada]".to_string();
    }

    let mut out: Vec<String> = Vec::new();
    let mut redact_next = false;
    for token in line.split(' ') {
        let token = strip_url_query(token);
        let lower = token.to_ascii_lowercase();
        let bare = lower.trim_matches(|c: char| !c.is_ascii_alphanumeric());

        if redact_next {
            if matches!(bare, "bearer" | "sapisidhash") {
                out.push(token);
                continue;
            }
            if !token.is_empty() {
                out.push(REDACTED.to_string());
                redact_next = false;
                continue;
            }
        }

        if let Some(pos) = token.find([':', '=']) {
            let key = &token[..pos];
            if is_sensitive_key(key) {
                let value = &token[pos + 1..];
                if value.trim_matches(|c: char| "\"',}]".contains(c)).is_empty() {
                    out.push(token[..=pos].to_string());
                    redact_next = true;
                } else {
                    out.push(format!("{}{}{REDACTED}", key, &token[pos..=pos]));
                }
                continue;
            }
        }

        if matches!(bare, "bearer" | "sapisidhash") {
            redact_next = true;
        }
        out.push(token);
    }
    out.join(" ")
}

fn strip_url_query(token: &str) -> String {
    let mut result = String::new();
    let mut rest = token;
    while let Some(scheme) = rest.find("://") {
        let after = scheme + 3;
        let Some(q) = rest[after..].find('?').map(|q| after + q) else {
            break;
        };
        result.push_str(&rest[..q]);
        result.push('?');
        result.push_str(REDACTED);
        let tail = &rest[q..];
        let end = tail
            .find(|c: char| "\"',)>".contains(c))
            .unwrap_or(tail.len());
        rest = &tail[end..];
    }
    result.push_str(rest);
    result
}

fn is_sensitive_key(raw: &str) -> bool {
    let key = raw
        .trim_matches(|c: char| !c.is_ascii_alphanumeric())
        .to_ascii_lowercase();
    if matches!(
        key.as_str(),
        "sid" | "hsid" | "ssid" | "apisid" | "sapisid" | "sig" | "lsig"
    ) {
        return true;
    }
    ["cookie", "auth", "token", "secret", "password", "signature"]
        .iter()
        .any(|needle| key.contains(needle))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_signed_url_query_and_keeps_trailing_text() {
        let line = "fetch https://rr1.googlevideo.com/videoplayback?expire=1&sig=abc, listo";
        let out = sanitize_line(line);
        assert!(out.contains("videoplayback?[redactado]"), "{out}");
        assert!(!out.contains("sig=abc"), "{out}");
        assert!(out.ends_with(", listo"), "{out}");
    }

    #[test]
    fn redacts_cookie_headers_entirely() {
        let out = sanitize_line("Cookie: SID=abc; HSID=def");
        assert_eq!(out, "[línea sensible redactada]");
    }

    #[test]
    fn redacts_json_and_key_value_secrets() {
        let out = sanitize_line(r#"{"cookie": "abc123", "title": "Track"}"#);
        assert!(!out.contains("abc123"), "{out}");
        assert!(out.contains("title"), "{out}");
        assert!(out.contains("Track"), "{out}");

        let kv = sanitize_line("auth sid=secreto ok");
        assert!(!kv.contains("secreto"), "{kv}");
        assert!(kv.contains("ok"), "{kv}");
    }

    #[test]
    fn redacts_bearer_tokens() {
        let out = sanitize_line("request auth Bearer xyz123 fin");
        assert!(!out.contains("xyz123"), "{out}");
        assert!(out.ends_with("fin"), "{out}");
    }

    #[test]
    fn keeps_ordinary_text_unchanged() {
        let line = "play track 3 at 12:30";
        assert_eq!(sanitize_line(line), line);
    }

    #[test]
    fn report_has_no_cookie_path_or_signed_urls() {
        let state = PersistedState {
            cookies_path: Some(r"C:\Users\rodri\AppData\cookies.txt".to_string()),
            volume: 0.8,
            ..Default::default()
        };
        let log = "1 stream https://x.googlevideo.com/videoplayback?sig=SECRET\n";
        let report = build_report("0.2.0", "windows x86_64", &state, log, 42);
        assert!(report.contains("Cookies configuradas: sí"));
        assert!(!report.contains("cookies.txt"));
        assert!(!report.contains("SECRET"));
        assert!(report.contains("Versión: 0.2.0"));
    }
}
