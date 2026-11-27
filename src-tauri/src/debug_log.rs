use std::{
    fs,
    io::{self, Write},
    path::Path,
};

pub const LOG_FILE: &str = "debug.log";
pub const ROTATED_FILE: &str = "debug.log.1";
pub const MAX_LOG_BYTES: u64 = 1024 * 1024;

pub fn append_line(dir: &Path, line: &str) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    let path = dir.join(LOG_FILE);
    let current = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    if current > 0 && current + line.len() as u64 + 1 > MAX_LOG_BYTES {
        rotate(dir)?;
    }
    let mut file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)?;
    file.write_all(line.as_bytes())?;
    file.write_all(b"\n")
}

pub fn read_all(dir: &Path) -> String {
    let mut text = String::new();
    for name in [ROTATED_FILE, LOG_FILE] {
        if let Ok(bytes) = fs::read(dir.join(name)) {
            text.push_str(&String::from_utf8_lossy(&bytes));
        }
    }
    text
}

fn rotate(dir: &Path) -> io::Result<()> {
    let rotated = dir.join(ROTATED_FILE);
    match fs::remove_file(&rotated) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(e) => return Err(e),
    }
    fs::rename(dir.join(LOG_FILE), rotated)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::test_dir;

    #[test]
    fn appends_without_rotating_under_limit() {
        let dir = test_dir("log-small");
        append_line(&dir, "uno").unwrap();
        append_line(&dir, "dos").unwrap();
        assert_eq!(fs::read_to_string(dir.join(LOG_FILE)).unwrap(), "uno\ndos\n");
        assert!(!dir.join(ROTATED_FILE).exists());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn rotates_when_exceeding_one_mib() {
        let dir = test_dir("log-rotate");
        let big = "a".repeat(600_000);
        append_line(&dir, &big).unwrap();
        append_line(&dir, &"b".repeat(600_000)).unwrap();
        assert_eq!(
            fs::metadata(dir.join(ROTATED_FILE)).unwrap().len(),
            600_001
        );
        assert_eq!(
            fs::metadata(dir.join(LOG_FILE)).unwrap().len(),
            600_001
        );
        assert!(fs::read_to_string(dir.join(LOG_FILE)).unwrap().starts_with('b'));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn read_all_joins_rotated_and_current() {
        let dir = test_dir("log-read");
        fs::write(dir.join(ROTATED_FILE), "viejo\n").unwrap();
        fs::write(dir.join(LOG_FILE), "nuevo\n").unwrap();
        assert_eq!(read_all(&dir), "viejo\nnuevo\n");
        let _ = fs::remove_dir_all(dir);
    }
}
