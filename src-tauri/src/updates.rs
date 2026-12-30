//! Only signed, platform-matched downloads are installable. Unsigned builds
//! can display the stable download link for their own edition.
use serde_json::{json, Value};
use std::{sync::Mutex, time::Duration};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_updater::{Update, UpdaterExt};

const BASE: &str = "https://swg.studio/desktop/";
const PRODUCT: &str = "SWG-Studio";
const PUBLIC_KEY: Option<&str> = option_env!("TAURI_SIGNING_PUBLIC_KEY");

#[derive(Default)]
struct Pending {
    version: Option<String>,
    verified: Option<(Update, Vec<u8>)>,
}
#[derive(Default)]
pub struct Updates(Mutex<Pending>);

fn download() -> String {
    let platform = if cfg!(windows) {
        "Windows.exe"
    } else if cfg!(target_os = "linux") {
        "Linux.AppImage"
    } else if cfg!(target_arch = "aarch64") {
        "Mac-Apple-Silicon.dmg"
    } else {
        "Mac-Intel.dmg"
    };
    format!("{BASE}{PRODUCT}-{platform}")
}

async fn check(app: &AppHandle) -> Option<Pending> {
    let url = format!("{BASE}latest.json");
    let installed = cfg!(windows)
        && std::env::current_exe().is_ok_and(|exe| exe.with_file_name("uninstall.exe").is_file());
    let automatic =
        installed || (cfg!(target_os = "linux") && std::env::var_os("APPIMAGE").is_some());
    if let Some(key) = PUBLIC_KEY.filter(|key| !key.trim().is_empty() && automatic) {
        let updater = app
            .updater_builder()
            .pubkey(key.trim())
            .endpoints(vec![url.parse().ok()?])
            .ok()?
            .timeout(Duration::from_secs(300))
            .build()
            .ok()?;
        let update = updater.check().await.ok()??;
        if !update.download_url.as_str().starts_with(BASE) {
            return None;
        }
        let bytes = update.download(|_, _| {}, || {}).await.ok()?;
        Some(Pending {
            version: Some(update.version.clone()),
            verified: Some((update, bytes)),
        })
    } else {
        let info = reqwest::Client::new()
            .get(url)
            .timeout(Duration::from_secs(20))
            .send()
            .await
            .ok()?
            .error_for_status()
            .ok()?
            .json::<Value>()
            .await
            .ok()?;
        let version = info.get("version")?.as_str()?;
        if version.parse::<semver::Version>().ok()? <= app.package_info().version {
            return None;
        }
        Some(Pending {
            version: Some(version.into()),
            verified: None,
        })
    }
}
pub fn watch(app: &AppHandle) {
    if cfg!(any(debug_assertions, feature = "desktop-smoke")) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            if let Some(pending) = check(&app).await {
                let ready = pending.verified.is_some();
                *app.state::<Updates>().0.lock().unwrap() = pending;
                if ready {
                    break;
                }
            }
            tokio::time::sleep(Duration::from_secs(4 * 60 * 60)).await
        }
    });
}
#[tauri::command]
pub fn get_update(state: State<'_, Updates>) -> Value {
    let pending = state.0.lock().unwrap();
    match &pending.version {
        Some(version) => {
            json!({"version":version,"state":if pending.verified.is_some(){"ready"}else{"manual"}})
        }
        None => json!({"state":"none"}),
    }
}
#[tauri::command]
pub async fn install_update(app: AppHandle, state: State<'_, Updates>) -> Result<(), String> {
    {
        let pending = state.0.lock().unwrap();
        if pending.version.is_none() {
            return Err("No update is pending.".into());
        }
        if let Some((update, bytes)) = &pending.verified {
            update.install(bytes).map_err(|e| e.to_string())?;
        } else {
            return app
                .opener()
                .open_url(download(), None::<&str>)
                .map_err(|e| e.to_string());
        }
    }
    app.restart()
}
