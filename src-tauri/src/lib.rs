use aes::Aes256;
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use cbc::cipher::{block_padding::Pkcs7, BlockDecryptMut, BlockEncryptMut, KeyIvInit};
use chrono::{DateTime, SecondsFormat, Utc};
use rand::{rngs::OsRng, RngCore};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::SystemTime;
use tauri::{AppHandle, Manager, State, WebviewUrl, WebviewWindowBuilder};

type Aes256CbcEnc = cbc::Encryptor<Aes256>;
type Aes256CbcDec = cbc::Decryptor<Aes256>;

#[derive(Debug, Serialize)]
struct BridgeError {
    message: String,
    name: String,
    code: Option<String>,
}

impl BridgeError {
    fn plain(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            name: "Error".into(),
            code: None,
        }
    }

    fn from_io(err: std::io::Error, context: &str) -> Self {
        let code = match err.kind() {
            std::io::ErrorKind::NotFound => Some("ENOENT"),
            std::io::ErrorKind::PermissionDenied => Some("EACCES"),
            std::io::ErrorKind::AlreadyExists => Some("EEXIST"),
            std::io::ErrorKind::InvalidInput => Some("EINVAL"),
            _ => Some("EIO"),
        };
        Self {
            message: format!("{context}: {err}"),
            name: "Error".into(),
            code: code.map(String::from),
        }
    }
}

struct AppState {
    user_data_dir: PathBuf,
    config_key: Option<Vec<u8>>,
}

fn home_dir() -> PathBuf {
    std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("/tmp"))
}

fn resolve_user_data_dir() -> PathBuf {
    if let Ok(dir) = std::env::var("KEEWEB_TAURI_USER_DATA_DIR") {
        if !dir.trim().is_empty() {
            return PathBuf::from(dir);
        }
    }
    let home = home_dir();
    if cfg!(target_os = "windows") {
        std::env::var("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|_| home.join("AppData/Roaming"))
            .join("KeeWeb")
    } else if cfg!(target_os = "macos") {
        home.join("Library/Application Support/KeeWeb")
    } else {
        std::env::var("XDG_CONFIG_HOME")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".config"))
            .join("KeeWeb")
    }
}

fn resolve_documents_dir() -> PathBuf {
    home_dir().join("Documents")
}

fn resolve_desktop_dir() -> PathBuf {
    home_dir().join("Desktop")
}

fn resolve_temp_dir() -> PathBuf {
    std::env::temp_dir().join("KeeWeb")
}

fn valid_config_name(name: &str) -> bool {
    !name.is_empty()
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn config_file_path(user_data_dir: &Path, name: &str, ext: &str) -> Result<PathBuf, BridgeError> {
    if !valid_config_name(name) {
        return Err(BridgeError::plain(format!("Invalid config name: {name}")));
    }
    Ok(user_data_dir.join(format!("{name}.{ext}")))
}

fn encrypt_config(data: &str, key: &[u8]) -> Result<Vec<u8>, BridgeError> {
    if key.len() != 48 {
        return Err(BridgeError::plain("Invalid config encryption key"));
    }
    let cipher = Aes256CbcEnc::new_from_slices(&key[..32], &key[32..48])
        .map_err(|e| BridgeError::plain(format!("Invalid config cipher key: {e}")))?;
    Ok(cipher.encrypt_padded_vec_mut::<Pkcs7>(data.as_bytes()))
}

fn decrypt_config(data: &[u8], key: &[u8]) -> Result<String, BridgeError> {
    if key.len() != 48 {
        return Err(BridgeError::plain("Invalid config encryption key"));
    }
    let cipher = Aes256CbcDec::new_from_slices(&key[..32], &key[32..48])
        .map_err(|e| BridgeError::plain(format!("Invalid config cipher key: {e}")))?;
    let bytes = cipher
        .decrypt_padded_vec_mut::<Pkcs7>(data)
        .map_err(|e| BridgeError::plain(format!("Error decrypting config: {e}")))?;
    String::from_utf8(bytes).map_err(|e| BridgeError::plain(format!("Invalid config data: {e}")))
}

fn migrate_old_configs(user_data_dir: &Path, key: &[u8]) {
    let known = [
        "file-info",
        "app-settings",
        "runtime-data",
        "update-info",
        "plugin-gallery",
        "plugins",
    ];
    for name in known {
        let json_path = match config_file_path(user_data_dir, name, "json") {
            Ok(p) => p,
            Err(_) => continue,
        };
        let dat_path = match config_file_path(user_data_dir, name, "dat") {
            Ok(p) => p,
            Err(_) => continue,
        };
        if json_path.exists() && !dat_path.exists() {
            if let Ok(data) = fs::read_to_string(&json_path) {
                if let Ok(encrypted) = encrypt_config(&data, key) {
                    if fs::write(&dat_path, encrypted).is_ok() {
                        let _ = fs::remove_file(&json_path);
                    }
                }
            }
        }
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
fn load_stored_key_hex() -> Result<Option<String>, String> {
    use secret_service::{blocking::SecretService, EncryptionType};
    use std::collections::HashMap;

    let ss = SecretService::connect(EncryptionType::Dh)
        .map_err(|e| format!("Secret Service unavailable: {e}"))?;
    let result = ss
        .search_items(HashMap::from([
            ("service", "KeeWeb"),
            ("account", "settings-key"),
        ]))
        .map_err(|e| format!("Secret Service search failed: {e}"))?;
    let item = match result.unlocked.first() {
        Some(item) => item,
        None => match result.locked.first() {
            Some(item) => item,
            None => return Ok(None),
        },
    };
    if item
        .is_locked()
        .map_err(|e| format!("Secret Service lock check failed: {e}"))?
    {
        item.unlock()
            .map_err(|e| format!("Secret Service unlock failed: {e}"))?;
    }
    let secret = item
        .get_secret()
        .map_err(|e| format!("Secret Service read failed: {e}"))?;
    String::from_utf8(secret)
        .map(Some)
        .map_err(|e| format!("Invalid keyring secret UTF-8: {e}"))
}

#[cfg(all(unix, not(target_os = "macos")))]
fn store_key_hex(hex_key: &str) -> Result<(), String> {
    use secret_service::{blocking::SecretService, EncryptionType};
    use std::collections::HashMap;

    let ss = SecretService::connect(EncryptionType::Dh)
        .map_err(|e| format!("Secret Service unavailable: {e}"))?;
    let collection = ss
        .get_default_collection()
        .map_err(|e| format!("Secret Service default collection failed: {e}"))?;
    collection
        .create_item(
            "KeeWeb/settings-key",
            HashMap::from([
                ("service", "KeeWeb"),
                ("account", "settings-key"),
                ("xdg:schema", "org.freedesktop.Secret.Generic"),
            ]),
            hex_key.as_bytes(),
            true,
            "text/plain",
        )
        .map_err(|e| format!("Secret Service store failed: {e}"))?;
    Ok(())
}

#[cfg(not(all(unix, not(target_os = "macos"))))]
fn load_stored_key_hex() -> Result<Option<String>, String> {
    let entry = keyring::Entry::new("KeeWeb", "settings-key")
        .map_err(|e| format!("Keyring unavailable: {e}"))?;
    match entry.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(format!("Keyring read failed: {e}")),
    }
}

#[cfg(not(all(unix, not(target_os = "macos"))))]
fn store_key_hex(hex_key: &str) -> Result<(), String> {
    let entry = keyring::Entry::new("KeeWeb", "settings-key")
        .map_err(|e| format!("Keyring unavailable: {e}"))?;
    entry
        .set_password(hex_key)
        .map_err(|e| format!("Keyring store failed: {e}"))
}

fn load_settings_encryption_key(user_data_dir: &Path) -> Option<Vec<u8>> {
    match load_stored_key_hex() {
        Ok(Some(hex_key)) => match hex::decode(hex_key.trim()) {
            Ok(key) if key.len() == 48 => Some(key),
            Ok(key) => {
                eprintln!(
                    "TAURI_KEYRING: unexpected settings-key length {}; ignoring",
                    key.len()
                );
                None
            }
            Err(e) => {
                eprintln!("TAURI_KEYRING: invalid settings-key hex: {e}");
                None
            }
        },
        Ok(None) => {
            let mut key = vec![0u8; 48];
            OsRng.fill_bytes(&mut key);
            let hex_key = hex::encode(&key);
            match store_key_hex(&hex_key) {
                Ok(()) => {
                    migrate_old_configs(user_data_dir, &key);
                    Some(key)
                }
                Err(e) => {
                    eprintln!("TAURI_KEYRING: failed to store new key: {e}");
                    None
                }
            }
        }
        Err(e) => {
            eprintln!("TAURI_KEYRING: {e}");
            None
        }
    }
}

fn load_config(state: &AppState, name: &str) -> Result<Value, BridgeError> {
    let ext = if state.config_key.is_some() { "dat" } else { "json" };
    let path = config_file_path(&state.user_data_dir, name, ext)?;
    match fs::read(&path) {
        Ok(data) => {
            if let Some(key) = &state.config_key {
                match decrypt_config(&data, key) {
                    Ok(text) => Ok(Value::String(text)),
                    Err(e) => {
                        eprintln!("TAURI_CONFIG: failed to decrypt {name}: {}", e.message);
                        Ok(Value::Null)
                    }
                }
            } else {
                Ok(Value::String(String::from_utf8_lossy(&data).to_string()))
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Value::Null),
        Err(e) => Err(BridgeError::from_io(e, "Error reading config")),
    }
}

fn save_config(state: &AppState, name: &str, data: &str) -> Result<Value, BridgeError> {
    let ext = if state.config_key.is_some() { "dat" } else { "json" };
    let path = config_file_path(&state.user_data_dir, name, ext)?;
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let bytes = if let Some(key) = &state.config_key {
        encrypt_config(data, key)?
    } else {
        data.as_bytes().to_vec()
    };
    fs::write(&path, bytes).map_err(|e| BridgeError::from_io(e, "Error writing config"))?;
    Ok(Value::Bool(true))
}

fn read_file(path: &str, encoding: Option<&str>) -> Result<Value, BridgeError> {
    if let Some(enc) = encoding {
        if !enc.is_empty() {
            let contents = fs::read_to_string(path)
                .map_err(|e| BridgeError::from_io(e, "Error reading file"))?;
            return Ok(Value::String(contents));
        }
    }
    let contents = fs::read(path).map_err(|e| BridgeError::from_io(e, "Error reading file"))?;
    Ok(Value::String(BASE64.encode(contents)))
}

fn write_file(path: &str, data_base64: &str) -> Result<Value, BridgeError> {
    let bytes = BASE64
        .decode(data_base64)
        .map_err(|e| BridgeError::plain(format!("Invalid base64 file data: {e}")))?;
    fs::write(path, bytes).map_err(|e| BridgeError::from_io(e, "Error writing file"))?;
    Ok(Value::Bool(true))
}

fn stat_file(path: &str) -> Result<Value, BridgeError> {
    let meta = fs::metadata(path).map_err(|e| BridgeError::from_io(e, "Error stat file"))?;
    let mtime_system = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
    let dt: DateTime<Utc> = mtime_system.into();
    let mtime = dt.to_rfc3339_opts(SecondsFormat::Millis, true);
    let mtime_ms = dt.timestamp_millis() as f64;
    #[cfg(unix)]
    let (uid, gid, mode) = {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        (meta.uid(), meta.gid(), meta.permissions().mode())
    };
    #[cfg(not(unix))]
    let (uid, gid, mode) = (0u32, 0u32, 0u32);
    Ok(json!({
        "uid": uid,
        "gid": gid,
        "size": meta.len(),
        "mode": mode,
        "mtime": mtime,
        "mtimeMs": mtime_ms,
        "isFile": meta.is_file(),
        "isDirectory": meta.is_dir(),
        "isSymbolicLink": meta.file_type().is_symlink()
    }))
}

fn show_save_dialog(args: &[Value]) -> Result<Value, BridgeError> {
    let opts = args
        .first()
        .and_then(|v| v.as_object())
        .cloned()
        .unwrap_or_default();
    let mut dialog = rfd::FileDialog::new();
    if let Some(title) = opts.get("title").and_then(|v| v.as_str()) {
        dialog = dialog.set_title(title);
    }
    if let Some(default_path) = opts.get("defaultPath").and_then(|v| v.as_str()) {
        let default = Path::new(default_path);
        if let Some(file_name) = default.file_name().and_then(|s| s.to_str()) {
            dialog = dialog.set_file_name(file_name);
        }
        if let Some(dir) = default.parent() {
            if !dir.as_os_str().is_empty() {
                dialog = dialog.set_directory(dir);
            }
        } else {
            let desktop = resolve_desktop_dir();
            if desktop.is_dir() {
                dialog = dialog.set_directory(desktop);
            }
        }
    }
    if let Some(filters) = opts.get("filters").and_then(|v| v.as_array()) {
        for filter in filters {
            let name = filter
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("Files");
            let extensions: Vec<String> = filter
                .get("extensions")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(String::from))
                        .collect()
                })
                .unwrap_or_default();
            if !extensions.is_empty() {
                let ext_refs: Vec<&str> = extensions.iter().map(String::as_str).collect();
                dialog = dialog.add_filter(name, &ext_refs);
            }
        }
    }
    match dialog.save_file() {
        Some(path) => Ok(Value::String(path.to_string_lossy().to_string())),
        None => Ok(Value::Null),
    }
}

fn handle_clipboard_write(text: &str) -> Result<Value, BridgeError> {
    let mut clipboard = arboard::Clipboard::new()
        .map_err(|e| BridgeError::plain(format!("Clipboard unavailable: {e}")))?;
    clipboard
        .set_text(text)
        .map_err(|e| BridgeError::plain(format!("Clipboard write failed: {e}")))?;
    Ok(Value::Bool(true))
}

fn handle_clipboard_read() -> Result<Value, BridgeError> {
    let mut clipboard = arboard::Clipboard::new()
        .map_err(|e| BridgeError::plain(format!("Clipboard unavailable: {e}")))?;
    match clipboard.get_text() {
        Ok(text) => Ok(Value::String(text)),
        Err(arboard::Error::ContentNotAvailable) => Ok(Value::String(String::new())),
        Err(e) => Err(BridgeError::plain(format!("Clipboard read failed: {e}"))),
    }
}

fn handle_window_action(app: &AppHandle, method: &str) -> Result<Value, BridgeError> {
    let window = app.get_webview_window("main");
    match method {
        "minimizeApp" | "minimizeMainWindow" => {
            if let Some(w) = window {
                let _ = w.minimize();
            }
        }
        "minimizeThenHideIfInTray" | "hideApp" => {
            if let Some(w) = window {
                let _ = w.hide();
            }
        }
        "showAndFocusMainWindow" => {
            if let Some(w) = window {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }
        "maximizeMainWindow" => {
            if let Some(w) = window {
                let _ = w.maximize();
            }
        }
        "restoreMainWindow" => {
            if let Some(w) = window {
                let _ = w.unminimize();
                let _ = w.unmaximize();
                let _ = w.show();
            }
        }
        "openDevTools" => {
            if let Some(w) = window {
                #[cfg(debug_assertions)]
                w.open_devtools();
                #[cfg(not(debug_assertions))]
                let _ = w;
            }
        }
        "quitApp" => {
            app.exit(0);
        }
        "setAboutPanelOptions" | "setGlobalShortcuts" => {}
        _ => {}
    }
    Ok(Value::Bool(true))
}

fn handle_call(app: &AppHandle, state: &AppState, method: &str, args: &[Value]) -> Result<Value, BridgeError> {
    match method {
        "clipboardReadText" => handle_clipboard_read(),
        "clipboardWriteText" => {
            let text = args.first().and_then(|v| v.as_str()).unwrap_or("");
            handle_clipboard_write(text)
        }
        "clipboardClear" => {
            let mut clipboard = arboard::Clipboard::new()
                .map_err(|e| BridgeError::plain(format!("Clipboard unavailable: {e}")))?;
            clipboard
                .clear()
                .map_err(|e| BridgeError::plain(format!("Clipboard clear failed: {e}")))?;
            Ok(Value::Bool(true))
        }
        "openExternal" => {
            let href = args.first().and_then(|v| v.as_str()).unwrap_or("");
            if !(href.starts_with("http://")
                || href.starts_with("https://")
                || href.starts_with("ftp://")
                || href.starts_with("sftp://")
                || href.starts_with("mailto:"))
            {
                return Err(BridgeError::plain("Unsupported URL"));
            }
            open::that_detached(href)
                .map_err(|e| BridgeError::plain(format!("Failed to open URL: {e}")))?;
            Ok(Value::Bool(true))
        }
        "showSaveDialog" => show_save_dialog(args),
        "loadConfig" => {
            let name = args.first().and_then(|v| v.as_str()).unwrap_or("");
            load_config(state, name)
        }
        "saveConfig" => {
            let name = args.first().and_then(|v| v.as_str()).unwrap_or("");
            let data = args.get(1).and_then(|v| v.as_str()).unwrap_or("");
            save_config(state, name, data)
        }
        "readFile" => {
            let path = args.first().and_then(|v| v.as_str()).unwrap_or("");
            let encoding = args.get(1).and_then(|v| v.as_str());
            read_file(path, encoding)
        }
        "writeFile" => {
            let path = args.first().and_then(|v| v.as_str()).unwrap_or("");
            let data = args.get(1).and_then(|v| v.as_str()).unwrap_or("");
            write_file(path, data)
        }
        "fileExists" => {
            let path = args.first().and_then(|v| v.as_str()).unwrap_or("");
            Ok(Value::Bool(Path::new(path).exists()))
        }
        "deleteFile" => {
            let path = args.first().and_then(|v| v.as_str()).unwrap_or("");
            fs::remove_file(path).map_err(|e| BridgeError::from_io(e, "Error deleting file"))?;
            Ok(Value::Bool(true))
        }
        "statFile" => {
            let path = args.first().and_then(|v| v.as_str()).unwrap_or("");
            stat_file(path)
        }
        "mkdir" => {
            let dir = args.first().and_then(|v| v.as_str()).unwrap_or("");
            fs::create_dir_all(dir).map_err(|e| BridgeError::from_io(e, "Error creating directory"))?;
            Ok(Value::Bool(true))
        }
        "openExternal2" => Ok(Value::Null),
        "resolveProxy" => Ok(Value::Null),
        "setGlobalShortcuts"
        | "minimizeApp"
        | "minimizeThenHideIfInTray"
        | "hideApp"
        | "showAndFocusMainWindow"
        | "quitApp"
        | "setAboutPanelOptions"
        | "minimizeMainWindow"
        | "maximizeMainWindow"
        | "restoreMainWindow"
        | "openDevTools" => handle_window_action(app, method),
        "oauthListen" | "oauthStop" => Ok(Value::Null),
        "httpRequest" | "httpGet" => {
            Err(BridgeError::plain("Network commands are not implemented in Phase 1"))
        }
        _ => {
            eprintln!("TAURI_BRIDGE: unhandled call method: {method}");
            Ok(Value::Null)
        }
    }
}

#[tauri::command]
fn bridge_call(
    app: AppHandle,
    state: State<'_, AppState>,
    method: String,
    args: Vec<Value>,
) -> Result<Value, BridgeError> {
    handle_call(&app, &state, &method, &args)
}

#[derive(Debug, Deserialize)]
struct Argon2Options {
    #[serde(rename = "type")]
    hash_type: u32,
    version: u32,
    #[serde(rename = "hashLength")]
    hash_length: usize,
    #[serde(rename = "saltLength")]
    _salt_length: usize,
    #[serde(rename = "timeCost")]
    time_cost: u32,
    parallelism: u32,
    #[serde(rename = "memoryCost")]
    memory_cost: u32,
}

#[tauri::command]
fn argon2_hash(
    password: Vec<u8>,
    salt: Vec<u8>,
    options: Argon2Options,
) -> Result<Vec<u8>, BridgeError> {
    use argon2::{Algorithm, Argon2, Params, Version};

    let algorithm = match options.hash_type {
        0 => Algorithm::Argon2d,
        1 => Algorithm::Argon2i,
        2 => Algorithm::Argon2id,
        _ => return Err(BridgeError::plain("Unsupported Argon2 type")),
    };
    let version = match options.version {
        0x10 => Version::V0x10,
        0x13 => Version::V0x13,
        _ => return Err(BridgeError::plain("Unsupported Argon2 version")),
    };
    let params = Params::new(
        options.memory_cost,
        options.time_cost,
        options.parallelism,
        Some(options.hash_length),
    )
    .map_err(|e| BridgeError::plain(format!("Invalid Argon2 params: {e}")))?;
    let argon2 = Argon2::new(algorithm, version, params);
    let mut output = vec![0u8; options.hash_length];
    argon2
        .hash_password_into(&password, &salt, &mut output)
        .map_err(|e| BridgeError::plain(format!("Argon2 hash failed: {e}")))?;
    Ok(output)
}

#[tauri::command]
fn bridge_invoke(_channel: String, _args: Vec<Value>) -> Result<Value, String> {
    Ok(Value::Null)
}

#[tauri::command]
fn bridge_send(_channel: String, _args: Vec<Value>) -> Result<(), String> {
    Ok(())
}

#[tauri::command]
fn spike_report(report: String) -> Result<(), String> {
    println!("TAURI_SPIKE_REPORT: {}", report);
    fs::write("/tmp/keeweb-tauri-spike.json", &report)
        .map_err(|e| format!("failed to write spike report: {e}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn config_name_validation() {
        assert!(valid_config_name("app-settings"));
        assert!(valid_config_name("file_info"));
        assert!(!valid_config_name("../app-settings"));
        assert!(!valid_config_name(""));
    }

    #[test]
    fn config_encryption_roundtrip() {
        let key: Vec<u8> = (0u8..48).collect();
        let data = r#"{"autoUpdate":"","theme":"dark"}"#;
        let encrypted = encrypt_config(data, &key).unwrap();
        assert_ne!(encrypted, data.as_bytes());
        let decrypted = decrypt_config(&encrypted, &key).unwrap();
        assert_eq!(decrypted, data);
    }

    #[test]
    fn decrypt_with_wrong_key_fails() {
        let key: Vec<u8> = (0u8..48).collect();
        let wrong: Vec<u8> = (1u8..49).collect();
        let encrypted = encrypt_config("secret", &key).unwrap();
        assert!(decrypt_config(&encrypted, &wrong).is_err());
    }

    #[test]
    fn argon2id_reference_vector() {
        let options = Argon2Options {
            hash_type: 2,
            version: 0x13,
            hash_length: 32,
            _salt_length: 8,
            time_cost: 2,
            parallelism: 1,
            memory_cost: 65536,
        };
        let hash = argon2_hash(b"password".to_vec(), b"somesalt".to_vec(), options).unwrap();
        assert_eq!(
            hex::encode(hash),
            "09316115d5cf24ed5a15a31a3ba326e5cf32edc24702987c02b6566f61913cf7"
        );
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            bridge_call,
            argon2_hash,
            bridge_invoke,
            bridge_send,
            spike_report
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            let user_data_dir = resolve_user_data_dir();
            let _ = fs::create_dir_all(&user_data_dir);
            let temp_dir = resolve_temp_dir();
            let _ = fs::create_dir_all(&temp_dir);
            let config_key = load_settings_encryption_key(&user_data_dir);
            eprintln!(
                "TAURI_CONFIG: userData={} encrypted={}",
                user_data_dir.display(),
                config_key.is_some()
            );
            app.manage(AppState {
                user_data_dir: user_data_dir.clone(),
                config_key,
            });

            let home = home_dir();
            let platform = if cfg!(target_os = "windows") {
                "win32"
            } else if cfg!(target_os = "macos") {
                "darwin"
            } else {
                "linux"
            };
            let arch = if cfg!(target_arch = "x86_64") {
                "x64"
            } else if cfg!(target_arch = "aarch64") {
                "arm64"
            } else {
                "ia32"
            };
            let exe_dir = std::env::current_exe()
                .ok()
                .and_then(|p| p.parent().map(|p| p.to_string_lossy().to_string()))
                .unwrap_or_else(|| home.to_string_lossy().to_string());
            let work_dir = std::env::current_dir()
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_else(|_| home.to_string_lossy().to_string());
            let args: Vec<String> = std::env::args().collect();
            let open_file = args
                .iter()
                .find(|arg| arg.to_lowercase().ends_with(".kdbx"))
                .cloned();
            let open_keyfile = args.iter().find_map(|arg| {
                arg.strip_prefix("--keyfile=")
                    .map(|value| value.to_string())
            });
            let spike = std::env::var("KEEWEB_TAURI_SPIKE").ok().as_deref() == Some("1");
            let spike_password = std::env::var("KEEWEB_TAURI_SPIKE_PASSWORD").ok();
            let spike_edit = std::env::var("KEEWEB_TAURI_SPIKE_EDIT").ok().as_deref() == Some("1");

            let config = json!({
                "platform": platform,
                "arch": arch,
                "version": "45.8.1-tauri",
                "spike": spike,
                "spikePassword": spike_password,
                "spikeEdit": spike_edit,
                "openFile": open_file,
                "openKeyfile": open_keyfile,
                "paths": {
                    "userData": user_data_dir,
                    "temp": temp_dir,
                    "documents": resolve_documents_dir(),
                    "appDir": exe_dir,
                    "workDir": work_dir
                }
            });

            let script =
                include_str!("bridge.js").replace("__KEEWEB_CONFIG__", &config.to_string());

            let _window = WebviewWindowBuilder::new(
                &handle,
                "main",
                WebviewUrl::App("index.html".into()),
            )
            .title("KeeWeb")
            .inner_size(1000.0, 700.0)
            .min_inner_size(700.0, 400.0)
            .initialization_script(script)
            .on_page_load(|window, payload| {
                eprintln!("TAURI_PAGE_LOAD: {}", payload.url());
                if std::env::var("KEEWEB_TAURI_SPIKE").ok().as_deref() == Some("1") {
                    std::thread::spawn(move || {
                        std::thread::sleep(std::time::Duration::from_secs(3));
                        let info_script = r#"(function(){
                            const info = {
                                href: location.href,
                                hasDesktop: !!window.keewebDesktop,
                                hasTauri: !!window.__TAURI__,
                                hasInternals: !!window.__TAURI_INTERNALS__,
                                body: document.body ? document.body.innerText.slice(0, 600) : 'NO_BODY'
                            };
                            const t = window.__TAURI__ && window.__TAURI__.core;
                            const i = window.__TAURI_INTERNALS__;
                            try {
                                if (t && t.invoke) {
                                    t.invoke('spike_report', { report: JSON.stringify(info) });
                                } else if (i && i.invoke) {
                                    i.invoke('spike_report', { report: JSON.stringify(info) });
                                }
                            } catch (e) {}
                        })()"#;
                        let _ = window.eval(info_script);
                    });
                }
            })
            .build()?;

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while building tauri application");
}
