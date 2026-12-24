//! What real gateways do on the wire, played back by a small local server.

use atria_core::client::{send, ApiKind, ClientConfig, CoreError, StreamEvent, Turn};
use atria_core::types::{Block, Message};
use std::io::{Read as _, Write as _};
use std::sync::{atomic::AtomicBool, Arc};

/// Answers one request with `body` and closes the connection.
fn server(content_type: &'static str, body: &'static str) -> String {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    std::thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        let mut seen = Vec::new();
        let mut piece = [0u8; 4096];
        loop {
            let n = socket.read(&mut piece).unwrap_or(0);
            seen.extend_from_slice(&piece[..n]);
            let text = String::from_utf8_lossy(&seen).to_ascii_lowercase();
            let Some((head, sent)) = text.split_once("\r\n\r\n") else { continue };
            let length = head.lines().find_map(|l| l.strip_prefix("content-length:")?.trim().parse::<usize>().ok()).unwrap_or(0);
            if n == 0 || sent.len() >= length {
                break;
            }
        }
        let _ = write!(socket, "HTTP/1.1 200 OK\r\ncontent-type: {content_type}\r\nconnection: close\r\n\r\n{body}");
    });
    base
}

async fn ask(kind: ApiKind, stream: bool, body: &'static str) -> (Result<Turn, CoreError>, String) {
    let base_url = server(if stream { "text/event-stream" } else { "application/json" }, body);
    let cfg = ClientConfig { kind, base_url, stream, api_key: "k".into(), ..Default::default() };
    let mut shown = String::new();
    let on_event = |event| {
        if let StreamEvent::Text(t) | StreamEvent::Thinking(t) = event {
            shown.push_str(&t);
        }
    };
    let turn = send(&cfg, &[Message::user_text("hi")], &[], on_event, Arc::new(AtomicBool::new(false))).await;
    (turn, shown)
}

fn status(turn: Result<Turn, CoreError>) -> (u16, String) {
    match turn {
        Err(CoreError::Api { status, message }) => (status, message),
        other => panic!("expected an API error, got {other:?}"),
    }
}

#[tokio::test]
async fn an_answer_whose_last_event_has_no_blank_line_is_whole() {
    let body = "data: {\"choices\":[{\"delta\":{\"content\":\"سلام\"}}]}\n\ndata: {\"choices\":[{\"delta\":{\"content\":\" دنیا\"},\"finish_reason\":\"stop\"}]}";
    let (turn, shown) = ask(ApiKind::OpenAi, true, body).await;
    assert_eq!(turn.unwrap().message.plain_text(), "سلام دنیا");
    assert_eq!(shown, "سلام دنیا");
}

#[tokio::test]
async fn an_answer_that_breaks_off_is_an_error() {
    let (turn, _) = ask(ApiKind::OpenAi, true, "data: {\"choices\":[{\"delta\":{\"content\":\"نیم\"}}]}\n\ndata: {\"choi").await;
    assert_eq!(status(turn).0, 502);
}

#[tokio::test]
async fn thoughts_under_two_names_are_shown_once() {
    let body = "data: {\"choices\":[{\"delta\":{\"reasoning\":\"hmm\",\"reasoning_content\":\"hmm\"}}]}\n\ndata: {\"choices\":[{\"delta\":{\"content\":\"ok\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n";
    let (turn, shown) = ask(ApiKind::OpenAi, true, body).await;
    assert!(turn.is_ok());
    assert_eq!(shown, "hmmok");
}

#[tokio::test]
async fn a_busy_server_is_told_apart_from_a_bad_request() {
    let overloaded = "event: error\ndata: {\"type\":\"error\",\"error\":{\"type\":\"overloaded_error\",\"message\":\"Overloaded\"}}\n\n";
    assert_eq!(status(ask(ApiKind::Anthropic, true, overloaded).await.0), (529, "Overloaded".into()));
    let gateway = "data: {\"error\":{\"message\":\"upstream failed\",\"code\":502}}\n\n";
    assert_eq!(status(ask(ApiKind::OpenAi, true, gateway).await.0), (502, "upstream failed".into()));
    let plain = "data: {\"error\":\"model is gone\"}\n\n";
    assert_eq!(status(ask(ApiKind::OpenAi, true, plain).await.0), (400, "model is gone".into()));
}

#[tokio::test]
async fn an_error_with_status_200_shows_its_own_message() {
    let body = "{\"error\":{\"message\":\"quota used up\",\"type\":\"rate_limit_error\"}}";
    for kind in [ApiKind::OpenAi, ApiKind::Anthropic] {
        assert_eq!(status(ask(kind, false, body).await.0), (429, "quota used up".into()));
    }
}

#[tokio::test]
async fn a_tool_without_parameters_may_have_empty_arguments() {
    for arguments in ["\"\"", "\"null\"", "null", "\"{}\""] {
        let body = format!("{{\"choices\":[{{\"finish_reason\":\"tool_calls\",\"message\":{{\"tool_calls\":[{{\"id\":\"a\",\"function\":{{\"name\":\"now\",\"arguments\":{arguments}}}}}]}}}}]}}");
        let (turn, _) = ask(ApiKind::OpenAi, false, body.leak()).await;
        let content = turn.unwrap().message.content;
        assert!(matches!(&content[..], [Block::ToolUse { input, .. }] if input == &serde_json::json!({})), "{arguments}: {content:?}");
    }
}

#[tokio::test]
async fn text_of_a_block_that_was_never_opened_is_kept() {
    let body = "data: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":{\"type\":\"text_delta\",\"text\":\"سلام\"}}\n\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"input_tokens\":5,\"output_tokens\":2}}\n\n";
    let (turn, shown) = ask(ApiKind::Anthropic, true, body).await;
    let turn = turn.unwrap();
    assert_eq!((turn.message.plain_text().as_str(), shown.as_str(), turn.usage.input_tokens), ("سلام", "سلام", 5));
}

#[tokio::test]
async fn a_server_on_this_computer_is_reached_without_the_proxy() {
    // Nothing listens on the proxy port, so a proxied request would fail.
    atria_core::proxy::set(Some("http://127.0.0.1:9".into()));
    let (turn, _) = ask(ApiKind::OpenAi, false, "{\"choices\":[{\"finish_reason\":\"stop\",\"message\":{\"content\":\"ok\"}}]}").await;
    atria_core::proxy::set(None);
    assert_eq!(turn.unwrap().message.plain_text(), "ok");
}
