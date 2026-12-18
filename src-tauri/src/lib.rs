use serde_json::{json, Value};
use std::fs;
use tauri::{WebviewUrl, WebviewWindowBuilder};

#[tauri::command]
fn bridge_call(method: String, _args: Vec<Value>) -> Result<Value, String> {
    match method.as_str() {
        "loadConfig" => Ok(Value::Null),
        "saveConfig" => Ok(Value::Bool(true)),
        "fileExists" => Ok(Value::Bool(false)),
        "showSaveDialog" => Ok(Value::Null),
        "clipboardReadText" => Ok(Value::String(String::new())),
        "clipboardWriteText" => Ok(Value::Bool(true)),
        "resolveProxy" => Ok(Value::Null),
        "readFile" => Err("readFile not implemented in Phase 0 spike".into()),
        _ => Ok(Value::Null),
    }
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            bridge_call,
            bridge_invoke,
            bridge_send,
            spike_report
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            let home = std::env::var("HOME")
                .or_else(|_| std::env::var("USERPROFILE"))
                .unwrap_or_else(|_| "/tmp".to_string());
            let sep = if cfg!(target_os = "windows") {
                '\\'
            } else {
                '/'
            };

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
                .unwrap_or_else(|| home.clone());
            let work_dir = std::env::current_dir()
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_else(|_| home.clone());
            let spike = std::env::var("KEEWEB_TAURI_SPIKE").ok().as_deref() == Some("1");

            let config = json!({
                "platform": platform,
                "arch": arch,
                "version": "45.8.1-tauri-spike",
                "spike": spike,
                "paths": {
                    "userData": format!("{}{sep}.config{sep}KeeWeb", home),
                    "temp": std::env::var("TMPDIR").unwrap_or_else(|_| format!("{sep}tmp")),
                    "documents": format!("{}{sep}Documents", home),
                    "appDir": exe_dir,
                    "workDir": work_dir
                }
            });

            let script = include_str!("bridge.js").replace("__KEEWEB_CONFIG__", &config.to_string());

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
