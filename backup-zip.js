'use strict';

const BACKUP_ENTRY = new TextEncoder().encode('reddit-spd-backup.json');
const BACKUP_LIMIT = 32 * 1024 * 1024;

const backupCrcTable = Uint32Array.from({length: 256}, (_, byte) => {
  let crc = byte;
  for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  return crc;
});

function backupCrc32(bytes) {
  let crc = -1;
  for (const byte of bytes) crc = (crc >>> 8) ^ backupCrcTable[(crc ^ byte) & 255];
  return (crc ^ -1) >>> 0;
}

// SPD ZIPs contain one uncompressed JSON entry and no optional records.
function makeBackupZip(data) {
  const payload = new TextEncoder().encode(JSON.stringify(data));
  if (payload.length > BACKUP_LIMIT) throw Error('Backup exceeds the 32 MiB size limit.');
  const nameLength = BACKUP_ENTRY.length;
  const start = 30 + nameLength;
  const central = start + payload.length;
  const end = central + 46 + nameLength;
  const zip = new Uint8Array(end + 22);
  const view = new DataView(zip.buffer);
  const u16 = (offset, value) => view.setUint16(offset, value, true);
  const u32 = (offset, value) => view.setUint32(offset, value, true);
  const crc = backupCrc32(payload);
  u32(0, 0x04034b50);
  u16(4, 20);
  u16(12, 33);
  u32(14, crc);
  u32(18, payload.length);
  u32(22, payload.length);
  u16(26, nameLength);
  zip.set(BACKUP_ENTRY, 30);
  zip.set(payload, start);
  u32(central, 0x02014b50);
  u16(central + 4, 20);
  u16(central + 6, 20);
  u16(central + 14, 33);
  u32(central + 16, crc);
  u32(central + 20, payload.length);
  u32(central + 24, payload.length);
  u16(central + 28, nameLength);
  zip.set(BACKUP_ENTRY, central + 46);
  u32(end, 0x06054b50);
  u16(end + 8, 1);
  u16(end + 10, 1);
  u32(end + 12, end - central);
  u32(end + 16, central);
  return zip;
}

async function readBackupZip(file) {
  const overhead = 98 + 2 * BACKUP_ENTRY.length;
  if (file.size < overhead || file.size > BACKUP_LIMIT + overhead) throw Error('Invalid SPD backup size.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const size = view.getUint32(18, true);
  if (size !== bytes.length - overhead) throw Error('Invalid SPD backup ZIP.');
  const start = 30 + BACKUP_ENTRY.length;
  let data;
  try {
    data = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes.subarray(start, start + size)));
  } catch {
    throw Error('Invalid SPD backup data.');
  }
  const canonical = makeBackupZip(data);
  if (canonical.length !== bytes.length || !canonical.every((byte, index) => byte === bytes[index])) {
    throw Error('The ZIP does not match the SPD backup format or is damaged.');
  }
  return data;
}
