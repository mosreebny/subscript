'use strict';

const watch = document.getElementById('watch');
const days = document.getElementById('days');
const daysDraftKey = 'spd-days-draft';
const profileDraftKey = 'spd-profile-draft';
days.value = localStorage.getItem(daysDraftKey) || '15';
days.addEventListener('change', () => localStorage.setItem(daysDraftKey, days.value));
const status = document.getElementById('status');
const send = (type, fields) => browser.runtime.sendMessage({type, ...fields});
let errorVisible = false;

const draftKey = 'spd-watch-draft';
watch.value = localStorage.getItem(draftKey) ?? '';
watch.addEventListener('input', () => {
  localStorage.setItem(draftKey, watch.value);
});

async function refreshStatus() {
  const info = await send('spd-info');
  if (!errorVisible) status.textContent = info.status || (info.watchlist.length
    ? 'Open Settings to see import coverage.' : 'Add subreddit(s) to begin building a profile');
  return info;
}

document.getElementById('subscriptions').addEventListener('submit', async event => {
  event.preventDefault();
  try {
    const submittedWatch = watch.value;
    const submittedDays = days.value;
    await send('spd-save', {watch: submittedWatch, days: Number(submittedDays)});
    if (localStorage.getItem(daysDraftKey) === submittedDays) localStorage.removeItem(daysDraftKey);
    if (localStorage.getItem(draftKey) === submittedWatch) localStorage.removeItem(draftKey);
    errorVisible = false;
    await refreshStatus();
  } catch (error) {
    errorVisible = true;
    status.textContent = error.message;
  }
});

document.getElementById('settings').addEventListener('click', () => browser.runtime.openOptionsPage());

refreshStatus().then(info => {
  if (localStorage.getItem(draftKey) === null) {
    watch.value = info.watchlist.map(name => 'r/' + name).join(', ');
  }
  if (localStorage.getItem(daysDraftKey) === null) days.value = info.days;
  setInterval(() => refreshStatus().catch(() => {}), 500);
}).catch(error => { status.textContent = error.message; });

const activeProfileSelect = profileElement('active-profile');

const applyProfile = profileElement('apply-profile');
const createImportProfile = profileElement('create-import-profile');
const importProfileForm = profileElement('import-profile-form');
const importProfileName = profileElement('import-profile-name');
let importSources = [];

async function refreshPopupProfiles() {
  const {activeProfiles, availableScans, profileList, defaultProfile} = await profileSend('spd-profile-choices');
  importSources = availableScans.filter(scan => scan.hasAccounts).map(scan => scan.id);
  createImportProfile.hidden = createImportProfile.disabled = !importSources.length;
  if (!importSources.length) importProfileForm.hidden = true;
  const combined = activeProfiles.length > 1;
  const options = [...profileList.map(profile => ({...profile, group: 'Saved profiles'})), ...availableScans];
  if (combined) options.unshift({id: 'combined', name: activeProfiles.length + ' active profiles'});
  const draft = localStorage.getItem(profileDraftKey);
  const selected = options.some(option => option.id === draft) ? draft
    : combined ? 'combined' : activeProfiles[0] || defaultProfile;
  fillProfileSelect(activeProfileSelect, options, options.length ? undefined : 'Profile not available', selected);
  applyProfile.disabled = !activeProfileSelect.value || activeProfileSelect.value === 'combined';
}

activeProfileSelect.addEventListener('change', () => {
  localStorage.setItem(profileDraftKey, activeProfileSelect.value);
  applyProfile.disabled = !activeProfileSelect.value || activeProfileSelect.value === 'combined';
});
applyProfile.addEventListener('click', () => {
  const id = activeProfileSelect.value;
  if (!id || id === 'combined') return;
  void showProfileResult(async () => {
    await profileSend('spd-profile-select', {ids: [id]});
    if (localStorage.getItem(profileDraftKey) === id) localStorage.removeItem(profileDraftKey);
    await refreshPopupProfiles();
    return 'Profile applied.';
  });
});
createImportProfile.addEventListener('click', () => {
  importProfileForm.hidden = false;
  if (!importProfileName.value) importProfileName.value = 'Imported accounts';
  importProfileName.focus();
  importProfileName.select();
});
profileElement('cancel-import-profile').addEventListener('click', () => {
  importProfileForm.hidden = true;
  createImportProfile.focus();
});
importProfileForm.addEventListener('submit', event => {
  event.preventDefault();
  const submit = event.submitter || importProfileForm.querySelector('button[type="submit"]');
  if (submit.disabled) return;
  submit.disabled = true;
  void showProfileResult(async () => {
    try {
      const selected = activeProfileSelect.value;
      const source = importSources.includes(selected) ? selected
        : importSources.includes('scan:partial') ? 'scan:partial' : 'scan:completed';
      const {id, count} = await profileSend('spd-profile-from-import', {source, name: importProfileName.value});
      localStorage.setItem(profileDraftKey, id);
      importProfileForm.reset();
      importProfileForm.hidden = true;
      await refreshPopupProfiles();
      return 'Created a profile with ' + count + ' accounts.';
    } finally {
      submit.disabled = false;
    }
  });
});
profileElement('popup-export').addEventListener('click', () => {
  void showProfileResult(async () => {
    await downloadScanExport(false);
    return 'Scan export started.';
  });
});
browser.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && Object.keys(changes).some(key =>
    /^(?:profileList$|activeProfiles$|watchlist$|days$|idx:sub:|ckpt:sub:|spd-index:)/.test(key)
  )) {
    void refreshPopupProfiles().catch(error => { profileElement('profile-feedback').textContent = error.message; });
  }
});
void showProfileResult(refreshPopupProfiles);
