# Notes for agents working on this repository

- **Every change ends with a new release.** The owner asked for this on 2026-12-24: after each finished update, publish a new version without asking again.
- How to release:
  1. Change the version in the root `Cargo.toml` (`workspace.package.version`), in `crates/atria-app/tauri.conf.json`, and in the three `atria-*` entries of `Cargo.lock`.
  2. Write `docs/releases/vX.Y.Z.md`. Its first line is the title of the release.
  3. Open a pull request to `main`, wait until Windows, macOS and Linux are green, then merge it.
  4. Push the annotated tag `vX.Y.Z` on `main`. The workflow signs and publishes the files.
  5. Wait for the end of the run and check the files of the release before saying that it is out.
- The app speaks English first and Persian second. A new text needs its Persian in `frontend/js/lang.fa.js`.
- Tests: `node tests/ui_harness.mjs` and `cargo test --workspace`.
