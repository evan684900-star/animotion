fn main() {
    // numéro de version (fixé par la compilation sur GitHub dans tauri.conf.json) : l'agent de mise à jour en
    // arrière-plan s'en sert pour comparer, sans démarrer toute l'appli
    let conf = std::fs::read_to_string("tauri.conf.json").unwrap_or_default();
    let version = conf
        .split("\"version\"")
        .nth(1)
        .and_then(|r| r.split('"').nth(1))
        .unwrap_or("0.0.0")
        .to_string();
    println!("cargo:rerun-if-changed=tauri.conf.json");
    println!("cargo:rustc-env=ANIMOTION_VERSION={version}");
    tauri_build::build()
}
