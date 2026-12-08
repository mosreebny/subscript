'use strict';

const backupElement = id => document.getElementById(id);
const resumeDialog = backupElement('backup-resume-dialog');
const resumeTarget = backupElement('backup-resume-target');
const backupPicker = backupElement('backup-file');
const resumeFeedback = backupElement('resume-feedback');
const openScans = backupElement('backup-open-scans');
const resumeMode = backupElement('resume-mode');
const checkpointForm = backupElement('backup-resume-form');
const continuationForm = backupElement('profile-continuation-form');

function showResumeMode() {
  checkpointForm.hidden = resumeMode.value !== 'checkpoint';
  continuationForm.hidden = resumeMode.value !== 'profile';
  backupElement('resume-dialog-status').textContent = '';
}
resumeMode.addEventListener('change', showResumeMode);

async function runBackupAction(button, action, status = backupElement('backup-status')) {
  if (button.disabled) return;
  button.disabled = true;
  status.textContent = '';
  try {
    status.textContent = await action() || '';
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

const exportBackup = backupElement('backup-export');
exportBackup.addEventListener('click', () => {
  void runBackupAction(exportBackup, async () => {
    const bytes = makeBackupZip(await send('spd-backup-export'));
    const url = URL.createObjectURL(new Blob([bytes], {type: 'application/zip'}));
    try {
      const date = new Date().toISOString().slice(0, 10);
      const id = await browser.downloads.download({url, filename: 'reddit-spd-backup-' + date + '.zip', saveAs: true});
      await browser.storage.local.set({spdExportId: id});
      return 'Backup download started.';
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
  });
});

const importBackup = backupElement('backup-import');
importBackup.addEventListener('click', () => backupPicker.click());
backupPicker.addEventListener('change', () => {
  const file = backupPicker.files[0];
  backupPicker.value = '';
  if (!file) return;
  void runBackupAction(importBackup, async () => {
    openScans.hidden = true;
    const data = await readBackupZip(file);
    const preview = await send('spd-backup-preview', {data});
    const summary = preview.profiles + ' profiles and ' + preview.scans + ' subreddit scan records.';
    if (!confirm('Import this backup? ' + summary)) return 'Backup import canceled.';
    const replace = preview.conflicts.length > 0 && confirm('Replace ' + preview.conflicts.length +
      ' conflicting records with the backup copies? Choose Cancel to keep current copies and import everything else.');
    const result = await send('spd-backup-restore', {data, replace, conflicts: preview.conflicts});
    openScans.hidden = !result.checkpoints;
    await Promise.all([refresh(), refreshSettingsProfiles()]);
    return 'Restored ' + result.profiles + ' profiles and ' + result.scans +
      ' subreddit scan records.' + (result.checkpoints ? ' Resume the restored scans when ready.' : '');
  });
});

async function resumeSaved(subreddit) {
  if (resumeDialog.open) resumeDialog.close();
  await send('spd-backup-resume', {subreddit});
  await refresh();
  return 'Resuming r/' + subreddit + ' from its saved checkpoint.';
}

const resumeBackup = backupElement('backup-resume');
resumeBackup.addEventListener('click', () => {
  void runBackupAction(resumeBackup, async () => {
    const [scans, info, {days}] = await Promise.all([
      send('spd-backup-resumable'), profileSend('spd-profile-list'), send('spd-info')
    ]);
    if (!scans.length && !info.profileList.length) return 'No partial scan or saved profile is available.';
    const modes = [
      ...(scans.length ? [{id: 'checkpoint', name: 'Resume from checkpoint'}] : []),
      ...(info.profileList.length ? [{id: 'profile', name: 'Scan again and add to a profile'}] : [])
    ];
    fillProfileSelect(resumeMode, modes, undefined, modes[0].id);
    showResumeMode();
    const active = info.activeProfiles.find(id => info.profileList.some(profile => profile.id === id));
    fillProfileSelect(backupElement('continuation-profile'), info.profileList.map(profile => ({...profile, group: 'Saved profiles'})), 'Choose a profile', active || '');
    backupElement('continuation-days').value = days;
    backupElement('resume-dialog-status').textContent = '';
    fillProfileSelect(resumeTarget, scans.map(scan => ({
      id: scan.subreddit,
      name: 'r/' + scan.subreddit + ' · ' + scan.days + ' days ending ' +
        new Date(scan.through * 1000).toLocaleDateString()
    })), 'Choose a scan', scans.length === 1 ? scans[0].subreddit : '');
    resumeDialog.showModal();
  }, resumeFeedback);
});
backupElement('backup-resume-form').addEventListener('submit', event => {
  event.preventDefault();
  void runBackupAction(event.submitter || resumeDialog.querySelector('button[type="submit"]'),
    () => resumeSaved(resumeTarget.value), resumeFeedback);
});
backupElement('backup-resume-cancel').addEventListener('click', () => resumeDialog.close());

backupElement('profile-continuation-form').addEventListener('submit', event => {
  event.preventDefault();
  const button = event.submitter || backupElement('profile-continuation-form').querySelector('button[type="submit"]');
  const subreddit = backupElement('continuation-subreddit').value.trim().toLowerCase().replace(/^\/?r\//, '');
  void runBackupAction(button, async () => {
    await send('spd-profile-continue', {
      id: backupElement('continuation-profile').value,
      subreddit,
      days: Number(backupElement('continuation-days').value)
    });
    resumeDialog.close();
    resumeFeedback.textContent = 'Scanning r/' + subreddit + ' for the selected profile.';
    await refresh();
  }, backupElement('resume-dialog-status'));
});
