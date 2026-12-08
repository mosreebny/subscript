'use strict';

const profileElement = id => document.getElementById(id);
const profileSend = (type, fields = {}) => browser.runtime.sendMessage({type, ...fields});

function fillProfileSelect(select, profiles, placeholder, selected = select.value) {
  const options = placeholder === undefined ? profiles : [{id: '', name: placeholder}, ...profiles];
  const groups = new Map();
  const children = [];
  for (const {id, name, group} of options) {
    const option = document.createElement('option');
    option.value = id;
    option.textContent = name;
    if (!group) {
      children.push(option);
      continue;
    }
    if (!groups.has(group)) {
      const section = document.createElement('optgroup');
      section.label = group;
      groups.set(group, section);
      children.push(section);
    }
    groups.get(group).append(option);
  }
  select.replaceChildren(...children);
  if (options.some(option => option.id === selected)) select.value = selected;
}

async function showProfileResult(action, feedback = profileElement('profile-feedback')) {
  feedback.textContent = '';
  try {
    feedback.textContent = await action() || '';
  } catch (error) {
    feedback.textContent = error.message;
  }
}

async function downloadScanExport(saveAs) {
  const scans = await profileSend('spd-export');
  const url = URL.createObjectURL(new Blob([JSON.stringify(scans, null, 2)], {type: 'application/json'}));
  try {
    const id = await browser.downloads.download({url, filename: 'subreddit-participation-index.json', saveAs});
    await browser.storage.local.set({spdExportId: id});
    return id;
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
}
