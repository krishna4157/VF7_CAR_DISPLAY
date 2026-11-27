import { VehicleScene } from './model.js';

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const state = { frunk: false, trunk: false, frontLeft: false, frontRight: false, rearLeft: false, rearRight: false, lock: false, lights: false, charge: false };
const partLabels = { frunk: 'Frunk', trunk: 'Trunk', frontLeft: 'Driver door', frontRight: 'Passenger door', rearLeft: 'Driver rear door', rearRight: 'Passenger rear door', lock: 'Vehicle', lights: 'Lights', charge: 'Charge port' };
const paintNames = { silver: 'Lunar Silver', white: 'Pearl White', black: 'Jet Black', blue: 'Deep Ocean Blue', red: 'Crimson Red', green: 'Sage Green' };
let vehicle;
let toastTimer;

function toast(message) {
  const element = $('#toast');
  element.querySelector('span').textContent = message;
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
      else if (part === 'lights') small.textContent = active ? 'On' : 'Auto';
      else small.textContent = active ? 'Open' : 'Closed';
    }
    if (button.classList.contains('door-row')) button.querySelector('span:last-child').textContent = active ? 'Open' : 'Closed';
    if (button.classList.contains('primary-button') && part === 'charge') button.querySelector('span').textContent = active ? 'Close charge port' : 'Open charge port';
    if (button.classList.contains('primary-button') && part === 'lock') button.querySelector('span').textContent = active ? 'Unlock vehicle' : 'Lock vehicle';
  });
  const frunk = $('#hotspot-frunk span');
  const trunk = $('#hotspot-trunk span');
  if (frunk) frunk.textContent = state.frunk ? 'Close Frunk' : 'Open Frunk';
  if (trunk) trunk.textContent = state.trunk ? 'Close Trunk' : 'Open Trunk';
  $('#lock-summary').textContent = state.lock ? 'Locked' : 'Unlocked';
}

function handlePart(part) {
  if (!vehicle) return;
  if (state.lock && !['lock', 'lights', 'charge'].includes(part)) {
    toast('Unlock the vehicle to open a door');
    return;
  }
  state[part] = vehicle.togglePart(part);
  updateControls();
  const open = state[part];
  if (part === 'lock') toast(open ? 'Vehicle locked' : 'Vehicle unlocked');
  else if (part === 'lights') toast(open ? 'Lights on' : 'Lights set to auto');
  else toast(`${partLabels[part]} ${open ? 'opened' : 'closed'}`);
}

$$('[data-part]').forEach(button => button.addEventListener('click', () => handlePart(button.dataset.part)));
$('#scene').addEventListener('vehicle-part', event => handlePart(event.detail));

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
  $('#paint-name').textContent = paintNames[color];
  toast(`${paintNames[color]} selected`);
}));

$$('[data-camera]').forEach(button => button.addEventListener('click', () => {
  const preset = button.dataset.camera;
  vehicle?.setCamera(preset);
  $$('.view-tools [data-camera]').forEach(tool => tool.classList.toggle('active', tool.dataset.camera === preset || (preset === 'reset' && tool.dataset.camera === 'hero')));
  if (preset === 'reset') toast('View reset');
}));

$('#auto-rotate').addEventListener('click', event => {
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
  if (button.id === 'child-lock' && enabled) {
    vehicle?.setPart('rearLeft', false);
    vehicle?.setPart('rearRight', false);
    state.rearLeft = state.rearRight = false;
    updateControls();
  }
}));

const temperatures = { left: 21, right: 21 };
$$('[data-temp]').forEach(button => button.addEventListener('click', () => {
  const [side, direction] = button.dataset.temp.split('-');
  temperatures[side] = Math.max(16, Math.min(28, temperatures[side] + (direction === 'up' ? 0.5 : -0.5)));
  $(`#${side}-temp`).textContent = `${temperatures[side].toFixed(1)}°`;
}));
['ac-button', 'front-defrost', 'rear-defrost'].forEach(id => $(`#${id}`).addEventListener('click', event => {
  const button = event.currentTarget;
  const active = button.getAttribute('aria-pressed') !== 'true';
  button.setAttribute('aria-pressed', String(active));
  button.classList.toggle('active', active);
}));

$('#charge-limit').addEventListener('input', event => $('#charge-limit-value').textContent = `${event.target.value}%`);
let brightness = 1.12;
$('#display-button').addEventListener('click', () => {
  brightness = brightness > 1.1 ? 0.78 : brightness < 0.9 ? 1.35 : 1.12;
  if (vehicle) vehicle.renderer.toneMappingExposure = brightness;
  toast(brightness < 0.9 ? 'Display dimmed' : brightness > 1.2 ? 'Display bright' : 'Display brightness normal');
});

function updateClock() {
  $('#clock').textContent = new Intl.DateTimeFormat('en', { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());
}
updateClock();
setInterval(updateClock, 30000);

async function start() {
  try {
    vehicle = new VehicleScene($('#scene'), progress => {
      $('#loading-progress').style.width = `${Math.round(progress * 100)}%`;
      if (progress > 0.85) $('#loading-detail').textContent = 'Preparing interactive controls';
    });
    window.vehicleScene = vehicle;
    await vehicle.load();
    updateControls();
    document.body.dataset.ready = 'true';
    $('#loading').classList.add('loaded');
  } catch (error) {
    console.error('Unable to initialize vehicle:', error);
    $('#loading-detail').textContent = 'The vehicle could not load. Refresh to try again.';
    $('#loading-progress').style.background = '#d57575';
    document.body.dataset.ready = 'error';
  }
}
start();
