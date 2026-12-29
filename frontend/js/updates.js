/* Atria UI · signed updates: checking, the prompt and installing */
'use strict';

let updateFound = null; // the newer version, once a check has found one
let updateSeen = null; // the whole last answer, even when there was nothing new
let updateInstalling = false;

function updateStatusText(text) {
  els.updateStatus.textContent = text;
  els.updatePromptStatus.textContent = text;
}
function sizeNote(u) { return u.download_size ? ` (${fmtBytes(u.download_size)})` : ''; }

/* ---- what the System section shows about a release ----
 * Checking is cheap to read but hard to trust, so the panel spells out the
 * release: its date, its channel, its files with hashes, and how this computer
 * would be updated. Nothing here downloads anything. */

// Whether this release holds a file for this computer at all. From v0.44.2 a Windows
// build is the only one published, and the program says so with an empty
// platform_asset; the file list of the release is the last word, because a release that
// predates the change still carries its image and packages.
function releaseAsset(u, meta) {
  const mine = String((u && u.platform_asset) || (meta && meta.platform_asset) || '').toLowerCase();
  if (!mine) return '';
  const files = (u && u.assets) || [];
  if (files.length && !files.some((a) => String(a.name).toLowerCase() === mine)) return '';
  return mine;
}
// How this computer gets its updates, in one short line.
function updaterText(u, meta) {
  if (u && (u.updater === 'self' || u.can_install)) return t('Atria replaces its own file');
  const who = (meta && meta.os) || '';
  if (!releaseAsset(u, meta)) return t('This release has no file for this system');
  if (who === 'macos') return t('The release page has a disk image to install');
  if (who === 'linux') return t('The release page has a package to install');
  return t('The release page has the files');
}
function updRow(label, value) {
  return h('div.updr', {}, h('span', { text: label }), h('bdi', { dir: 'ltr', text: String(value) }));
}
function renderUpdateDetails(u, meta) {
  if (!u) return;
  setHidden(els.updDetail, false);
  els.updVer.textContent = 'v' + String(u.latest_version || u.tag || '');
  const signed = !u.signature || u.signature === 'verified';
  els.updSig.textContent = signed ? t('Signature verified') : t('Signature missing');
  els.updSig.classList.toggle('bad', !signed);

  // The chip names the file THIS release holds for this machine. releaseAsset() already falls
  // back to the machine's own name, so a release with no file here comes out empty — and then
  // the chip has to go, or the version line keeps promising a file that was never published.
  const mine = releaseAsset(u, meta);
  els.updPlatform.textContent = mine;
  setHidden(els.updPlatform, !mine);
  const pub = u.published_at ? new Date(u.published_at).getTime() : 0;
  const rows = [
    updRow(t('You have'), 'v' + (u.current_version || (meta && meta.version) || '?')),
    updRow(t('Newest release'), 'v' + (u.latest_version || '?')),
    updRow(t('Channel'), u.channel || 'stable'),
  ];
  if (pub) rows.push(updRow(t('Published'), fullDateText(pub) + ' · ' + (agoText(pub) || t('Just now'))));
  if (u.checked_at) rows.push(updRow(t('Checked'), agoText(u.checked_at * 1000) || t('Just now')));
  if (meta && meta.os) rows.push(updRow(t('This computer'), [meta.os, meta.arch].filter(Boolean).join(' · ')));
  rows.push(updRow(t('Update method'), updaterText(u, meta)));
  els.updMeta.replaceChildren(...rows);

  // The release note is a person's own words; they are shown as they came.
  setHidden(els.updNotesBox, !u.notes);
  els.updNotes.textContent = u.notes || '';

  // Every file of the release, the one this machine wants first.
  const wanted = String(u.platform_asset || (meta && meta.platform_asset) || '').toLowerCase();
  const files = (u.assets || []).slice().sort((x, y) =>
    (String(y.name).toLowerCase() === wanted) - (String(x.name).toLowerCase() === wanted));
  els.updFiles.replaceChildren(...files.map((a) => {
    const mine = String(a.name).toLowerCase() === wanted;
    return h('div.upd-file' + (mine ? '.mine' : ''), {},
      h('span.upd-fname', {}, h('code', { text: a.name }), mine ? h('i', { text: t('for this computer') }) : null),
      h('span.upd-fsize', { text: fmtBytes(a.size) }),
      h('span.upd-fhash', { text: a.sha256 ? String(a.sha256).slice(0, 12) + '…' : t('no hash') }));
  }));
  if (u.release_url) {
    els.updFiles.append(h('a.upd-release', { href: u.release_url, target: '_blank', rel: 'noopener noreferrer' },
      t('Open the release page'), iconEl('up', 'ic')));
  }
}

/* ---- the last few checks, so a silent failure is not lost ---- */
function updateLog() {
  let v = [];
  try { v = JSON.parse(localStorage.getItem(LS_UPDATES) || '[]'); } catch (e) { v = []; }
  return Array.isArray(v) ? v : [];
}
function logUpdate(kind, text) {
  const list = [{ at: Date.now(), kind, text: String(text || '').slice(0, 140) }, ...updateLog()].slice(0, 6);
  try { localStorage.setItem(LS_UPDATES, JSON.stringify(list)); } catch (e) { return; }
  paintUpdateLog();
}
function paintUpdateLog() {
  if (!els.updLog) return;
  const list = updateLog();
  setHidden(els.updLogBox, !list.length);
  els.updLog.replaceChildren(...list.map((x) => h('li.' + (x.kind || 'info'), {},
    h('span.when', { text: whenText(x.at) }), h('span.what', { text: x.text }))));
}
// A failed check says which kind of failure it was, and remembers it.
function noteFailedCheck(e) {
  const msg = errText(e);
  const low = msg.toLowerCase();
  let kind = 'err';
  if (low.includes('timed out') || low.includes('timeout') || low.includes('not connected') || low.includes('dns')) {
    kind = 'offline';
    toast(t('You are offline. A new version is looked for when the connection is back.'));
  } else if (low.includes('signature') || low.includes('certificate') || low.includes('pin')) {
    kind = 'unsigned';
  }
  logUpdate(kind, msg);
}
function showUpdatePrompt() {
  const u = updateFound;
  if (!u) return;
  els.updatePromptTitle.textContent = t('Version {0} is ready', ltr(u.latest_version || ''));
  els.updatePromptBody.textContent = u.can_install
    ? t('You have version {0}. The new file{1} is downloaded from the official release page, its signature is checked, and Atria closes and opens again once.', ltr(u.current_version || ''), sizeNote(u))
    : releaseAsset(u, appMeta)
      ? t('You have version {0}. On this system, get the new package from the official release page and install it.', ltr(u.current_version || ''))
      : t('You have version {0}. From v0.44.2 on, a release carries Windows files only, so there is no package for this system: the version you have keeps working, and the source is on GitHub.', ltr(u.current_version || ''));
  els.updatePromptYes.textContent = u.can_install ? t('Update and restart') : t('Open download page');
  els.updatePromptStatus.textContent = '';
  openModal(els.updateModal, { focus: els.updatePromptYes });
}
async function checkForUpdate(silent) {
  if (updateInstalling) return;
  els.btnCheckUpdate.disabled = true;
  els.updateStatus.textContent = t('Checking…');
  try {
    const result = await window.__atria.update_check();
    updateFound = result && result.available ? result : null;
    updateSeen = result || null;
    setHidden(els.btnInstallUpdate, !updateFound);
    setHidden(els.navSysFlag, !updateFound);
    els.btnSettings.classList.toggle('update-available', !!updateFound);
    els.updateStatus.textContent = updateFound
      ? t('Version {0} is ready{1}.', ltr(result.latest_version), sizeNote(result))
      : t('You have the latest version.');
    renderUpdateDetails(result, appMeta);
    logUpdate('ok', els.updateStatus.textContent);
    if (!updateFound) return;
    // Never on top of something the user is doing: then it is only announced.
    if (silent && (topModal() || st.sending || els.input.value.trim())) {
      toast(t('Atria {0} is ready.', ltr(result.latest_version)), 'ok', { action: { label: t('View'), run: showUpdatePrompt } });
    } else showUpdatePrompt();
  } catch (e) {
    els.updateStatus.textContent = t('Not checked: {0}', errText(e));
    setHidden(els.updDetail, true);
    noteFailedCheck(e);
    if (!silent) toast(t('The new version could not be checked.'), 'warn');
  } finally { els.btnCheckUpdate.disabled = false; }
}
async function installUpdate() {
  if (updateInstalling || !updateFound) return;
  if (!updateFound.can_install) {
    try { await window.__atria.open_link({ url: updateFound.release_url }); closeModal(els.updateModal); }
    catch (e) { updateStatusText(t('Could not open the page: {0}', errText(e))); }
    return;
  }
  if (st.run) return updateStatusText(t('An answer is still being written. Let it finish or stop it, then update.'));
  updateInstalling = true;
  const buttons = [els.updatePromptYes, els.updatePromptNo, els.updateModalX, els.btnInstallUpdate, els.btnCheckUpdate];
  buttons.forEach((b) => { b.disabled = true; });
  updateStatusText(t('Downloading and checking the signature…'));
  try {
    // The new program replaces this one, so what is still in memory goes first.
    saveSettings();
    await flushChats();
    await window.__atria.update_install();
    updateStatusText(t('The new version is ready. Atria will close and open again.'));
  } catch (e) {
    updateInstalling = false;
    buttons.forEach((b) => { b.disabled = false; });
    updateStatusText(t('Not installed: {0}', errText(e)));
    toast(t('The update was not installed. You can get the new version from the official release page.'), 'err');
  }
}
function bindUpdates() {
  els.btnCheckUpdate.onclick = () => checkForUpdate(false);
  els.btnInstallUpdate.onclick = showUpdatePrompt;
  els.updatePromptYes.onclick = installUpdate;
  bindSwitch(els.autoUpdateVal, 'auto_update', () => {
    if (st.settings.auto_update) {
      checkForUpdate(true);
      toast(t('Atria looks for a new version each time it starts.'));
    } else {
      toast(t('Automatic checks are off. You can check here any time.'));
    }
  });
  paintUpdateLog();
}
