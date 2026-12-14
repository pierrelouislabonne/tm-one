'use strict';
const $ = (id) => document.getElementById(id);
const tm = window.tmOne;
const HERE = tm.platform === 'darwin' ? 'this Mac' : 'this computer';
document.documentElement.dataset.platform = tm.platform || '';

let busy = null;     // the tool being connected or disconnected
let current = null;  // the last status from the app

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined) continue;
    if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k in node) node[k] = v;
    else node.setAttribute(k, v);
  }
  for (const c of children) if (c != null) node.append(c);
  return node;
}

/** `text` with each version (0.5.1) in a tag: a firmware or the app's version, wherever it shows. */
const VERSION = /(\d+\.\d+\.\d+)/;
function tagged(text) {
  return String(text).split(VERSION).filter(Boolean)
    .map((part) => (VERSION.test(part) ? el('span', { className: 'tag', textContent: part }) : part));
}
/** Sets `node`'s text, its versions in tags. */
function setTagged(node, text) {
  node.replaceChildren(...tagged(text));
}

const SVG = 'http://www.w3.org/2000/svg';
/** A stroke icon, 16 × 16 unless said. */
function icon(d, size = 16) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', d);
  svg.append(path);
  return svg;
}
const ICONS = {
  more: 'M3.5 8h0 M8 8h0 M12.5 8h0',
  go: 'M6 4.5h5.5V10 M11.5 4.5 4.5 11.5',
  terminal: 'M3.5 2.75h9a1.75 1.75 0 0 1 1.75 1.75v7a1.75 1.75 0 0 1-1.75 1.75h-9a1.75 1.75 0 0 1-1.75-1.75v-7A1.75 1.75 0 0 1 3.5 2.75Z M5 6.25 6.75 8 5 9.75 M8.75 10h2.5',
  cube: 'M8 1.75 13.75 5v6L8 14.25 2.25 11V5Z M2.25 5 8 8.25 13.75 5 M8 8.25v6',
};

/**
 * Drawings from the design (Icon / Gear, Icon / Sound, Icon / Agent), as it exports them: paths,
 * each with its own place; `line` ones are stroked, the others filled, in the colour of the text.
 */
const DRAWINGS = {
  magnet: [15, [
    { 'fill-rule': 'evenodd', 'clip-rule': 'evenodd', d: 'M10.3285 1.13607C10.1332 0.940809 9.81662 0.940808 9.62136 1.13607C9.42609 1.33133 9.42609 1.64792 9.62136 1.84318L10.2744 2.49619L5.42563 6.13274L4.31805 5.02516C4.12279 4.8299 3.80621 4.8299 3.61095 5.02516C3.41569 5.22042 3.41569 5.537 3.61095 5.73226L5.02516 7.14648L6.08582 8.20714L2.81545 11.4775C2.62019 11.6728 2.62019 11.9894 2.81545 12.1846C3.01072 12.3799 3.3273 12.3799 3.52256 12.1846L6.79293 8.91425L7.85359 9.97491L9.2678 11.3891C9.46306 11.5844 9.77965 11.5844 9.97491 11.3891C10.1702 11.1939 10.1702 10.8773 9.97491 10.682L8.86733 9.57443L12.5039 4.7257L13.1569 5.37871C13.3522 5.57397 13.6687 5.57397 13.864 5.37871C14.0593 5.18345 14.0593 4.86687 13.864 4.6716L12.8033 3.61094L11.3891 2.19673L10.3285 1.13607ZM6.13992 6.84702L10.9887 3.21047L11.7896 4.01142L8.15305 8.86015L6.13992 6.84702Z' },
  ]],
  gear: [14, [
    { line: true, transform: 'translate(.48 .48)', d: 'M11.34 5.19L13.04 5.53L13.04 7.51L11.34 7.85L10.87 8.98L11.84 10.43L10.43 11.84L8.98 10.87L7.85 11.34L7.51 13.04L5.53 13.04L5.19 11.34L4.06 10.87L2.61 11.84L1.2 10.43L2.17 8.98L1.7 7.85L0 7.51L0 5.53L1.7 5.19L2.17 4.06L1.2 2.61L2.61 1.2L4.06 2.17L5.19 1.7L5.53 0L7.51 0L7.85 1.7L8.98 2.17L10.43 1.2L11.84 2.61L10.87 4.06L11.34 5.19Z' },
    { line: true, transform: 'translate(4.9 4.9)', d: 'M3.6 2.1C3.6 2.928 2.928 3.6 2.1 3.6C1.272 3.6 0.6 2.928 0.6 2.1C0.6 1.272 1.272 0.6 2.1 0.6C2.928 0.6 3.6 1.272 3.6 2.1' },
  ]],
  soundOn: [15, [{ transform: 'translate(0 1)', d: 'M7.47 0.051C7.641 0.135 7.75 0.309 7.75 0.5L7.75 12.5C7.75 12.691 7.641 12.865 7.47 12.949C7.298 13.033 7.094 13.012 6.943 12.895L3.221 10L1.5 10C0.672 10 0 9.328 0 8.5L0 4.5C0 3.672 0.672 3 1.5 3L3.221 3L6.943 0.105C7.094 -0.012 7.298 -0.033 7.47 0.051ZM6.75 1.522L3.7 3.895C3.612 3.963 3.504 4 3.393 4L1.5 4C1.224 4 1 4.224 1 4.5L1 8.5C1 8.776 1.224 9 1.5 9L3.393 9C3.504 9 3.612 9.037 3.7 9.105L6.75 11.478L6.75 1.522ZM10.278 2.848C10.462 2.726 10.711 2.776 10.833 2.959C12.256 5.098 12.256 7.902 10.833 10.04C10.711 10.224 10.462 10.274 10.278 10.152C10.094 10.03 10.045 9.781 10.167 9.597C11.411 7.727 11.411 5.273 10.167 3.403C10.045 3.219 10.094 2.97 10.278 2.848ZM12.679 0.43C12.536 0.262 12.283 0.241 12.115 0.384C11.946 0.527 11.925 0.779 12.068 0.948C14.777 4.145 14.777 8.855 12.068 12.052C11.925 12.221 11.946 12.473 12.115 12.616C12.283 12.759 12.536 12.738 12.679 12.57C15.641 9.074 15.641 3.926 12.679 0.43Z' }]],
  soundOff: [15, [{ transform: 'translate(0 1)', d: 'M7.724 0.053C7.893 0.137 8 0.311 8 0.5L8 12.5C8 12.689 7.893 12.863 7.724 12.947C7.554 13.032 7.352 13.014 7.2 12.9L3.333 10L1.5 10C0.672 10 0 9.328 0 8.5L0 4.5C0 3.672 0.672 3 1.5 3L3.333 3L7.2 0.1C7.352 -0.014 7.554 -0.032 7.724 0.053ZM7 1.5L3.8 3.9C3.713 3.965 3.608 4 3.5 4L1.5 4C1.224 4 1 4.224 1 4.5L1 8.5C1 8.776 1.224 9 1.5 9L3.5 9C3.608 9 3.713 9.035 3.8 9.1L7 11.5L7 1.5ZM14.854 4.146C15.049 4.342 15.049 4.658 14.854 4.854L13.207 6.5L14.854 8.146C15.049 8.342 15.049 8.658 14.854 8.854C14.658 9.049 14.342 9.049 14.146 8.854L12.5 7.207L10.854 8.854C10.658 9.049 10.342 9.049 10.146 8.854C9.951 8.658 9.951 8.342 10.146 8.146L11.793 6.5L10.146 4.854C9.951 4.658 9.951 4.342 10.146 4.146C10.342 3.951 10.658 3.951 10.854 4.146L12.5 5.793L14.146 4.146C14.342 3.951 14.658 3.951 14.854 4.146Z' }]],
  // Any other tool: the design's little robot (Agent=Generic).
  other: [14, [
    { transform: 'translate(6.4 .5)', d: 'M0.6 0C0.931 0 1.2 0.269 1.2 0.6L1.2 2.4C1.2 2.731 0.931 3 0.6 3C0.269 3 0 2.731 0 2.4L0 0.6C0 0.269 0.269 0 0.6 0Z' },
    { transform: 'translate(5.75 0)', d: 'M2.5 1.25C2.5 1.94 1.94 2.5 1.25 2.5C0.56 2.5 0 1.94 0 1.25C0 0.56 0.56 0 1.25 0C1.94 0 2.5 0.56 2.5 1.25Z' },
    { line: true, transform: 'translate(1.5 4)', d: 'M2.8 0L8.2 0C9.746 0 11 1.254 11 2.8L11 5.7C11 7.246 9.746 8.5 8.2 8.5L2.8 8.5C1.254 8.5 0 7.246 0 5.7L0 2.8C0 1.254 1.254 0 2.8 0Z' },
    { transform: 'translate(4.2 7.2)', d: 'M1.9 0.95C1.9 1.475 1.475 1.9 0.95 1.9C0.425 1.9 0 1.475 0 0.95C0 0.425 0.425 0 0.95 0C1.475 0 1.9 0.425 1.9 0.95Z' },
    { transform: 'translate(7.9 7.2)', d: 'M1.9 0.95C1.9 1.475 1.475 1.9 0.95 1.9C0.425 1.9 0 1.475 0 0.95C0 0.425 0.425 0 0.95 0C1.475 0 1.9 0.425 1.9 0.95Z' },
  ]],
  // Agents the design already draws, for tools that report themselves by these names.
  gemini: [14, [{ transform: 'translate(.583 .585)', fill: 'url(#geminiGradient)', d: 'M11.443 5.735C10.474 5.323 9.593 4.729 8.847 3.985C7.809 2.944 7.068 1.645 6.701 0.221C6.668 0.091 6.551 0 6.417 0C6.283 0 6.166 0.091 6.133 0.221C5.766 1.645 5.025 2.944 3.987 3.985C3.241 4.729 2.36 5.323 1.391 5.735C1.012 5.899 0.622 6.03 0.223 6.131C0.092 6.163 0 6.28 0 6.415C0 6.55 0.092 6.667 0.223 6.7C0.622 6.8 1.01 6.931 1.391 7.095C2.36 7.507 3.241 8.101 3.987 8.845C5.025 9.886 5.766 11.185 6.133 12.609C6.165 12.74 6.282 12.832 6.417 12.832C6.552 12.832 6.669 12.74 6.701 12.609C6.802 12.21 6.933 11.821 7.096 11.441C7.509 10.472 8.103 9.591 8.847 8.845C9.888 7.807 11.187 7.066 12.611 6.7C12.741 6.667 12.832 6.549 12.832 6.415C12.832 6.281 12.741 6.164 12.611 6.131C12.212 6.03 11.821 5.898 11.443 5.735Z' }]],
  mistral: [14, [
    { transform: 'translate(2 1.983)', fill: '#FFD700', d: 'M0 0L2 0L2 2L0 2ZM8 0L10 0L10 2L8 2Z' },
    { transform: 'translate(2 3.983)', fill: '#FFAF00', d: 'M0 0L4 0L4 2L0 2ZM6 0L10 0L10 2L6 2Z' },
    { transform: 'translate(2 5.984)', fill: '#FF8205', d: 'M0 0L10 0L10 2L0 2Z' },
    { transform: 'translate(2 7.983)', fill: '#FA500F', d: 'M0 0L2 0L2 2L0 2ZM4 0L6 0L6 2L4 2ZM8 0L10 0L10 2L8 2Z' },
    { transform: 'translate(0 9.983)', fill: '#E10500', d: 'M0 0L6 0L6 2L0 2ZM8 0L14 0L14 2L8 2Z' },
  ]],
};
function drawing(name, className = '') {
  const [size, parts] = DRAWINGS[name];
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', `drawing ${className}`.trim());
  for (const { line, fill, ...attrs } of parts) {
    const path = document.createElementNS(SVG, 'path');
    for (const [k, v] of Object.entries(attrs)) path.setAttribute(k, v);
    if (fill) path.style.fill = fill;  // a colour of its own, over the text's
    if (line) path.setAttribute('class', 'line');
    svg.append(path);
  }
  return svg;
}
// The tags on the cube on screen: 12 × 12, from the design.
const LINK_ICONS = {
  usb: 'M6 1.5v9 M4.5 3 6 1.5 7.5 3 M6 7.5 3 5.5V4 M6 6l3-1.5v-1',
  bluetooth: 'M3.5 3.5 8.5 8 6 10.5v-9L8.5 4l-5 4.5',
};

/** The agents' marks on a session card, 14 × 14, from the design (Icon / Agent): filled shapes. */
const AGENT_MARKS = {
  claude: 'M2.75 9.31L5.5 7.76L5.55 7.63L5.5 7.55L5.37 7.55L4.91 7.53L3.33 7.48L1.97 7.43L0.65 7.36L0.31 7.29L0 6.87L0.03 6.67L0.31 6.48L0.71 6.52L1.6 6.58L2.93 6.67L3.89 6.73L5.32 6.87L5.55 6.87L5.58 6.78L5.5 6.73L5.44 6.67L4.07 5.74L2.58 4.75L1.8 4.19L1.37 3.9L1.16 3.63L1.07 3.04L1.45 2.62L1.97 2.66L2.1 2.69L2.62 3.09L3.73 3.95L5.19 5.02L5.4 5.2L5.48 5.14L5.49 5.1L5.4 4.94L4.61 3.51L3.76 2.06L3.39 1.46L3.29 1.09C3.25 0.96 3.23 0.81 3.23 0.67L3.67 0.08L3.91 0L4.49 0.08L4.73 0.29L5.09 1.12L5.68 2.42L6.59 4.18L6.85 4.71L6.99 5.19L7.05 5.34L7.14 5.34L7.14 5.26L7.21 4.26L7.35 3.04L7.49 1.47L7.53 1.02L7.75 0.49L8.19 0.21L8.53 0.37L8.81 0.77L8.77 1.03L8.6 2.11L8.28 3.8L8.06 4.93L8.19 4.93L8.33 4.79L8.9 4.03L9.87 2.83L10.29 2.35L10.79 1.82L11.11 1.57L11.71 1.57L12.15 2.23L11.96 2.91L11.33 3.69L10.82 4.36L10.08 5.35L9.62 6.14L9.67 6.21L9.77 6.2L11.44 5.84L12.34 5.68L13.41 5.5L13.9 5.72L13.95 5.95L13.76 6.42L12.61 6.71L11.27 6.98L9.26 7.45L9.24 7.47L9.27 7.5L10.17 7.59L10.55 7.61L11.5 7.61L13.26 7.74L13.72 8.05L14 8.42L13.95 8.7L13.25 9.06L12.29 8.84L10.05 8.31L9.29 8.11L9.18 8.11L9.18 8.18L9.82 8.8L10.99 9.86L12.45 11.22L12.53 11.55L12.34 11.82L12.14 11.79L10.86 10.82L10.36 10.39L9.24 9.44L9.16 9.44L9.16 9.54L9.42 9.92L10.79 11.97L10.86 12.6L10.76 12.81L10.41 12.93L10.02 12.86L9.21 11.74L8.39 10.48L7.72 9.34L7.64 9.39L7.25 13.62L7.06 13.84L6.64 14L6.28 13.73L6.1 13.3L6.28 12.43L6.51 11.31L6.69 10.42L6.86 9.31L6.96 8.94L6.95 8.92L6.87 8.93L6.04 10.08L4.76 11.79L3.76 12.87L3.52 12.97L3.1 12.75L3.14 12.36L3.37 12.02L4.76 10.25L5.6 9.15L6.15 8.52L6.14 8.43L6.11 8.43L2.41 10.83L1.75 10.91L1.47 10.65L1.5 10.21L1.64 10.07L2.75 9.3L2.75 9.31Z',
  codex: 'M5.37 5.05L5.37 3.73C5.37 3.62 5.41 3.54 5.51 3.48L8.16 1.96C8.52 1.75 8.95 1.65 9.39 1.65C11.06 1.65 12.11 2.94 12.11 4.31C12.11 4.41 12.11 4.52 12.1 4.63L9.35 3.02C9.2 2.93 9 2.93 8.85 3.02L5.37 5.05ZM11.56 10.18L11.56 7.03C11.56 6.84 11.47 6.7 11.31 6.61L7.83 4.58L8.96 3.93C9.05 3.87 9.16 3.87 9.24 3.93L11.89 5.45C12.65 5.9 13.17 6.84 13.17 7.76C13.17 8.81 12.54 9.78 11.56 10.18L11.56 10.18ZM4.55 7.41L3.41 6.74C3.32 6.69 3.27 6.61 3.27 6.49L3.27 3.44C3.27 1.96 4.41 0.83 5.95 0.83C6.54 0.83 7.08 1.03 7.53 1.37L4.8 2.96C4.63 3.05 4.55 3.19 4.55 3.39L4.55 7.41L4.55 7.41ZM7 8.82L5.37 7.91L5.37 5.97L7 5.05L8.63 5.97L8.63 7.91L7 8.82ZM8.05 13.04C7.46 13.04 6.92 12.85 6.47 12.5L9.2 10.92C9.37 10.82 9.45 10.68 9.45 10.49L9.45 6.47L10.6 7.13C10.7 7.19 10.74 7.27 10.74 7.38L10.74 10.43C10.74 11.92 9.59 13.04 8.05 13.04L8.05 13.04ZM4.76 9.95L2.11 8.42C1.35 7.98 0.83 7.03 0.83 6.12C0.83 5.05 1.47 4.09 2.46 3.69L2.46 6.85C2.46 7.05 2.54 7.19 2.71 7.28L6.17 9.3L5.04 9.95C4.95 10 4.84 10 4.76 9.95ZM4.61 12.22C3.04 12.22 1.89 11.04 1.89 9.59C1.89 9.48 1.9 9.37 1.91 9.26L4.65 10.84C4.81 10.93 4.98 10.93 5.15 10.84L8.63 8.82L8.63 10.14C8.63 10.25 8.59 10.34 8.49 10.39L5.84 11.92C5.48 12.13 5.05 12.22 4.61 12.22ZM8.05 13.87C9.7 13.87 11.12 12.72 11.45 11.1C13 10.7 14 9.24 14 7.76C14 6.78 13.58 5.84 12.83 5.16C12.9 4.87 12.95 4.58 12.95 4.29C12.95 2.3 11.34 0.82 9.48 0.82C9.1 0.82 8.74 0.87 8.38 1C7.73 0.36 6.86 0 5.95 0C4.3 0 2.88 1.16 2.55 2.77C1 3.18 0 4.63 0 6.12C0 7.09 0.42 8.03 1.17 8.71C1.1 9.01 1.05 9.3 1.05 9.59C1.05 11.57 2.66 13.06 4.52 13.06C4.9 13.06 5.26 13 5.62 12.88C6.27 13.51 7.14 13.87 8.05 13.88L8.05 13.87Z',
};
function agentMark(agent) {
  if (agent === 'gemini' || agent === 'mistral') return drawing(agent, `agent a-${agent}`);
  if (!AGENT_MARKS[agent]) return drawing('other', 'agent a-other');
  const kind = agent;
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 14 14');
  svg.setAttribute('class', `agent a-${kind}`);
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', AGENT_MARKS[kind]);
  svg.append(path);
  return svg;
}

/** Rebuilds `node` only when `key` changed: otherwise a button would lose focus at every status. */
function changed(node, key) {
  const json = JSON.stringify(key);
  if (node.dataset.key === json) return false;
  node.dataset.key = json;
  return true;
}

// ---------------------------------------------------------------- words
// The names of the states, the agents and the errors, from the app (src/states.js), before the first render.
let LABELS = {};
let AGENTS = {};
let ERRORS = {};
const LOOKS = { idle: 'Pulsing white dot', thinking: 'Breathing blue', waiting: 'Blinking amber', done: 'Solid green', error: 'Double-blinking red' };
const MEANINGS = {
  idle: 'No active agent.',
  thinking: 'An agent is working.',
  waiting: 'An agent needs you.',
  done: 'An agent has finished: your turn.',
  error: 'An agent stopped on an error: it needs more than an answer.',
};
const FINISHES = { graphite: 'Graphite', chalk: 'Chalk', signal: 'Signal' };
const MODES = { priority: ['Most urgent', 'The light shows the most urgent session.'], bands: ['Split', 'Each session at work gets its own band, up to 4.'] };
// Other tools the design names, for a session that reports itself by one of these (the generic request's agent).
const MORE_AGENTS = { gemini: 'Gemini', mistral: 'Mistral', perplexity: 'Perplexity', cursor: 'Cursor' };
const agentName = (id) => AGENTS[id] || MORE_AGENTS[id] || id;
const connected = (t) => t.hooks;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function ago(ms) {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min` : `${Math.round(m / 60)} h`;
}

/** A text that counts the time since `ms`, every second: {t} in `format` is where it goes. */
function since(node, ms, format = '{t}') {
  node.dataset.since = String(ms);
  node.dataset.format = format;
  node.textContent = format.replace('{t}', ago(ms));
}
/** The seconds left before `ms`. */
const left = (ms) => `${Math.max(0, Math.ceil((ms - Date.now()) / 1000))} s`;
setInterval(() => {
  for (const n of document.querySelectorAll('[data-until]')) n.textContent = `Unlinks in ${left(Number(n.dataset.until))}`;
  for (const n of document.querySelectorAll('[data-since]')) n.textContent = (n.dataset.format || '{t}').replace('{t}', ago(Number(n.dataset.since)));
}, 1000);

// ---------------------------------------------------------------- sidebar
function show(pane, focus) {
  closePopover();
  closeDropdown();
  if (pane !== 'adding' && adding.open) leaveAdding();
  const link = pane === 'adding' ? 'cubes' : pane;  // Add a cube belongs to Cubes
  for (const b of document.querySelectorAll('[data-pane-link]')) {
    if (b.dataset.paneLink === link) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  }
  for (const p of document.querySelectorAll('.pane')) p.hidden = p.dataset.pane !== pane;
  if (focus) (pane === 'adding' ? $('addTitle') : $(`title-${pane}`)).focus();
}

$('nav').addEventListener('click', (e) => {
  const b = e.target.closest('[data-pane-link]');
  if (b) show(b.dataset.paneLink);
});
// Up and down arrows move through the sidebar, as in a Mac sidebar.
$('nav').addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const items = [...$('nav').querySelectorAll('[data-pane-link]')];
  const i = items.indexOf(document.activeElement);
  if (i < 0) return;
  e.preventDefault();
  const next = items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length];
  next.focus();
  show(next.dataset.paneLink);
});
// The selection greys out while the window is in the background.
window.addEventListener('blur', () => document.body.classList.add('inactive'));
window.addEventListener('focus', () => document.body.classList.remove('inactive'));

// ---------------------------------------------------------------- the cubes
/** The app talks to this cube now: over USB or Bluetooth (lib/view.js, via). */
const reached = (c) => Boolean(c && c.link && c.link.state === 'ready' && (c.board || c.via === 'bluetooth'));
const viaOf = (c) => (reached(c) ? (c.via === 'bluetooth' ? 'bluetooth' : 'usb') : null);
const cubeById = (s, id) => ((s && s.cubes) || []).find((c) => c.id === id) || null;

const flash = { state: null, cube: null, timer: null };  // a light tried for a few seconds: Try a light, the setup's Show
const SHOW_FOR = 4000;

/** What a cube shows: the light tried on it, else the sessions on it (the hub's display.cubes). */
function lightOf(s, id) {
  if (flash.state && flash.cube === id) return { bands: [flash.state], global: flash.state };
  const d = s.hub ? s.display : null;
  const c = d && (d.cubes || []).find((x) => x.id === id);
  return c ? { bands: c.bands, global: c.global, mode: c.mode } : { bands: ['idle'], global: 'idle', mode: 'priority' };
}

/** A cube on screen, facing us, in its finish: its body, its face, its slats lit by the bands. */
function cubeFace(finish, bands, label) {
  return el('div', { className: `cube f-${finish || 'graphite'}`, role: 'img', 'aria-label': label },
    el('div', { className: 'face' }, el('div', { className: 'bands' }, ...bands.map((st) => el('div', { className: `band s-${st}` })))),
    el('span', { className: 'dot search seek', 'aria-hidden': 'true' }));
}

/** Paints one cube on screen; only when its light changes, so that the blinking keeps its rhythm. */
function paintCube(ids, bands, global, finish) {
  const box = $(ids.bands);
  if (ids.cube) $(ids.cube).className = `cube f-${finish || 'graphite'}`;
  if (!changed(box, [bands, global])) return;
  box.replaceChildren(...bands.map((st) => el('div', { className: `band s-${st}` })));
  if (ids.cube) $(ids.cube).setAttribute('aria-label', `Cube: ${LOOKS[global].toLowerCase()}`);
}

/** How the real cube is reached, on a cube on screen: a cable or waves under a tag, or its outline alone. */
function renderVia(c, ids) {
  const badge = $(ids.via);
  const via = viaOf(c);
  if (!changed(badge, via)) return;
  $(ids.stage).dataset.link = via || 'none';
  badge.hidden = !via;
  if (!via) return;
  const name = via === 'bluetooth' ? 'Bluetooth' : 'USB';
  badge.title = `Connected over ${name}`;
  badge.replaceChildren(icon(LINK_ICONS[via], 12), name);
}

/** A badge with how a cube is reached: USB or Bluetooth; its place kept, empty, when it isn't. */
function viaBadge(c) {
  const via = viaOf(c);
  if (!via) return el('span', { className: 'badge none', 'aria-hidden': 'true' });
  const name = via === 'bluetooth' ? 'Bluetooth' : 'USB';
  return el('span', { className: 'badge', title: `Connected over ${name}` }, icon(LINK_ICONS[via], 12), name);
}

/** A session, as a card to drag onto a cube: its state's dot, its name, its agent. */
function sessionCard(x) {
  const name = x.project || agentName(x.agent);
  const state = LABELS[x.state] || x.state;
  return el('div', {
    className: `card${x.tracked ? '' : ' ignored'}`, draggable: true, tabIndex: 0, role: 'button',
    title: x.cwd || '', dataset: { session: x.key },
    'aria-label': `${name}, ${state}, ${agentName(x.agent)}${x.tracked ? '' : ', ignored'}. Press Enter to pick its cube.`,
  },
  el('span', { className: `dot d-${x.state}`, 'aria-hidden': 'true' }),
  el('span', { className: 'card-name', textContent: x.tracked ? name : `${name} · ignored` }),
  agentMark(x.agent));
}

/** A cube out of reach with sessions on it: the time left before they come off it, counted and drawn. */
function leaveTimer({ at, of }) {
  const bar = el('span', { className: 'leave-bar' });
  bar.style.animationDuration = `${of}ms`;
  bar.style.animationDelay = `${Math.min(0, at - Date.now() - of)}ms`;  // drawn again, it resumes where it was
  return el('div', { className: 'leave', title: 'Unless the cube is back, its sessions go to Untracked Sessions' },
    el('span', { className: 'leave-text', textContent: `Unlinks in ${left(at)}`, dataset: { until: String(at) } }),
    el('span', { className: 'leave-track', 'aria-hidden': 'true' }, bar));
}

/** A button that writes a firmware, greyed while another one is being written (connection.wait). */
function updateButton(v, props) {
  return el('button', { type: 'button', textContent: v.update, disabled: Boolean(v.wait), title: v.wait ? 'After the update in progress' : '', ...props });
}

/**
 * Over a whole cube group, when its firmware has to be written before it can serve (required, or
 * a board without it) and while one is written or failed: what is wrong, and the way out.
 */
function firmwareOverlay(c, key) {
  const { offer: o, connection: v, flash: f } = c;
  if (!(f && ['flashing', 'failed'].includes(f.state)) && !c.needsId && !(o && (o.required || o.action === 'install'))) return null;
  return el('div', { className: 'cube-overlay' },
    el('span', { className: 'cube-overlay-title' }, ...tagged(v.title)),
    v.detail ? el('span', { className: 'cube-overlay-text' }, ...tagged(v.detail)) : null,
    f && f.state === 'flashing' ? el('span', { className: 'cube-overlay-text', textContent: v.aside }) : null,
    v.update ? updateButton(v, { className: 'button primary', dataset: { updateCube: key } }) : null);
}

/**
 * One cube, as the design draws it: the cube on screen in its finish and light, how it is reached on
 * its corner and its state astride its bottom edge, its name, its tools (its settings, with a dot when
 * there is a firmware to write, and its chime on this computer), the sessions on it.
 */
function cubeGroup(s, c, sessions) {
  const light = lightOf(s, c.id);
  const v = c.connection;
  const on = reached(c);
  const status = on ? LABELS[light.global] : v.short;
  const mine = sessions.filter((x) => x.cube === c.id);
  const settings = c.offer ? `${c.name} settings, firmware ${c.offer.to} available` : `${c.name} settings`;
  return el('section', { className: `cube-group${on ? '' : ' away'}`, dataset: { cube: c.id }, 'aria-label': `${c.name}: ${status}` },
    el('div', { className: 'mini' }, cubeFace(c.finish, light.bands, `${c.name}: ${LOOKS[light.global].toLowerCase()}`),
      viaBadge(c),
      el('span', { className: `status${on ? '' : ` t-${v.tone}`}`, title: on ? '' : v.title }, ...tagged(status))),
    el('div', { className: 'group-label' }, el('span', { className: 'name', textContent: c.name })),
    el('div', { className: 'cube-tools' },
      el('button', {
        type: 'button', className: `cube-tool gear${popover.id === c.id ? ' open' : ''}${c.offer ? ' update' : ''}`, title: settings,
        'aria-label': settings, 'aria-haspopup': 'dialog', 'aria-expanded': String(popover.id === c.id), dataset: { cubeSettings: c.id },
      }, drawing('gear')),
      el('button', {
        type: 'button', className: `cube-tool sound${c.sound ? ' on' : ''}`, 'aria-pressed': String(Boolean(c.sound)),
        title: c.sound ? 'A chime on this computer when this cube needs you' : 'No chime on this computer for this cube',
        'aria-label': `Sound on this computer for ${c.name}`, dataset: { cubeSound: c.id },
      }, drawing(c.sound ? 'soundOn' : 'soundOff')),
      el('button', {
        type: 'button', className: `cube-tool magnet${c.magnet ? ' on' : ''}`, 'aria-pressed': String(Boolean(c.magnet)),
        title: c.magnet ? 'Every new session goes on this cube' : 'New sessions are not put on this cube',
        'aria-label': `Put every new session on ${c.name}`, dataset: { cubeMagnet: c.id },
      }, drawing('magnet'))),
    !on && c.leaves && mine.length ? leaveTimer(c.leaves) : null,
    el('div', { className: 'cards', dataset: { dropCube: c.id } },
      ...mine.map(sessionCard),
      el('div', { className: 'drop-slot', 'aria-hidden': 'true', textContent: 'Drop a session' })),
    firmwareOverlay(c, c.id));
}

/** Something plugged in that isn't a cube TM-ONE can drive yet: what it is, and the one thing to do. */
function boardTile(b) {
  const v = b.connection;
  const overlay = firmwareOverlay(b, b.key);
  return el('section', { className: 'cube-group board', dataset: { motion: `board:${b.key}` }, 'aria-label': v.short, title: v.detail || '' },
    el('div', { className: 'mini' }, cubeFace('graphite', ['idle'], v.short),
      viaBadge(b),
      el('span', { className: `status t-${v.tone}` }, ...tagged(v.short))),
    el('div', { className: 'group-label' }, el('span', { className: 'name', textContent: b.board ? b.board.name : 'Over Bluetooth' })),
    overlay || !v.update ? null : updateButton(v, { className: 'button', dataset: { updateCube: b.key } }),
    overlay || v.update || !v.retry ? null : el('button', { type: 'button', className: 'button', textContent: 'Try Again', dataset: { retry: b.key } }),
    overlay);
}

/** No cube yet: what a cube does, and the way to add the first one. */
function emptyState() {
  return el('div', { className: 'no-cube', dataset: { motion: 'empty' } },
    el('div', { className: 'no-cube-text' },
      el('h2', { textContent: 'No cube yet' }),
      el('p', { textContent: 'A cube lights up when your AI agents think, wait for you, or finish. Plug in your first one to get started.' })),
    el('div', { className: 'add-tile first' },
      el('span', { className: 'plus', 'aria-hidden': 'true' }, icon(ICONS.cube)),
      el('span', { className: 'add-note', textContent: 'Uses USB for the first connection.' }),
      el('button', { type: 'button', className: 'button primary add-first', dataset: { addCube: '' } }, el('span', { 'aria-hidden': 'true', textContent: '+' }), 'Add a cube')));
}

let dragging = null;  // the session being dragged: the cubes aren't drawn again meanwhile

// Cubes and sessions are drawn anew at each change, so what appears, leaves or moves is told apart by key.
const MOTION = { duration: 220, easing: 'cubic-bezier(.3, .7, .4, 1)' };
const SMALL = { opacity: 0, transform: 'scale(.9)' };
const stillness = window.matchMedia('(prefers-reduced-motion: reduce)');

const motionKey = (n) => (n.dataset.session ? `session:${n.dataset.session}`
  : n.dataset.cube ? `cube:${n.dataset.cube}` : n.dataset.motion);

/** What is on screen in the Cubes pane, by key, and where. Empty while the pane is hidden. */
function placed() {
  const map = new Map();
  for (const node of $('cubesBody').querySelectorAll('[data-session], [data-cube], [data-motion], #tray')) {
    const box = node.getBoundingClientRect();
    if (box.width) map.set(node.id === 'tray' ? 'tray' : motionKey(node), { node, box });
  }
  return map;
}

/** From `before` to what is drawn now: new things grow in, gone ones fade out, the others slide over. */
function settle(before) {
  if (!before.size || stillness.matches) return;
  const after = placed();
  if (!after.size) return;
  const moved = new Map();  // node → how far it is from where it was
  for (const [key, { node, box }] of after) {
    const was = before.get(key);
    if (!was) {
      node.animate([SMALL, { opacity: 1, transform: 'none' }], MOTION);
      continue;
    }
    // Document order: what holds this node is already counted, and carries it that far.
    const x = was.box.left - box.left;
    const y = was.box.top - box.top;
    moved.set(node, { x, y });
    let up = node.parentElement;
    while (up && !moved.has(up)) up = up.parentElement;
    const dx = x - (up ? moved.get(up).x : 0);
    const dy = y - (up ? moved.get(up).y : 0);
    if (Math.abs(dx) > .5 || Math.abs(dy) > .5) node.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], MOTION);
  }
  const gone = [...before].filter(([key]) => !after.has(key)).map(([, was]) => was);
  for (const { node, box } of gone) {
    if (gone.some((g) => g.node !== node && g.node.contains(node))) continue;  // leaves with what holds it
    fadeOut(node, box, after);
  }
}

/** A copy of what just left, where it was, fading away. */
function fadeOut(node, box, after) {
  const ghost = node.cloneNode(true);
  for (const n of ghost.querySelectorAll('[data-session]')) if (after.has(motionKey(n))) n.style.visibility = 'hidden';
  for (const n of [ghost, ...ghost.querySelectorAll('*')]) for (const k of Object.keys(n.dataset)) delete n.dataset[k];
  ghost.classList.add('leaving');
  ghost.setAttribute('aria-hidden', 'true');
  ghost.inert = true;
  Object.assign(ghost.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
  document.body.append(ghost);
  ghost.animate([{ opacity: 1, transform: 'none' }, SMALL], { ...MOTION, fill: 'forwards' }).onfinish = () => ghost.remove();
}

function renderCubes(s) {
  const cubes = s.cubes || [];
  const boards = s.boards || [];
  const display = s.hub ? s.display : null;
  const sessions = display ? display.sessions : [];
  const none = !cubes.length && !boards.length;
  $('cubesCount').textContent = cubes.length
    ? `${plural(cubes.length, 'cube')} · ${plural(sessions.length, 'session')}`
    : `No cube yet${sessions.length ? ` · ${plural(sessions.length, 'session')}` : ''}`;
  $('cubesBody').classList.toggle('no-cubes', none);
  $('addCubeButton').hidden = none;  // with no cube, the empty state has its own
  if (dragging) return;
  const before = placed();
  const groups = $('cubeGroups');
  const lights = cubes.map((c) => lightOf(s, c.id));
  if (changed(groups, [cubes, boards, lights, sessions.map((x) => [x.key, x.state, x.cube, x.project, x.tracked]), popover.id])) {
    const keep = focusKey(groups);
    groups.replaceChildren(...(none ? [emptyState()]
      : [...cubes.map((c) => cubeGroup(s, c, sessions)), ...boards.map(boardTile)]));
    restoreFocus(groups, keep);
  }
  // The sessions on no cube, to drag onto one.
  const loose = sessions.filter((x) => !x.cube);
  const tray = $('trayCards');
  $('tray').hidden = !display;
  $('trayHint').textContent = cubes.length ? 'Drag a session into a cube' : 'Add a cube to light them up';
  if (changed(tray, [loose.map((x) => [x.key, x.state, x.project, x.tracked]), Boolean(display)])) {
    const keep = focusKey(tray);
    tray.replaceChildren(...(loose.length ? loose.map(sessionCard)
      : [el('span', { className: 'tray-empty', textContent: sessions.length ? 'Every session is on a cube.' : (s.hubError || 'Sessions show up here as soon as an agent works.') })]));
    restoreFocus(tray, keep);
  }
  if (popover.id) renderPopover(s);
  settle(before);  // last: the popover is placed from where things end up, not where they start
}

/** The button or card that had the focus, to give it back once its box is drawn again. */
function focusKey(box) {
  const a = document.activeElement;
  if (!a || !box.contains(a)) return null;
  for (const k of ['session', 'cubeSettings', 'cubeSound', 'cubeMagnet', 'updateCube', 'retry', 'addCube']) {
    if (k in a.dataset) return `[data-${k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}="${CSS.escape(a.dataset[k])}"]`;
  }
  return null;
}
function restoreFocus(box, selector) {
  if (!selector) return;
  const n = box.querySelector(selector);
  if (n) n.focus();
}

// ---------------------------------------------------------------- dragging a session onto a cube
const DRAG_TYPE = 'application/x-tm-one-session';

/**
 * What follows the pointer: the card, tilted around the point it is held by. The browser takes a
 * picture of it, so it is drawn off screen, with room for its corners, and removed right after.
 */
function tiltedGhost(card, e) {
  const room = 20;
  const box = card.getBoundingClientRect();
  const x = e.clientX - box.left;
  const y = e.clientY - box.top;
  const copy = card.cloneNode(true);
  delete copy.dataset.session;
  copy.style.width = `${box.width}px`;
  copy.style.transformOrigin = `${x}px ${y}px`;
  const ghost = el('div', { className: 'drag-ghost', 'aria-hidden': 'true' }, copy);
  ghost.style.padding = `${room}px`;
  document.body.append(ghost);
  e.dataTransfer.setDragImage(ghost, x + room, y + room);
  setTimeout(() => ghost.remove());
}

document.addEventListener('dragstart', (e) => {
  const card = e.target.closest && e.target.closest('.card[data-session]');
  if (!card) return;
  dragging = card.dataset.session;
  e.dataTransfer.setData(DRAG_TYPE, dragging);
  e.dataTransfer.effectAllowed = 'move';
  tiltedGhost(card, e);  // before the card fades: the picture is of it at full strength
  card.classList.add('dragging');
  document.body.classList.add('dragging-session');
  syncSpin();
});

/**
 * While a card is in hand, a light circles on every cube that can take it, faster on the one under
 * it: on screen (style.css) and on the real cubes. The speed is changed where the turn is.
 */
let spun = null;  // what the app was last told
function syncSpin() {
  let fast = null;
  for (const group of document.querySelectorAll('.cube-group[data-cube]')) {
    const over = Boolean(dragging) && group.classList.contains('drop');
    if (over) fast = group.dataset.cube;
    for (const a of group.querySelector('.bands').getAnimations({ subtree: true })) {
      if (a.animationName === 'swirl') a.updatePlaybackRate(over ? 6 : 1);
    }
  }
  const key = JSON.stringify([Boolean(dragging), fast]);
  if (key === spun || (spun === null && !dragging)) return;
  spun = key;
  tm.spin(Boolean(dragging), fast);
}
/** The drag is over: nothing keeps showing it. */
function endDrag() {
  dragging = null;
  document.body.classList.remove('dragging-session');
  for (const n of document.querySelectorAll('.dragging, .drop')) n.classList.remove('dragging', 'drop');
  syncSpin();
}
document.addEventListener('dragend', () => {
  endDrag();
  if (current) renderCubes(current);
});

/** Where a session may land: a connected cube's group, or the tray (no cube). Not a cube out of reach. */
const dropTarget = (e) => (e.target.closest ? e.target.closest('.cube-group[data-cube]:not(.away), #tray') : null);
document.addEventListener('dragover', (e) => {
  const target = dropTarget(e);
  if (!target || !e.dataTransfer.types.includes(DRAG_TYPE)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  for (const n of document.querySelectorAll('.drop')) if (n !== target) n.classList.remove('drop');
  target.classList.add('drop');
  syncSpin();
});
document.addEventListener('dragleave', (e) => {
  const target = dropTarget(e);
  if (target && !target.contains(e.relatedTarget)) { target.classList.remove('drop'); syncSpin(); }
});
document.addEventListener('drop', (e) => {
  const target = dropTarget(e);
  const key = e.dataTransfer.getData(DRAG_TYPE);
  if (!target || !key) return;
  e.preventDefault();
  endDrag();  // here too: the card may be drawn again before its dragend, which then never gets here
  act(tm.assign(key, target.dataset.cube || null));
});

// ---------------------------------------------------------------- a cube's settings (its gear)
const popover = { id: null, anchor: null };

function closePopover() {
  if (!popover.id) return;
  const anchor = popover.anchor;
  popover.id = null;
  popover.anchor = null;
  $('cubePopover').hidden = true;
  if (current) renderCubes(current);
  const gear = anchor && document.querySelector(`[data-cube-settings="${CSS.escape(anchor.dataset.cubeSettings || '')}"]`);
  if (gear) gear.focus();
}

function openPopover(id, anchor) {
  if (popover.id === id) { closePopover(); return; }
  popover.id = id;
  popover.anchor = anchor;
  $('cubePopover').dataset.key = '';
  if (current) renderCubes(current);  // its gear, open
  renderPopover(current);
  $('cubePopover').hidden = false;
  placePopover();
  $('cubePopover').focus();  // Tab reaches its buttons; nothing looks pressed before it is
}

/** Hanging from its gear, as in the design: its left edge under the gear's, kept inside the window. */
function placePopover() {
  const box = $('cubePopover');
  const gear = document.querySelector(`[data-cube-settings="${CSS.escape(popover.id || '')}"]`);
  if (!gear) { closePopover(); return; }
  const r = gear.getBoundingClientRect();
  const left = Math.max(12, Math.min(window.innerWidth - box.offsetWidth - 12, r.left));
  const below = r.bottom - 3;
  const top = below + box.offsetHeight > window.innerHeight - 12 ? Math.max(12, r.top - box.offsetHeight - 4) : below;
  box.style.left = `${left}px`;
  box.style.top = `${top}px`;
}
window.addEventListener('resize', () => { if (popover.id) placePopover(); });

/**
 * The cube's name (saved on Enter or on leaving the field) and finish, then Try a light and
 * Several sessions at once, how it is reached (with its firmware update
 * or a way to try again, when there is one), and forgetting it.
 */
function renderPopover(s) {
  const c = cubeById(s, popover.id);
  if (!c) { closePopover(); return; }
  const box = $('cubePopover');
  const mode = lightOf(s, c.id).mode || 'priority';
  const trying = flash.cube === c.id ? flash.state : null;
  const v = c.connection;
  if (!changed(box, [c.id, c.name, c.finish, mode, trying, v])) return;
  // The name being typed survives the redraw, caret and all.
  const typing = document.activeElement && document.activeElement.id === 'popName' ? document.activeElement : null;
  const draft = typing && { value: typing.value, start: typing.selectionStart, end: typing.selectionEnd };
  box.setAttribute('aria-label', `${c.name} settings`);
  box.replaceChildren(
    el('label', { className: 'pop-title', htmlFor: 'popName', textContent: 'Name' }),
    el('input', { type: 'text', id: 'popName', className: 'field pop-field', value: c.name, maxLength: 24, spellcheck: false, placeholder: 'Desk, Studio, Kitchen…', dataset: { cubeName: c.id } }),
    el('div', { className: 'pop-row' }, el('span', { className: 'pop-title', textContent: 'Finish' }), finishPicker(c.finish, c.id)),
    el('div', { className: 'pop-sep' }),
    el('span', { className: 'pop-title', textContent: 'Try a light' }),
    el('span', { className: 'pop-help', textContent: `Preview a state on ${c.name}.` }),
    el('div', { className: 'pop-try' }, ...['thinking', 'waiting', 'done'].map((st) => el('button', {
      type: 'button', className: `button${trying === st ? ' testing' : ''}`, dataset: { tryCube: c.id, tryState: st },
    }, el('span', { className: `dot d-${st}`, 'aria-hidden': 'true' }), LABELS[st]))),
    el('div', { className: 'pop-sep' }),
    el('span', { className: 'pop-title', textContent: 'Several sessions at once' }),
    el('span', { className: 'segment pop-segment', role: 'group', 'aria-label': 'Several sessions at once' },
      ...Object.entries(MODES).map(([m, [label]]) => el('button', { type: 'button', 'aria-pressed': String(mode === m), textContent: label, dataset: { cubeMode: c.id, mode: m } }))),
    el('span', { className: 'pop-help', textContent: MODES[mode][1] }),
    el('div', { className: 'pop-sep' }),
    el('div', { className: 'pop-connection' },
      el('span', { className: `dot ${v.tone}`, 'aria-hidden': 'true' }),
      el('span', { className: 'pop-connection-text' },
        el('span', { className: 'pop-connection-title' }, ...tagged(v.title)),
        v.detail ? el('span', { className: 'pop-help' }, ...tagged(v.detail)) : null,
        v.aside && !v.detail ? el('span', { className: 'pop-help' }, ...tagged(v.aside)) : null)),
    ...(v.update || v.retry ? [el('div', { className: 'pop-actions' },
      v.update ? updateButton(v, { className: 'button primary', dataset: { updateCube: c.id } }) : null,
      v.retry ? el('button', { type: 'button', className: 'button', textContent: 'Try Again', dataset: { retry: c.id } }) : null)] : []),
    el('button', { type: 'button', className: 'link pop-forget', textContent: 'Forget This Cube…', dataset: { forgetCube: c.id } }));
  if (draft) {
    const field = $('popName');
    field.value = draft.value;
    field.focus();
    field.setSelectionRange(draft.start, draft.end);
  }
  placePopover();
}

/** Saves the name typed in the gear, if it changed; an empty one gives the name back. */
function saveName(input) {
  const c = cubeById(current, input.dataset.cubeName);
  const name = input.value.trim();
  if (!c) return;
  if (!name) { input.value = c.name; return; }
  if (name !== c.name) tm.configureCube(c.id, { name });
}

$('cubePopover').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.tryState) flashLight(b.dataset.tryState, b.dataset.tryCube);
  if (b.dataset.cubeMode) act(tm.cubeMode(b.dataset.cubeMode, b.dataset.mode));
  if (b.dataset.cubeFinish) tm.configureCube(b.dataset.cubeFinish, { finish: b.dataset.finish });
  if (b.dataset.updateCube) tm.updateCube(b.dataset.updateCube);
  if (b.dataset.retry) tm.retryLink(b.dataset.retry);
  if (b.dataset.forgetCube) tm.forgetCube(b.dataset.forgetCube).then((gone) => { if (gone) closePopover(); });
});
$('cubePopover').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.id === 'popName') { e.preventDefault(); saveName(e.target); e.target.blur(); $('cubePopover').focus(); }
  if (e.key === 'Escape') { e.stopPropagation(); closePopover(); }
});
$('cubePopover').addEventListener('focusout', (e) => { if (e.target.id === 'popName') saveName(e.target); });
document.addEventListener('mousedown', (e) => {
  if (popover.id && !e.target.closest('#cubePopover, [data-cube-settings]')) closePopover();
  if (dropdown.key && !e.target.closest('#cubeDropdown, [data-cube-menu]')) closeDropdown();
});

// ---------------------------------------------------------------- Sessions
/** The agent and project shared by more than one session: their rows also show the session's id. */
function twins(sessions) {
  const count = new Map();
  for (const x of sessions) count.set(`${x.agent}|${x.project}`, (count.get(`${x.agent}|${x.project}`) || 0) + 1);
  return new Set([...count].filter(([, n]) => n > 1).map(([k]) => k));
}

/** A cube's finish, in a small square: none (an outline) for no cube. */
const swatch = (finish) => el('span', { className: `swatch-sq${finish ? ` f-${finish}` : ' none'}`, 'aria-hidden': 'true' });

/** One session, as the design's table draws it: its pills, name and agent, its cube, its state, Go to session. */
function sessionRow(x, same, cubes) {
  const c = cubes.get(x.cube);
  const name = x.project || agentName(x.agent);
  const where = [agentName(x.agent), x.state === 'error' && ERRORS[x.error], !x.tracked && 'ignored'].filter(Boolean).join(' · ');
  const id = x.key.split(':').slice(1).join(':').slice(0, 6);
  const time = el('span', { className: 'time' });
  since(time, x.since);
  return el('div', { className: `srow${c ? '' : ' off'}`, dataset: { key: x.key } },
    // The app icon's three pills, in the state's colour (as in the menu bar); grey on no cube.
    el('span', { className: `mark m-${c ? x.state : 'none'}`, 'aria-hidden': 'true' }, el('i'), el('i'), el('i')),
    el('span', { className: 'scell text' },
      el('span', { className: 'sname', title: x.cwd || '', textContent: name }),
      el('span', { className: 'agent-row' }, agentMark(x.agent), el('span', { textContent: same.has(`${x.agent}|${x.project}`) ? `${where} · ${id}` : where }))),
    el('button', {
      type: 'button', className: `dropdown${c ? '' : ' none'}`, 'aria-haspopup': 'menu', 'aria-expanded': String(dropdown.key === x.key),
      'aria-label': `${name} is on ${c ? c.name : 'no cube'}. Change`, dataset: { cubeMenu: x.key },
    }, swatch(c && c.finish), el('span', { className: 'dd-label', textContent: c ? c.name : 'No cube' }), el('span', { className: 'chevron', 'aria-hidden': 'true', textContent: '⌄' })),
    el('span', { className: 'scell state' }, el('span', { className: 'slabel', textContent: LABELS[x.state] }), time),
    // Its tab or app forward, wherever it runs (lib/focus.js): macOS only, for a session on a cube.
    tm.platform === 'darwin'
      ? el('button', { type: 'button', className: 'go', disabled: !c, title: 'Go to Session', 'aria-label': `Go to ${name}`, dataset: { focus: x.key }, textContent: '↗' })
      : null);
}

/** The column titles, inside the table, as in the design. Each row names them already, for a screen reader. */
function sessionHead() {
  return el('div', { className: 'shead', 'aria-hidden': 'true' },
    el('span', { className: 'mark-space' }),
    el('span', { className: 'scell text', textContent: 'Session' }),
    el('span', { className: 'scell c-cube', textContent: 'Cube' }),
    el('span', { className: 'scell state', textContent: 'State' }),
    tm.platform === 'darwin' ? el('span', { className: 'scell go-col', textContent: 'Go to session' }) : null);
}

function table(rows, head) {
  return el('div', { className: `stable${head ? ' headed' : ''}` }, head ? sessionHead() : null, ...rows);
}

function emptyBox(title, text, target) {
  return el('div', { className: 'group empty' },
    el('span', { className: 'label strong', textContent: title }),
    text ? el('span', { className: 'sub', textContent: text }) : null,
    target ? el('button', { type: 'button', className: 'link', textContent: target[1], dataset: { open: target[0] } }) : null);
}

function renderSessions(s, display) {
  const body = $('sessionsBody');
  const any = (s.tools || []).some(connected);
  const cubes = new Map((s.cubes || []).map((c) => [c.id, c]));
  const sessions = display ? display.sessions : [];
  const on = sessions.filter((x) => cubes.has(x.cube));
  $('sessionsCount').textContent = sessions.length ? `${on.length} on a cube · ${sessions.length - on.length} with no cube` : '';
  if (!changed(body, [sessions, s.hubError, any, [...cubes.values()].map((c) => [c.id, c.name, c.finish]), dropdown.key])) return;
  // The button that had the focus keeps it, once its row is drawn again.
  const a = document.activeElement;
  const keep = a && body.contains(a) && (a.dataset.cubeMenu ? `[data-cube-menu="${CSS.escape(a.dataset.cubeMenu)}"]`
    : a.dataset.focus ? `[data-focus="${CSS.escape(a.dataset.focus)}"]` : null);
  if (!display) {
    body.replaceChildren(emptyBox(s.hubError ? 'Not receiving events' : 'Starting…', s.hubError || ''));
  } else if (!sessions.length) {
    body.replaceChildren(emptyBox('No sessions yet',
      any ? 'They show up here as soon as an agent works.' : 'Connect Claude Code or Codex, then ask it something.',
      any ? null : ['agents', 'Connect an agent']));
  } else {
    const same = twins(sessions);
    const others = sessions.filter((x) => !cubes.has(x.cube));
    body.replaceChildren(...[
      on.length ? table(on.map((x) => sessionRow(x, same, cubes)), true) : null,
      others.length ? el('h3', { className: 'stitle', textContent: 'No cube' }) : null,
      others.length ? table(others.map((x) => sessionRow(x, same, cubes)), !on.length) : null,
      el('p', { className: 'footnote', textContent: 'A session shows up as soon as its agent works, and leaves after an hour of silence. Pick a cube to follow it; with no cube, it stays off every cube.' }),
    ].filter(Boolean));
  }
  if (keep) { const n = body.querySelector(keep); if (n) n.focus(); }
}

// ---------------------------------------------------------------- the Cube column's menu
const dropdown = { key: null, anchor: null };

function closeDropdown(focus) {
  if (!dropdown.key) return;
  const key = dropdown.key;
  dropdown.key = null;
  $('cubeDropdown').hidden = true;
  if (current) renderSessions(current, current.hub ? current.display : null);
  const b = document.querySelector(`[data-cube-menu="${CSS.escape(key)}"]`);
  if (focus && b) b.focus();
}

/**
 * No cube, then each cube with its finish and how many sessions it has; a tick on the one the session
 * is on. A cube out of reach is shown but greyed: a session goes only on a connected cube.
 */
function openDropdown(key, anchor) {
  if (dropdown.key === key) { closeDropdown(true); return; }
  const s = current;
  const x = s && s.display && s.display.sessions.find((y) => y.key === key);
  if (!x) return;
  dropdown.key = key;
  const all = s.display.sessions;
  const item = (id, label, finish, count, away = false) => el('button', {
    type: 'button', className: 'mitem', role: 'menuitemradio', 'aria-checked': String((x.cube || null) === id), dataset: { pick: id || '' },
    disabled: away, title: away ? 'Not connected' : '',
  }, el('span', { className: 'mcheck', 'aria-hidden': 'true', textContent: (x.cube || null) === id ? '✓' : '' }), swatch(finish), el('span', { className: 'mlabel', textContent: label }),
  count ? el('span', { className: 'mcount', textContent: String(count) }) : null);
  const box = $('cubeDropdown');
  box.replaceChildren(
    item(null, 'No cube', null, 0),
    el('div', { className: 'msep', role: 'separator' }),
    ...(s.cubes || []).map((c) => item(c.id, c.name, c.finish, all.filter((y) => y.cube === c.id).length, !reached(c))));
  box.hidden = false;
  const r = anchor.getBoundingClientRect();
  box.style.left = `${Math.max(12, Math.min(window.innerWidth - box.offsetWidth - 12, r.left - 16))}px`;
  const below = r.bottom + 5;
  box.style.top = `${below + box.offsetHeight > window.innerHeight - 12 ? Math.max(12, r.top - box.offsetHeight - 5) : below}px`;
  renderSessions(s, s.display);
  const checked = box.querySelector('.mitem[aria-checked="true"]:not(:disabled)') || box.querySelector('.mitem');
  checked.focus();
}

$('cubeDropdown').addEventListener('click', (e) => {
  const b = e.target.closest('.mitem');
  if (!b) return;
  const key = dropdown.key;
  closeDropdown(true);
  act(tm.assign(key, b.dataset.pick || null));
});
$('cubeDropdown').addEventListener('keydown', (e) => {
  const items = [...$('cubeDropdown').querySelectorAll('.mitem:not(:disabled)')];
  const i = items.indexOf(document.activeElement);
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
  }
  if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); closeDropdown(true); }
});
// The item under the pointer is the one a key acts on, as in a native menu.
$('cubeDropdown').addEventListener('mouseover', (e) => { const b = e.target.closest('.mitem:not(:disabled)'); if (b) b.focus(); });

/** Cubes, Sessions and the sidebar: everything the display drives. */
function renderHome(s) {
  const display = s.hub ? s.display : null;
  renderCubes(s);
  renderSessions(s, display);
  $('sessionsBadge').textContent = display && display.sessions.length ? String(display.sessions.length) : '';
  const none = !(s.tools || []).some(connected);
  $('agentsDot').hidden = !none;
  $('agentsLink').setAttribute('aria-label', none ? 'Agents, none connected' : 'Agents');
}

// ---------------------------------------------------------------- Agents
/** What to say about one tool, and which button to offer. */
function describeTool(t, n) {
  const running = n ? `, ${n} running` : '';
  if (!t.installed) return { text: `Not found on ${HERE}`, dot: '' };
  const claude = 'Covers the terminal, VS Code and the Claude desktop app.';
  if (t.hooks) {
    return {
      text: `Connected${running}`, dot: 'ok', action: ['disconnect', 'Disconnect'],
      hint: t.id === 'codex' ? 'Codex runs the hooks once you approve them: /hooks in the CLI, or Settings › Hooks in the app.'
        : t.id === 'claude' ? `${claude} A new session picks up the change.` : '',
    };
  }
  return {
    text: `Not connected${running}`, dot: '', action: ['connect', 'Connect'],
    hint: t.id === 'codex' ? 'Once connected, approve its hooks one time: /hooks in the CLI, or Settings › Hooks in the app.'
      : t.id === 'claude' ? claude : '',
  };
}

function renderTools(container, tools, running) {
  if (!changed(container, [tools, running, busy])) return;
  container.replaceChildren(...tools.map((t) => {
    const d = describeTool(t, running[t.id] || 0);
    const button = d.action && el('button', {
      type: 'button',
      className: d.action[0] === 'connect' ? 'button primary' : 'button',
      textContent: busy === t.id ? '…' : d.action[1],
      disabled: busy !== null,
      dataset: { action: d.action[0], tool: t.id },
      'aria-label': `${d.action[1]} ${t.name}`,
    });
    return el('div', { className: `row tool${t.installed ? '' : ' absent'}` },
      el('span', { className: `tile t-${t.id}` }, icon(ICONS.terminal)),
      el('span', { className: 'text' },
        el('span', { className: 'label name', textContent: t.name }),
        el('span', { className: 'status' }, el('span', { className: `dot ${d.dot}` }), d.text),
        d.hint ? el('span', { className: 'hint', textContent: d.hint }) : null),
      button || null);
  }));
}

// ---------------------------------------------------------------- General
/** Launch at login, in General and in the setup's last step. */
function renderLogin(s) {
  const login = s.login || { packaged: false, on: false };
  const hint = !login.packaged
    ? 'Only in the packaged app, not with npm start.'
    : login.approval
      ? 'Allow TM-ONE in System Settings › General › Login Items.'
      : 'The cube only lights up while TM-ONE runs.';
  for (const b of document.querySelectorAll('[data-login]')) {
    b.setAttribute('aria-checked', String(login.on));
    b.disabled = !login.packaged;
  }
  for (const h of document.querySelectorAll('[data-login-hint]')) h.textContent = hint;
}

let updateCheck = null;  // the last Check for Updates: { busy } | { latest } | { error }

function renderUpdates(s) {
  // The menu bar's Debug (lib/debug.js) may show an answer of its own, as the packaged app would.
  const check = s.updateCheck || updateCheck;
  const packaged = Boolean(s.login && s.login.packaged) || Boolean(s.updateCheck);
  const checking = Boolean(check && check.busy);
  let text = `TM-ONE ${s.version}. Checked at launch, then every 6 hours.`;
  let tone = '';
  // A clone never hears of a release, except from the menu bar's Debug (lib/debug.js).
  if (s.update) text = `TM-ONE ${s.update.version} is available. You have ${s.version}.`;
  else if (!packaged) text = `TM-ONE ${s.version}, run from a clone: update it with git pull.`;
  else if (check && check.error) { text = `Could not check for updates: ${check.error}`; tone = 'error'; }
  else if (check && check.latest) text = `TM-ONE ${s.version} is the latest version.`;
  setTagged($('updateHint'), text);
  $('updateHint').className = `hint ${tone}`;
  const b = $('checkUpdates');
  setTagged(b, checking ? 'Checking…' : s.update ? `Download ${s.update.version}` : 'Check for Updates');
  b.className = s.update ? 'button primary' : 'button';
  b.disabled = (!packaged && !s.update) || checking;
  $('updateCard').hidden = !s.update;
  $('updateVersion').textContent = s.update ? s.update.version : '';
}

async function checkUpdates() {
  if (!current) return;
  if (current.update) { tm.openUpdate(); return; }
  updateCheck = { busy: true };
  renderUpdates(current);
  const r = await tm.checkUpdates();
  updateCheck = r.error ? { error: r.error } : r.update ? null : { latest: true };
  render(await tm.status());
}

function renderHub(s) {
  $('hubDot').className = `dot ${s.hub ? 'ok' : s.hubError ? 'warn' : ''}`;
  setTagged($('hubText'), s.hub
    ? `Receiving the agents' events on localhost:4747. Version ${s.version}.`
    : s.hubError ? `Not receiving events: ${s.hubError}` : 'Starting…');
}

// ---------------------------------------------------------------- setup
// The first run: plug the cube in, connect the agents, try it, settings. The app also opens it,
// on the cube step alone, the first time a cube answers after a setup done without one.
const STEPS = ['plug', 'agents', 'try', 'finish'];
const BACK = { agents: 'plug', try: 'agents', finish: 'try' };
const setup = {
  open: false,
  only: false,        // the cube step alone
  step: 'plug',
  answer: null,       // 'no' once the user says the cube isn't lit
  seen: new Set(),    // states seen from real agents during "Try it"
  sent: null,         // the last light asked of a cube: 'id:state'
};

/** The setup's cube: the first one TM-ONE talks to, else the first it knows, else a board plugged in. */
function setupTarget(s) {
  const cubes = (s && s.cubes) || [];
  return cubes.find(reached) || cubes[0] || ((s && s.boards) || [])[0] || null;
}
const setupCube = (s) => { const t = setupTarget(s); return t && t.id && reached(t) ? t : null; };

function openSetup(kind) {
  setup.open = true;
  setup.only = kind === 'cube';
  if (adding.open) { leaveAdding(); show('cubes'); }
  $('home').hidden = true;
  $('setup').hidden = false;
  go('plug');
}

function closeSetup() {
  setup.open = false;
  clearFlash();
  syncPreview();
  $('setup').hidden = true;
  $('home').hidden = false;
  if (current) renderHome(current);
}

function go(step) {
  setup.step = step;
  if (step === 'plug') setup.answer = null;
  if (step === 'try') setup.seen = new Set();
  clearFlash();
  renderSetup();
  const title = document.querySelector(`.step[data-step="${step}"] .step-title`);
  if (title) title.focus();
}

/** Saves the setup's progress, then leaves it or moves on. */
async function save(patch, next) {
  await tm.saveSetup(patch);
  if (next) go(next); else closeSetup();
}

/** The light the window puts on a cube, over its sessions: { id, state }, or null to give it back. */
function wantedPreview() {
  if (flash.state && flash.cube) return { id: flash.cube, state: flash.state };
  const c = setupCube(current);
  if (setup.open && setup.step === 'plug' && c) return { id: c.id, state: 'done' };
  if (adding.open && adding.step === 2 && adding.id && reached(cubeById(current, adding.id))) return { id: adding.id, state: 'done' };
  return null;
}

function syncPreview(sound) {
  const want = wantedPreview();
  const key = want ? `${want.id}:${want.state}` : null;
  if (key === setup.sent && !sound) return;
  setup.sent = key;
  tm.preview(want ? want.id : null, want ? want.state : null, Boolean(sound));
}

/** Shows a light on one cube for a few seconds, on screen, on the cube and in the menu bar, with its sound (played by the app). */
function flashLight(state, id) {
  if (!id) return;
  clearTimeout(flash.timer);
  flash.state = state;
  flash.cube = id;
  syncPreview(true);
  showProgress(state);
  flash.timer = setTimeout(() => { flash.state = null; flash.cube = null; showProgress(null); syncPreview(); repaint(); }, SHOW_FOR);
  repaint();
}

function clearFlash() {
  clearTimeout(flash.timer);
  flash.state = null;
  flash.cube = null;
  showProgress(null);
}

/** The bars that fill while a light is tried, and the button that asked for it. null stops them. */
let progress = [];
function showProgress(state) {
  for (const a of progress) a.cancel();
  progress = [];
  for (const b of document.querySelectorAll('[data-act="show"]')) {
    b.classList.toggle('testing', Boolean(state) && b.dataset.state === state);
  }
  for (const bar of document.querySelectorAll('.light-progress')) {
    bar.classList.toggle('running', Boolean(state));
    if (!state) continue;
    const fill = bar.firstElementChild;
    fill.style.background = `var(--${state})`;
    progress.push(fill.animate([{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration: SHOW_FOR, easing: 'linear', fill: 'forwards' }));
  }
}

function repaint() {
  if (!current) return;
  renderHome(current);
  if (setup.open) renderSetup();
  if (adding.open) renderAdding();
}

const QUIT_FIRST = 'Quit TM-ONE from the menu bar first: it holds the cube\'s port. Open it again afterwards: the setup picks up here.';
const NO_CUBE = { tone: '', title: 'No cube plugged in', detail: 'Plug it in with a USB-C cable that carries data: some only charge.' };

/** The plug step: what the app says about the cube (its connection, lib/view.js), and the setup's own question once it answers. */
function plugView(s) {
  const without = setup.only ? [] : [['skip-cube', 'Continue without the cube']];
  const ready = setupCube(s);
  if (ready) {
    const text = `${ready.name} connected${viaOf(ready) === 'bluetooth' ? ' over Bluetooth' : ''}, firmware ${ready.link.version}`;
    if (setup.answer === 'no') {
      return {
        dot: 'ok', text,
        help: [
          'Look at the small orange LED on the board.',
          'Lit: the board works but the matrix doesn\'t. Check its wiring and signal level, in firmware/README.md ("Wiring").',
          'Off as well: unplug the cube, plug it back in, then check again.',
        ],
        actions: [['check', 'Check Again', true], ['cube-anyway', 'Continue anyway']],
      };
    }
    return {
      dot: 'ok', text,
      question: 'Is your cube glowing solid green?',
      note: 'TM-ONE lights it to check the whole chain: cable, firmware and LEDs.',
      actions: [['yes', 'Yes, It\'s Green', true], ['no', 'No']],
    };
  }
  const t = setupTarget(s);
  const c = t ? t.connection : NO_CUBE;
  const writing = t && t.flash && t.flash.state === 'flashing';
  const target = t ? (t.id || t.key) : '';
  const actions = [
    ...(c.update ? [['update-cube', c.update, true, target]] : []),
    ...(c.retry ? [['retry', 'Try Again', !c.update, target]] : []),
    ...(writing ? [] : without),
  ];
  const view = { dot: c.tone, text: writing ? `${c.title} ${c.aside}` : c.title, actions };
  if (c.tone === 'warn') return { ...view, help: [c.detail, c.byHand ? QUIT_FIRST : null] };
  const later = !t ? 'No cube yet? Carry on: this step comes back when you plug it in.' : null;
  return { ...view, note: [c.detail, later].filter(Boolean).join(' ') };
}

function renderPlug(s) {
  const body = $('plugBody');
  const t = setupTarget(s);
  if (!changed(body, [Boolean(setupCube(s)), t && t.connection, t && t.link, t && t.name, setup.answer, setup.only])) return null;
  const v = plugView(s);
  $('plugTitle').textContent = setupCube(s) ? 'Your cube is connected' : 'Plug in your cube';
  body.replaceChildren(...[
    el('div', { className: 'status-card' }, el('span', { className: `dot ${v.dot}` }), el('span', {}, ...tagged(v.text))),
    v.question ? el('p', { className: 'question', textContent: v.question }) : null,
    v.note ? el('p', { className: 'note', textContent: v.note }) : null,
    v.help ? el('div', { className: 'help' }, ...v.help.filter(Boolean).map((h) => el('p', {}, h))) : null,
    el('div', { className: 'actions' }, ...v.actions.map(([act, label, primary, target]) => el('button', {
      type: 'button',
      className: primary ? 'button primary large' : act === 'no' ? 'button large' : 'link',
      textContent: label,
      disabled: act === 'update-cube' && Boolean(t && t.connection.wait),
      dataset: { act, ...(target ? { target } : {}) },
    }))),
  ].filter(Boolean));
  return null;
}

function renderAgentsStep(s) {
  const tools = s.tools || [];
  renderTools($('setupTools'), tools, s.running || {});
  $('agentsNote').hidden = tools.some((t) => t.installed);
  return tools.some(connected) ? { label: 'Next', primary: true, go: 'try' } : { label: 'Skip for Now', go: 'try' };
}

/** "Try it": the sessions that showed up, to put on the setup's cube, so that it lights for them. */
function renderTryAssign(s) {
  const box = $('tryAssign');
  const c = setupCube(s);
  const loose = c && s.display ? s.display.sessions.filter((x) => !x.cube && x.tracked) : [];
  box.hidden = !loose.length;
  if (!changed(box, [c && c.id, c && c.name, loose.map((x) => [x.key, x.state, x.project])])) return;
  box.replaceChildren(...loose.slice(0, 3).map((x) => el('div', { className: 'row' },
    el('span', { className: `dot d-${x.state}`, 'aria-hidden': 'true' }),
    el('span', { className: 'text' }, el('span', { className: 'label strong', textContent: x.project || agentName(x.agent) }), el('span', { className: 'hint', textContent: `${agentName(x.agent)} · ${LABELS[x.state]}` })),
    el('button', { type: 'button', className: 'button small primary', textContent: `Light It on ${c.name}`, dataset: { act: 'assign', key: x.key, cube: c.id } }))));
}

function renderTry(s) {
  for (const li of $('tryList').children) {
    const seen = setup.seen.has(li.dataset.state);
    li.classList.toggle('seen', seen);
    li.querySelector('.check').setAttribute('aria-label', seen ? 'Seen' : 'Not seen yet');
  }
  renderTryAssign(s);
  const works = setup.seen.has('thinking') && setup.seen.has('done');
  const any = (s.tools || []).some(connected);
  const c = setupCube(s);
  const onIt = c && s.display && s.display.sessions.some((x) => x.cube === c.id);
  $('tryResult').textContent = works
    ? 'It works: your cube follows your agents.'
    : !any ? 'No agent is connected: go back a step, or press Show to see each light.'
      : c && !onIt ? 'Waiting for an agent… Once one shows up, put it on your cube. Show lights each colour on its own.'
        : 'Waiting for an agent… Show lights each colour on its own.';
  $('tryResult').classList.toggle('ok', works);
  return works ? { label: 'Next', primary: true, go: 'finish' } : { label: 'Skip', go: 'finish' };
}

function renderFinish(s) {
  renderLogin(s);
  const c = setupCube(s);
  for (const row of document.querySelectorAll('[data-setup-cube]')) row.hidden = !c;
  if (c) {
    const mode = lightOf(s, c.id).mode || 'priority';
    for (const b of document.querySelectorAll('[data-setup-sound]')) { b.setAttribute('aria-checked', String(Boolean(c.sound))); b.setAttribute('aria-label', `Sound for ${c.name}`); }
    for (const b of document.querySelectorAll('[data-setup-mode]')) b.setAttribute('aria-pressed', String(b.dataset.setupMode === mode));
  }
  return { label: 'Done', primary: true, act: 'done' };
}

/** The setup's cube: the light the setup asks for, otherwise the sessions on it. */
function renderSetupCube(s) {
  const c = setupCube(s) || setupTarget(s);
  const want = wantedPreview();
  const light = want ? { bands: [want.state], global: want.state } : c && c.id ? lightOf(s, c.id) : { bands: ['idle'], global: 'idle' };
  paintCube({ bands: 'setupBands', cube: 'setupCube' }, light.bands, light.global, c && c.finish);
  renderVia(c, { stage: 'setupStage', via: 'setupVia' });
  $('setupState').textContent = LOOKS[light.global];
  $('setupDetail').textContent = want && !flash.state ? 'A test light, to check your cube.' : MEANINGS[light.global];
}

const RENDER_STEP = { plug: renderPlug, agents: renderAgentsStep, try: renderTry, finish: renderFinish };

function renderSetup() {
  const s = current;
  if (!setup.open || !s) return;
  const at = STEPS.indexOf(setup.step);
  $('setupProgress').hidden = setup.only;
  for (const li of $('setupProgress').children) {
    const i = STEPS.indexOf(li.dataset.step);
    li.classList.toggle('past', i < at);
    if (i === at) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
  }
  $('setupSkip').textContent = setup.only ? 'Not Now' : 'Skip Setup';
  for (const d of document.querySelectorAll('.step[data-step]')) d.hidden = d.dataset.step !== setup.step;
  const next = RENDER_STEP[setup.step](s);
  $('setupFooter').hidden = !next || setup.only;
  if (next) {
    const b = $('setupNext');
    b.textContent = next.label;
    b.className = `button large${next.primary ? ' primary' : ''}`;
    if (next.go) { b.dataset.go = next.go; delete b.dataset.act; } else { b.dataset.act = next.act; delete b.dataset.go; }
    $('setupBack').dataset.go = BACK[setup.step];
  }
  syncPreview();
  renderSetupCube(s);
}

/** "Try it" ticks a light once a real agent has shown it. */
function trackSeen(s) {
  if (setup.step !== 'try' || !s.display) return;
  for (const x of s.display.sessions) if (x.tracked) setup.seen.add(x.state);
}

// ---------------------------------------------------------------- Add a cube
// A section of the window, under Cubes in the sidebar: plug it in (step 1), name it and pick its
// finish (2), go wireless (3). A cube that joins while the window is elsewhere (status.newcomer)
// opens it on step 2. Debug may show any step (status.adding).
const adding = {
  open: false,
  step: 1,
  known: new Set(),   // the cubes there before: the new one is the first that isn't
  id: null,           // the new cube, once it answered
  name: '',
  finish: 'graphite',
  simulated: false,   // opened by Debug
};

function openAdding(id = null, step = null) {
  closePopover();
  adding.open = true;
  adding.known = new Set(((current && current.cubes) || []).map((c) => c.id).filter((x) => x !== id));
  adding.id = id;
  adding.step = step || (id ? 2 : 1);
  const c = id && cubeById(current, id);
  adding.name = c ? c.name : '';
  adding.finish = c ? c.finish : 'graphite';
  for (const n of ['addExtra1', 'addExtra2', 'addExtra3', 'addActions']) $(n).dataset.key = '';
  show('adding', true);
  renderAdding();
}

/** Leaves the flow (show() calls it on the way to another section): a new cube keeps the name it has. */
function leaveAdding() {
  if (!adding.open) return;
  const c = adding.id && cubeById(current, adding.id);
  if (c && !c.named && !adding.simulated) tm.configureCube(c.id, { named: true });
  adding.open = false;
  adding.simulated = false;
  clearFlash();
  syncPreview();
}

function closeAdding() {
  if (!adding.open) return;
  leaveAdding();
  show('cubes', true);
  if (current) renderHome(current);
}

/** The finish, picked as the design picks it (Cube v2): its name, then three round swatches. In a cube's gear, `id` is that cube's. */
function finishPicker(chosen, id = null) {
  return el('div', { className: 'finishes', role: 'radiogroup', 'aria-label': 'Finish' },
    el('span', { className: 'finish-name', textContent: FINISHES[chosen] }),
    ...['signal', 'chalk', 'graphite'].map((f) => el('button', {
      type: 'button', role: 'radio', className: `finish f-${f}`, 'aria-checked': String(chosen === f), 'aria-label': FINISHES[f], title: FINISHES[f],
      dataset: id ? { cubeFinish: id, finish: f } : { addFinish: f },
    })));
}

function renderAdding() {
  const s = current;
  if (!adding.open || !s) return;
  // Step 1: the first cube that answers and wasn't there before.
  if (adding.step === 1) {
    const found = (s.cubes || []).find((c) => !adding.known.has(c.id) && reached(c));
    if (found) {
      adding.id = found.id;
      adding.name = found.name;
      adding.finish = found.finish;
      adding.step = 2;
    }
  }
  const c = adding.id ? cubeById(s, adding.id) : null;
  const board = adding.step === 1 ? (s.boards || [])[0] : null;
  const air = Boolean(c) && viaOf(c) === 'bluetooth';
  for (const li of $('addSteps').children) {
    const n = Number(li.dataset.addStep);
    const done = n < adding.step || (n === 3 && air);
    li.classList.toggle('past', done);
    li.classList.toggle('active', n === adding.step && !done);
    if (n === adding.step) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
    li.querySelector('.number').textContent = done ? '✓' : String(n);
  }
  $('addTitle').textContent = adding.step === 1 ? 'Plug in your new cube' : adding.step === 2 ? 'Your new cube is here' : `${c ? c.name : 'Your cube'} is ready`;
  $('addHelp').hidden = adding.step !== 1;
  // Step 1 says what it waits for, as the design does: three dots, Waiting…
  $('addStatus1').replaceChildren(...(adding.step === 1
    ? [el('span', { className: `dot ${board ? board.connection.tone : 'search'}` }), board ? board.connection.short : 'Waiting…']
    : []));

  // The cube on screen: its finish, picked as it is picked, and its light once it answers.
  const want = wantedPreview();
  const light = c ? (want && want.id === c.id ? { bands: [want.state], global: want.state } : lightOf(s, c.id)) : { bands: ['idle'], global: 'idle' };
  const box = $('addCube');
  if (changed(box, [adding.finish, light.bands, Boolean(c), viaOf(c)])) {
    box.replaceChildren(viaBadge(c || {}), cubeFace(adding.finish, c ? light.bands : ['off'], 'Your new cube'));
    box.classList.toggle('waiting', !c);
  }

  // Under the step at work: what it needs.
  const v = board && board.connection;
  if (changed($('addExtra1'), [adding.step, v])) {
    $('addExtra1').replaceChildren(...(adding.step === 1 && v && v.tone === 'warn' ? [
      el('span', { className: 'extra-text' }, ...tagged(v.detail || v.title)),
      v.update ? updateButton(v, { className: 'button primary', dataset: { addAct: 'update', target: board.key } })
        : v.retry ? el('button', { type: 'button', className: 'button', textContent: 'Try Again', dataset: { addAct: 'retry', target: board.key } }) : null,
    ].filter(Boolean) : []));
  }
  if (changed($('addExtra2'), [adding.step, adding.finish, adding.id])) {
    $('addExtra2').replaceChildren(...(adding.step === 2 ? [
      el('input', { type: 'text', id: 'addName', className: 'field', value: adding.name, maxLength: 24, spellcheck: false, placeholder: 'Desk, Studio, Kitchen…', 'aria-label': 'Name' }),
      finishPicker(adding.finish),
    ] : []));
  }
  const wireless = !c ? '' : air ? 'Connected over Bluetooth: it works without the cable now.'
    : c.wireless === 'paired' ? 'Paired: turn on Bluetooth, then unplug the cable.'
      : c.wireless === 'unsupported' ? 'Its firmware has no Bluetooth: it stays on the cable.'
        : 'Checking whether it can go wireless…';
  if (changed($('addExtra3'), [adding.step, wireless])) {
    $('addExtra3').replaceChildren(...(adding.step === 3 ? [el('span', { className: 'extra-text', textContent: wireless })] : []));
  }
  if (changed($('addActions'), [adding.step])) {
    $('addActions').replaceChildren(...(adding.step === 1 ? [el('button', { type: 'button', className: 'button quiet-button', textContent: 'Cancel', dataset: { addAct: 'cancel' } })]
      : adding.step === 2 ? [
        el('button', { type: 'button', className: 'button quiet-button', textContent: 'Cancel', dataset: { addAct: 'cancel' } }),
        el('button', { type: 'button', className: 'button primary', textContent: 'Continue', dataset: { addAct: 'name' } })]
        : [el('button', { type: 'button', className: 'button primary', textContent: 'Done', dataset: { addAct: 'done' } })]));
  }
  syncPreview();
}

$('home').addEventListener('click', (e) => {
  const b = e.target.closest('[data-add-act], [data-add-finish]');
  if (!b || !adding.open) return;
  if (b.dataset.addFinish) {
    adding.finish = b.dataset.addFinish;
    renderAdding();
    const again = document.querySelector(`[data-add-finish="${adding.finish}"]`);
    if (again) again.focus();
    return;
  }
  switch (b.dataset.addAct) {
    case 'back':
    case 'cancel':
    case 'done': closeAdding(); break;
    case 'update': tm.updateCube(b.dataset.target); break;
    case 'retry': tm.retryLink(b.dataset.target); break;
    case 'name': {
      const name = $('addName').value.trim();
      if (adding.id && !adding.simulated) tm.configureCube(adding.id, { ...(name ? { name } : {}), finish: adding.finish, named: true });
      adding.step = 3;
      renderAdding();
      break;
    }
    default: break;
  }
});
$('home').addEventListener('keydown', (e) => {
  if (!adding.open) return;
  if (e.key === 'Enter' && e.target.id === 'addName') { e.preventDefault(); document.querySelector('[data-add-act="name"]').click(); }
  if (e.key === 'Escape' && !e.target.closest('#cubeDropdown')) closeAdding();
});
$('home').addEventListener('input', (e) => { if (e.target.id === 'addName') adding.name = e.target.value; });

/** A cube that joins outside the flow (plugged in from anywhere): the flow opens on naming it. Debug may open any step. */
function syncAdding(s) {
  if (s.adding) {
    const step = s.adding.step;
    if (!adding.open || adding.step !== step || adding.id !== s.adding.id) {
      openAdding(step === 1 ? null : s.adding.id, step);
      adding.simulated = true;
    }
    // Another option at the same step (a bare board, Bluetooth now): the same flow, drawn again.
    renderAdding();
    return;
  }
  if (adding.simulated) { adding.simulated = false; closeAdding(); return; }
  if (!adding.open && !setup.open && s.newcomer && !(s.setup && s.setup.pending)) {
    const c = cubeById(s, s.newcomer);
    if (c && !c.named) openAdding(c.id, 2);
  }
  if (adding.open) renderAdding();
}

// ---------------------------------------------------------------- render
function render(s) {
  if (!s) return;
  current = s;
  renderHome(s);
  renderTools($('tools'), s.tools || [], s.running || {});
  $('toolsNote').hidden = (s.tools || []).some((t) => t.installed);
  renderLogin(s);
  renderUpdates(s);
  renderHub(s);
  const pending = s.setup && s.setup.pending;
  if (!setup.open && pending) openSetup(pending);
  else if (setup.open && setup.only && pending !== 'cube') closeSetup();  // unplugged, or confirmed
  if (setup.open) {
    trackSeen(s);
    renderSetup();
  }
  syncAdding(s);
  syncPreview();
  renderDebug(s);
}

// ---------------------------------------------------------------- sound (Web Audio)
// The app sends a sound only for the cubes whose sound is on (their speaker button).
let audio = null;
function note(freq, start, duration, volume) {
  const o = audio.createOscillator();
  const g = audio.createGain();
  o.type = 'sine';
  o.frequency.value = freq;
  g.gain.setValueAtTime(0, audio.currentTime + start);
  g.gain.linearRampToValueAtTime(volume, audio.currentTime + start + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + start + duration);
  o.connect(g).connect(audio.destination);
  o.start(audio.currentTime + start);
  o.stop(audio.currentTime + start + duration + 0.05);
}
function play(type) {
  if (!type) return;
  if (!audio) audio = new AudioContext();
  if (audio.state === 'suspended') audio.resume();
  if (type === 'chime') { note(1046.5, 0, 0.6, 0.25); note(784, 0.18, 0.9, 0.22); } else { note(1318.5, 0, 0.35, 0.12); }
}

/** A cube's speaker button: its chime on this computer, on or off; a ding when it turns on. */
function toggleSound(id) {
  const c = cubeById(current, id);
  if (!c) return;
  tm.configureCube(id, { sound: !c.sound });
  if (!c.sound) play('ding');
}

// ---------------------------------------------------------------- actions
function showMessage(box, text, error) {
  box.querySelector('pre').textContent = text;
  box.className = `message${error ? ' error' : ''}`;
  box.hidden = false;
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-dismiss]');
  if (b) b.closest('.message').hidden = true;
});

/** Connect and Disconnect, in Agents and in the setup. */
async function toolClick(e, box) {
  const b = e.target.closest('button[data-action]');
  if (!b || busy) return;
  busy = b.dataset.tool;
  render(await tm.status());
  try {
    const r = await tm[b.dataset.action](b.dataset.tool);
    showMessage(box, r.message, !r.ok);
  } catch (err) {
    showMessage(box, String((err && err.message) || err), true);
  } finally {
    busy = null;
    render(await tm.status());
  }
}
$('tools').addEventListener('click', (e) => toolClick(e, $('message')));
$('setupTools').addEventListener('click', (e) => toolClick(e, $('setupMessage')));

// Every setting returns the new display: show it right away, the status follows.
async function act(promise) {
  const display = await promise;
  if (display && current) render({ ...current, display });
}

/** A session's Go to Session: says so on the button, a moment, when it can't be found. */
async function goTo(b) {
  if (await tm.focusSession(b.dataset.focus)) return;
  b.classList.add('missing');
  b.textContent = 'Not Found';
  setTimeout(() => { b.classList.remove('missing'); b.textContent = '↗'; }, 2000);
}

/** A switch answers on the click, before the app confirms. */
function flip(b) {
  const on = b.getAttribute('aria-checked') !== 'true';
  b.setAttribute('aria-checked', String(on));
  return on;
}

$('home').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if ('login' in b.dataset) tm.setLogin(flip(b));
  if (b.dataset.open) show(b.dataset.open, true);
  if ('addCube' in b.dataset) openAdding();
  if (b.dataset.cubeSettings) openPopover(b.dataset.cubeSettings, b);
  if (b.dataset.cubeSound) toggleSound(b.dataset.cubeSound);
  if (b.dataset.cubeMagnet) { const m = cubeById(current, b.dataset.cubeMagnet); if (m) tm.cubeMagnet(m.id, !m.magnet); }
  if (b.dataset.retry) tm.retryLink(b.dataset.retry);
  if (b.dataset.updateCube) tm.updateCube(b.dataset.updateCube);
  if (b.dataset.cubeMenu) openDropdown(b.dataset.cubeMenu, b);
  if (b.dataset.focus && !b.disabled) goTo(b);
});
// A session: a right click opens its menu (its cube, going to it, ignoring its project); so do Enter and Space on a card.
$('home').addEventListener('contextmenu', (e) => {
  const row = e.target.closest('.srow[data-key], .card[data-session]');
  if (!row) return;
  e.preventDefault();
  tm.sessionMenu(row.dataset.key || row.dataset.session);
});
$('home').addEventListener('keydown', (e) => {
  const card = e.target.closest && e.target.closest('.card[data-session]');
  if (!card || (e.key !== 'Enter' && e.key !== ' ')) return;
  e.preventDefault();
  tm.sessionMenu(card.dataset.session);
});

$('copyCurl').addEventListener('click', async () => {
  const b = $('copyCurl');
  let copied = false;
  try {
    await navigator.clipboard.writeText($('curl').textContent);
    copied = true;
  } catch {
    const range = document.createRange();
    range.selectNodeContents($('curl'));
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    copied = document.execCommand('copy');
    if (copied) getSelection().removeAllRanges();
  }
  b.textContent = copied ? 'Copied' : 'Press ⌘C';
  setTimeout(() => { b.textContent = 'Copy'; }, 1500);
});

$('setup').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.go) go(b.dataset.go);
  if ('login' in b.dataset) tm.setLogin(flip(b));
  const c = setupCube(current);
  if ('setupSound' in b.dataset && c) { flip(b); toggleSound(c.id); }
  if (b.dataset.setupMode && c) act(tm.cubeMode(c.id, b.dataset.setupMode));
  switch (b.dataset.act) {
    case 'yes':
    case 'cube-anyway': save({ cube: true }, setup.only ? null : 'agents'); break;
    case 'no': setup.answer = 'no'; renderSetup(); break;
    case 'check': setup.answer = null; renderSetup(); break;
    case 'skip-cube': go('agents'); break;
    case 'retry': tm.retryLink(b.dataset.target || null); break;
    case 'update-cube': tm.updateCube(b.dataset.target); break;
    case 'show': if (c) flashLight(b.dataset.state, c.id); break;
    case 'assign': act(tm.assign(b.dataset.key, b.dataset.cube)); break;
    case 'done': save({ done: true }); break;
    // Skipped with a cube plugged in: don't ask about that cube again.
    case 'skip': save(setup.only || setupCube(current) ? { done: true, cube: true } : { done: true }); break;
    default: break;
  }
});
$('checkUpdates').addEventListener('click', checkUpdates);
$('updateDownload').addEventListener('click', () => tm.openUpdate());
$('runSetup').addEventListener('click', () => openSetup('all'));
$('uninstall').addEventListener('click', () => tm.uninstall());
document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === ',' && !setup.open) { e.preventDefault(); show('general', true); }
  if (e.key === 'Escape' && popover.id) closePopover();
  if (e.key === 'Escape' && dropdown.key) closeDropdown(true);
});

$('h-here').textContent = `On ${HERE}`;
for (const n of document.querySelectorAll('[data-here-name]')) n.textContent = HERE;
tm.onSound(play);
// Menu bar › Settings…: General, unless a setup still has to be done (its last step has the settings).
tm.onOpenSettings(() => {
  if (setup.open && !(current && current.setup && current.setup.pending)) closeSetup();
  if (setup.open) return;
  show('general', true);
});
// Menu bar › a session, or "with no cube": the window on that section.
tm.onOpenPane((pane) => {
  if (setup.open || !['cubes', 'sessions', 'agents', 'general'].includes(pane)) return;
  show(pane, true);
});


// ---------------------------------------------------------------- debug (from a clone, lib/debug.js)
/** One box per state to show instead of the real one: ticking one unticks the rest of its group, unticking goes back to the real status. */
function buildDebug(info) {
  if (!info) return;
  document.body.classList.add('has-debug');
  $('debug').hidden = false;
  // Groups with the same key (the cube's) are one choice: a box ticked in one unticks the others.
  const groups = Object.entries(info.groups).map(([name, { key, label, options }]) => el('fieldset', { className: 'debug-group' },
    el('legend', { textContent: label }),
    ...Object.entries(options).map(([option, text]) => el('label', { className: 'debug-option' },
      el('input', { type: 'checkbox', dataset: { group: key || name, option } }), text))));
  $('debugGroups').replaceChildren(...groups);
  $('debugGroups').addEventListener('change', (e) => {
    const box = e.target;
    tm.simulate(`${box.dataset.group}:${box.checked ? box.dataset.option : 'real'}`);
  });
  $('debugReset').addEventListener('click', () => tm.simulate('reset'));
  $('debugToggle').addEventListener('click', () => openDebug($('debugPanel').hidden));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('debugPanel').hidden) openDebug(false); });
  if (current) renderDebug(current);
}

function openDebug(open) {
  $('debugPanel').hidden = !open;
  $('debugToggle').setAttribute('aria-expanded', String(open));
}

function renderDebug(s) {
  const chosen = s.simulated;
  if (!chosen || $('debug').hidden) return;
  for (const box of $('debugGroups').querySelectorAll('input')) box.checked = chosen[box.dataset.group] === box.dataset.option;
  const on = Object.values(chosen).filter((v) => v !== 'real').length;
  $('debug').classList.toggle('on', on > 0);
  $('debugCount').hidden = !on;
  $('debugCount').textContent = on;
  $('debugReset').disabled = !on;
}

tm.debug().then(buildDebug);

Promise.all([tm.words(), tm.status()]).then(([words, s]) => {
  ({ labels: LABELS, agents: AGENTS, errors: ERRORS } = words);
  tm.onStatus(render);
  render(s);
});
