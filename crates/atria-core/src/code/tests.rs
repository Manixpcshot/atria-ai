use super::*;

fn temp(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("atria-code-{tag}-{}-{}", std::process::id(), new_id("t")));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn put(root: &Path, path: &str, text: &str) {
    let full = root.join(path);
    std::fs::create_dir_all(full.parent().unwrap()).unwrap();
    std::fs::write(full, text).unwrap();
}

#[test]
fn globs_match_like_gitignore() {
    let hit = |glob: &str, path: &str| glob_regex(glob).unwrap().is_match(path);
    assert!(hit("*.rs", "src/deep/a.rs"));
    assert!(!hit("*.rs", "src/a.rst"));
    assert!(hit("src/**/*.ts", "src/a.ts") && hit("src/**/*.ts", "src/x/y/a.ts"));
    assert!(!hit("src/*.ts", "src/x/a.ts"));
    assert!(hit("**/*.{ts,tsx}", "app/page.tsx") && !hit("*.{ts,tsx}", "a.js"));
    assert!(hit("app/[id]/page.tsx", "app/[id]/page.tsx"));
    assert!(hit("read{me", "readme"), "an unclosed brace is no error");
}

#[test]
fn search_finds_lines_and_hides_secrets() {
    let root = temp("search");
    put(&root, "src/a.rs", "fn main() {\n    run(1);\n}\n");
    put(&root, "src/b.txt", "RUN(1) and more\nsecond\n");
    put(&root, "conf.txt", "run api_key = \"sk-proj-01234567890123456789\"\n");
    put(&root, "node_modules/x/run.js", "run(1)\n");
    put(&root, ".env", "run=1\n");
    let search = |input: Value| search_files(&input, &root).unwrap();
    // Not an expression that matches itself: found as plain text.
    let out = search(json!({ "query": "run(1)" }));
    assert!(out.starts_with("2 matches in 2 files"), "{out}");
    assert!(out.contains("src/a.rs:2:     run(1);") && out.contains("src/b.txt:1: RUN(1)"), "{out}");
    assert!(!out.contains("node_modules") && !out.contains(".env"), "{out}");
    let out = search(json!({ "query": "RUN" }));
    assert!(out.starts_with("1 matches in 1 files"), "a capital letter makes it exact: {out}");
    let out = search(json!({ "query": "api_key" }));
    assert!(out.contains("withheld") && !out.contains("sk-proj"), "{out}");
    let out = search(json!({ "query": r"^\s+run", "glob": "*.rs", "context": 1 }));
    assert!(out.contains("src/a.rs-1- fn main() {") && out.contains("src/a.rs-3- }"), "{out}");
    assert!(search(json!({ "query": "nothing-here" })).starts_with("no match"));
    assert!(search_files(&json!({ "query": "x", "path": "../" }), &root).is_err());
    // Naming an ignored folder is enough to look into it.
    let out = search(json!({ "query": "run", "path": "node_modules" }));
    assert!(out.contains("node_modules/x/run.js:1"), "{out}");
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn a_long_line_is_cut_around_the_match() {
    let line = format!("{}نشانه{}", "آ".repeat(500), "ب".repeat(500));
    let cut = near(&line, line.find("نشانه").unwrap());
    assert!(cut.contains("نشانه") && cut.starts_with('…') && cut.ends_with('…'));
    assert!(cut.chars().count() < 260);
}

#[test]
fn files_are_found_by_name_and_pattern() {
    let root = temp("find");
    for f in ["src/login.ts", "src/ui/login-form.tsx", "docs/login/readme.md", "target/login.o"] {
        put(&root, f, "x");
    }
    assert_eq!(find_files("*.tsx", "", &root).unwrap(), "src/ui/login-form.tsx");
    assert_eq!(find_files("LOGIN", "src", &root).unwrap(), "src/login.ts\nsrc/ui/login-form.tsx");
    assert!(!find_files("", "", &root).unwrap().contains("target"));
    assert!(find_files("zzz", "", &root).unwrap().contains("no file matches"));
    assert_eq!(suggest_files(&root, "login", 2), ["src/login.ts", "src/ui/login-form.tsx"]);
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn edits_are_exact_or_refused() {
    let replaced = |text: &str, old: &str, new: &str| replace_text(text, old, new, false);
    assert_eq!(replaced("a\nb\nc\n", "b", "B").unwrap(), "a\nB\nc\n");
    assert!(replaced("x = 1\nx = 1\n", "x = 1", "x = 2").unwrap_err().contains("lines 1, 2"));
    assert_eq!(replace_text("x = 1\nx = 1\n", "x = 1", "x = 2", true).unwrap(), "x = 2\nx = 2\n");
    // A Windows file keeps its line ends.
    assert_eq!(replaced("a\r\nb\r\nc\r\n", "a\nb", "1\n2").unwrap(), "1\r\n2\r\nc\r\n");
    // Spaces at the end of a line do not matter, other spaces do.
    assert_eq!(replaced("if a {  \n    go();\n}\n", "if a {\n    go();", "go();").unwrap(), "go();\n}\n");
    assert!(replaced("if a {\n    go();\n}\n", "if a {\n  go();", "x").unwrap_err().contains("line 1"));
    assert!(replaced("a", "zz", "x").unwrap_err().contains("not found"));
    assert!(replaced("a", "", "x").is_err() && replaced("a", "a", "a").is_err());
    assert_eq!(replaced("سلام دنیا", "دنیا", "جهان").unwrap(), "سلام جهان");
}

#[test]
fn several_edits_apply_together_or_not_at_all() {
    let root = temp("edits");
    put(&root, "src/a.rs", "one\ntwo\nthree\n");
    let edit = |edits: Value| edit_as_write(&json!({ "path": "src/a.rs", "edits": edits }), &root, false, false);
    let ok = edit(json!([{ "old_text": "one", "new_text": "1" }, { "old_text": "1\ntwo", "new_text": "12" }])).unwrap();
    assert_eq!(ok, json!({ "path": "src/a.rs", "content": "12\nthree\n" }));
    let bad = edit(json!([{ "old_text": "one", "new_text": "1" }, { "old_text": "four", "new_text": "4" }])).unwrap_err();
    assert!(bad.contains("edit 2 of 2") && bad.contains("Nothing was changed"), "{bad}");
    for (path, old) in [("src/a.rs", "missing"), ("src/new.rs", "a"), ("../x", "a"), ("", "a")] {
        let input = json!({ "path": path, "old_text": old, "new_text": "b" });
        assert!(edit_as_write(&input, &root, false, false).is_err(), "{path}");
    }
    assert!(edit_as_write(&json!({ "path": "src/a.rs", "old_text": "one" }), &root, false, false).is_err());
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn git_status_is_read_from_any_folder() {
    let raw = "## main...origin/main [ahead 2, behind 1]\0 M app/a.rs\0?? app/new file.txt\0D  app/old.rs\0M  other/b.rs\0UU app/c.rs\0";
    let state = parse_status(raw, "app/");
    assert_eq!((state.branch.as_str(), state.ahead, state.behind), ("main", 2, 1));
    let seen: Vec<(&str, &str)> = state.changes.iter().map(|c| (c.path.as_str(), c.status.as_str())).collect();
    assert_eq!(seen, [("a.rs", "changed"), ("new file.txt", "new"), ("old.rs", "deleted"), ("c.rs", "conflict")]);
    assert_eq!(parse_status("## No commits yet on dev\0", "").branch, "dev");
    assert_eq!(parse_status("## HEAD (no branch)\0", "").branch, "HEAD");
}

#[test]
fn git_state_and_diffs_of_a_real_repository() {
    let root = temp("git");
    let run = |args: &[&str]| {
        let done = std::process::Command::new("git")
            .args(["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "init.defaultBranch=main", "-c", "core.autocrlf=false"])
            .args(args)
            .current_dir(&root)
            .output();
        done.is_ok_and(|o| o.status.success())
    };
    if !run(&["init"]) {
        return; // no git on this machine
    }
    put(&root, ".gitignore", "skip/\n");
    put(&root, "src/a.txt", "one\ntwo\n");
    put(&root, "skip/x.txt", "ignored\n");
    // Before the first commit everything is new.
    assert_eq!(git_state(&root).unwrap().changes.len(), 2);
    assert!(run(&["add", "."]) && run(&["commit", "-m", "first"]));
    assert!(git_state(&root).unwrap().changes.is_empty());
    put(&root, "src/a.txt", "one\n2\n");
    put(&root, "src/[id].txt", "new\n");
    put(&root, ".env", "A=1\n");
    let state = git_state(&root).unwrap();
    let a = state.changes.iter().find(|c| c.path == "src/a.txt").unwrap();
    assert_eq!((a.status.as_str(), a.added, a.removed), ("changed", Some(1), Some(1)));
    let diff = change_diff(&root, "src/a.txt").unwrap();
    assert!(diff.contains("-two\n+2\n"), "{diff}");
    assert!(change_diff(&root, "src/[id].txt").unwrap().ends_with("+new\n"));
    assert_eq!(change_diff(&root, ".gitignore").unwrap(), "");
    assert!(change_diff(&root, ".env").is_err(), "protected names stay closed");
    let tool = git_changes("", &root).unwrap();
    assert!(tool.contains("changed src/a.txt +1 -1") && tool.contains("-two") && !tool.contains("A=1"), "{tool}");
    // From a subfolder, paths are relative to it.
    let sub = git_state(&root.join("src")).unwrap();
    assert!(sub.changes.iter().any(|c| c.path == "a.txt" && c.added == Some(1)), "{:?}", sub.changes);
    assert!(!project_files(&root).iter().any(|f| f.starts_with("skip/")));
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn a_background_process_runs_reports_and_stops() {
    let root = temp("proc");
    let command = if cfg!(windows) { "echo ready& ping -n 60 127.0.0.1" } else { "echo ready; sleep 60" };
    let out = start_process(&json!({ "command": command, "name": "server" }), &root).unwrap();
    assert!(out.contains("is running") && out.contains("ready"), "{out}");
    let id = out.split_whitespace().nth(1).unwrap().to_string();
    let mine = |id: &str| list_processes().into_iter().find(|p| p.id == id).unwrap();
    assert!(mine(&id).running && mine(&id).name == "server");
    assert!(process_tail(&id).unwrap().contains("ready"));
    assert!(process_news(&id, 0).unwrap().contains("is running"));
    let asked = Instant::now();
    assert!(stop_process(&id).unwrap().contains("was stopped"));
    assert!(asked.elapsed() < Duration::from_secs(20));
    assert!(!mine(&id).running);
    assert!(stop_process(&id).unwrap().contains("ended"));
    assert!(process_news("nope", 0).is_err());
    let failed = start_process(&json!({ "command": "exit 3" }), &root).unwrap_err();
    assert!(failed.contains("exit code 3"), "{failed}");
    assert!(start_process(&json!({ "command": "echo x", "cwd": "missing" }), &root).is_err());
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn a_plan_is_checked() {
    let plan = |steps: Value| update_plan(&json!({ "steps": steps }));
    assert!(plan(json!([{ "title": "a", "status": "done" }, { "title": "b", "status": "active" }])).unwrap().contains("1 of 2"));
    assert!(plan(json!([])).is_err());
    assert!(plan(json!([{ "title": "a", "status": "later" }])).is_err());
    assert!(plan(json!([{ "title": " ", "status": "done" }])).is_err());
}

#[tokio::test]
async fn a_decision_reaches_the_action_once() {
    let mut yes = Decision::ask();
    assert!(decide(&yes.id, Answer::All));
    assert_eq!(yes.wait().await, Answer::All);
    assert!(!decide(&yes.id, Answer::Yes), "a second click does nothing");
    let mut no = Decision::ask();
    assert!(decide(&no.id, Answer::No));
    assert_eq!(no.wait().await, Answer::No);
    let gone = Decision::ask();
    let id = gone.id.clone();
    drop(gone);
    assert!(!decide(&id, Answer::Yes), "a withdrawn question cannot be answered");
}

#[test]
fn the_model_is_told_about_the_project() {
    let root = temp("env");
    put(&root, "package.json", r#"{ "scripts": { "test": "vitest", "dev": "vite" } }"#);
    put(&root, "AGENTS.md", "Use tabs.");
    put(&root, ".env", "X=1");
    let text = environment_text(&root, true, CodeAccess::Ask, true);
    for part in ["Uses Node.js", "npm scripts:", "dev", "Use tabs.", "ask first", std::env::consts::OS] {
        assert!(text.contains(part), "{part}: {text}");
    }
    assert!(!text.contains(".env"), "{text}");
    let text = environment_text(&root, false, CodeAccess::Read, false);
    assert!(text.contains("read only") && text.contains("No project") && text.contains("switched off"), "{text}");
    let seen = overview(&root);
    assert!(seen.exists && seen.stack == ["Node.js"] && seen.instructions == "AGENTS.md");
    assert!(!overview(&root.join("missing")).exists);
    let listed: Vec<String> = entries(&root, "").unwrap().into_iter().map(|e| e.path).collect();
    assert_eq!(listed, ["AGENTS.md", "package.json"]);
    assert_eq!(file_text(&root, "AGENTS.md").unwrap(), "Use tabs.");
    assert!(file_text(&root, ".env").is_err());
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn read_only_access_offers_nothing_that_changes() {
    let names = |access| -> Vec<String> {
        code_tool_catalog(access, true, true).iter().map(|t| t["name"].as_str().unwrap().to_string()).collect()
    };
    assert_eq!(names(CodeAccess::Read), ["search_files", "find_files", "git_changes", "update_plan"]);
    for name in ["edit_file", "start_process", "process_output", "stop_process"] {
        assert!(names(CodeAccess::Auto).iter().any(|n| n == name), "{name}");
    }
    let quiet = code_tool_catalog(CodeAccess::Auto, false, false);
    assert!(!quiet.iter().any(|t| t["name"] == "start_process" || t["name"] == "update_plan"));
    assert_eq!(CodeAccess::parse("ask"), CodeAccess::Ask);
    assert_eq!(CodeAccess::parse(""), CodeAccess::Auto);
}

#[test]
fn the_catalog_fits_the_access() {
    let all = || -> Vec<Value> {
        let mut tools = crate::tools::file_tool_catalog_for_access(false, true, true, false);
        tools.extend(crate::tools::terminal_tool_catalog(true));
        tools
    };
    let mut ask = all();
    fit_catalog(&mut ask, CodeAccess::Ask);
    for tool in ask.iter().filter(|t| needs_decision(t["name"].as_str().unwrap())) {
        let text = tool["description"].as_str().unwrap();
        assert!(text.contains("The user sees") && !text.contains("automatically") && !text.contains("immediately"), "{text}");
    }
    let mut read = all();
    fit_catalog(&mut read, CodeAccess::Read);
    let names: Vec<&str> = read.iter().filter_map(|t| t["name"].as_str()).collect();
    assert_eq!(names, ["list_files", "read_file", "extract_text"]);
}

#[test]
fn a_letter_cut_in_half_waits_for_its_other_half() {
    let text = "سلام✓".as_bytes();
    assert_eq!(whole_letters(text), text.len());
    assert_eq!(whole_letters(&text[..text.len() - 1]), 8, "the mark has three bytes and two of them are here");
    assert_eq!(whole_letters(&text[..text.len() - 2]), 8);
    assert_eq!(whole_letters(&text[..1]), 0);
    assert_eq!(whole_letters(b""), 0);
    assert_eq!(whole_letters(b"ok\xff"), 3, "bytes that are no text at all do not wait for ever");
}

/// The output once it holds `part` and, if asked, the command has ended.
fn output_with(id: &str, part: &str, ended: bool) -> String {
    let begun = Instant::now();
    loop {
        let text = process_tail(id).unwrap().replace('\r', "");
        let over = list_processes().iter().any(|p| p.id == id && !p.running);
        if text.contains(part) && (over || !ended) {
            return text;
        }
        assert!(begun.elapsed() < Duration::from_secs(20), "waited for {part:?}, got {text:?}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn the_user_can_type_commands_and_change_the_folder() {
    let root = temp("terminal");
    put(&root, "inner folder/a.txt", "hello");
    let here = root.to_string_lossy().to_string();
    let run = |cwd: &str, line: &str| terminal_run(&root, cwd, line);

    let step = run("", "cd inner folder").or_else(|_| run("", "cd \"inner folder\"")).unwrap();
    assert!(step.process.is_none() && Path::new(&step.cwd).ends_with("inner folder"), "{}", step.cwd);
    let show = if cfg!(windows) { "type a.txt" } else { "cat a.txt" };
    let shown = run(&step.cwd, show).unwrap().process.unwrap();
    assert!(shown.mine && shown.command == show);
    assert!(output_with(&shown.id, "hello", true).contains("hello"));
    assert!(Path::new(&run(&step.cwd, "cd ..").unwrap().cwd).join("inner folder/a.txt").is_file());
    assert_eq!(run(&step.cwd, "cd").unwrap().cwd, here, "a bare cd goes back to the project");
    assert!(run("", "cd not-there").unwrap_err().contains("not-there"));
    assert!(run("", "  ").is_err());
    assert!(run(&here, "cd . && echo two").unwrap().process.is_some(), "more than a cd is a command");

    // The model has no way to what the user typed.
    assert!(process_news(&shown.id, 0).is_err() && stop_process(&shown.id).is_err());
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn a_running_command_takes_an_answer_and_stops() {
    let root = temp("answer");
    let ask = if cfg!(windows) { "set /p name=who? & call echo hello %^name%" } else { "printf 'who? '; read name; echo hello $name" };
    let asked = terminal_run(&root, "", ask).unwrap().process.unwrap();
    output_with(&asked.id, "who?", false);
    terminal_answer(&asked.id, Some("Sara")).unwrap();
    let text = output_with(&asked.id, "hello Sara", true);
    assert!(text.contains("Sara\n"), "the typed answer is part of the log: {text:?}");
    assert!(terminal_answer(&asked.id, Some("late")).is_err());

    // This one reads until its input ends.
    let reader = terminal_run(&root, "", if cfg!(windows) { "findstr /n ." } else { "grep -n ." }).unwrap().process.unwrap();
    for line in ["pear", "apple"] {
        terminal_answer(&reader.id, Some(line)).unwrap();
    }
    terminal_answer(&reader.id, None).unwrap();
    assert!(output_with(&reader.id, "2:apple", true).contains("1:pear"));

    let wait = if cfg!(windows) { "ping -n 60 127.0.0.1" } else { "sleep 60" };
    let long = terminal_run(&root, "", wait).unwrap().process.unwrap();
    assert!(long.running);
    stop_any_process(&long.id).unwrap();
    assert!(list_processes().iter().any(|p| p.id == long.id && !p.running));
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn only_a_plain_cd_changes_the_folder() {
    assert_eq!(folder_change("cd src"), Some("src"));
    assert_eq!(folder_change(" CD  \"a b\" "), Some("\"a b\""));
    assert_eq!(folder_change("cd.."), Some(".."));
    assert_eq!(folder_change("cd"), Some(""));
    for other in ["cdk deploy", "cd src && npm test", "cd a; ls", "echo cd", "c", ""] {
        assert_eq!(folder_change(other), None, "{other}");
    }
    assert_eq!(folder_change("cd /d D:\\work"), Some(if cfg!(windows) { "D:\\work" } else { "/d D:\\work" }));
    assert!(searches_its_input("rg todo src") && !searches_its_input("npm init"));
}
