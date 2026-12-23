//! Pilotage d'Animotion par Claude (protocole MCP).
//!
//! Claude Desktop lance `Animotion.exe --mcp` (le « pont », sans fenêtre) qui parle MCP sur stdin/stdout.
//! Le pont transmet chaque action à la fenêtre Animotion ouverte via un petit serveur HTTP local
//! (127.0.0.1 uniquement, protégé par un jeton secret écrit dans le dossier de données de l'appli).

use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Mutex};
use std::time::Duration;
use tauri::{Emitter, Manager};

const TOOLS: &str = include_str!("mcp_tools.json");
const IDENTIFIER: &str = "com.animotion.app";
const INSTRUCTIONS: &str = "Animotion est un logiciel d'animation image par image (pixel art ou dessin vectoriel). \
Appelle get_state d'abord. Les frames et calques sont numérotés à partir de 0 (calque 0 = tout en bas). \
Pour créer une animation entière, open_animo est le plus rapide ; pour dessiner pas à pas, utilise draw_pixels, draw_shapes, draw_line, draw_rect, draw_ellipse, fill, erase_area. \
Pour animer : add_frames (duplicate: true) puis move_content / transform / retouches, copy_cel pour réutiliser un dessin, et tween (mode dessin) pour générer les frames intermédiaires entre deux poses. \
Pour retravailler une partie du dessin : magic_wand (mode object = tout le personnage) ou select_area, puis move_selection, resize_selection, transform (selection: true), selection_action. \
set_drawing_options règle la symétrie, le mode tuile (textures qui se répètent), le pixel perfect et les pinceaux ; tes dessins pixel respectent ces réglages. \
Les presets (list_presets, save_preset, insert_preset) sont la bibliothèque de fonds, d'éléments et de scènes de l'utilisateur. \
Pour des animations procédurales en pixel art (feu, pluie, particules, plasma, texte qui défile…), animate_code est très efficace. \
Montage vidéo : montage_open, montage_import, montage_add (texte, formes, autocollants, effets, bruitages), montage_update (position, filtres, transitions, animations, étalonnage…), montage_edit, montage_list pour les noms disponibles, montage_frame_image pour vérifier, montage_export. \
L'utilisateur voit tes actions en direct (souris fantôme) : travaille par étapes lisibles. \
Vérifie ton travail avec get_frame_image. Ne jette jamais le travail non enregistré de l'utilisateur sans son accord (discard_changes). \
Tout ce que tu fais est annulable par l'utilisateur avec Ctrl+Z. \
Les exports longs continuent en arrière-plan : suis-les avec job_status (n'enregistre ni ne modifie rien pendant ce temps). \
Si Animotion plante (écran noir, manque de mémoire…), tu en es prévenu dans la réponse suivante ; app_health donne la raison exacte et ce qui se passait juste avant.";

// ------------------------------------------------------------------ côté fenêtre : serveur local

#[derive(Default)]
pub struct McpState {
    pending: Mutex<HashMap<u64, mpsc::Sender<String>>>,
    next: AtomicU64,
}

/// Dossier de données de l'appli, calculé sans Tauri (le pont n'a pas de fenêtre)
pub(crate) fn data_dir() -> PathBuf {
    #[cfg(windows)]
    let base = std::env::var_os("APPDATA").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("."));
    #[cfg(not(windows))]
    let base = std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/share")))
        .unwrap_or_else(|| PathBuf::from("."));
    base.join(IDENTIFIER)
}

fn random_token() -> String {
    use std::collections::hash_map::RandomState;
    use std::hash::{BuildHasher, Hasher};
    let mut s = String::new();
    for i in 0..4u64 {
        let mut h = RandomState::new().build_hasher();
        h.write_u64(i);
        h.write_u128(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos());
        h.write_u32(std::process::id());
        s.push_str(&format!("{:016x}", h.finish()));
    }
    s
}

pub fn start_server(app: tauri::AppHandle) {
    let token = random_token();
    for port in 47801..47830u16 {
        if let Ok(listener) = TcpListener::bind(("127.0.0.1", port)) {
            let dir = data_dir();
            let _ = std::fs::create_dir_all(&dir);
            let info = json!({ "port": port, "token": token, "pid": std::process::id() });
            let _ = std::fs::write(dir.join("mcp.json"), info.to_string());
            std::thread::spawn(move || {
                for stream in listener.incoming().flatten() {
                    let app = app.clone();
                    let token = token.clone();
                    std::thread::spawn(move || {
                        let _ = handle_http(stream, &app, &token);
                    });
                }
            });
            return;
        }
    }
}

fn handle_http(stream: TcpStream, app: &tauri::AppHandle, token: &str) -> std::io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(10)))?;
    let mut reader = BufReader::new(stream.try_clone()?);
    let mut line = String::new();
    reader.read_line(&mut line)?;
    let path_ok = line.starts_with("POST /call ");
    let mut len = 0usize;
    let mut auth = false;
    loop {
        let mut h = String::new();
        if reader.read_line(&mut h)? == 0 || h == "\r\n" || h == "\n" {
            break;
        }
        let lower = h.to_ascii_lowercase();
        if let Some(v) = lower.strip_prefix("content-length:") {
            len = v.trim().parse().unwrap_or(0);
        }
        if let Some(v) = h.split_once(':').filter(|(k, _)| k.trim().eq_ignore_ascii_case("x-animotion-token")) {
            auth = v.1.trim() == token;
        }
    }
    let mut body = vec![0u8; len.min(64 * 1024 * 1024)];
    reader.read_exact(&mut body)?;
    let mut out = stream;
    if !path_ok || !auth {
        return write_http(&mut out, 403, r#"{"error":"accès refusé"}"#);
    }
    let req: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    let tool = req["tool"].as_str().unwrap_or("").to_string();

    // double-clic sur un .animo alors qu'Animotion est déjà ouvert : on l'ouvre dans cette fenêtre-ci
    if tool == "__open" {
        if let Some(p) = req["args"]["path"].as_str() {
            let _ = app.emit("open-file", p.to_string());
        }
        for w in app.webview_windows().values() {
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
        }
        return write_http(&mut out, 200, r#"{"content":[]}"#);
    }
    // une 2e Animotion vient d'être lancée : on remet celle-ci au premier plan à sa place
    if tool == "__focus" {
        for w in app.webview_windows().values() {
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
        }
        return write_http(&mut out, 200, r#"{"content":[]}"#);
    }
    // carnet de santé : répondu ici, sans passer par la fenêtre (marche même si l'affichage est planté)
    if tool == "app_health" {
        let text = serde_json::to_string_pretty(&crate::health::report()).unwrap_or_default();
        return write_http(&mut out, 200, &json!({ "content": [{ "type": "text", "text": text }] }).to_string());
    }
    crate::health::set_tool(Some(tool.clone()));
    crate::health::activity(&format!("Claude : {tool}"), "claude");

    // on transmet l'action à la fenêtre (JavaScript) et on attend sa réponse
    let state = app.state::<McpState>();
    let id = state.next.fetch_add(1, Ordering::SeqCst);
    let (tx, rx) = mpsc::channel();
    state.pending.lock().unwrap().insert(id, tx);
    let _ = app.emit("mcp-call", json!({ "id": id, "tool": req["tool"], "args": req["args"] }));
    let answer = rx.recv_timeout(Duration::from_secs(600)).unwrap_or_else(|_| {
        json!({ "content": [{ "type": "text", "text": "Animotion n'a pas répondu à temps." }], "isError": true }).to_string()
    });
    state.pending.lock().unwrap().remove(&id);
    crate::health::set_tool(None);
    // plantage pas encore signalé à Claude : on le lui dit en tête de la réponse
    let answer = match crate::health::take_notice() {
        Some(notice) => {
            let mut v: Value = serde_json::from_str(&answer).unwrap_or_else(|_| json!({ "content": [] }));
            if let Some(list) = v["content"].as_array_mut() {
                list.insert(0, json!({ "type": "text", "text": notice }));
            }
            v.to_string()
        }
        None => answer,
    };
    write_http(&mut out, 200, &answer)
}

/// L'affichage a planté : les actions de Claude en attente n'auront jamais de réponse, on les termine tout de suite
#[cfg_attr(not(windows), allow(dead_code))]
pub fn fail_pending(app: &tauri::AppHandle, why: &str) {
    let state = app.state::<McpState>();
    let list: Vec<_> = state.pending.lock().unwrap().drain().collect();
    for (_, tx) in list {
        let _ = tx.send(
            json!({ "content": [{ "type": "text", "text": format!("Animotion a planté pendant cette action ({why}). L'appli redémarre toute seule ; attends quelques secondes puis vérifie l'état (get_state / montage_state). Le travail non enregistré a pu être perdu.") }], "isError": true })
                .to_string(),
        );
    }
}

fn write_http(out: &mut TcpStream, code: u16, body: &str) -> std::io::Result<()> {
    let status = if code == 200 { "OK" } else { "Forbidden" };
    write!(
        out,
        "HTTP/1.1 {code} {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
}

/// Réponse de la fenêtre à une action de Claude
#[tauri::command]
pub fn mcp_reply(state: tauri::State<'_, McpState>, id: u64, payload: String) {
    if let Some(tx) = state.pending.lock().unwrap().remove(&id) {
        let _ = tx.send(payload);
    }
}

// ------------------------------------------------------------------ installation dans Claude Desktop

fn claude_config_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    #[cfg(windows)]
    {
        if let Some(a) = std::env::var_os("APPDATA") {
            dirs.push(PathBuf::from(a).join("Claude"));
        }
        if let Some(l) = std::env::var_os("LOCALAPPDATA") {
            // versions récentes : %LOCALAPPDATA%\Claude-Data\<profil>\claude_desktop_config.json
            let data = PathBuf::from(&l).join("Claude-Data");
            if data.join("claude_desktop_config.json").exists() {
                dirs.push(data.clone());
            }
            if let Ok(entries) = std::fs::read_dir(&data) {
                for e in entries.flatten() {
                    let d = e.path();
                    if d.is_dir() && d.join("claude_desktop_config.json").exists() {
                        dirs.push(d);
                    }
                }
            }
        }
        // version Microsoft Store de Claude
        if let Some(l) = std::env::var_os("LOCALAPPDATA") {
            if let Ok(entries) = std::fs::read_dir(PathBuf::from(l).join("Packages")) {
                for e in entries.flatten() {
                    // ex. « Claude_xxxx » ou « AnthropicPBC.Claude_xxxx »
                    if e.file_name().to_string_lossy().to_lowercase().contains("claude") {
                        let d = e.path().join("LocalCache").join("Roaming").join("Claude");
                        if d.exists() {
                            dirs.push(d);
                        }
                    }
                }
            }
        }
    }
    #[cfg(target_os = "macos")]
    if let Some(h) = std::env::var_os("HOME") {
        dirs.push(PathBuf::from(h).join("Library/Application Support/Claude"));
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    if let Some(h) = std::env::var_os("HOME") {
        dirs.push(PathBuf::from(h).join(".config/Claude"));
    }
    dirs
}

#[tauri::command]
pub fn mcp_exe_path() -> Result<String, String> {
    std::env::current_exe().map(|p| p.to_string_lossy().into_owned()).map_err(|e| e.to_string())
}

/// Ajoute Animotion dans claude_desktop_config.json (sans toucher aux autres serveurs). Renvoie les fichiers modifiés.
#[tauri::command]
pub fn mcp_install() -> Result<Vec<String>, String> {
    let exe = mcp_exe_path()?;
    let mut done = Vec::new();
    let dirs = claude_config_dirs();
    // si Claude Desktop n'a jamais été lancé, on crée quand même le dossier classique
    let targets: Vec<PathBuf> = {
        let existing: Vec<PathBuf> = dirs.iter().filter(|d| d.exists()).cloned().collect();
        if existing.is_empty() { dirs.into_iter().take(1).collect() } else { existing }
    };
    for dir in targets {
        let file = dir.join("claude_desktop_config.json");
        let mut cfg: Value = match std::fs::read_to_string(&file) {
            Ok(txt) if !txt.trim().is_empty() => serde_json::from_str(&txt)
                .map_err(|e| format!("{} est illisible ({e}) : je n'y touche pas", file.display()))?,
            _ => json!({}),
        };
        if !cfg.is_object() {
            return Err(format!("{} n'a pas le format attendu", file.display()));
        }
        if file.exists() {
            let _ = std::fs::copy(&file, dir.join("claude_desktop_config.backup-animotion.json"));
        }
        let servers = cfg
            .as_object_mut()
            .unwrap()
            .entry("mcpServers")
            .or_insert_with(|| json!({}));
        if !servers.is_object() {
            *servers = json!({});
        }
        servers["animotion"] = json!({ "command": exe, "args": ["--mcp"] });
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        std::fs::write(&file, serde_json::to_string_pretty(&cfg).unwrap()).map_err(|e| e.to_string())?;
        done.push(file.to_string_lossy().into_owned());
    }
    if done.is_empty() {
        return Err("dossier de configuration de Claude Desktop introuvable".into());
    }
    Ok(done)
}

// ------------------------------------------------------------------ côté Claude : le pont MCP (stdin/stdout)

pub fn run_bridge() {
    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let Ok(msg) = serde_json::from_str::<Value>(&line) else { continue };
        let Some(id) = msg.get("id").cloned() else { continue }; // notification : pas de réponse
        let method = msg["method"].as_str().unwrap_or("");
        let reply = match method {
            "initialize" => json!({ "jsonrpc": "2.0", "id": id, "result": {
                "protocolVersion": msg["params"]["protocolVersion"].as_str().unwrap_or("2025-06-18"),
                "capabilities": { "tools": {} },
                "serverInfo": { "name": "animotion", "version": env!("ANIMOTION_VERSION") },
                "instructions": INSTRUCTIONS,
            }}),
            "ping" => json!({ "jsonrpc": "2.0", "id": id, "result": {} }),
            "tools/list" => json!({ "jsonrpc": "2.0", "id": id, "result": {
                "tools": serde_json::from_str::<Value>(TOOLS).unwrap_or(json!([]))
            }}),
            "tools/call" => json!({ "jsonrpc": "2.0", "id": id, "result": call_tool(&msg["params"]) }),
            _ => json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": format!("méthode inconnue : {method}") } }),
        };
        let _ = writeln!(stdout, "{reply}");
        let _ = stdout.flush();
    }
}

fn call_tool(params: &Value) -> Value {
    let body = json!({ "tool": params["name"], "args": params.get("arguments").cloned().unwrap_or(json!({})) });
    match forward(&body) {
        Ok(v) if v.get("content").is_some() => v,
        Ok(v) => json!({ "content": [{ "type": "text", "text": v.to_string() }] }),
        Err(e) => json!({ "content": [{ "type": "text", "text": e }], "isError": true }),
    }
}

fn read_info() -> Option<(u16, String)> {
    let txt = std::fs::read_to_string(data_dir().join("mcp.json")).ok()?;
    let v: Value = serde_json::from_str(&txt).ok()?;
    Some((v["port"].as_u64()? as u16, v["token"].as_str()?.to_string()))
}

/// Animotion est déjà ouvert : on lui fait ouvrir ce fichier (double-clic sur un .animo)
pub fn open_in_existing(path: &str) -> bool {
    match read_info() {
        Some((port, token)) => http_post(port, &token, &json!({ "tool": "__open", "args": { "path": path } })).is_ok(),
        None => false,
    }
}

/// Animotion est déjà ouvert : on lui demande de revenir au premier plan (une seule Animotion à la fois)
pub fn focus_existing() -> bool {
    match read_info() {
        Some((port, token)) => http_post(port, &token, &json!({ "tool": "__focus", "args": {} })).is_ok(),
        None => false,
    }
}

fn forward(body: &Value) -> Result<Value, String> {
    // Animotion ouvert : on lui transmet l'action. S'il est là mais que l'appel échoue, on réessaie sur LA MÊME fenêtre
    // (avant, le pont lançait une 2e Animotion et Claude pilotait alors une autre fenêtre que celle de l'utilisateur).
    let mut problem: Option<String> = None;
    for attempt in 0..6 {
        if let Some((port, token)) = read_info() {
            match http_post(port, &token, body) {
                Ok(v) => return Ok(v),
                Err(PostError::NotRunning(_)) => {}
                Err(PostError::Failed(e)) => {
                    problem = Some(e);
                    // jeton périmé (l'appli vient de redémarrer) : on relit et on réessaie ; sinon, on s'arrête là
                    if !problem.as_deref().unwrap_or("").contains("403") || attempt >= 3 {
                        break;
                    }
                }
            }
        }
        // peut-être en train de redémarrer (mise à jour, plantage) : on lui laisse un instant
        std::thread::sleep(Duration::from_millis(600));
    }
    if let Some(e) = problem {
        return Err(format!("Animotion est ouvert mais n'a pas pu faire cette action ({e}). Réessaie ; si ça recommence, regarde app_health."));
    }
    // Animotion n'est vraiment pas ouvert : on le lance et on attend qu'il soit prêt
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let _ = std::fs::remove_file(data_dir().join("mcp.json"));
    let mut cmd = std::process::Command::new(exe);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0000_0008); // DETACHED_PROCESS
    }
    cmd.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
    cmd.spawn().map_err(|e| format!("impossible de lancer Animotion : {e}"))?;
    for _ in 0..100 {
        std::thread::sleep(Duration::from_millis(300));
        if let Some((port, token)) = read_info() {
            // on laisse à l'interface le temps de se charger
            std::thread::sleep(Duration::from_millis(1200));
            return http_post(port, &token, body).map_err(|e| e.text());
        }
    }
    Err("Animotion ne répond pas. Ouvre l'application puis réessaie.".into())
}

/// Personne n'écoute (Animotion fermé) ou bien Animotion est là mais l'appel a échoué
enum PostError {
    NotRunning(String),
    Failed(String),
}
impl PostError {
    fn text(self) -> String {
        match self {
            PostError::NotRunning(e) | PostError::Failed(e) => e,
        }
    }
}

fn http_post(port: u16, token: &str, body: &Value) -> Result<Value, PostError> {
    let addr = std::net::SocketAddr::from(([127, 0, 0, 1], port));
    let mut s = TcpStream::connect_timeout(&addr, Duration::from_secs(2)).map_err(|e| PostError::NotRunning(e.to_string()))?;
    let failed = |e: String| PostError::Failed(e);
    s.set_read_timeout(Some(Duration::from_secs(620))).ok();
    let data = body.to_string();
    write!(
        s,
        "POST /call HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nX-Animotion-Token: {token}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{data}",
        data.len()
    )
    .map_err(|e| failed(e.to_string()))?;
    let mut resp = Vec::new();
    s.read_to_end(&mut resp).map_err(|e| failed(e.to_string()))?;
    let text = String::from_utf8_lossy(&resp);
    let (head, body) = text.split_once("\r\n\r\n").ok_or_else(|| failed("réponse invalide".into()))?;
    let status_ok = head.lines().next().map(|l| l.split_whitespace().nth(1) == Some("200")).unwrap_or(false);
    if !status_ok {
        return Err(failed(format!("Animotion a refusé l'action ({})", head.lines().next().unwrap_or(""))));
    }
    serde_json::from_str(body).map_err(|e| failed(e.to_string()))
}
