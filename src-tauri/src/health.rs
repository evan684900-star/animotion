//! Carnet de santé d'Animotion : plantages, blocages, erreurs et ce qui se passait juste avant.
//! Tenu côté Rust (qui survit au plantage de l'affichage) et écrit sur le disque (qui survit à tout),
//! pour que Claude sache quand l'appli a planté et pourquoi (outil app_health + avertissement automatique).
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_ACTIVITY: usize = 40;
const MAX_CRASHES: usize = 20;

#[derive(Default)]
struct Health {
    activity: Vec<Value>,
    crashes: Vec<Value>,
    errors: Vec<Value>,
    tool: Option<String>,
    started: u64,
}

fn cell() -> &'static Mutex<Health> {
    static H: OnceLock<Mutex<Health>> = OnceLock::new();
    H.get_or_init(|| Mutex::new(Health::default()))
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn dir() -> PathBuf {
    crate::mcp::data_dir().join("sante")
}

fn read(name: &str) -> Option<Value> {
    serde_json::from_str(&std::fs::read_to_string(dir().join(name)).ok()?).ok()
}

fn write(name: &str, v: &Value) {
    let _ = std::fs::create_dir_all(dir());
    let _ = std::fs::write(dir().join(name), v.to_string());
}

/// « il y a 3 min » à partir d'un horodatage
fn ago(t: u64) -> String {
    let s = now().saturating_sub(t);
    match s {
        0..=59 => format!("il y a {s} s"),
        60..=3599 => format!("il y a {} min", s / 60),
        3600..=86399 => format!("il y a {} h {:02} min", s / 3600, (s % 3600) / 60),
        _ => format!("il y a {} jours", s / 86400),
    }
}

fn save_crashes(h: &Health) {
    write("plantages.json", &Value::Array(h.crashes.clone()));
}

/// Au lancement de la fenêtre : charge le carnet et détecte une fermeture brutale de la dernière session
pub fn init() {
    let mut h = cell().lock().unwrap();
    h.started = now();
    h.crashes = read("plantages.json").and_then(|v| v.as_array().cloned()).unwrap_or_default();
    if let Some(s) = read("session.json") {
        if s["propre"] == json!(false) {
            let last = read("activite.json").and_then(|v| v.as_array().cloned()).unwrap_or_default();
            let tail: Vec<Value> = last.iter().rev().take(8).rev().cloned().collect();
            let alive = s["vivant"].as_u64().unwrap_or(0);
            h.crashes.push(json!({
                "t": if alive > 0 { alive } else { s["debut"].as_u64().unwrap_or(now()) },
                "type": "fermeture brutale",
                "raison": "Animotion s'est fermé sans passer par la fermeture normale : plantage complet de l'appli, \
                           fermé de force (gestionnaire des tâches) après un écran noir ou un blocage, ou ordinateur éteint.",
                "version": s["version"],
                "avant": tail,
                "vu_par_claude": false,
            }));
        }
    }
    let n = h.crashes.len();
    if n > MAX_CRASHES {
        h.crashes.drain(0..n - MAX_CRASHES);
    }
    save_crashes(&h);
    write("session.json", &json!({ "propre": false, "debut": now(), "vivant": now(), "version": env!("ANIMOTION_VERSION") }));
    write("activite.json", &json!([]));
}

/// Fermeture normale de l'appli
pub fn clean_exit() {
    let mut s = read("session.json").unwrap_or(json!({}));
    s["propre"] = json!(true);
    write("session.json", &s);
}

/// Ce que fait l'appli (import, export, action de Claude…) : sert à comprendre un plantage
pub fn activity(text: &str, kind: &str) {
    let mut h = cell().lock().unwrap();
    let e = json!({ "t": now(), "type": kind, "quoi": text.chars().take(300).collect::<String>() });
    if kind == "erreur" {
        h.errors.push(e.clone());
        let n = h.errors.len();
        if n > 20 {
            h.errors.drain(0..n - 20);
        }
    }
    h.activity.push(e);
    let n = h.activity.len();
    if n > MAX_ACTIVITY {
        h.activity.drain(0..n - MAX_ACTIVITY);
    }
    write("activite.json", &Value::Array(h.activity.clone()));
    let mut s = read("session.json").unwrap_or(json!({}));
    s["vivant"] = json!(now());
    write("session.json", &s);
}

/// Action de Claude en cours (None quand elle est finie)
pub fn set_tool(tool: Option<String>) {
    cell().lock().unwrap().tool = tool;
}

/// Le moteur d'affichage a eu un problème (raison donnée par WebView2)
#[cfg_attr(not(windows), allow(dead_code))]
pub fn crash(kind: &str, reason: &str, exit_code: Option<i32>, process: &str, reloaded: bool) {
    let mut h = cell().lock().unwrap();
    let tail: Vec<Value> = h.activity.iter().rev().take(8).rev().cloned().collect();
    let e = json!({
        "t": now(),
        "type": kind,
        "raison": reason,
        "code_de_sortie": exit_code,
        "processus": if process.is_empty() { Value::Null } else { json!(process) },
        "action_de_claude_en_cours": h.tool,
        "relance_automatique": reloaded,
        "version": env!("ANIMOTION_VERSION"),
        "avant": tail,
        "vu_par_claude": false,
    });
    h.crashes.push(e);
    let n = h.crashes.len();
    if n > MAX_CRASHES {
        h.crashes.drain(0..n - MAX_CRASHES);
    }
    save_crashes(&h);
}

fn line(c: &Value) -> String {
    let mut s = format!(
        "• {} ({}) : {}",
        c["type"].as_str().unwrap_or("?"),
        ago(c["t"].as_u64().unwrap_or(0)),
        c["raison"].as_str().unwrap_or("raison inconnue")
    );
    if let Some(t) = c["action_de_claude_en_cours"].as_str() {
        s.push_str(&format!(" — pendant ton action « {t} »"));
    }
    if let Some(last) = c["avant"].as_array().and_then(|a| a.last()) {
        s.push_str(&format!(" — dernière activité : {}", last["quoi"].as_str().unwrap_or("")));
    }
    s
}

/// Avertissement à joindre à la prochaine réponse donnée à Claude (plantages qu'il n'a pas encore vus)
pub fn take_notice() -> Option<String> {
    let mut h = cell().lock().unwrap();
    let unseen: Vec<String> = h.crashes.iter().filter(|c| c["vu_par_claude"] == json!(false)).map(line).collect();
    if unseen.is_empty() {
        return None;
    }
    for c in h.crashes.iter_mut() {
        c["vu_par_claude"] = json!(true);
    }
    save_crashes(&h);
    Some(format!(
        "⚠️ Animotion a eu {} problème(s) depuis ta dernière action :\n{}\nLe travail non enregistré a pu être perdu : vérifie l'état avec get_state (ou montage_state) avant de continuer. \
         Détails complets : app_health.",
        unseen.len(),
        unseen.join("\n")
    ))
}

/// Rapport complet pour l'outil app_health (les plantages sont alors marqués « vus par Claude »)
pub fn report() -> Value {
    build_report(true)
}

fn build_report(mark_seen: bool) -> Value {
    let mut h = cell().lock().unwrap();
    let crashes: Vec<Value> = h
        .crashes
        .iter()
        .rev()
        .map(|c| {
            let mut c = c.clone();
            c["quand"] = json!(ago(c["t"].as_u64().unwrap_or(0)));
            c
        })
        .collect();
    let v = json!({
        "version": env!("ANIMOTION_VERSION"),
        "ouverte_depuis": ago(h.started),
        "action_de_claude_en_cours": h.tool,
        "plantages_et_blocages": crashes,
        "erreurs_recentes": h.errors.iter().rev().take(10).collect::<Vec<_>>(),
        "activite_recente": h.activity.iter().rev().take(15).collect::<Vec<_>>(),
        "conseil": "« type » dit ce qui s'est arrêté, « raison » pourquoi (manque de mémoire, plantage, ne répond plus…), « avant » ce que faisait l'appli juste avant.",
    });
    if mark_seen {
        for c in h.crashes.iter_mut() {
            c["vu_par_claude"] = json!(true);
        }
        save_crashes(&h);
    }
    v
}

/// Aide › Journal : le carnet de santé pour l'utilisateur (sans toucher aux avertissements destinés à Claude)
#[tauri::command]
pub fn health_report() -> Value {
    let mut v = build_report(false);
    v["dossier"] = json!(dir().to_string_lossy());
    v
}

/// Aide › Journal › Vider : efface les plantages et l'activité enregistrés
#[tauri::command]
pub fn health_clear() {
    let mut h = cell().lock().unwrap();
    h.crashes.clear();
    h.errors.clear();
    h.activity.clear();
    save_crashes(&h);
    write("activite.json", &json!([]));
}

/// Commande appelée par l'interface : activité notable ou erreur JavaScript
#[tauri::command]
pub fn app_activity(text: String, kind: Option<String>) {
    activity(&text, kind.as_deref().unwrap_or("action"));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn carnet_de_sante_complet() {
        let tmp = std::env::temp_dir().join(format!("animotion-sante-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::env::set_var("XDG_DATA_HOME", &tmp);

        // 1re session : l'appli travaille puis est tuée (pas de clean_exit)
        init();
        activity("Montage : import de long3min.mp4 (364 Mo)", "action");
        assert!(take_notice().is_none(), "rien à signaler au premier lancement");

        // 2e lancement : la fermeture brutale est détectée, avec la dernière activité
        *cell().lock().unwrap() = Health::default();
        init();
        let n = take_notice().expect("fermeture brutale signalée");
        assert!(n.contains("fermeture brutale"), "{n}");
        assert!(n.contains("long3min.mp4"), "dernière activité citée : {n}");
        assert!(take_notice().is_none(), "signalé une seule fois");

        // plantage de l'affichage pendant une action de Claude
        set_tool(Some("montage_import".into()));
        activity("Claude : montage_import", "claude");
        crash("affichage planté", "manque de mémoire", Some(-1073741571), "renderer", true);
        set_tool(None);
        let n = take_notice().expect("plantage signalé");
        assert!(n.contains("manque de mémoire") && n.contains("montage_import"), "{n}");

        // le rapport complet
        let r = report();
        let list = r["plantages_et_blocages"].as_array().unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0]["type"], "affichage planté");
        assert_eq!(list[0]["code_de_sortie"], -1073741571);
        assert!(list[0]["quand"].as_str().unwrap().starts_with("il y a"));

        // fermeture propre : pas de plantage au lancement suivant
        clean_exit();
        *cell().lock().unwrap() = Health::default();
        init();
        assert!(take_notice().is_none(), "une fermeture normale n'est pas un plantage");
        assert_eq!(report()["plantages_et_blocages"].as_array().unwrap().len(), 2, "historique gardé");

        let _ = std::fs::remove_dir_all(&tmp);
        println!("{}", serde_json::to_string_pretty(&report()).unwrap());
    }
}
