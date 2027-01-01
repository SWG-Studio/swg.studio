#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod services;
mod updates;

use tauri::{
    ipc::{InvokeBody, Request},
    AppHandle, Manager, Url, WebviewUrl, WebviewWindowBuilder,
};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

fn local(url: &Url, path: &str) -> bool {
    let origin = matches!(
        (url.scheme(), url.host_str()),
        ("tauri", Some("localhost")) | ("https" | "http", Some("tauri.localhost"))
    );
    origin
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        // WebKitGTK can report the editor root as tauri://localhost without a slash.
        && (url.path() == path || (path == "/index.html" && matches!(url.path(), "" | "/")))
        && matches!(url.query(), None | Some("webgl"))
        && url.fragment().is_none()
}

fn external(url: &str) -> bool {
    matches!(
        url,
        "https://swg.tools/"
            | "https://world.swg.studio/"
            | "https://scene.swg.studio/"
            | "https://3d.swg.studio/"
            | "https://www.blender.org/download/"
    ) || url.starts_with("cursor://anysphere.cursor-deeplink/mcp/install?")
        || url.starts_with("vscode:mcp/install?")
}
fn file_parts(bytes: &[u8]) -> Result<(&str, &[u8]), String> {
    let end = bytes
        .iter()
        .take(1025)
        .position(|&b| b == b'\n')
        .ok_or("Missing file name.")?;
    let name = std::str::from_utf8(&bytes[..end]).map_err(|_| "Invalid name.")?;
    if matches!(name, "" | "." | "..")
        || name.contains(['/', '\\', ':'])
        || name.chars().any(char::is_control)
    {
        return Err("Invalid file name.".into());
    }
    Ok((name, &bytes[end + 1..]))
}
#[tauri::command]
async fn save_file(app: AppHandle, request: Request<'_>) -> Result<(), String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected a file.".into());
    };
    let (name, content) = file_parts(bytes)?;
    // The WebView supplies a suggestion. Only the user can choose a destination.
    if cfg!(feature = "desktop-smoke") {
        return Ok(());
    }
    if let Some(file) = app.dialog().file().set_file_name(name).blocking_save_file() {
        std::fs::write(file.into_path().map_err(|e| e.to_string())?, content)
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(feature = "desktop-smoke")]
#[tauri::command]
fn smoke_result(app: AppHandle, success: bool, report: String) {
    println!("Desktop smoke: {report}");
    app.exit(if success { 0 } else { 1 });
}

fn commands() -> impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool {
    tauri::generate_handler![
        save_file,
        services::service_request,
        updates::get_update,
        updates::install_update,
        #[cfg(feature = "desktop-smoke")]
        smoke_result
    ]
}
fn main() {
    let handler = commands();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
        .manage(services::Services::default())
        .manage(updates::Updates::default())
        .invoke_handler(move |invoke| {
            if invoke.message.webview_ref().label() != "main" {
                invoke
                    .resolver
                    .reject("Only the editor can use desktop commands.");
                return true;
            }
            handler(invoke)
        })
        .setup(|app| {
            let handle = app.handle().clone();
            let editor =
                WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                    .title(app.package_info().name.clone())
                    .inner_size(1500., 950.)
                    .min_inner_size(820., 540.)
                    // WebKitGTK pauses animation frames in hidden windows. Linux CI uses Xvfb.
                    .visible(cfg!(target_os = "linux") || !cfg!(feature = "desktop-smoke"))
                    .disable_drag_drop_handler()
                    .use_https_scheme(true)
                    .on_navigation(|url| local(url, "/index.html"))
                    .on_new_window(move |url, _| {
                        if external(url.as_str()) && !cfg!(feature = "desktop-smoke") {
                            let _ = handle.opener().open_url(url.as_str(), None::<&str>);
                        }
                        tauri::webview::NewWindowResponse::Deny
                    })
                    .initialization_script(include_str!("../services.js"))
                    .initialization_script(include_str!("../bridge.js"));
            #[cfg(feature = "desktop-smoke")]
            let editor = {
                assert!(
                    app.config().identifier.ends_with(".smoke"),
                    "Use npm run desktop:smoke to isolate the test profile"
                );
                let app = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(100));
                    eprintln!("Desktop smoke timed out.");
                    app.exit(1)
                });
                editor.initialization_script(include_str!("../smoke.js"))
            };
            editor.build()?;
            updates::watch(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                window.app_handle().exit(0)
            }
        })
        .build(tauri::generate_context!())
        .expect("Unable to start SWG Tools");
    app.run(|app, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            app.state::<services::Services>().shutdown();
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn navigation_is_local() {
        for address in [
            "https://tauri.localhost/index.html",
            "tauri://localhost",
            "tauri://localhost/",
            "tauri://localhost/index.html?webgl",
        ] {
            assert!(local(&Url::parse(address).unwrap(), "/index.html"))
        }
        for address in [
            "https://tauri.localhost:4123/",
            "https://tauri.localhost.example/",
            "https://tauri.localhost/studio-output.html",
            "tauri://localhost/?url=remote",
        ] {
            assert!(!local(&Url::parse(address).unwrap(), "/index.html"))
        }
        assert!(!local(
            &Url::parse("tauri://localhost").unwrap(),
            "/studio-output.html"
        ));
        assert!(external("vscode:mcp/install?config=example"));
        assert!(external("https://swg.tools/"));
        assert!(external("https://world.swg.studio/"));
        assert!(external("https://scene.swg.studio/"));
        assert!(!external("https://world.swg.studio.example.org/"));
        assert!(!external("file:///private"));
    }
    #[test]
    fn file_names_are_not_paths() {
        assert!(file_parts(b"../private\nxx").is_err());
        assert!(file_parts(b"c:\\private\nxx").is_err());
        assert_eq!(
            file_parts(b"rig.glb\n\0\n").unwrap(),
            ("rig.glb", &[0, 10][..])
        );
    }
}
