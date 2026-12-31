/* Atria UI · bridge to the Rust engine (window.__atria) */
'use strict';

(function () {
  const invoke = (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args || {});
  const api = {
    invoke,
    listen: (name, cb) => window.__TAURI__.event.listen(name, (e) => cb({ payload: e.payload })),
    mcp_test_server: (server) => invoke('mcp_test_server', { server }),
    files_stash: (name, b64) => invoke('files_stash', { name, b64 }),
    downloads_root_info: (configured) => invoke('downloads_root_info', { configured }),
    reveal_path: (path) => invoke('reveal_path', { path }),
  };
  // These pass their argument object straight to the command of the same name.
  for (const name of ['chat_send', 'chat_stop', 'chats_load', 'chats_sync', 'dirs_info',
    'memory_list', 'memory_add', 'memory_delete', 'memory_clear', 'app_meta',
    'list_models', 'test_connection', 'secret_set', 'secret_get', 'secret_delete',
    'file_apply_edit', 'file_reject_edit', 'file_restore_backup', 'screenshot_read',
    'github_connect', 'github_status', 'github_disconnect', 'github_apply_action', 'github_reject_action',
    'open_pending_url', 'reject_pending_url', 'open_link', 'command_apply_command', 'command_reject_command', 'command_stop_command',
    'code_decide', 'project_overview', 'project_entries', 'project_file', 'project_diff', 'project_suggest',
    'code_processes', 'code_process_output', 'code_process_stop', 'terminal_run', 'terminal_answer',
    'update_check', 'update_install', 'reveal_dir', 'minimize_win', 'maximize_win', 'ui_zoom', 'close_win',
    'asr_status', 'asr_download', 'asr_cancel', 'asr_remove',
    'voice_devices', 'voice_start', 'voice_state', 'voice_stop', 'voice_abort', 'voice_info']) {
    api[name] = (args) => invoke(name, args);
  }
  window.__atria = api;
})();
