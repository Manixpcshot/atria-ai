/* Atria UI · signed updates: checking, the prompt and installing */
'use strict';

let updateFound = null; // the newer version, once a check has found one
let updateInstalling = false;

function updateStatusText(text) {
  els.updateStatus.textContent = text;
  els.updatePromptStatus.textContent = text;
}
function sizeNote(u) { return u.download_size ? ` (${fmtBytes(u.download_size)})` : ''; }
function showUpdatePrompt() {
  const u = updateFound;
  if (!u) return;
  els.updatePromptTitle.textContent = t('Version {0} is ready', ltr(u.latest_version || ''));
  els.updatePromptBody.textContent = u.can_install
    ? t('You have version {0}. The new file{1} is downloaded from the official release page, its signature is checked, and Atria closes and opens again once.', ltr(u.current_version || ''), sizeNote(u))
    : t('You have version {0}. On this system, get the new package from the official release page and install it.', ltr(u.current_version || ''));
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
    setHidden(els.btnInstallUpdate, !updateFound);
    setHidden(els.navSysFlag, !updateFound);
    els.btnSettings.classList.toggle('update-available', !!updateFound);
    els.updateStatus.textContent = updateFound
      ? t('Version {0} is ready{1}.', ltr(result.latest_version), sizeNote(result))
      : t('You have the latest version.');
    if (!updateFound) return;
    // Never on top of something the user is doing: then it is only announced.
    if (silent && (topModal() || st.sending || els.input.value.trim())) {
      toast(t('Atria {0} is ready.', ltr(result.latest_version)), 'ok', { action: { label: t('View'), run: showUpdatePrompt } });
    } else showUpdatePrompt();
  } catch (e) {
    els.updateStatus.textContent = t('Not checked: {0}', errText(e));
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
}
