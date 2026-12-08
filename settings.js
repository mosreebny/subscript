'use strict';

const $ = id => document.getElementById(id);
const send = (type, fields) => browser.runtime.sendMessage({type, ...fields});
let previousCoverage;
let watchlist = [];
let downloadId;

async function refresh() {
  const [info, scan] = await Promise.all([send('spd-info'), send('scan-status')]);
  watchlist = info.watchlist;
  const paused = /resumes at|cooldown until|paused until/i.test(info.status || '');
  const stateLabel = paused ? 'Scan paused' : scan.busy || info.running ? 'Scanning' : '';
  const detail = paused || !scan.busy ? info.status : scan.status;
  $('global-scan-status').hidden = !stateLabel;
  $('global-scan-state').textContent = stateLabel;
  $('global-scan-detail').textContent = stateLabel ? detail || '' : '';
  $('status').textContent = info.status || 'No import in progress.';
  $('manual-status').textContent = scan.status;
  $('start').disabled = scan.busy;
  $('stop').disabled = !scan.busy;
  const coverage = JSON.stringify(info.coverage);
  if (coverage === previousCoverage) return info;
  previousCoverage = coverage;
  $('coverage').replaceChildren(...info.coverage.map(entry => {
    const li = document.createElement('li');
    const date = seconds => new Date(seconds * 1000).toLocaleString();
    li.textContent = 'r/' + entry.subreddit + ' · ' + (entry.through
      ? date(entry.from) + ' to ' + date(entry.through) : 'No completed import');
    if (entry.partial) {
      const range = entry.partial.comments;
      li.textContent += ' · Partial coverage · comments ' +
        (range ? date(range.earliest_utc) + ' to ' + date(range.latest_utc) : 'pending');
    }
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'secondary';
    clear.textContent = 'Clear';
    clear.onclick = () => {
      if (confirm('Delete stored data for r/' + entry.subreddit + '?')) {
        void run(() => send('spd-clear', {subreddit: entry.subreddit}));
      }
    };
    li.append(' ', clear);
    return li;
  }));
  return info;
}

async function run(action) {
  $('feedback').textContent = '';
  try {
    await action();
    await refresh();
  } catch (error) {
    $('feedback').textContent = error.message;
  }
}

$('refresh').onclick = () => run(() => send('spd-refresh'));
$('clear').onclick = () => {
  if (confirm('Delete the stored subreddit index and unfinished imports?')) {
    void run(() => send('spd-clear'));
  }
};
$('folder').onclick = () => run(() => browser.downloads.show(downloadId));
$('manual').onsubmit = event => {
  event.preventDefault();
  void run(async () => {
    const result = await send('start-scan', {url: $('thread').value, watch: watchlist.join(',')});
    if (!result.busy) $('feedback').textContent = result.status;
  });
};
$('stop').onclick = () => run(() => send('stop-scan'));

refresh().then(async () => {
  const {spdExportId} = await browser.storage.local.get('spdExportId');
  if (Number.isInteger(spdExportId)) {
    downloadId = spdExportId;
    $('folder').disabled = false;
  }
  setInterval(() => refresh().catch(() => {}), 700);
}).catch(error => { $('feedback').textContent = error.message; });

const styleTarget = profileElement('profile-style-target');
let styleRequest = 0;

function showProfileSource(source) {
  const summary = profileElement('profile-source-summary');
  const coverage = profileElement('profile-source-coverage');
  summary.hidden = coverage.hidden = !source;
  summary.textContent = source ? source.kind + ' · ' + source.days + '-day window · Saved ' +
    new Date(source.capturedAt).toLocaleString() : '';
  const date = value => new Date(value * 1000).toLocaleString();
  coverage.replaceChildren(...(source?.subreddits || []).map(entry => {
    const line = document.createElement('li');
    const bounds = entry.coverage.map(range =>
      (range.kind === 'checkpoint' ? 'Checkpoint ' : '') + date(range.from) + ' to ' + date(range.through));
    line.textContent = 'r/' + entry.subreddit + ' · ' + entry.status + ' · ' +
      (bounds.join(' · ') || 'No saved coverage');
    return line;
  }));
}

async function loadProfileAppearance() {
  const revision = ++styleRequest;
  const id = styleTarget.value;
  const fields = profileElement('profile-style-fields');
  fields.disabled = true;
  showProfileSource();
  const submit = fields.querySelector('button[type="submit"]');
  submit.disabled = true;
  try {
    const profile = id ? await profileSend('spd-profile-get', {id})
      : await profileSend('spd-tag-default-get');
    if (revision !== styleRequest || id !== styleTarget.value) return;
    profileElement('profile-label').value = profile.label;
    tagColorPicker.setColor(profile.color);
    fields.disabled = false;
    showProfileSource(profile.source);
    submit.disabled = false;
  } catch (error) {
    if (revision === styleRequest) throw error;
  }
}

const choices = profileElement('profile-choices');
let profileOptions = [];
let selectedProfiles = null;

function renderProfileChoices() {
  const selected = selectedProfiles.filter(id => profileOptions.some(profile => profile.id === id));
  selectedProfiles = selected;
  const rows = selected.length < profileOptions.length ? [...selected, ''] : selected;
  choices.replaceChildren(...rows.map((id, index) => {
    const label = document.createElement('label');
    const select = document.createElement('select');
    label.textContent = 'Profile ' + (index + 1);
    fillProfileSelect(select, profileOptions.filter(profile =>
      profile.id === id || !selected.includes(profile.id)
    ), 'Choose a profile', id);
    label.append(select);
    select.addEventListener('change', () => {
      rows[index] = select.value;
      selectedProfiles = rows.filter(Boolean);
      renderProfileChoices();
      choices.querySelectorAll('select')[Math.min(index, choices.children.length - 1)]?.focus();
    });
    return label;
  }));
}

let managementSignature;

async function renderProfileManagement(profiles) {
  const signature = JSON.stringify(profiles);
  if (signature === managementSignature) return;
  managementSignature = signature;
  const rows = await Promise.all(profiles.map(async entry => {
    const details = entry.count === undefined || entry.sourceKind === undefined
      ? await profileSend('spd-profile-get', {id: entry.id, includeAccounts: entry.count === undefined})
      : null;
    return {
      ...entry,
      count: entry.count ?? details?.usernames.length,
      sourceKind: entry.sourceKind || details?.source?.kind
    };
  })).catch(error => {
    if (managementSignature !== signature) return [];
    managementSignature = undefined;
    throw error;
  });
  if (managementSignature !== signature) return;
  profileElement('profile-management').hidden = !rows.length;
  profileElement('profile-management-empty').hidden = Boolean(rows.length);
  profileElement('profile-management-rows').replaceChildren(...rows.map(managementRow));
}

const appearanceFeedback = profileElement('appearance-feedback');

function editTagAppearance(id) {
  const changed = styleTarget.value !== id;
  openSettingsView('tag-appearance');
  styleTarget.value = id;
  styleTarget.focus();
  if (changed || styleRequest === 0) void showProfileResult(loadProfileAppearance, appearanceFeedback);
}

profileElement('edit-default-tag').addEventListener('click', () => editTagAppearance(''));

function managementRow(profile) {
  const row = document.createElement('tr');
  const name = document.createElement('td');
  const count = document.createElement('td');
  const source = document.createElement('td');
  const actions = document.createElement('td');
  name.textContent = profile.name;
  count.textContent = String(profile.count);
  source.textContent = profile.sourceKind || profile.origin || 'Source unavailable';
  if (profile.sourceKind) {
    const details = document.createElement('button');
    details.type = 'button';
    details.textContent = profile.sourceKind;
    details.addEventListener('click', () => editTagAppearance(profile.id));
    source.replaceChildren(details);
  }
  const rename = document.createElement('button');
  rename.type = 'button';
  rename.textContent = 'Rename';
  rename.addEventListener('click', () => {
    const form = document.createElement('form');
    const field = document.createElement('input');
    field.value = profile.name;
    field.required = true;
    field.maxLength = 80;
    field.setAttribute('aria-label', 'New profile name');
    const save = document.createElement('button');
    save.type = 'submit';
    save.textContent = 'Save';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = 'Cancel';
    cancel.addEventListener('click', () => { name.textContent = profile.name; rename.focus(); });
    form.append(field, save, cancel);
    form.addEventListener('submit', event => {
      event.preventDefault();
      void showProfileResult(async () => {
        await profileSend('spd-profile-rename', {id: profile.id, name: field.value});
        name.textContent = field.value.trim();
        await refreshSettingsProfiles();
        if (styleTarget.value === profile.id) await loadProfileAppearance();
        return 'Profile renamed.';
      });
    });
    name.replaceChildren(form);
    field.focus();
    field.select();
  });
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.textContent = 'Delete';
  remove.addEventListener('click', () => {
    if (!confirm('Delete the saved profile "' + profile.name + '"?')) return;
    void showProfileResult(async () => {
      await profileSend('spd-profile-delete', {id: profile.id});
      await refreshSettingsProfiles();
      return 'Profile deleted.';
    });
  });
  const edit = document.createElement('button');
  edit.type = 'button';
  edit.textContent = 'Edit tag';
  edit.addEventListener('click', () => editTagAppearance(profile.id));
  actions.append(edit, rename, remove);
  row.append(name, count, source, actions);
  return row;
}

async function refreshSettingsProfiles() {
  const {profileList, availableScans, activeProfiles, defaultProfile} = await profileSend('spd-profile-choices');
  const oldTarget = styleTarget.value;
  const savedOptions = profileList.map(profile => ({...profile, group: 'Saved profiles'}));
  profileOptions = [...availableScans, ...savedOptions];
  const effective = activeProfiles.length ? activeProfiles : defaultProfile ? [defaultProfile] : [];
  selectedProfiles ??= effective;
  renderProfileChoices();
  const activeNames = profileOptions.filter(profile => effective.includes(profile.id)).map(profile => profile.name);
  profileElement('active-profile-summary').textContent = 'Active · ' + (activeNames.join(', ') || 'Profile not available');
  fillProfileSelect(styleTarget, savedOptions, 'Default', oldTarget);
  fillProfileSelect(profileElement('profile-target'), savedOptions, 'New profile');
  syncEntryTarget();
  if (styleRequest === 0 || styleTarget.value !== oldTarget) await loadProfileAppearance();
  await renderProfileManagement(profileList);
}

const profileTarget = profileElement('profile-target');
const profileName = profileElement('profile-name');
function syncEntryTarget() {
  profileName.disabled = Boolean(profileTarget.value);
  profileName.hidden = profileName.disabled;
  profileName.labels[0].hidden = profileName.disabled;
}
profileTarget.addEventListener('change', syncEntryTarget);
profileElement('profile-entry').addEventListener('submit', event => {
  event.preventDefault();
  void showProfileResult(async () => {
    const accounts = profileElement('profile-accounts');
    const {id, count} = await profileSend('spd-profile-add', {
      id: profileTarget.value, name: profileName.value, text: accounts.value
    });
    accounts.value = '';
    await refreshSettingsProfiles();
    styleTarget.value = id;
    await loadProfileAppearance();
    return 'Profile saved with ' + count + ' accounts.';
  });
});

profileElement('profile-apply').addEventListener('click', () => {
  void showProfileResult(async () => {
    const ids = selectedProfiles || [];
    await profileSend('spd-profile-select', {ids});
    await refreshSettingsProfiles();
    const editable = ids.find(id => Array.from(styleTarget.options).some(option => option.value === id));
    if (editable && editable !== styleTarget.value) {
      styleTarget.value = editable;
      await loadProfileAppearance();
    }
    return 'Profile selection applied.';
  });
});

const importProfile = profileElement('profile-import');
const profileFile = profileElement('profile-file');
importProfile.addEventListener('click', () => profileFile.click());
profileFile.addEventListener('change', () => {
  const file = profileFile.files[0];
  profileFile.value = '';
  if (!file || importProfile.disabled) return;
  importProfile.disabled = true;
  void showProfileResult(async () => {
    try {
      if (!/\.txt$/i.test(file.name)) throw Error('Choose a .txt file.');
      const {count, checkpoints, skippedCheckpoints} = await profileSend('spd-profile-import-text', {
        name: file.name.replace(/\.txt$/i, '').slice(0, 80), text: await file.text()
      });
      await refreshSettingsProfiles();
      return 'Imported ' + count + ' accounts.' +
        (checkpoints ? ' Saved ' + checkpoints + ' checkpoints. Use Resume scan.' : '') +
        (skippedCheckpoints ? ' Kept ' + skippedCheckpoints + ' conflicting local scan records.' : '');
    } finally {
      importProfile.disabled = false;
    }
  });
});
const mergeDialog = profileElement('profile-merge-dialog');
const mergeName = profileElement('profile-merged-name');
const mergeStatus = profileElement('profile-merge-status');
let mergeSelection = [];
profileElement('profile-selection').addEventListener('submit', event => event.preventDefault());
profileElement('open-profile-merge').addEventListener('click', () => {
  mergeSelection = [...(selectedProfiles || [])];
  if (mergeSelection.length < 2) {
    profileElement('profile-feedback').textContent = 'Select at least two profiles to merge.';
    return;
  }
  mergeName.value = '';
  mergeStatus.textContent = '';
  mergeDialog.showModal();
});
profileElement('profile-merge-cancel').addEventListener('click', () => mergeDialog.close());
profileElement('profile-merge').addEventListener('submit', event => {
  event.preventDefault();
  const submit = event.submitter || event.currentTarget.querySelector('button[type="submit"]');
  if (submit.disabled) return;
  submit.disabled = true;
  void showProfileResult(async () => {
    try {
      const {count} = await profileSend('spd-profile-merge', {
        ids: mergeSelection,
        name: mergeName.value
      });
      mergeDialog.close();
      profileElement('profile-feedback').textContent = 'Merged profile saved with ' + count + ' accounts.';
      await refreshSettingsProfiles();
    } finally {
      submit.disabled = false;
    }
  }, mergeStatus);
});
styleTarget.addEventListener('change', () => void showProfileResult(loadProfileAppearance, appearanceFeedback));
const labelInput = profileElement('profile-label');
const previewBadge = profileElement('tag-preview-badge');
const colorPreviewBadge = profileElement('tag-color-preview-badge');

function paintTagPreview(badge, color) {
  badge.textContent = labelInput.value.trim() || (styleTarget.value
    ? styleTarget.selectedOptions[0]?.textContent || 'Profile' : 'r/example');
  badge.title = badge.textContent;
  badge.style.backgroundColor = color;
  const [r, g, b] = color.slice(1).match(/../g).map(channel => parseInt(channel, 16) / 255)
    .map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  badge.style.color = 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? '#000' : '#fff';
}

const tagColorPicker = initializeTagColorPicker({
  onApply: color => paintTagPreview(previewBadge, color),
  onPreview: color => paintTagPreview(colorPreviewBadge, color)
});
labelInput.addEventListener('input', () => paintTagPreview(previewBadge, tagColorPicker.color));
profileElement('profile-appearance').addEventListener('submit', event => {
  event.preventDefault();
  void showProfileResult(async () => {
    const id = styleTarget.value;
    await profileSend(id ? 'spd-profile-style' : 'spd-tag-default-set', {
      id,
      label: profileElement('profile-label').value,
      color: tagColorPicker.color
    });
    return 'Tag appearance saved.';
  }, appearanceFeedback);
});
profileElement('profile-export').addEventListener('click', () => {
  void showProfileResult(async () => {
    const profile = await profileSend('spd-profile-export-active');
    const name = profile.name.replace(/[^a-z0-9 _-]/gi, '_').trim() || 'profile';
    const {label, color, checkpoints} = profile;
    const header = '# SPD profile v1 ' + JSON.stringify({name: profile.name, label, color, ...(checkpoints ? {checkpoints} : {})});
    const text = [header, ...profile.usernames].join('\n') + '\n';
    const url = URL.createObjectURL(new Blob([text], {type: 'text/plain'}));
    try {
      await browser.downloads.download({
        url,
        filename: 'Reddit SPD Profiles/' + name + '.txt',
        conflictAction: 'uniquify',
        saveAs: false
      });
      return 'Profile export started.';
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
  });
});
browser.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.spdExportId) {
    downloadId = changes.spdExportId.newValue;
    $('folder').disabled = !Number.isInteger(downloadId);
  }
  if (changes.profileList || changes.activeProfiles) {
    void refreshSettingsProfiles().catch(error => { profileElement('profile-feedback').textContent = error.message; });
  }
});
void showProfileResult(refreshSettingsProfiles);

const liveGapCheck = document.getElementById('live-gap-check');
liveGapCheck.disabled = true;
browser.storage.local.get({liveGapCheck: false}).then(value => {
  liveGapCheck.checked = value.liveGapCheck;
  liveGapCheck.disabled = false;
}).catch(error => { $('feedback').textContent = error.message; });
liveGapCheck.addEventListener('change', async () => {
  const enabled = liveGapCheck.checked;
  liveGapCheck.disabled = true;
  try {
    await send('spd-live-gap', {enabled});
  } catch (error) {
    liveGapCheck.checked = !enabled;
    $('feedback').textContent = error.message;
  } finally {
    liveGapCheck.disabled = false;
  }
});
