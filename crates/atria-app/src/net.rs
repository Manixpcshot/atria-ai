//! Network settings: the optional proxy. Chat, web tools, GitHub and the
//! updater all go through it.

use std::time::Duration;

#[tauri::command]
pub async fn net_set_proxy(url: String) -> Result<serde_json::Value, String> {
    let root = crate::commands::atria_root();
    atria_core::proxy::save_file(&root.join("hf-proxy.json"), &url)?;
    atria_core::proxy::set(Some(url));
    Ok(serde_json::json!({ "ok": true, "url": atria_core::proxy::current().unwrap_or_default() }))
}

#[tauri::command]
pub async fn net_proxy_get() -> Result<serde_json::Value, String> {
    Ok(serde_json::json!({ "url": atria_core::proxy::current().unwrap_or_default() }))
}

/// «آزمون اتصال» — does the network path (direct or via proxy) reach the
/// user's model server? Any HTTP answer counts as reachable; a transport
/// failure means the network/proxy path is broken.
#[tauri::command]
pub async fn net_test_conn(base_url: String) -> Result<serde_json::Value, String> {
    let url = base_url.trim().trim_end_matches('/').to_string();
    if url.is_empty() {
        return Ok(serde_json::json!({
            "ok": false,
            "message": "Set the server address in “Connections & models” first.",
        }));
    }
    let mut b = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .connect_timeout(Duration::from_secs(10));
    if let Some(proxy) = atria_core::client::current_proxy() {
        b = b.proxy(proxy);
    }
    let client = b.build().map_err(|e| format!("cannot build client: {e}"))?;
    let started = std::time::Instant::now();
    match client.head(&url).send().await {
        Ok(_r) => Ok(serde_json::json!({
            "ok": true,
            "message": format!(
                "Connected ✓ The network reaches your server ({} ms)",
                started.elapsed().as_millis()
            ),
        })),
        Err(e) => {
            let hint = if atria_core::proxy::current().is_some() {
                String::new()
            } else {
                " If your internet goes through a proxy or VPN, enter its address here under “Proxy” (for example http://127.0.0.1:7890)."
                    .to_string()
            };
            Ok(serde_json::json!({ "ok": false, "message": format!("Could not connect: {e}.{hint}") }))
        }
    }
}
