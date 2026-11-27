import { VehicleScene } from './model.js';

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const state = { frunk: false, lock: false, lights: false, charge: false, moving: true };
const partLabels = { frunk: 'Frunk', lock: 'Vehicle', lights: 'Lights', charge: 'Charge port', moving: 'Wheel Motion' };
const paintNames = { silver: 'Lunar Silver', white: 'Pearl White', black: 'Jet Black', blue: 'Deep Ocean Blue', red: 'Crimson Red', green: 'Sage Green' };
let vehicle;
let toastTimer;
let hourlyLightTimer;
let manualLightOverride = false;
let lastScheduledLightsOn = null;

function isNightLightWindow(date = new Date()) {
  const hour = date.getHours();
  return hour >= 18 || hour < 5;
}

function syncAutoLights(force = false) {
  if (!vehicle) return;
  const shouldBeOn = isNightLightWindow();
  const periodChanged = lastScheduledLightsOn !== null && shouldBeOn !== lastScheduledLightsOn;

  if (force || periodChanged || !manualLightOverride) {
    if (periodChanged) manualLightOverride = false;
    state.lights = vehicle.setLights(shouldBeOn);
    updateControls();
  }
  lastScheduledLightsOn = shouldBeOn;
}

function scheduleHourlyLightCheck() {
  clearTimeout(hourlyLightTimer);
  const now = new Date();
  const msUntilNextHour =
    (60 - now.getMinutes()) * 60 * 1000 -
    now.getSeconds() * 1000 -
    now.getMilliseconds() +
    500;

  hourlyLightTimer = setTimeout(() => {
    syncAutoLights(false);
    scheduleHourlyLightCheck();
  }, Math.max(1000, msUntilNextHour));
}

function toast(message) {
  const element = $('#toast');
  if (!element) return;
  const span = element.querySelector('span');
  if (span) span.textContent = message;
  element.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => element.classList.remove('show'), 2200);
}

function updateControls() {
  $$('[data-part]').forEach(button => {
    const part = button.dataset.part;
    const active = Boolean(state[part]);
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));

    if (part === 'lock') {
      button.setAttribute('aria-label', active ? 'Unlock vehicle' : 'Lock vehicle');
      button.querySelectorAll('use').forEach(use => use.setAttribute('href', active ? '#i-lock' : '#i-unlock'));
    }

    const small = button.querySelector('small');
    if (small) {
      if (part === 'lock') small.textContent = active ? 'Locked' : 'Unlocked';
      else if (part === 'lights') small.textContent = active ? 'On' : 'Off';
      else if (part === 'moving') small.textContent = active ? 'On' : 'Off';
      else small.textContent = active ? 'Open' : 'Closed';
    }

    if (part === 'moving') {
      const label = button.querySelector('.moving-label');
      if (label) label.textContent = active ? 'Moving On' : 'Moving Off';
    }

    if (button.classList.contains('primary-button') && part === 'charge') {
      const span = button.querySelector('span');
      if (span) span.textContent = active ? 'Close charge port' : 'Open charge port';
    }
    if (button.classList.contains('primary-button') && part === 'lock') {
      const span = button.querySelector('span');
      if (span) span.textContent = active ? 'Unlock vehicle' : 'Lock vehicle';
    }
  });

  const frunk = $('#hotspot-frunk span');
  if (frunk) frunk.textContent = state.frunk ? 'Close Frunk' : 'Open Frunk';
  const lockSummary = $('#lock-summary');
  if (lockSummary) lockSummary.textContent = state.lock ? 'Locked' : 'Unlocked';
}

function handlePart(part) {
  if (!vehicle) return;
  if (part === 'lights') {
    manualLightOverride = true;
  }
  state[part] = vehicle.togglePart(part);
  updateControls();
  const open = state[part];
  if (part === 'moving') toast(open ? 'Moving On' : 'Moving Off');
  else if (part === 'lock') toast(open ? 'Vehicle locked' : 'Vehicle unlocked');
  else if (part === 'lights') toast(open ? 'Lights on' : 'Lights off');
  else toast(`${partLabels[part]} ${open ? 'opened' : 'closed'}`);
}

$$('[data-part]').forEach(button => button.addEventListener('click', () => handlePart(button.dataset.part)));
$('#scene')?.addEventListener('vehicle-part', event => handlePart(event.detail));

function selectTab(tab) {
  $$('.panel-tab').forEach(button => {
    const active = button.dataset.tab === tab;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', String(active));
  });
  $$('.tab-page').forEach(page => page.classList.toggle('active', page.dataset.page === tab));
}
$$('[data-tab]').forEach(button => button.addEventListener('click', () => selectTab(button.dataset.tab)));
$$('[data-tab-target]').forEach(button => button.addEventListener('click', () => selectTab(button.dataset.tabTarget)));

$$('[data-color]').forEach(button => button.addEventListener('click', () => {
  const color = button.dataset.color;
  vehicle?.setPaint(color);
  $$('[data-color]').forEach(swatch => {
    const selected = swatch === button;
    swatch.classList.toggle('selected', selected);
    swatch.setAttribute('aria-pressed', String(selected));
  });
  const paintName = $('#paint-name');
  if (paintName) paintName.textContent = paintNames[color];
  toast(`${paintNames[color]} selected`);
}));

$$('[data-camera]').forEach(button => button.addEventListener('click', () => {
  const preset = button.dataset.camera;
  vehicle?.setCamera(preset);
  $$('.view-tools [data-camera]').forEach(tool => tool.classList.toggle('active', tool.dataset.camera === preset || (preset === 'reset' && tool.dataset.camera === 'hero')));
  if (preset === 'reset') toast('View reset');
}));

$('#auto-rotate')?.addEventListener('click', event => {
  const button = event.currentTarget;
  const enabled = button.getAttribute('aria-pressed') !== 'true';
  button.setAttribute('aria-pressed', String(enabled));
  button.classList.toggle('active', enabled);
  vehicle?.setAutoRotate(enabled);
  toast(enabled ? 'Auto rotate on' : 'Auto rotate off');
});

$$('.switch').forEach(button => button.addEventListener('click', () => {
  const enabled = button.getAttribute('aria-checked') !== 'true';
  button.setAttribute('aria-checked', String(enabled));
  button.classList.toggle('on', enabled);
  const label = button.getAttribute('aria-label');
  toast(`${label} ${enabled ? 'on' : 'off'}`);
}));

const temperatures = { left: 21, right: 21 };
$$('[data-temp]').forEach(button => button.addEventListener('click', () => {
  const [side, direction] = button.dataset.temp.split('-');
  temperatures[side] = Math.max(16, Math.min(28, temperatures[side] + (direction === 'up' ? 0.5 : -0.5)));
  const el = $(`#${side}-temp`);
  if (el) el.textContent = `${temperatures[side].toFixed(1)}°`;
}));
['ac-button', 'front-defrost', 'rear-defrost'].forEach(id => $(`#${id}`)?.addEventListener('click', event => {
  const button = event.currentTarget;
  const active = button.getAttribute('aria-pressed') !== 'true';
  button.setAttribute('aria-pressed', String(active));
  button.classList.toggle('active', active);
}));

$('#charge-limit')?.addEventListener('input', event => {
  const el = $('#charge-limit-value');
  if (el) el.textContent = `${event.target.value}%`;
});
let brightness = 1.12;
$('#display-button')?.addEventListener('click', () => {
  brightness = brightness > 1.1 ? 0.78 : brightness < 0.9 ? 1.35 : 1.12;
  if (vehicle) vehicle.renderer.toneMappingExposure = brightness;
  toast(brightness < 0.9 ? 'Display dimmed' : brightness > 1.2 ? 'Display bright' : 'Display brightness normal');
});

function updateClock() {
  const el = $('#clock');
  if (el) el.textContent = new Intl.DateTimeFormat('en', { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());
}
if ($('#clock')) {
  updateClock();
  setInterval(updateClock, 30000);
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    syncAutoLights(false);
    scheduleHourlyLightCheck();
  }
});

async function start() {
  try {
    vehicle = new VehicleScene($('#scene'), progress => {
      const bar = $('#loading-progress');
      if (bar) bar.style.width = `${Math.round(progress * 100)}%`;
      const detail = $('#loading-detail');
      if (progress > 0.85 && detail) detail.textContent = 'Preparing interactive controls';
    });
    window.vehicleScene = vehicle;
    await vehicle.load();

    // Default behaviors: wheel rotation ON, lights ON from 6:00 PM to 5:00 AM
    state.moving = vehicle.setMoving(true);
    syncAutoLights(true);
    scheduleHourlyLightCheck();

    updateControls();
    document.body.dataset.ready = 'true';
    $('#loading')?.classList.add('loaded');
  } catch (error) {
    console.error('Unable to initialize vehicle:', error);
    const detail = $('#loading-detail');
    if (detail) detail.textContent = 'The vehicle could not load. Refresh to try again.';
    const bar = $('#loading-progress');
    if (bar) bar.style.background = '#d57575';
    document.body.dataset.ready = 'error';
  }
}
start();
