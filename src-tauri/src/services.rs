//! Pipe to the bundled JS adapters shared with the web server. The WebView
//! can request a service but cannot select an executable or a network address.
use std::{
    collections::HashMap,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{mpsc, Arc, Mutex},
    thread,
    time::Duration,
};
use tauri::{
    ipc::{InvokeBody, Request, Response},
    AppHandle, Manager,
};

const MAX_REQUEST: usize = 128 * 1024 * 1024 + 64 * 1024;
const MAX_RESPONSE: usize = 512 * 1024 * 1024;
const UNAVAILABLE: &str =
    "Desktop services could not start. Reinstall SWG Tools or rebuild its desktop services.";
const DISCONNECTED: &str = "The desktop service stopped. Try again.";

type Replies = Arc<Mutex<HashMap<u32, mpsc::Sender<Vec<u8>>>>>;

struct Helper {
    child: Child,
    next: u32,
    replies: Replies,
}

// Tauri can return a Windows drive or share with an extended path prefix.
// Node treats that prefix as part of the entry point and fails before startup.
fn runtime_dir(dir: &Path) -> PathBuf {
    #[cfg(windows)]
    if let Some(path) = dir.to_str().and_then(|p| p.strip_prefix(r"\\?\")) {
        if let Some(share) = path.strip_prefix(r"UNC\") {
            return PathBuf::from(format!(r"\\{share}"));
        }
        return PathBuf::from(path);
    }
    dir.to_path_buf()
}

impl Helper {
    fn spawn(dir: &Path) -> io::Result<Self> {
        let dir = runtime_dir(dir);
        let runtime = if cfg!(windows) { "node.exe" } else { "node" };
        let mut command = Command::new(dir.join(runtime));
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        let mut child = command
            .arg(dir.join("desktop/services.mjs"))
            .current_dir(&dir)
            .env_remove("NODE_OPTIONS")
            .env_remove("NODE_PATH")
            .env_remove("NODE_DEBUG")
            .env_remove("NODE_USE_ENV_PROXY")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        let stdout = child.stdout.take().expect("piped output");
        let replies = Replies::default();
        let pending = replies.clone();
        thread::spawn(move || {
            let _ = read_replies(stdout, &pending);
            pending.lock().unwrap().clear();
        });
        Ok(Self {
            child,
            next: 0,
            replies,
        })
    }

    fn write(&mut self, data: &[u8]) -> io::Result<()> {
        // Write complete messages under one lock. The reader uses a separate
        // lock so large GLBs can travel in both directions at the same time.
        let pipe = self.child.stdin.as_mut().expect("piped input");
        pipe.write_all(&self.next.to_le_bytes())?;
        pipe.write_all(&(data.len() as u32).to_le_bytes())?;
        pipe.write_all(data)
    }
}

fn read_replies(mut input: impl Read, pending: &Replies) -> io::Result<()> {
    let mut header = [0; 8];
    loop {
        input.read_exact(&mut header)?;
        let id = u32::from_le_bytes(header[..4].try_into().unwrap());
        let size = u32::from_le_bytes(header[4..].try_into().unwrap()) as usize;
        if size == 0 || size > MAX_RESPONSE {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let mut data = vec![0; size];
        input.read_exact(&mut data)?;
        if let Some(sender) = pending.lock().unwrap().remove(&id) {
            let _ = sender.send(data);
        }
    }
}

impl Drop for Helper {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[derive(Default)]
pub struct Services(Mutex<Option<Helper>>);

impl Services {
    pub fn shutdown(&self) {
        self.0.lock().unwrap().take();
    }

    fn request(&self, dir: &Path, data: Vec<u8>) -> Result<Vec<u8>, String> {
        let (tx, rx) = mpsc::channel();
        let (id, replies) = {
            let mut slot = self.0.lock().unwrap();
            if let Some(helper) = slot.as_mut() {
                if !matches!(helper.child.try_wait(), Ok(None)) {
                    slot.take();
                }
            }
            if slot.is_none() {
                *slot = Some(Helper::spawn(dir).map_err(|_| UNAVAILABLE)?);
            }
            let helper = slot.as_mut().unwrap();
            helper.next = helper.next.wrapping_add(1);
            {
                let mut replies = helper.replies.lock().unwrap();
                if replies.len() >= 32 {
                    return Err("Desktop services are busy. Try again in a moment.".into());
                }
                replies.insert(helper.next, tx);
            }
            if helper.write(&data).is_err() {
                slot.take();
                return Err(DISCONNECTED.into());
            }
            (helper.next, helper.replies.clone())
        };
        // Long polls and provider requests must never hold up a disconnect.
        drop(data);
        rx.recv_timeout(Duration::from_secs(300)).map_err(|_| {
            replies.lock().unwrap().remove(&id);
            DISCONNECTED.into()
        })
    }
}

#[tauri::command]
pub async fn service_request(app: AppHandle, request: Request<'_>) -> Result<Response, String> {
    let data = match request.body() {
        InvokeBody::Raw(bytes) if !bytes.is_empty() && bytes.len() <= MAX_REQUEST => bytes.clone(),
        _ => return Err("Invalid desktop request.".into()),
    };
    let dir = app
        .path()
        .resource_dir()
        .map_err(|_| UNAVAILABLE)?
        .join("resources/services");
    #[cfg(debug_assertions)]
    let dir = if dir.join("desktop/services.mjs").exists() {
        dir
    } else {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/services")
    };
    tauri::async_runtime::spawn_blocking(move || app.state::<Services>().request(&dir, data))
        .await
        .map_err(|_| DISCONNECTED)?
        .map(Response::new)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn binary_replies_follow_ids_not_arrival_order() {
        let pending = Replies::default();
        let (first, a) = mpsc::channel();
        let (second, b) = mpsc::channel();
        pending.lock().unwrap().extend([(1, first), (2, second)]);
        let mut input = Vec::new();
        for id in [2u32, 3, 1] {
            input.extend(id.to_le_bytes());
            input.extend(4u32.to_le_bytes());
            input.extend([id as u8, 0, 10, 255]);
        }
        let eof = read_replies(&input[..], &pending).unwrap_err();
        assert_eq!(eof.kind(), io::ErrorKind::UnexpectedEof);
        assert_eq!(a.try_recv().unwrap(), [1, 0, 10, 255]);
        assert_eq!(b.try_recv().unwrap(), [2, 0, 10, 255]);
        assert!(pending.lock().unwrap().is_empty());
    }

    #[test]
    fn bundled_runtime_accepts_private_ipc_and_shuts_down() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/services");
        if !dir.is_dir() {
            // A source checkout can run cargo test before desktop:prepare.
            return;
        }
        // On Windows canonicalization reproduces Tauri's extended paths.
        let dir = dir.canonicalize().unwrap();
        let services = Services::default();
        let mut body = b"{\"service\":\"hyper3d\",\"action\":\"balance\",\"key\":\"\"}\n".to_vec();
        body.resize(1024 * 1024, 255);
        for _ in 0..2 {
            let reply = services.request(&dir, body.clone()).unwrap();
            let info = reply.split(|byte| *byte == b'\n').next().unwrap();
            let meta: serde_json::Value = serde_json::from_slice(info).unwrap();
            assert_eq!(meta["error"], "The service request failed.");
            services.shutdown();
            assert!(services.0.lock().unwrap().is_none());
        }
    }
}
