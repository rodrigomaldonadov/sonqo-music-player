use serde::de::DeserializeOwned;
use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

pub fn write_atomic(path: &Path, bytes: &[u8]) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = with_suffix(path, ".tmp");
    {
        let mut file = fs::File::create(&tmp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
    }
    if let Err(error) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(error);
    }
    Ok(())
}

pub fn read_json_recovering<T: DeserializeOwned>(path: &Path) -> Option<T> {
    if let Some(value) = read_json::<T>(path) {
        return Some(value);
    }
    if path.exists() {
        quarantine(path);
    }
    let tmp = with_suffix(path, ".tmp");
    let value = read_json::<T>(&tmp)?;
    let _ = fs::rename(&tmp, path);
    Some(value)
}

fn read_json<T: DeserializeOwned>(path: &Path) -> Option<T> {
    let text = fs::read_to_string(path).ok()?;
    serde_json::from_str(&text).ok()
}

fn quarantine(path: &Path) {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let _ = fs::rename(path, with_suffix(path, &format!(".corrupt-{stamp}")));
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(suffix);
    path.with_file_name(name)
}

#[cfg(test)]
pub(crate) fn test_dir(name: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let dir = std::env::temp_dir().join(format!(
        "ytm-test-{name}-{}-{nanos}",
        std::process::id()
    ));
    fs::create_dir_all(&dir).expect("crear directorio temporal");
    dir
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;

    #[derive(Deserialize, Debug, PartialEq)]
    struct Sample {
        value: u32,
    }

    #[test]
    fn write_atomic_replaces_content_and_leaves_no_tmp() {
        let dir = test_dir("atomic");
        let path = dir.join("state.json");
        write_atomic(&path, b"{\"value\":1}").unwrap();
        write_atomic(&path, b"{\"value\":2}").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "{\"value\":2}");
        assert!(!with_suffix(&path, ".tmp").exists());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn write_atomic_creates_missing_parent_dirs() {
        let dir = test_dir("parents");
        let path = dir.join("nested").join("state.json");
        write_atomic(&path, b"{}").unwrap();
        assert!(path.exists());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn missing_file_returns_none() {
        let dir = test_dir("missing");
        assert_eq!(read_json_recovering::<Sample>(&dir.join("state.json")), None);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn corrupt_file_is_quarantined_and_returns_none() {
        let dir = test_dir("corrupt");
        let path = dir.join("state.json");
        fs::write(&path, "{ roto").unwrap();
        assert_eq!(read_json_recovering::<Sample>(&path), None);
        assert!(!path.exists());
        let quarantined = fs::read_dir(&dir)
            .unwrap()
            .filter_map(Result::ok)
            .any(|e| e.file_name().to_string_lossy().starts_with("state.json.corrupt-"));
        assert!(quarantined);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn recovers_from_tmp_when_main_is_missing() {
        let dir = test_dir("tmp-missing");
        let path = dir.join("state.json");
        fs::write(with_suffix(&path, ".tmp"), "{\"value\":7}").unwrap();
        assert_eq!(read_json_recovering::<Sample>(&path), Some(Sample { value: 7 }));
        assert!(path.exists());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn recovers_from_tmp_when_main_is_corrupt() {
        let dir = test_dir("tmp-corrupt");
        let path = dir.join("state.json");
        fs::write(&path, "{ roto").unwrap();
        fs::write(with_suffix(&path, ".tmp"), "{\"value\":9}").unwrap();
        assert_eq!(read_json_recovering::<Sample>(&path), Some(Sample { value: 9 }));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn ignores_corrupt_tmp_without_panicking() {
        let dir = test_dir("tmp-bad");
        let path = dir.join("state.json");
        fs::write(with_suffix(&path, ".tmp"), "{ parcial").unwrap();
        assert_eq!(read_json_recovering::<Sample>(&path), None);
        let _ = fs::remove_dir_all(dir);
    }
}
