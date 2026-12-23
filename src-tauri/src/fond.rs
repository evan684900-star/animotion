//! Agent de mise à jour en arrière-plan : `Animotion.exe --fond`.
//! Aucune fenêtre ni moteur d'affichage (quelques Mo de mémoire), juste une icône près de l'horloge (Ouvrir,
//! Vérifier maintenant, Quitter). Il se lance avec Windows (si l'utilisateur l'a choisi), regarde toutes les 3 heures s'il existe une nouvelle version et, quand Animotion est fermé :
//!  - mises à jour automatiques : il l'installe puis affiche « Animotion est à jour » ;
//!  - sinon : notification Windows avec deux boutons, « Installer » et « Plus tard ».
//! Le bouton « Installer » ouvre l'adresse animotion://maj/installer, qui relance Animotion.exe pour installer.
//! Quand Animotion est ouvert, l'agent ne fait rien : l'appli s'occupe elle-même de ses mises à jour.
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::time::Duration;

/// Port local : un seul agent à la fois, et c'est par lui qu'on lui demande de s'arrêter
const PORT: u16 = 47790;
const REPO: &str = "evan684900-star/animotion";
pub const VERSION: &str = env!("ANIMOTION_VERSION");
const NOTIF_ID: &str = "Animotion.Maj";
const RUN_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
const RUN_NAME: &str = "Animotion (mises à jour)";

// ------------------------------------------------------------------ réglages (fond.json)
fn path() -> PathBuf {
    crate::mcp::data_dir().join("fond.json")
}
fn state() -> Value {
    std::fs::read_to_string(path()).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_else(|| json!({}))
}
fn save(v: &Value) {
    let _ = std::fs::create_dir_all(crate::mcp::data_dir());
    let _ = std::fs::write(path(), v.to_string());
}
pub fn enabled() -> bool {
    state()["enabled"] == json!(true)
}
fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}
fn en() -> bool {
    state()["lang"] == json!("en")
}

fn newer(a: &str, b: &str) -> bool {
    let p = |s: &str| s.trim_start_matches('v').split('.').map(|n| n.parse::<u64>().unwrap_or(0)).collect::<Vec<_>>();
    let (x, y) = (p(a), p(b));
    for i in 0..x.len().max(y.len()) {
        let (u, v) = (x.get(i).copied().unwrap_or(0), y.get(i).copied().unwrap_or(0));
        if u != v {
            return u > v;
        }
    }
    false
}

/// Dernière version publiée : (numéro, adresse de Animotion.exe)
fn latest() -> Option<(String, String)> {
    let body = ureq::get(&format!("https://api.github.com/repos/{REPO}/releases/latest"))
        .set("User-Agent", "Animotion")
        .set("Accept", "application/vnd.github+json")
        .timeout(Duration::from_secs(20))
        .call()
        .ok()?
        .into_string()
        .ok()?;
    let v: Value = serde_json::from_str(&body).ok()?;
    let tag = v["tag_name"].as_str()?.trim_start_matches('v').to_string();
    let url = v["assets"].as_array()?.iter().find(|a| a["name"] == "Animotion.exe")?["browser_download_url"].as_str()?.to_string();
    Some((tag, url))
}

// ------------------------------------------------------------------ Windows : processus, registre, notifications
#[cfg(windows)]
fn hidden(cmd: &mut std::process::Command) -> &mut std::process::Command {
    use std::os::windows::process::CommandExt;
    cmd.creation_flags(0x0800_0000) // pas de fenêtre de console
}
#[cfg(not(windows))]
fn hidden(cmd: &mut std::process::Command) -> &mut std::process::Command {
    cmd
}

/// Animotion (la fenêtre) est-il ouvert ? (son numéro de processus est noté dans mcp.json au démarrage)
pub(crate) fn app_running() -> bool {
    let Some(pid) = std::fs::read_to_string(crate::mcp::data_dir().join("mcp.json"))
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .and_then(|v| v["pid"].as_u64())
    else {
        return false;
    };
    let out = hidden(std::process::Command::new("tasklist").args(["/FI", &format!("PID eq {pid}"), "/NH", "/FO", "CSV"])).output();
    out.map(|o| String::from_utf8_lossy(&o.stdout).contains(&format!("\"{pid}\""))).unwrap_or(false)
}

fn reg(args: &[&str]) {
    let _ = hidden(std::process::Command::new("reg").args(args)).output();
}

/// Adresse animotion:// (boutons des notifications) et nom « Animotion » dans les notifications
fn register() {
    let Ok(exe) = std::env::current_exe() else { return };
    let exe = exe.to_string_lossy().to_string();
    reg(&["add", r"HKCU\Software\Classes\animotion", "/ve", "/d", "URL:Animotion", "/f"]);
    reg(&["add", r"HKCU\Software\Classes\animotion", "/v", "URL Protocol", "/d", "", "/f"]);
    reg(&["add", r"HKCU\Software\Classes\animotion\shell\open\command", "/ve", "/d", &format!("\"{exe}\" \"%1\""), "/f"]);
    reg(&["add", &format!(r"HKCU\Software\Classes\AppUserModelId\{NOTIF_ID}"), "/v", "DisplayName", "/d", "Animotion", "/f"]);
}

fn xml(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}
/// Code PowerShell qui affiche une notification Windows (titre, message, boutons → adresses animotion://)
pub fn toast_ps(title: &str, msg: &str, buttons: &[(&str, &str)], launch: &str) -> String {
    let actions = if buttons.is_empty() {
        String::new()
    } else {
        let list: String = buttons
            .iter()
            .map(|(label, uri)| {
                if uri.is_empty() {
                    format!("<action content=\"{}\" activationType=\"system\" arguments=\"dismiss\"/>", xml(label))
                } else {
                    format!("<action content=\"{}\" activationType=\"protocol\" arguments=\"{}\"/>", xml(label), xml(uri))
                }
            })
            .collect();
        format!("<actions>{list}</actions>")
    };
    let doc = format!(
        "<toast activationType=\"protocol\" launch=\"{}\"><visual><binding template=\"ToastGeneric\"><text>{}</text><text>{}</text></binding></visual>{actions}</toast>",
        xml(launch),
        xml(title),
        xml(msg)
    );
    format!(
        "try {{ $null = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]; \
         $null = [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]; \
         $x = New-Object Windows.Data.Xml.Dom.XmlDocument; $x.LoadXml('{}'); \
         [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{NOTIF_ID}').Show([Windows.UI.Notifications.ToastNotification]::new($x)) }} catch {{}}",
        doc.replace('\'', "''")
    )
}
fn toast(title: &str, msg: &str, buttons: &[(&str, &str)]) {
    let ps = toast_ps(title, msg, buttons, "animotion://ouvrir");
    let _ = hidden(std::process::Command::new("powershell").args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-Command", &ps])).status();
}

/// Textes « mise à jour installée », dans la langue de l'appli
pub fn done_texts(version: &str) -> (String, String) {
    if en() {
        ("Animotion is up to date".into(), format!("Version {version} is installed."))
    } else {
        ("Animotion est à jour".into(), format!("La version {version} est installée."))
    }
}

// ------------------------------------------------------------------ agent
/// Démarre l'agent (s'il tourne déjà, le nouveau s'arrête tout de suite)
pub fn spawn() {
    let Ok(exe) = std::env::current_exe() else { return };
    let mut cmd = std::process::Command::new(exe);
    cmd.arg("--fond").stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0000_0008 | 0x0800_0000); // détaché, sans fenêtre
    }
    let _ = cmd.spawn();
}

/// Arrête l'agent (avant de remplacer l'exe). Renvoie son numéro de processus s'il tournait.
pub fn stop() -> Option<u32> {
    let pid = state()["pid"].as_u64().map(|p| p as u32);
    if pid == Some(std::process::id()) {
        return pid; // c'est l'agent lui-même qui installe : il se fermera tout seul juste après
    }
    let mut s = TcpStream::connect_timeout(&std::net::SocketAddr::from(([127, 0, 0, 1], PORT)), Duration::from_millis(500)).ok()?;
    let _ = s.write_all(b"quit");
    let _ = s.set_read_timeout(Some(Duration::from_secs(2)));
    let mut buf = [0u8; 4];
    let _ = s.read(&mut buf);
    pid
}

/// `Animotion.exe --fond` : icône dans la zone de notification (icônes cachées), vérification toutes les 3 heures
pub fn run(context: tauri::Context<tauri::Wry>) {
    let Ok(listener) = TcpListener::bind(("127.0.0.1", PORT)) else { return }; // déjà lancé
    if !enabled() {
        return;
    }
    let mut st = state();
    st["pid"] = json!(std::process::id());
    save(&st);
    register();
    // demande d'arrêt (avant le remplacement de l'exe lors d'une mise à jour)
    std::thread::spawn(move || {
        for mut s in listener.incoming().flatten() {
            let mut buf = [0u8; 8];
            let n = s.read(&mut buf).unwrap_or(0);
            if buf[..n].starts_with(b"quit") {
                let _ = s.write_all(b"ok");
                std::process::exit(0);
            }
        }
    });
    // vérifications
    // Toutes les 30 minutes, et juste après la fermeture d'Animotion (une version sortie pendant qu'on travaillait
    // s'installe ou est proposée tout de suite). Avant : toutes les 3 heures seulement, et beaucoup de versions passaient.
    std::thread::spawn(|| {
        std::thread::sleep(Duration::from_secs(90)); // pas de travail pendant le démarrage de Windows
        let mut was_open = app_running();
        let mut last = 0u64;
        loop {
            if !enabled() {
                std::process::exit(0);
            }
            let open = app_running();
            if was_open && !open {
                // l'appli vient d'être fermée : on la laisse finir (installation à la fermeture, copie de secours)
                std::thread::sleep(Duration::from_secs(20));
                if !app_running() {
                    check(false);
                    last = now();
                }
            } else if !open && now().saturating_sub(last) >= 30 * 60 {
                check(false);
                last = now();
            }
            was_open = open;
            std::thread::sleep(Duration::from_secs(60));
        }
    });
    // l'icône (pas de fenêtre : le moteur d'affichage n'est jamais démarré)
    let app = tauri::Builder::default()
        .setup(|app| {
            tray(app.handle())?;
            Ok(())
        })
        .build(context);
    if let Ok(app) = app {
        app.run(|_, event| {
            if let tauri::RunEvent::ExitRequested { api, code: None, .. } = event {
                api.prevent_exit(); // aucune fenêtre ouverte n'est pas une raison de s'arrêter
            }
        });
    }
}

/// L'icône près de l'horloge et son menu
fn tray(app: &tauri::AppHandle) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
    let e = en();
    let open = MenuItem::with_id(app, "ouvrir", if e { "Open Animotion" } else { "Ouvrir Animotion" }, true, None::<&str>)?;
    let check_now = MenuItem::with_id(app, "verifier", if e { "Check for updates now" } else { "Vérifier les mises à jour maintenant" }, true, None::<&str>)?;
    let info = MenuItem::with_id(app, "version", format!("Animotion {VERSION}"), false, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quitter", if e { "Quit (until Windows restarts)" } else { "Quitter (jusqu’au prochain démarrage de Windows)" }, true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &check_now, &PredefinedMenuItem::separator(app)?, &info, &quit])?;
    let mut builder = TrayIconBuilder::with_id("animotion-fond")
        .tooltip(if e { "Animotion — checks for updates" } else { "Animotion — vérifie les mises à jour" })
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|_, ev| match ev.id.as_ref() {
            "ouvrir" => open_app(),
            "verifier" => {
                std::thread::spawn(|| check(true));
            }
            "quitter" => std::process::exit(0),
            _ => {}
        })
        .on_tray_icon_event(|_, ev| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = ev {
                open_app();
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

/// Ouvre Animotion (la vraie fenêtre)
fn open_app() {
    if app_running() {
        return; // déjà ouvert
    }
    if let Ok(exe) = std::env::current_exe() {
        let _ = std::process::Command::new(exe).spawn();
    }
}

/// manual = « Vérifier maintenant » depuis l'icône : on répond toujours (même s'il n'y a rien de neuf)
fn check(manual: bool) {
    let Some((version, url)) = latest() else {
        if manual {
            if en() { toast("Animotion", "Can’t check for updates (no Internet?).", &[]); } else { toast("Animotion", "Impossible de vérifier les mises à jour (pas d’Internet ?).", &[]); }
        }
        return;
    };
    if !newer(&version, VERSION) {
        if manual {
            if en() { toast("Animotion is up to date", &format!("You have the latest version ({VERSION})."), &[]); } else { toast("Animotion est à jour", &format!("Tu as déjà la dernière version ({VERSION})."), &[]); }
        }
        return;
    }
    if app_running() {
        if manual {
            if en() { toast("Animotion update", &format!("Version {version} is available: Animotion is open, install it from Help › Updates."), &[]); } else { toast("Mise à jour d’Animotion", &format!("La version {version} est disponible : Animotion est ouvert, installe-la depuis Aide › Mises à jour."), &[]); }
        }
        return;
    }
    let mut st = state();
    // mises à jour automatiques : installation tout de suite (Animotion est fermé), puis notification
    if st["auto"] == json!(true) {
        if crate::start_update(&url, &version, false, Some(done_texts(&version))).is_ok() {
            std::process::exit(0); // le remplacement attend la fermeture de l'agent, puis le relance
        }
        return;
    }
    // sinon : une notification avec le choix (pas plus d'une fois par jour pour la même version)
    if !manual && st["notifie"] == json!(version) && now().saturating_sub(st["notifie_t"].as_u64().unwrap_or(0)) < 86_400 {
        return;
    }
    st["notifie"] = json!(version);
    st["notifie_t"] = json!(now());
    st["url"] = json!(url);
    save(&st);
    if en() {
        toast("Animotion update", &format!("Version {version} is available."), &[("Install", "animotion://maj/installer"), ("Later", "")]);
    } else {
        toast("Mise à jour d’Animotion", &format!("La version {version} est disponible."), &[("Installer", "animotion://maj/installer"), ("Plus tard", "")]);
    }
}

/// Lancé par une adresse animotion:// (bouton d'une notification). Renvoie true si l'appli ne doit pas s'ouvrir.
pub fn handle_uri(uri: &str) -> bool {
    if !uri.starts_with("animotion://maj/installer") {
        return false; // animotion://ouvrir et le reste : on ouvre l'appli normalement
    }
    let mut st = state();
    // Animotion est ouvert : la mise à jour s'installera à sa fermeture
    if app_running() {
        st["demande"] = json!(true);
        save(&st);
        if en() {
            toast("Animotion is open", "The update will install when you close Animotion.", &[]);
        } else {
            toast("Animotion est ouvert", "La mise à jour s’installera quand tu fermeras Animotion.", &[]);
        }
        return true;
    }
    let Some((version, url)) = latest() else { return true };
    if newer(&version, VERSION) {
        let _ = crate::start_update(&url, &version, false, Some(done_texts(&version)));
    }
    true
}

// ------------------------------------------------------------------ commandes de l'appli
/// Aide › Mises à jour › En arrière-plan (et la langue / le choix « automatiques », pour les notifications)
#[tauri::command]
pub fn background_set(enabled: bool, lang: String, auto: bool) {
    let mut st = state();
    let was = st["enabled"] == json!(true);
    st["enabled"] = json!(enabled);
    st["lang"] = json!(lang);
    st["auto"] = json!(auto);
    save(&st);
    if enabled {
        register();
        if let Ok(exe) = std::env::current_exe() {
            reg(&["add", RUN_KEY, "/v", RUN_NAME, "/d", &format!("\"{}\" --fond", exe.to_string_lossy()), "/f"]);
        }
        spawn();
    } else if was {
        reg(&["delete", RUN_KEY, "/v", RUN_NAME, "/f"]);
        stop();
    }
}

/// État pour l'appli : activé ? une installation a-t-elle été demandée depuis une notification ?
#[tauri::command]
pub fn background_status() -> Value {
    let st = state();
    json!({ "enabled": st["enabled"] == json!(true), "demande": st["demande"] == json!(true) })
}

/// L'appli a installé la mise à jour demandée : on oublie la demande
#[tauri::command]
pub fn background_clear_request() {
    let mut st = state();
    st["demande"] = json!(false);
    save(&st);
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn versions_et_notification() {
        assert!(newer("0.1.73", "0.1.72"));
        assert!(newer("v0.2.0", "0.1.99"));
        assert!(!newer("0.1.72", "0.1.72"));
        assert!(!newer("0.1.9", "0.1.10"));
        let ps = toast_ps("Mise à jour d’Animotion", "La version 0.1.73 est <prête> & \"ok\"", &[("Installer", "animotion://maj/installer"), ("Plus tard", "")], "animotion://ouvrir");
        assert!(ps.contains("activationType=\"protocol\" arguments=\"animotion://maj/installer\""));
        assert!(ps.contains("activationType=\"system\" arguments=\"dismiss\""));
        assert!(ps.contains("&lt;prête&gt; &amp; &quot;ok&quot;"));
        assert!(ps.contains("d’Animotion") && !ps.contains("d'Animotion"));
    }
}
