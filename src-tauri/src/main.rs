// Pas de console noire derrière la fenêtre en version finale
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::ipc::{InvokeBody, Request, Response};

mod fond;
mod health;
mod mcp;

/// Décode un chemin encodé avec encodeURIComponent côté JS (les en-têtes HTTP doivent rester en ASCII).
fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Écrit des octets bruts (projet, PNG, GIF, vidéo…) à l'emplacement choisi dans la boîte de dialogue.
#[tauri::command]
fn write_file(request: Request<'_>) -> Result<(), String> {
    let path = request
        .headers()
        .get("x-path")
        .ok_or("chemin manquant")?
        .to_str()
        .map_err(|e| e.to_string())?;
    let path = percent_decode(path);
    match request.body() {
        InvokeBody::Raw(bytes) => {
            if let Some(parent) = std::path::Path::new(&path).parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            // x-offset : écrit à cette position (export vidéo écrit au fil de l'eau : l'en-tête MP4 est complété à la fin)
            if let Some(off) = request.headers().get("x-offset").and_then(|v| v.to_str().ok()).and_then(|v| v.parse::<u64>().ok()) {
                use std::io::{Seek, SeekFrom, Write};
                let mut f = std::fs::OpenOptions::new().write(true).create(true).truncate(false).open(&path).map_err(|e| e.to_string())?;
                f.seek(SeekFrom::Start(off)).map_err(|e| e.to_string())?;
                return f.write_all(bytes).map_err(|e| e.to_string());
            }
            // x-append : ajoute au bout du fichier (gros fichiers envoyés par morceaux, sans tout charger en mémoire)
            if request.headers().get("x-append").is_some() {
                use std::io::Write;
                let mut f = std::fs::OpenOptions::new().append(true).create(true).open(&path).map_err(|e| e.to_string())?;
                return f.write_all(bytes).map_err(|e| e.to_string());
            }
            std::fs::write(&path, bytes).map_err(|e| e.to_string())
        }
        _ => Err("contenu invalide".into()),
    }
}

/// Lit un fichier choisi par l'utilisateur et le renvoie en binaire.
#[tauri::command]
fn read_file(path: String) -> Result<Response, String> {
    std::fs::read(&path).map(Response::new).map_err(|e| e.to_string())
}

/// Mise à jour : télécharge le nouvel Animotion.exe, puis le remplace et relance l'appli.
/// Fonctionne pour la version portable comme pour la version installée (on remplace l'exe en cours).
/// relaunch = false : mise à jour automatique à la fermeture (on remplace l'exe sans relancer l'appli).
#[tauri::command]
async fn install_update(app: tauri::AppHandle, url: String, version: Option<String>, relaunch: Option<bool>) -> Result<(), String> {
    start_update(&url, &version.unwrap_or_default(), relaunch.unwrap_or(true), None)?;
    // On ferme l'appli pour libérer l'exe
    app.exit(0);
    Ok(())
}

/// Télécharge la nouvelle version puis lance le remplacement (qui attend la fermeture de ce processus).
/// Sert à l'appli et à l'agent de mise à jour en arrière-plan. notify : notification Windows une fois l'exe remplacé.
pub fn start_update(url: &str, version: &str, relaunch: bool, notify: Option<(String, String)>) -> Result<(), String> {
    #[cfg(windows)]
    {
        let version = Some(version.to_string());
        let url = url.to_string();
        use std::os::windows::process::CommandExt;
        use std::process::Command;
        const NO_WINDOW: u32 = 0x0800_0000;

        if !url.starts_with("https://github.com/") {
            return Err("adresse de mise à jour invalide".into());
        }
        let current = std::env::current_exe().map_err(|e| e.to_string())?;
        let tmpdir = std::env::temp_dir();
        let log = tmpdir.join("Animotion-maj.log");
        // le nouvel exe est téléchargé À CÔTÉ de l'ancien (même disque, même clé USB) : le remplacement est alors un simple renommage
        let beside = current.with_extension("exe.new");
        let new = if std::fs::File::create(&beside).is_ok() { beside } else { tmpdir.join("Animotion-maj.exe") };
        let q = |p: &std::path::Path| p.to_string_lossy().replace('\'', "''");
        let _ = std::fs::write(&log, format!("Mise à jour vers {} depuis {}\r\n", version.clone().unwrap_or_default(), q(&current)));
        let _ = std::fs::write(tmpdir.join("Animotion-maj.cible"), version.clone().unwrap_or_default());

        // 1. Téléchargement (on attend la fin pour pouvoir signaler une erreur)
        let dl = "$ProgressPreference='SilentlyContinue'; $ErrorActionPreference='Stop'; \
            try { [Net.ServicePointManager]::SecurityProtocol='Tls12'; \
              Invoke-WebRequest -UseBasicParsing -Uri '@URL@' -OutFile '@NEW@'; \
              Add-Content -Encoding UTF8 -LiteralPath '@LOG@' ('téléchargement OK : ' + (Get-Item -LiteralPath '@NEW@').Length + ' octets') } \
            catch { Add-Content -Encoding UTF8 -LiteralPath '@LOG@' ('ECHEC du téléchargement : ' + $_.Exception.Message); exit 1 }"
            .replace("@URL@", &url.replace('\'', "''"))
            .replace("@NEW@", &q(&new))
            .replace("@LOG@", &q(&log));
        let status = Command::new("powershell")
            .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", &dl])
            .creation_flags(NO_WINDOW)
            .status()
            .map_err(|e| e.to_string())?;
        let size = std::fs::metadata(&new).map(|m| m.len()).unwrap_or(0);
        if !status.success() || size < 100_000 {
            let detail = std::fs::read(&log).map(|b| String::from_utf8_lossy(&b).trim().lines().last().unwrap_or("").to_string()).unwrap_or_default();
            let _ = std::fs::remove_file(&new);
            return Err(format!("le téléchargement a échoué ({detail})"));
        }

        // l'agent en arrière-plan utilise le même exe : on l'arrête (le script le relancera après le remplacement)
        let bg_pid = fond::stop();
        // 2. Script détaché : attend la fermeture, renomme l'ancien exe, pose le nouveau, relance ; tout est écrit dans le compte rendu
        let swap = "$ErrorActionPreference='Stop'; \
            function L($m) { Add-Content -Encoding UTF8 -LiteralPath '@LOG@' ((Get-Date -Format 'HH:mm:ss') + ' ' + $m) }; \
            L 'attente de la fermeture d Animotion'; \
            try { Wait-Process -Id @PID@ -Timeout 40 -ErrorAction SilentlyContinue } catch {}; \
            if ('@BGPID@' -ne '0') { try { Wait-Process -Id @BGPID@ -Timeout 10 -ErrorAction SilentlyContinue } catch {} }; \
            Start-Sleep -Milliseconds 600; \
            $ok = $false; \
            for ($i = 0; $i -lt 100; $i++) { \
              try { \
                $old = '@OLD@'; \
                if (Test-Path -LiteralPath $old) { Remove-Item -Force -LiteralPath $old -ErrorAction SilentlyContinue }; \
                if (Test-Path -LiteralPath $old) { L 'ancien .old encore en cours d utilisation (pont Claude ?) : nom alternatif'; $old = '@OLD@' + (Get-Random -Maximum 99999) }; \
                Move-Item -Force -LiteralPath '@DST@' -Destination $old; \
                try { Move-Item -Force -LiteralPath '@NEW@' -Destination '@DST@' } \
                catch { L ('pose du nouvel exe impossible : ' + $_.Exception.Message); Move-Item -Force -LiteralPath $old -Destination '@DST@'; throw }; \
                $ok = $true; break \
              } catch { if ($i % 10 -eq 0) { L ('essai ' + $i + ' : ' + $_.Exception.Message) }; Start-Sleep -Milliseconds 500 } \
            }; \
            if (-not (Test-Path -LiteralPath '@DST@') -and (Test-Path -LiteralPath $old)) { Move-Item -Force -LiteralPath $old -Destination '@DST@' }; \
            if ($ok) { L 'remplacement OK' } else { L 'ECHEC : impossible de remplacer Animotion.exe (fichier verrouillé ou dossier protégé en écriture ?)'; Remove-Item -Force -LiteralPath '@NEW@' -ErrorAction SilentlyContinue }; \
            if ('@RELAUNCH@' -eq '1') { L 'relance'; Start-Process -FilePath '@DST@' }; \
            if ('@BG@' -eq '1') { L 'relance de l agent en arrière-plan'; Start-Process -FilePath '@DST@' -ArgumentList '--fond' }; \
            if ($ok) { @TOAST@ }"
            .replace("@PID@", &std::process::id().to_string())
            .replace("@NEW@", &q(&new))
            .replace("@DST@", &q(&current))
            .replace("@OLD@", &format!("{}.old", q(&current)))
            .replace("@RELAUNCH@", if relaunch { "1" } else { "0" })
            .replace("@BGPID@", &bg_pid.unwrap_or(0).to_string())
            .replace("@BG@", if bg_pid.is_some() || fond::enabled() { "1" } else { "0" })
            .replace("@TOAST@", &notify.map(|(t, m)| fond::toast_ps(&t, &m, &[], "animotion://ouvrir")).unwrap_or_default())
            .replace("@LOG@", &q(&log));
        Command::new("powershell")
            .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-Command", &swap])
            .creation_flags(NO_WINDOW)
            .spawn()
            .map_err(|e| e.to_string())?;

        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = (url, version, relaunch, notify);
        Err("mise à jour automatique disponible uniquement sous Windows".into())
    }
}

#[tauri::command]
fn update_report() -> Option<serde_json::Value> {
    let dir = std::env::temp_dir();
    let target = std::fs::read_to_string(dir.join("Animotion-maj.cible")).ok()?;
    let log = std::fs::read(dir.join("Animotion-maj.log")).map(|b| String::from_utf8_lossy(&b).trim_start_matches('\u{feff}').to_string()).unwrap_or_default();
    let _ = std::fs::remove_file(dir.join("Animotion-maj.cible"));
    let _ = std::fs::remove_file(dir.join("Animotion-maj.log"));
    Some(serde_json::json!({ "target": target.trim(), "log": log.replace('\u{feff}', "") }))
}

// ------------------------------------------------------------------ Mode portable
// Si Animotion est lancé depuis un autre disque que celui de Windows (clé USB, disque externe…),
// tout est rangé dans un dossier « Animotion » à côté de l'exe : projets, exports, médias du montage,
// copies de secours et réglages. On peut aussi forcer ce mode en créant soi-même ce dossier.
pub struct Portable {
    root: std::path::PathBuf,
    created: bool,
}
const PORTABLE_DIRS: [&str; 5] = ["Projets", "Exports", "Médias du montage", "Secours", "Réglages (ne pas toucher)"];

fn portable_root() -> Option<&'static Portable> {
    static P: std::sync::OnceLock<Option<Portable>> = std::sync::OnceLock::new();
    P.get_or_init(|| {
        let exe = std::env::current_exe().ok()?;
        let dir = exe.parent()?.to_path_buf();
        let root = dir.join("Animotion");
        let path = exe.to_string_lossy().trim_start_matches(r"\\?\").to_uppercase();
        let system = std::env::var("SystemDrive").unwrap_or_else(|_| "C:".into()).to_uppercase();
        let elsewhere = cfg!(windows) && !path.starts_with(&system);
        if !elsewhere && !root.is_dir() {
            return None;
        }
        let created = !root.is_dir();
        for d in PORTABLE_DIRS {
            if std::fs::create_dir_all(root.join(d)).is_err() {
                return None; // clé en lecture seule : on reste en mode normal
            }
        }
        let readme = root.join("LISEZ-MOI.txt");
        if !readme.exists() {
            let _ = std::fs::write(
                &readme,
                "Animotion est en mode portable : tout est rangé ici, sur la clé (ou le disque externe).\r\n\r\n\
                 Projets : tes projets .animo (dessins, pixel art, montages)\r\n\
                 Exports : les vidéos, GIF et images exportés\r\n\
                 Médias du montage : les copies des vidéos, sons et images glissés dans un montage\r\n\
                 Secours : la copie de secours automatique (en cas de plantage)\r\n\
                 Réglages : les préférences de l'appli (ne pas modifier)\r\n\r\n\
                 Pour revenir au mode normal sur un PC, copie Animotion.exe sur le disque C:.\r\n",
            );
        }
        Some(Portable { root, created })
    })
    .as_ref()
}

/// Dossier du mode portable (ou null en mode normal), et s'il vient d'être créé
#[tauri::command]
fn portable_info() -> Option<serde_json::Value> {
    portable_root().map(|p| serde_json::json!({ "root": p.root.to_string_lossy(), "created": p.created }))
}

// ------------------------------------------------------------------ Médias en ligne
/// Télécharge un média libre de droits (image, GIF, son) trouvé sur Openverse.
/// Passe par Rust car beaucoup de sites refusent les téléchargements faits depuis une page web (CORS).
#[tauri::command]
async fn download_url(url: String) -> Result<Response, String> {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("adresse invalide".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        use std::io::Read;
        const MAX: u64 = 300 * 1024 * 1024;
        let tls = native_tls::TlsConnector::new().map_err(|e| e.to_string())?;
        let agent = ureq::AgentBuilder::new()
            .tls_connector(std::sync::Arc::new(tls))
            .timeout_connect(std::time::Duration::from_secs(15))
            .timeout_read(std::time::Duration::from_secs(60))
            .redirects(8)
            .user_agent("Animotion")
            .build();
        let host = url.split('/').nth(2).unwrap_or("le site").to_string();
        let resp = agent.get(&url).call().map_err(|e| match e {
            ureq::Error::Status(code, r) => format!("erreur {code} ({}) de {host}", r.status_text()),
            ureq::Error::Transport(t) => format!("impossible de joindre {host} ({t})"),
        })?;
        let mut bytes = Vec::new();
        resp.into_reader()
            .take(MAX + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        if bytes.len() as u64 > MAX {
            return Err("fichier trop gros (plus de 300 Mo)".into());
        }
        Ok(Response::new(bytes))
    })
    .await
    .map_err(|e| e.to_string())?
}

// ------------------------------------------------------------------ Copie de secours
// Le projet en cours est recopié régulièrement dans le dossier de données de l'appli,
// pour pouvoir le récupérer après un plantage de l'appli ou du PC.

fn recovery_dir(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    use tauri::Manager;
    let dir = match portable_root() {
        Some(p) => p.root.join("Secours"),
        None => app.path().app_data_dir().map_err(|e| e.to_string())?.join("secours"),
    };
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

/// Écriture "atomique" : fichier temporaire + vidage sur disque + renommage.
/// Une coupure de courant en plein milieu ne peut pas abîmer l'ancienne copie.
fn write_atomic(path: &std::path::Path, data: &[u8]) -> Result<(), String> {
    use std::io::Write;
    let tmp = path.with_extension("tmp");
    let mut f = std::fs::File::create(&tmp).map_err(|e| e.to_string())?;
    f.write_all(data).map_err(|e| e.to_string())?;
    f.sync_all().map_err(|e| e.to_string())?;
    drop(f);
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

#[tauri::command]
fn recovery_write(app: tauri::AppHandle, request: Request<'_>) -> Result<(), String> {
    let meta = request
        .headers()
        .get("x-meta")
        .and_then(|v| v.to_str().ok())
        .map(percent_decode)
        .unwrap_or_else(|| "{}".into());
    let dir = recovery_dir(&app)?;
    match request.body() {
        InvokeBody::Raw(bytes) => {
            write_atomic(&dir.join("projet.animo"), bytes)?;
            write_atomic(&dir.join("infos.json"), meta.as_bytes())
        }
        _ => Err("contenu invalide".into()),
    }
}

#[tauri::command]
fn recovery_meta(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let dir = recovery_dir(&app)?;
    if !dir.join("projet.animo").exists() {
        return Ok(None);
    }
    Ok(std::fs::read_to_string(dir.join("infos.json")).ok())
}

#[tauri::command]
fn recovery_read(app: tauri::AppHandle) -> Result<Response, String> {
    let dir = recovery_dir(&app)?;
    std::fs::read(dir.join("projet.animo")).map(Response::new).map_err(|e| e.to_string())
}

#[tauri::command]
fn recovery_clear(app: tauri::AppHandle) -> Result<(), String> {
    let dir = recovery_dir(&app)?;
    let _ = std::fs::remove_file(dir.join("projet.animo"));
    let _ = std::fs::remove_file(dir.join("infos.json"));
    Ok(())
}

// ------------------------------------------------------------------ Discord Rich Presence
// Affiche « Joue à Animotion » sur le profil Discord. Si Discord n'est pas lancé, on ignore
// simplement l'erreur et on réessaiera à la prochaine mise à jour du statut.
use discord_rich_presence::{activity, DiscordIpc, DiscordIpcClient};
use std::sync::Mutex;

#[derive(Default)]
struct Discord(Mutex<Option<(String, DiscordIpcClient)>>);

#[tauri::command]
async fn discord_set(
    discord: tauri::State<'_, Discord>,
    client_id: String,
    details: String,
    state: String,
    start: i64,
    image: String,
    button_label: String,
    button_url: String,
) -> Result<(), String> {
    let mut guard = discord.0.lock().map_err(|e| e.to_string())?;
    // (re)connexion si besoin, ou si l'identifiant d'application a changé
    if guard.as_ref().map(|(id, _)| id != &client_id).unwrap_or(true) {
        if let Some((_, mut old)) = guard.take() {
            let _ = old.close();
        }
        let mut client = DiscordIpcClient::new(&client_id);
        client.connect().map_err(|e| format!("Discord introuvable : {e}"))?;
        *guard = Some((client_id.clone(), client));
    }
    let (_, client) = guard.as_mut().unwrap();
    let mut act = activity::Activity::new()
        .details(details.as_str())
        .state(state.as_str())
        .timestamps(activity::Timestamps::new().start(start))
        .assets(activity::Assets::new().large_image(image.as_str()).large_text("Animotion"));
    if !button_url.is_empty() {
        act = act.buttons(vec![activity::Button::new(button_label.as_str(), button_url.as_str())]);
    }
    if let Err(e) = client.set_activity(act) {
        // connexion perdue (Discord fermé) : on repartira de zéro la prochaine fois
        if let Some((_, mut c)) = guard.take() {
            let _ = c.close();
        }
        return Err(format!("Discord déconnecté : {e}"));
    }
    Ok(())
}

#[tauri::command]
async fn discord_clear(discord: tauri::State<'_, Discord>) -> Result<(), String> {
    let mut guard = discord.0.lock().map_err(|e| e.to_string())?;
    if let Some((_, mut c)) = guard.take() {
        let _ = c.clear_activity();
        let _ = c.close();
    }
    Ok(())
}

/// Surveille le moteur d'affichage (WebView2). S'il plante — trop de mémoire prise par l'appli ou par un autre
/// logiciel — la fenêtre restait noire et figée : on la recharge (au démarrage, l'appli propose la copie de
/// secours). Chaque problème est noté avec sa raison dans le carnet de santé, et Claude en est prévenu.
#[cfg(windows)]
fn watch_crashes(wv: tauri::webview::PlatformWebview, app: tauri::AppHandle) {
    use tauri::Emitter;
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use webview2_com::ProcessFailedEventHandler;
    use windows_core::Interface;
    unsafe {
        let Ok(core) = wv.controller().CoreWebView2() else { return };
        let handler = ProcessFailedEventHandler::create(Box::new(move |webview, args| {
            let (Some(webview), Some(args)) = (webview, args) else { return Ok(()) };
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            args.ProcessFailedKind(&mut kind)?;
            // détails (raison, code de sortie, processus) : versions récentes de WebView2
            let (mut reason, mut code, mut desc) = (None, None, String::new());
            if let Ok(a2) = args.cast::<ICoreWebView2ProcessFailedEventArgs2>() {
                let mut r = COREWEBVIEW2_PROCESS_FAILED_REASON::default();
                if a2.Reason(&mut r).is_ok() {
                    reason = Some(r);
                }
                let mut c = 0i32;
                if a2.ExitCode(&mut c).is_ok() {
                    code = Some(c);
                }
                let mut p = windows_core::PWSTR::null();
                if a2.ProcessDescription(&mut p).is_ok() && !p.is_null() {
                    desc = p.to_string().unwrap_or_default();
                }
            }
            let why = match reason {
                Some(COREWEBVIEW2_PROCESS_FAILED_REASON_OUT_OF_MEMORY) => "manque de mémoire",
                Some(COREWEBVIEW2_PROCESS_FAILED_REASON_CRASHED) => "plantage du moteur",
                Some(COREWEBVIEW2_PROCESS_FAILED_REASON_UNRESPONSIVE) => "ne répondait plus",
                Some(COREWEBVIEW2_PROCESS_FAILED_REASON_TERMINATED) => "arrêté par un autre programme ou par Windows",
                Some(COREWEBVIEW2_PROCESS_FAILED_REASON_LAUNCH_FAILED) => "n'a pas pu démarrer",
                Some(COREWEBVIEW2_PROCESS_FAILED_REASON_PROFILE_DELETED) => "dossier de données supprimé",
                // WebView2 ne donne souvent pas la raison : le code de sortie de Chromium, lui, la dit
                _ => match code.map(|c| c as u32) {
                    Some(0xE000_0008) => "manque de mémoire",
                    Some(0xC000_0017) | Some(0xC000_012D) => "manque de mémoire",
                    Some(0xC000_00FD) => "dépassement de pile",
                    Some(0xC000_0005) => "accès mémoire invalide",
                    Some(0xC000_0409) => "erreur fatale du moteur",
                    Some(0xC000_001D) => "instruction non prise en charge",
                    Some(0x8000_0003) => "erreur interne du moteur",
                    _ => "raison inconnue",
                },
            };
            if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
                // vrai plantage de l'affichage : on recharge (une appli qui rame n'est jamais rechargée)
                crate::health::crash("affichage planté", why, code, &desc, true);
                crate::mcp::fail_pending(&app, &format!("l'affichage s'est arrêté : {why}"));
                crate::mcp::UI_READY.store(false, std::sync::atomic::Ordering::SeqCst);
                webview.Reload()?;
            } else if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE {
                crate::health::crash("affichage bloqué", "l'interface ne répondait plus (calcul très long ou blocage)", code, &desc, false);
                // figée deux fois en moins d'une minute : elle ne reviendra pas, on recharge (la copie de secours est proposée)
                static LAST: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
                let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
                let before = LAST.swap(now, std::sync::atomic::Ordering::SeqCst);
                if before > 0 && now - before < 60 {
                    crate::mcp::fail_pending(&app, "l'affichage était figé et a été relancé");
                    crate::mcp::UI_READY.store(false, std::sync::atomic::Ordering::SeqCst);
                    webview.Reload()?;
                }
            } else if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED {
                crate::health::crash("processus graphique arrêté", why, code, &desc, false);
                // les images gardées par la carte graphique ont pu devenir noires : l'interface les refait
                let _ = app.emit("gpu-reset", ());
            } else if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED {
                crate::health::crash("moteur WebView2 arrêté", why, code, &desc, true);
                crate::mcp::fail_pending(&app, &format!("le moteur WebView2 s'est arrêté : {why}"));
                // le moteur ne reviendra pas dans cette fenêtre : Animotion se relance toute seule (la copie de secours
                // est proposée au démarrage) au lieu de rester figée jusqu'au gestionnaire des tâches
                let _ = std::fs::remove_file(crate::mcp::data_dir().join("mcp.json"));
                if let Ok(exe) = std::env::current_exe() {
                    let _ = std::process::Command::new(exe).arg("--relance").spawn();
                }
                app.exit(0);
            }
            Ok(())
        }));
        let mut token = 0i64;
        let _ = core.add_ProcessFailed(&handler, &mut token);
    }
}

/// Fermeture de la fenêtre : l'interface doit répondre « reçu » tout de suite. Si elle est figée (plus de réponse),
/// on ferme quand même au bout de quelques secondes : plus besoin du gestionnaire des tâches.
static CLOSE_PENDING: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
#[tauri::command]
fn close_ack() {
    CLOSE_PENDING.store(0, std::sync::atomic::Ordering::SeqCst);
}

/// Le fichier à ouvrir au démarrage (double-clic sur un .animo), donné une seule fois à l'interface
struct LaunchFile(std::sync::Mutex<Option<String>>);
#[tauri::command]
fn launch_file(state: tauri::State<'_, LaunchFile>) -> Option<String> {
    state.0.lock().ok().and_then(|mut f| f.take())
}

fn main() {
    // une seule fois dans l'exe : la configuration et les fichiers de l'interface
    let context = tauri::generate_context!();
    // Agent de mise à jour en arrière-plan : sans fenêtre ni moteur d'affichage, une icône près de l'horloge (voir fond.rs)
    if std::env::args().any(|a| a == "--fond") {
        fond::run(context);
        return;
    }
    // Bouton « Installer » d'une notification de mise à jour (adresse animotion://maj/installer)
    if let Some(uri) = std::env::args().find(|a| a.starts_with("animotion://")) {
        if fond::handle_uri(&uri) {
            return;
        }
    }
    // Lancé par Claude Desktop : pont MCP sans fenêtre
    if std::env::args().any(|a| a == "--mcp") {
        mcp::run_bridge();
        return;
    }
    // Connexion à Claude Desktop en ligne de commande (même chose que le bouton de l'appli)
    if std::env::args().any(|a| a == "--mcp-install") {
        match mcp::mcp_install() {
            Ok(files) => println!("Animotion ajouté dans : {}", files.join(", ")),
            Err(e) => eprintln!("Erreur : {e}"),
        }
        return;
    }
    // ménage après une mise à jour : l'ancien exe renommé
    if let Ok(exe) = std::env::current_exe() {
        // restes des mises à jour précédentes (ceux encore utilisés, par exemple par le pont Claude, sont simplement gardés)
        let _ = std::fs::remove_file(exe.with_extension("exe.new"));
        if let (Some(dir), Some(name)) = (exe.parent(), exe.file_name().and_then(|n| n.to_str())) {
            if let Ok(rd) = std::fs::read_dir(dir) {
                for f in rd.flatten() {
                    let n = f.file_name().to_string_lossy().to_string();
                    if n.starts_with(&format!("{name}.old")) {
                        let _ = std::fs::remove_file(f.path());
                    }
                }
            }
        }
    }
    // fichier passé au lancement (double-clic sur un .animo, « Ouvrir avec Animotion »)
    let launch = std::env::args().skip(1).find(|a| !a.starts_with("--") && !a.starts_with("animotion://") && a.to_lowercase().ends_with(".animo") && std::path::Path::new(a).is_file());
    // une seule Animotion à la fois : si elle est déjà ouverte, c'est elle qui ouvre le fichier (ou revient au premier plan)
    // (deux fenêtres, c'était aussi Claude qui risquait de piloter la mauvaise)
    if let Some(f) = &launch {
        if mcp::open_in_existing(f) {
            return;
        }
    } else if !std::env::args().any(|a| a == "--relance") && mcp::focus_existing() {
        return;
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Discord::default())
        .manage(mcp::McpState::default())
        .manage(LaunchFile(std::sync::Mutex::new(launch)))
        .setup(|app| {
            health::init(); // détecte une fermeture brutale de la dernière session
            if fond::enabled() {
                fond::spawn(); // l'agent de mise à jour en arrière-plan (s'il tourne déjà, rien ne change)
            }
            mcp::start_server(app.handle().clone());
            // la fenêtre est créée ici pour pouvoir ranger les réglages sur la clé en mode portable
            let cfg = app.config().app.windows.first().cloned().ok_or("fenêtre absente de la configuration")?;
            let mut win = tauri::WebviewWindowBuilder::from_config(app.handle(), &cfg)?;
            if let Some(p) = portable_root() {
                win = win.data_directory(p.root.join(PORTABLE_DIRS[4]));
            }
            let w = win.build()?;
            #[cfg(windows)]
            {
                let handle = app.handle().clone();
                let _ = w.with_webview(move |wv| watch_crashes(wv, handle));
            }
            #[cfg(not(windows))]
            let _ = w;
            Ok(())
        })
        .on_window_event(|window, event| {
            use tauri::Manager;
            if let tauri::WindowEvent::CloseRequested { .. } = event {
                let n = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(1).max(1);
                CLOSE_PENDING.store(n, std::sync::atomic::Ordering::SeqCst);
                let app = window.app_handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(4));
                    if CLOSE_PENDING.load(std::sync::atomic::Ordering::SeqCst) == n {
                        // aucune réponse de l'interface : elle est figée, on ferme pour de bon
                        // (la copie de secours permettra de reprendre le travail au prochain lancement)
                        crate::health::activity("Fermeture forcée : l'interface ne répondait plus", "app");
                        app.exit(0);
                    }
                });
            }
        })
        .invoke_handler(tauri::generate_handler![
            close_ack,
            mcp::media_base,
            mcp::mcp_ready,
            mcp::mcp_ack,
            launch_file,
            write_file,
            read_file,
            install_update,
            update_report,
            download_url,
            portable_info,
            recovery_write,
            recovery_meta,
            recovery_read,
            recovery_clear,
            discord_set,
            discord_clear,
            mcp::mcp_reply,
            mcp::mcp_install,
            mcp::mcp_exe_path,
            health::app_activity,
            health::health_report,
            health::health_clear,
            fond::background_set,
            fond::background_status,
            fond::background_clear_request
        ])
        .build(context)
        .expect("erreur au lancement d'Animotion")
        .run(|_, event| {
            if let tauri::RunEvent::Exit = event {
                health::clean_exit(); // fermeture normale : ce n'est pas un plantage
            }
        });
}
