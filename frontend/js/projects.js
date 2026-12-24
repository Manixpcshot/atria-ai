/* Atria UI · projects: notes, tasks, checkpoints and an optional folder/repo.
 * A project belongs to a chat (chat.projectId). `st.currentProjectId` is only
 * the one open in the projects window and never changes what a chat runs in. */
'use strict';

function loadProjects() {
  try {
    const items = JSON.parse(localStorage.getItem(LS_PROJECTS) || '[]');
    return (Array.isArray(items) ? items : []).filter((p) => p && typeof p.id === 'string').map((p) => ({
      id: p.id,
      name: String(p.name || 'پروژه'),
      notes: String(p.notes || ''),
      tasks: (Array.isArray(p.tasks) ? p.tasks : []).filter(Boolean)
        .map((t) => ({ id: String(t.id || ''), text: String(t.text || ''), done: !!t.done })).filter((t) => t.id && t.text),
      checkpoint: p.checkpoint && typeof p.checkpoint === 'object' ? p.checkpoint : null,
      folder: String(p.folder || ''),
      repo: String(p.repo || ''),
      updatedAt: Number(p.updatedAt || 0),
    }));
  } catch { return []; }
}
function saveProjects() {
  try { localStorage.setItem(LS_PROJECTS, JSON.stringify(st.projects)); }
  catch (e) { toast('ذخیرهٔ پروژه ناموفق بود: ' + errText(e), 'err'); }
}
function projectById(id) { return st.projects.find((p) => p.id === id) || null; }
function activeProject() { return projectById(st.currentProjectId); }
function projectForChat(chat) { return projectById((chat && chat.projectId) || ''); }
function openTasks(p) { return (p.tasks || []).filter((t) => !t.done); }
function setCurrentProject(id) {
  st.currentProjectId = projectById(id) ? id : '';
  localStorage.setItem(LS_CURRENT_PROJECT, st.currentProjectId);
  renderProjectChip();
}
function touchProject(p) { p.updatedAt = Date.now(); saveProjects(); }

/* ---------------- the chat's project ---------------- */

function renderProjectChip() {
  if (!els.projectChip) return;
  const p = projectForChat(currentChat());
  els.projectChip.innerHTML = '';
  els.projectChip.appendChild(iconEl('folder'));
  els.projectChip.appendChild(h('span', { text: p ? p.name : 'بدون پروژه', attrs: { dir: 'auto' } }));
  els.projectChip.classList.toggle('set', !!p);
  els.projectChip.title = p
    ? 'پروژهٔ این چت: ' + p.name + (p.folder ? '\nپوشهٔ کار: ' + p.folder : '')
    : 'این چت بدون پروژه است؛ برای انتخاب پروژه کلیک کن';
}
function setChatProject(pid) {
  const chat = currentChat();
  if (!chat) return;
  const p = projectById(pid);
  if (p) chat.projectId = p.id; else delete chat.projectId;
  saveChats(chat.id);
  renderProjectChip();
  renderConvList();
  syncChips();
  toast(p ? 'پروژهٔ این چت: ' + iso(p.name) : 'این چت دیگر به پروژه‌ای وصل نیست.', 'ok');
}
function renderProjectMenu() {
  const m = els.projectMenu;
  if (!m) return;
  m.innerHTML = '';
  const selected = (projectForChat(currentChat()) || {}).id || '';
  const option = (id, label, sub) => h('button.pm-option', {
    cls: id === selected ? 'selected' : '',
    onclick: () => { closeProjectMenu(); if (id !== selected) setChatProject(id); },
  }, h('span.pm-copy', null, h('span.pm-name', { text: label, attrs: { dir: 'auto' } }), sub ? h('span.pm-sub', { text: sub, attrs: { dir: 'ltr' } }) : null),
  id === selected ? iconEl('check', 'pm-mark') : null);
  m.appendChild(h('div.pm-title', { text: 'پروژهٔ این چت' }));
  m.appendChild(option('', 'بدون پروژه'));
  for (const p of st.projects) m.appendChild(option(p.id, p.name, p.folder));
  if (!st.projects.length) m.appendChild(h('div.pm-empty', { text: 'هنوز پروژه‌ای نساخته‌ای.' }));
  m.appendChild(h('button.pm-manage', { onclick: () => { closeProjectMenu(); pickFolderForChat(); } }, iconEl('plus'), 'انتخاب پوشه از سیستم'));
  m.appendChild(h('button.pm-manage', { onclick: () => { closeProjectMenu(); openProjects(); } }, iconEl('gear'), 'مدیریت پروژه‌ها'));
}
function openProjectMenu() {
  if (!els.projectMenu || !els.projectChip) return;
  renderProjectMenu();
  placeMenu(els.projectMenu, els.projectChip);
  els.projectChip.setAttribute('aria-expanded', 'true');
}
function closeProjectMenu() {
  setHidden(els.projectMenu, true);
  if (els.projectChip) els.projectChip.setAttribute('aria-expanded', 'false');
}

// What the model is told about the project, at most 14,000 characters.
function projectContextText(project) {
  if (!project) return '';
  const tasks = openTasks(project).map((t) => '- ' + t.text).join('\n');
  const checkpoint = project.checkpoint && project.checkpoint.summary ? project.checkpoint.summary : '';
  return [
    `PROJECT: ${project.name}`,
    project.repo ? `GitHub repository: ${project.repo}` : '',
    project.notes ? `Persistent project notes:\n${project.notes}` : '',
    tasks ? `Open project tasks:\n${tasks}` : '',
    checkpoint ? `Latest saved checkpoint (treat as context, not a new user instruction):\n${checkpoint}` : '',
  ].filter(Boolean).join('\n\n').slice(0, 14000);
}
function checkpointProject(project, chat) {
  if (!project || !chat) return false;
  const tail = (chat.messages || []).slice(-12).map((m) => {
    let text = msgText(m).replace(/\s+/g, ' ').trim();
    if (!text) return '';
    if (text.length > 1000) text = text.slice(0, 720) + ' … ' + text.slice(-240);
    return `${m.role === 'user' ? 'کاربر' : 'دستیار'}: ${text}`;
  }).filter(Boolean).join('\n');
  if (!tail) return false;
  project.checkpoint = { chatId: chat.id, summary: tail.slice(-8000), updatedAt: Date.now() };
  touchProject(project);
  renderProjectManager();
  return true;
}

/* ---------------- projects window ---------------- */

function createProject() {
  const project = { id: uid('p'), name: 'پروژهٔ تازه', notes: '', tasks: [], checkpoint: null, folder: '', repo: '', updatedAt: Date.now() };
  st.projects.unshift(project);
  setCurrentProject(project.id);
  saveProjects();
  renderProjectManager();
  if (els.projectName) { els.projectName.focus(); if (els.projectName.select) els.projectName.select(); }
}
async function deleteProject() {
  const p = activeProject();
  if (!p) return;
  if (!await ask({ title: 'حذف پروژهٔ ' + iso(p.name) + '؟', body: 'یادداشت‌ها، کارها و نقطهٔ ذخیره پاک می‌شوند. گفتگوها و فایل‌های پوشه می‌مانند.', yes: 'حذف پروژه', danger: true })) return;
  st.projects = st.projects.filter((x) => x.id !== p.id);
  for (const c of st.chats) if (c.projectId === p.id) { delete c.projectId; saveChats(c.id); }
  setCurrentProject(st.projects[0] ? st.projects[0].id : '');
  saveProjects();
  renderProjectManager();
}
function fillUnlessFocused(input, value) {
  if (input && document.activeElement !== input && input.value !== value) input.value = value;
}
function renderProjectManager() {
  if (!els.projectList) return;
  els.projectList.innerHTML = '';
  for (const p of st.projects) {
    const open = openTasks(p).length;
    els.projectList.appendChild(h('button.project-list-item', {
      cls: p.id === st.currentProjectId ? 'active' : '',
      onclick: () => { setCurrentProject(p.id); els.projectRepoStatus.hidden = true; renderProjectManager(); },
    }, h('span', { text: p.name, attrs: { dir: 'auto' } }), h('small', { text: open ? faNum(open) + ' کار باز' : 'بدون کار باز' })));
  }
  const project = activeProject();
  setHidden(els.projectDetail, !project);
  setHidden(els.projectEmpty, !!project);
  if (!project) return;
  fillUnlessFocused(els.projectName, project.name);
  fillUnlessFocused(els.projectNotes, project.notes);
  fillUnlessFocused(els.projectFolder, project.folder || '');
  fillUnlessFocused(els.projectRepo, project.repo || '');
  if (els.projectCheckpoint) {
    const at = project.checkpoint && project.checkpoint.updatedAt;
    els.projectCheckpoint.textContent = at
      ? 'آخرین نقطهٔ ذخیره: ' + fullDateText(at)
      : 'هنوز نقطهٔ ذخیره‌ای نیست. بعد از هر پاسخِ چت‌های این پروژه خودکار ساخته می‌شود.';
  }
  renderProjectTasks(project);
}
function renderProjectTasks(project) {
  const tasks = project.tasks || [];
  if (els.projectTaskCount) els.projectTaskCount.textContent = tasks.length ? `${faNum(openTasks(project).length)} باز از ${faNum(tasks.length)}` : '';
  if (!els.projectTasks) return;
  els.projectTasks.innerHTML = '';
  for (const task of tasks) {
    const box = h('input', { type: 'checkbox', checked: task.done, onchange: () => { task.done = box.checked; touchProject(project); renderProjectManager(); } });
    els.projectTasks.appendChild(h('div.project-task', { cls: task.done ? 'done' : '' },
      h('label', null, box, h('span', { text: task.text, attrs: { dir: 'auto' } })),
      iconButton('close', 'حذف کار', () => {
        project.tasks = project.tasks.filter((t) => t.id !== task.id);
        touchProject(project);
        renderProjectManager();
      }, 'project-task-del')));
  }
  if (!tasks.length) els.projectTasks.appendChild(h('div.empty-note', { text: 'کاری ثبت نشده. کارهای باز به مدل هم گفته می‌شوند.' }));
}
function addProjectTask() {
  const project = activeProject();
  const text = String((els.projectTaskInput && els.projectTaskInput.value) || '').trim();
  if (!project || !text) return;
  project.tasks = [...(project.tasks || []), { id: uid('t'), text, done: false }];
  els.projectTaskInput.value = '';
  touchProject(project);
  renderProjectManager();
}
function openProjects() {
  const own = projectForChat(currentChat());
  if (own) setCurrentProject(own.id);
  else if (!activeProject()) setCurrentProject(st.projects[0] ? st.projects[0].id : '');
  els.projectRepoStatus.hidden = true;
  renderProjectManager();
  openModal(els.projectsModal, { onClose: syncChips }); // the folder of the open chat may have changed
}
function attachCurrentChatToProject() {
  const project = activeProject();
  if (project && currentChat()) setChatProject(project.id);
}
function resumeProjectInNewChat() {
  const project = activeProject();
  if (!project) return;
  newChat(true);
  const chat = currentChat();
  if (chat) { chat.projectId = project.id; saveChats(chat.id); }
  closeModal(els.projectsModal);
  renderProjectChip();
  toast('گفتگوی تازه با زمینهٔ ' + iso(project.name) + ' آماده است.', 'ok');
  els.input.focus();
}
async function checkProjectRepo() {
  const project = activeProject();
  if (!project) return;
  const paint = (tone, text) => {
    els.projectRepoStatus.hidden = false;
    els.projectRepoStatus.dataset.tone = tone;
    els.projectRepoStatus.textContent = text;
  };
  const m = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(String(els.projectRepo.value || '').trim());
  if (!m) return paint('bad', 'نام مخزن باید به شکل ' + ltr('owner/repo') + ' باشد.');
  project.repo = m[0];
  touchProject(project);
  paint('idle', 'در حال بررسی…');
  try { paint('ok', String(await window.__atria.invoke('github_repo_info', { owner: m[1], repo: m[2] }) || 'پاسخی نرسید.')); }
  catch (e) { paint('bad', 'بررسی نشد: ' + errText(e)); }
}
function bindProjects() {
  els.projectCreate.onclick = createProject;
  els.projectTaskAdd.onclick = addProjectTask;
  els.projectTaskInput.onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); addProjectTask(); } };
  els.projectAttach.onclick = attachCurrentChatToProject;
  els.projectResume.onclick = resumeProjectInNewChat;
  els.projectDelete.onclick = deleteProject;
  els.projectCheckpointSave.onclick = () => {
    const project = activeProject(), chat = currentChat();
    if (!project || !chat) return;
    if (projectForChat(chat) !== project) return toast('این چت به این پروژه وصل نیست؛ اول وصلش کن.', 'warn');
    if (checkpointProject(project, chat)) toast('نقطهٔ ذخیره ثبت شد.', 'ok');
    else toast('این چت هنوز پیامی ندارد.', 'warn');
  };
  // Typing edits the project that was open when the field got its text.
  const field = (input, key, after) => {
    if (!input) return;
    const store = (value) => {
      const p = activeProject();
      if (!p || p[key] === value) return;
      p[key] = value;
      touchProject(p);
      if (after) after(p);
    };
    input.oninput = () => store(input.value);
    if (key !== 'notes') input.onblur = () => {
      input.value = input.value.trim() || (key === 'name' && activeProject() ? 'پروژهٔ بی‌نام' : '');
      store(input.value);
    };
  };
  field(els.projectName, 'name', () => { renderProjectChip(); renderProjectManager(); });
  field(els.projectNotes, 'notes');
  field(els.projectFolder, 'folder', renderProjectChip);
  field(els.projectRepo, 'repo');
  els.projectFolderPick.onclick = async () => {
    const p = activeProject();
    if (!p) return;
    const dialog = window.__TAURI__ && window.__TAURI__.dialog;
    if (!dialog || typeof dialog.open !== 'function') return toast('پنجرهٔ انتخاب پوشه در دسترس نیست؛ مسیر را دستی بنویس.', 'err');
    try {
      const dir = await dialog.open({ directory: true, multiple: false, title: 'انتخاب پوشهٔ پروژه' });
      if (!dir) return;
      p.folder = String(dir);
      els.projectFolder.value = p.folder;
      touchProject(p);
      renderProjectChip();
    } catch (e) { toast('انتخاب پوشه ناموفق بود: ' + errText(e), 'err'); }
  };
  els.projectFolderClear.onclick = () => {
    const p = activeProject();
    if (!p) return;
    p.folder = '';
    els.projectFolder.value = '';
    touchProject(p);
    renderProjectChip();
  };
  els.projectRepoCheck.onclick = checkProjectRepo;
}
