//! # atria-core
//!
//! Rust engine for the **Atria** desktop app.
//!
//! * Anthropic-compatible **Messages API** client (`/v1/messages`) with full
//!   agent tool use — the recommended dialect for Atria
//! * **Chat Completions** client (`/v1/chat/completions`) for OpenAI-compatible
//!   providers (Gemini compat layer, Groq, DeepSeek, OpenRouter, ...)
//! * **SSE streaming** decoder (`thinking_delta`, `text_delta`,
//!   `reasoning_content`, `input_json_delta`, ...)
//! * **Agent loop** with calculator/time/memory tools and diff-reviewed file edits
//! * **Web** search and page reading, and bounded **computer control**
//! * Persistent **memory** store for `remember` / `recall`

pub mod agent;
pub mod archive;
pub mod client;
pub mod code;
pub mod desktop;
pub mod downloads;
pub mod dsweb;
pub mod github;
pub mod memory;
pub mod mcp;
pub mod store;
pub mod toolfmt;
pub mod openai;
pub mod pdf;
pub mod proxy;
pub mod sse;
pub mod tools;
pub mod types;
pub mod web;

pub use agent::{run_agent, AgentEvent, AgentOutput, MAX_ROUNDS};
pub use client::{http_get_bytes, list_models, send, ApiKind, AtriaClient, ClientConfig, CoreError, Reasoning, StreamEvent, Turn};
pub use memory::{extract_memory_facts, MemoryStore, Note};
pub use mcp::{call_tool, catalog as mcp_catalog, list_tools as mcp_list_tools, Catalog as McpCatalog, McpServer, McpTool};
pub use tools::{execute, file_tool_catalog, terminal_tool_catalog, tool_catalog, tool_label};
pub use types::{Block, Message, Role, Usage};
