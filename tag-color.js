'use strict';

function initializeTagColorPicker({onApply, onPreview}) {
  const dialog = profileElement('tag-color-dialog');
  const swatch = profileElement('profile-color');
  const wheel = profileElement('tag-color-wheel');
  const marker = profileElement('tag-color-marker');
  const hex = profileElement('profile-hex');
  const hue = profileElement('tag-hue');
  const saturation = profileElement('tag-saturation');
  const brightness = profileElement('tag-brightness');
  let color = '#d9f5ec';
  let pointer;

  function setColor(value) {
    color = value;
    swatch.textContent = value;
    swatch.style.borderInlineStartColor = value;
    onApply(value);
    if (dialog.open) dialog.close();
  }

  function decode(value) {
    const [r, g, b] = value.slice(1).match(/../g).map(channel => parseInt(channel, 16) / 255);
    const max = Math.max(r, g, b);
    const delta = max - Math.min(r, g, b);
    let sector = 0;
    if (delta) {
      if (max === r) sector = (g - b) / delta;
      else if (max === g) sector = 2 + (b - r) / delta;
      else sector = 4 + (r - g) / delta;
    }
    hue.value = Math.round((sector * 60 + 360) % 360) % 360;
    saturation.value = max ? Math.round(100 * delta / max) : 0;
    brightness.value = Math.round(100 * max);
    moveMarker();
  }

  function moveMarker() {
    const angle = Number(hue.value) * Math.PI / 180;
    const radius = Number(saturation.value) / 2;
    marker.style.left = 50 + radius * Math.sin(angle) + '%';
    marker.style.top = 50 - radius * Math.cos(angle) + '%';
  }

  function updateHex() {
    const h = Number(hue.value) / 60;
    const s = Number(saturation.value) / 100;
    const v = Number(brightness.value) / 100;
    const channel = offset => {
      const k = (offset + h) % 6;
      const component = v * (1 - s * Math.max(0, Math.min(k, 4 - k, 1)));
      return Math.round(component * 255).toString(16).padStart(2, '0');
    };
    hex.value = '#' + [5, 3, 1].map(channel).join('');
    onPreview(hex.value);
    moveMarker();
  }

  function pick(event) {
    const box = wheel.getBoundingClientRect();
    const x = event.clientX - box.left - box.width / 2;
    const y = event.clientY - box.top - box.height / 2;
    hue.value = Math.round((Math.atan2(x, -y) * 180 / Math.PI + 360) % 360) % 360;
    saturation.value = Math.round(Math.min(100, Math.hypot(x, y) * 200 / box.width));
    if (Number(brightness.value) === 0) brightness.value = 100;
    updateHex();
  }

  swatch.addEventListener('click', () => {
    hex.value = color;
    decode(color);
    onPreview(color);
    dialog.showModal();
  });
  wheel.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return;
    pointer = event.pointerId;
    wheel.setPointerCapture(pointer);
    pick(event);
  });
  wheel.addEventListener('pointermove', event => {
    if (pointer === event.pointerId) pick(event);
  });
  wheel.addEventListener('lostpointercapture', () => { pointer = undefined; });
  for (const slider of [hue, saturation, brightness]) slider.addEventListener('input', updateHex);
  hex.addEventListener('input', () => {
    const cleaned = hex.value.replace(/^#/, '');
    if (/^[a-f0-9]{6}$/i.test(cleaned)) {
      decode('#' + cleaned);
      onPreview('#' + cleaned);
    }
  });
  profileElement('tag-color-form').addEventListener('submit', event => {
    event.preventDefault();
    setColor('#' + hex.value.replace(/^#/, '').toLowerCase());
  });
  profileElement('tag-color-cancel').addEventListener('click', () => dialog.close());
  return {setColor, get color() { return color; }};
}
