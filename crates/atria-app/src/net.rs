//! v0.28.0: network settings — the optional HTTP proxy moved here from the
//! (removed) models page. It is used by the auto-updater, so the setting
//! stays reachable in «⚙ تنظیمات».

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
            "message": "اول آدرس سرور را در تب «اتصال‌ها» مشخص کنید.",
        }));
    }
    let mut b = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .connect_timeout(Duration::from_secs(10));
    if let Some(p) = atria_core::proxy::current() {
        if let Ok(pr) = reqwest::Proxy::all(&p) {
            b = b.proxy(pr);
        }
    }
    let client = b.build().map_err(|e| format!("cannot build client: {e}"))?;
    let started = std::time::Instant::now();
    match client.head(&url).send().await {
        Ok(_r) => Ok(serde_json::json!({
            "ok": true,
            "message": format!(
                "وصل شد ✓ — شبکه به سرور شما پاسخ می‌دهد ({} ms)",
                started.elapsed().as_millis()
            ),
        })),
        Err(e) => {
            let hint = if atria_core::proxy::current().is_some() {
                String::new()
            } else {
                " — اگر اینترنتتان از پروکسی/VPN می‌رود، آدرسش را در همین بخش «پروکسی» وارد کنید (مثلاً http://127.0.0.1:7890)."
                    .to_string()
            };
            Ok(serde_json::json!({ "ok": false, "message": format!("اتصال ممکن نشد: {e}{hint}") }))
        }
    }
}
