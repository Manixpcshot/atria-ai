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
  els.updatePromptTitle.textContent = `نسخهٔ ${ltr(u.latest_version || '')} آماده است`;
  els.updatePromptBody.textContent = u.can_install
    ? `نسخهٔ تو ${ltr(u.current_version || '')} است. فایل تازه${sizeNote(u)} از صفحهٔ رسمی انتشار دانلود می‌شود، امضایش بررسی می‌شود و آتریا یک بار بسته و دوباره باز می‌شود.`
    : `نسخهٔ تو ${ltr(u.current_version || '')} است. روی این سیستم باید بستهٔ تازه را از صفحهٔ رسمی انتشار بگیری و نصب کنی.`;
  els.updatePromptYes.textContent = u.can_install ? 'به‌روزرسانی و بازکردن دوباره' : 'بازکردن صفحهٔ دریافت';
  els.updatePromptStatus.textContent = '';
  openModal(els.updateModal, { focus: els.updatePromptYes });
}
async function checkForUpdate(silent) {
  if (updateInstalling) return;
  els.btnCheckUpdate.disabled = true;
  els.updateStatus.textContent = 'در حال بررسی…';
  try {
    const result = await window.__atria.update_check();
    updateFound = result && result.available ? result : null;
    setHidden(els.btnInstallUpdate, !updateFound);
    setHidden(els.navSysFlag, !updateFound);
    els.btnSettings.classList.toggle('update-available', !!updateFound);
    els.updateStatus.textContent = updateFound
      ? `نسخهٔ ${ltr(result.latest_version)} آماده است${sizeNote(result)}.`
      : 'آخرین نسخه را داری.';
    if (!updateFound) return;
    // Never on top of something the user is doing: then it is only announced.
    if (silent && (topModal() || st.sending || els.input.value.trim())) {
      toast(`نسخهٔ ${ltr(result.latest_version)} آتریا آماده است.`, 'ok', { action: { label: 'دیدن', run: showUpdatePrompt } });
    } else showUpdatePrompt();
  } catch (e) {
    els.updateStatus.textContent = 'بررسی نشد: ' + errText(e);
    if (!silent) toast('نسخهٔ تازه بررسی نشد.', 'warn');
  } finally { els.btnCheckUpdate.disabled = false; }
}
async function installUpdate() {
  if (updateInstalling || !updateFound) return;
  if (!updateFound.can_install) {
    try { await window.__atria.open_link({ url: updateFound.release_url }); closeModal(els.updateModal); }
    catch (e) { updateStatusText('صفحه باز نشد: ' + errText(e)); }
    return;
  }
  if (st.run) return updateStatusText('پاسخی هنوز نوشته می‌شود. بگذار تمام شود یا متوقفش کن، بعد به‌روزرسانی کن.');
  updateInstalling = true;
  const buttons = [els.updatePromptYes, els.updatePromptNo, els.updateModalX, els.btnInstallUpdate, els.btnCheckUpdate];
  buttons.forEach((b) => { b.disabled = true; });
  updateStatusText('در حال دانلود و بررسی امضا…');
  try {
    // The new program replaces this one, so what is still in memory goes first.
    saveSettings();
    await flushChats();
    await window.__atria.update_install();
    updateStatusText('نسخهٔ تازه آماده است؛ آتریا بسته می‌شود و دوباره باز می‌شود.');
  } catch (e) {
    updateInstalling = false;
    buttons.forEach((b) => { b.disabled = false; });
    updateStatusText('نصب نشد: ' + errText(e));
    toast('به‌روزرسانی نصب نشد. می‌توانی نسخهٔ تازه را از صفحهٔ رسمی انتشار بگیری.', 'err');
  }
}
function bindUpdates() {
  els.btnCheckUpdate.onclick = () => checkForUpdate(false);
  els.btnInstallUpdate.onclick = showUpdatePrompt;
  els.updatePromptYes.onclick = installUpdate;
}
