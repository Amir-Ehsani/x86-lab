import { modes, regInfo, aliases, hex, integer, flagBits, instructionGroups, mnemonics } from './cpu.js';
import { machineBuilder, inspectorGroups } from './machine.js';

const programs = {
  transfer: { name: 'Register transfer', mode: 64, source: `; Copy a value between registers
mov rbx, 0x39
mov rax, rbx
add rax, 0x07

; Pass the result through the stack
push rax
xor rcx, rcx
pop rdx
hlt` },
  fibonacci: { name: 'Fibonacci loop', mode: 32, source: `; EAX holds Fibonacci(10) after the loop
mov eax, 0
mov ebx, 1
mov ecx, 10

next:
  mov edx, eax
  add edx, ebx
  mov eax, ebx
  mov ebx, edx
  loop next
hlt` },
  flags: { name: 'Flags and branches', mode: 32, source: `; The byte wraps to zero, setting ZF and CF
mov al, 0xFF
add al, 1
jz overflowed
mov ebx, 0
jmp done

overflowed:
  mov ebx, 0x39
done:
  hlt` },
  stack: { name: 'Call and return', mode: 32, source: `; Pass an argument on the stack
mov eax, 21
push eax
call twice
add esp, 4
hlt

twice:
  mov eax, [esp + 4]
  add eax, eax
  ret` },
  memory: { name: 'Little-endian memory', mode: 32, source: `; Memory stores the low byte first
mov eax, 0x12345678
mov dword [0x200], eax
mov bl, byte [0x200]
mov cx, word [0x201]
mov edx, dword [0x200]
hlt` },
  real: { name: '8086 segmented memory', mode: 16, source: `; DS:BX resolves to physical 0x1020
mov ax, 0x0100
mov ds, ax
mov bx, 0x0020
mov word [bx], 0x1234
mov cx, [bx]
hlt` },
  vector: { name: 'Packed integer addition', mode: 64, source: `; Add four 32-bit lanes independently
mov eax, 0x0000002A
mov ebx, 0x00000010
movd xmm0, eax
movd xmm1, ebx
paddd xmm0, xmm1
movd ecx, xmm0
hlt` },
  wide: { name: '64-bit register aliases', mode: 64, source: `; An EAX write clears the upper half of RAX
mov rax, 0x123456789ABCDEF0
mov ah, 0x39
mov r8, rax
mov eax, 0x39
mov r9, rax
hlt` },
  console: { name: 'Linux console output', mode: 64, source: `; Print 13 bytes using Linux write(1, message, 13)
section .data
message db "Hello, world", 10

section .text
_start:
  mov eax, 1
  mov edi, 1
  lea rsi, [rel message]
  mov edx, 13
  syscall

  mov eax, 60
  xor edi, edi
  syscall` },
  floating: { name: 'x87 floating-point stack', mode: 32, source: `; Add 1.0 and 1.0 and store the result as a float
finit
fld1
fld1
faddp
fstp dword [0x0200]
hlt` },
};

const $ = id => document.getElementById(id);
const editor = $('editor');
const highlighted = $('source-display');
const lineNumbers = $('line-numbers');
const speed = $('speed');
const modeSelect = $('mode');
const exampleSelect = $('examples');
const groupSelect = $('register-group');
const stages = [...document.querySelectorAll('.stage')];
const tabs = [...document.querySelectorAll('.inspector-tabs button')];
const flowView = $('cpu-view');
const canvas = $('wires');
const wireContext = canvas.getContext('2d');
const motion = matchMedia('(prefers-reduced-motion: reduce)');
const storageKey = 'x86-lab-workbench-v1';

function loadWorkspace() {
  try { return JSON.parse(localStorage.getItem(storageKey)) ?? {}; }
  catch { return {}; }
}

const saved = loadWorkspace();
let mode = saved.settingsVersion === 3 && modes[saved.mode] ? Number(saved.mode) : 64;
const speedDelays = [30000, 20000, 15000, 10000, 8000, 6000, 5000, 4000, 3000, 2000, 1500, 1000, 680, 500, 340, 200, 100, 50, 0];
let theme = saved.theme === 'light' ? 'light' : 'dark';
let watched = Array.isArray(saved.watched) ? [...new Set(saved.watched.filter(name => typeof name === 'string'))] : ['RAX', 'RBX', 'RCX', 'RDX'];
let program, cpu, failure, groups, preview, buildMachine;
let playing = false, runTimer, runSteps;
let decimal = false, memoryBase = 0x0200, tab = 'registers';
let animation, animationStarted = 0, activeEvent, phase = 0;
let memoryNotice = '';
let reachedRunLimit = false;
let sourceDirty = false;

function saveWorkspace() {
  try { localStorage.setItem(storageKey, JSON.stringify({ settingsVersion: 3, mode, source: editor.value, speedIndex: Number(speed.value), theme, watched })); }
  catch { /* The editor still works with browser storage disabled. */ }
}

function node(tag, text = '', className = '') {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className) element.className = className;
  return element;
}

function setText(id, text) {
  const element = $(id);
  if (element.textContent !== text) element.textContent = text;
}

function regText(value, width) {
  return decimal ? value.toString() : hex(value, width);
}

function tokenClass(token) {
  if (token.startsWith(';')) return 'token-comment';
  if (token.endsWith(':')) return 'token-label';
  if (mnemonics.has(token.toUpperCase()) || /^(byte|word|dword|qword|ptr|section|bits|db|dw|dd|dq)$/i.test(token)) return 'token-op';
  if (regInfo(token, mode)) return 'token-register';
  if (integer(token) !== null) return 'token-number';
  return '';
}

function renderEditor(follow = false) {
  const gutter = document.createDocumentFragment();
  const text = document.createDocumentFragment();
  const failed = new Set(sourceDirty ? [] : program.errors.map(error => error.line));
  const instructions = new Map(program.instructions.map(instruction => [instruction.line, instruction]));
  if (failure?.line) failed.add(failure.line);
  const last = sourceDirty ? null : cpu.last?.instruction.line;
  const current = sourceDirty || cpu.done ? null : cpu.current?.line;
  editor.value.split('\n').forEach((line, index) => {
    const number = index + 1;
    const status = (current === number ? ' current' : last === number ? ' executed' : '') + (failed.has(number) ? ' error' : '');
    const display = node('div', '', 'source-line' + status);
    for (const [position, match] of [...line.matchAll(/;.*|"[^"]*"|'[^']*'|[.$\w]+:?|[^.$\w;"']+|./g)].entries()) {
      const token = match[0];
      const instruction = instructions.get(number);
      const style = tokenClass(token) || (position < 4 && instruction?.op === token.toUpperCase() ? 'token-op' : '');
      display.append(style ? node('span', token, style) : document.createTextNode(token));
    }
    if (!line.length) display.append('\u00a0');
    text.append(display);
    gutter.append(node('div', String(number), 'gutter-row' + status));
  });
  highlighted.replaceChildren(text);
  lineNumbers.replaceChildren(gutter);
  if (follow && current) {
    const rowTop = (current - 1) * 26 + 13;
    if (rowTop < editor.scrollTop || rowTop + 26 > editor.scrollTop + editor.clientHeight) {
      editor.scrollTop = Math.max(0, rowTop - editor.clientHeight / 3);
    }
  }
  syncEditor();
}

function syncEditor() {
  highlighted.scrollTop = editor.scrollTop;
  highlighted.scrollLeft = editor.scrollLeft;
  lineNumbers.style.transform = 'translateY(' + (-editor.scrollTop) + 'px)';
  const lines = editor.value.slice(0, editor.selectionStart).split('\n');
  setText('source-meta', 'Ln ' + lines.length + ', Col ' + (lines.at(-1).length + 1));
}

function focusSource(line) {
  if (!line) return;
  const lines = editor.value.split('\n');
  const start = lines.slice(0, line - 1).reduce((length, text) => length + text.length + 1, 0);
  editor.focus({ preventScroll: true });
  editor.setSelectionRange(start, start + (lines[line - 1]?.length ?? 0));
  const editorRect = editor.getBoundingClientRect();
  if (editorRect.top < 0 || editorRect.bottom > innerHeight) editor.scrollIntoView({ block: 'nearest' });
  editor.scrollTop = Math.max(0, (line - 3) * 26);
  syncEditor();
}

function resetGroups() {
  const current = groupSelect.value;
  groups = new Map(inspectorGroups(mode));
  groupSelect.replaceChildren(new Option('All registers', 'All'), ...[...groups.keys()].map(name => new Option(name === 'General' ? 'General purpose' : name, name)));
  if (groups.has(current)) groupSelect.value = current;
}

function registerRow(info) {
  const row = node('button', '', 'reg-row');
  row.type = 'button';
  row.dataset.register = info.name;
  const value = info.reference ? 'Reference' : regText(cpu.value(info), info.width);
  row.title = info.description + ' · ' + (info.reference ? info.width + ' bits' : value);
  row.append(node('strong', info.name), node('code', value));
  if (info.reference) row.classList.add('is-reference');
  if (cpu.last?.writes.some(write => write.key && write.key === info.key && (write.changed || write.value !== write.before))
      || (info.name === cpu.config.address && cpu.last?.pc !== cpu.last?.next)) row.classList.add('changed');
  else if (cpu.last?.reads.some(read => read.key && read.key === info.key)) row.classList.add('read');
  const entry = node('div', '', 'register-entry');
  const pin = node('button', watched.includes(info.name) ? '★' : '☆', 'register-pin');
  pin.type = 'button';
  pin.dataset.pin = info.name;
  pin.disabled = Boolean(info.reference);
  pin.title = info.reference ? 'Architecture reference' : (watched.includes(info.name) ? 'Stop watching ' : 'Watch ') + info.name;
  pin.setAttribute('aria-label', pin.title);
  pin.setAttribute('aria-pressed', String(watched.includes(info.name)));
  entry.append(pin, row);
  return entry;
}

function renderRegisters() {
  const list = $('register-list');
  const scroll = list.scrollTop;
  const focused = list.contains(document.activeElement) ? document.activeElement.dataset.register : null;
  const banks = groupSelect.value === 'All' ? [...groups] : [[groupSelect.value, groups.get(groupSelect.value) ?? []]];
  const query = $('register-search').value.trim().toUpperCase();
  const width = $('register-width').value;
  list.replaceChildren(...banks.flatMap(([name, infos]) => {
    const matches = infos.filter(info => (width === 'all' || info.width === Number(width)) && (info.name.includes(query) || info.description.toUpperCase().includes(query)));
    return matches.length ? [...(groupSelect.value === 'All' ? [node('div', name + ' · ' + matches.length, 'register-heading')] : []), ...matches.map(registerRow)] : [];
  }));
  if (!list.children.length) list.append(node('p', 'No registers match these filters.', 'register-empty'));
  list.scrollTop = scroll;
  if (focused) [...list.querySelectorAll('[data-register]')].find(child => child.dataset.register === focused)?.focus({ preventScroll: true });
}

function toggleWatch(name) {
  watched = watched.includes(name) ? watched.filter(item => item !== name) : [...watched, name];
  saveWorkspace();
  renderWatch();
  renderInspector();
  renderWatchOptions();
}

function renderWatch() {
  const infos = [...groups.values()].flat();
  const cards = watched.map(name => {
    const info = infos.find(item => item.name === name && !item.reference);
    const value = info ? cpu.value(info) : 0n;
    const previous = info && cpu.last ? cpu.value(info, cpu.last.previous) : value;
    const card = node('article', '', 'watch-card' + (value !== previous ? ' changed' : ''));
    const head = node('div', '', 'watch-card-head');
    const remove = node('button', '×', 'watch-remove');
    remove.type = 'button';
    remove.dataset.unwatch = name;
    remove.setAttribute('aria-label', 'Stop watching ' + name);
    head.append(node('strong', name), node('span', info ? info.width + '-bit' : 'Inactive in this mode'), remove);
    const display = node('code', info ? regText(value, info.width) : '—', 'watch-value');
    display.title = info ? hex(value, info.width) : 'Select a CPU mode that supports ' + name;
    const bits = node('div', '', 'watch-bits');
    const count = Math.min(info?.width ?? 32, 32);
    bits.setAttribute('aria-label', 'Lowest ' + count + ' bits');
    for (let i = count - 1; i >= 0; i--) {
      const on = Boolean((value >> BigInt(i)) & 1n);
      const bit = node('span', '', 'watch-bit' + (on ? ' on' : ''));
      bit.title = 'Bit ' + i + ' = ' + Number(on);
      bits.append(bit);
    }
    const footer = node('div', '', 'watch-card-foot');
    footer.append(node('span', info && value !== previous ? '← ' + hex(previous) : info ? 'Low ' + count + ' bits' : 'Saved selection'));
    footer.append(node('span', info ? value.toString() + ' dec' : ''));
    card.append(head, display, bits, footer);
    return card;
  });
  $('watch-cards').replaceChildren(...cards);
  if (!cards.length) $('watch-cards').append(node('p', 'Choose registers or use the stars in the inspector to add a live watch.', 'watch-empty'));
}

function renderWatchOptions() {
  const query = $('watch-search').value.trim().toUpperCase();
  const options = [...groups].flatMap(([bank, infos]) => {
    const matches = infos.filter(info => !info.reference && info.name.includes(query));
    if (!matches.length) return [];
    const rows = matches.map(info => {
      const label = node('label', '', 'watch-option');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = watched.includes(info.name);
      input.dataset.watch = info.name;
      label.append(input, node('strong', info.name), node('span', info.width + ' bits'));
      return label;
    });
    return [node('h3', bank), ...rows];
  });
  $('watch-options').replaceChildren(...options);
}

function applyTheme() {
  document.documentElement.dataset.theme = theme;
  $('theme-toggle').textContent = theme === 'dark' ? 'Light theme' : 'Dark theme';
  $('theme-toggle').setAttribute('aria-label', 'Switch to ' + (theme === 'dark' ? 'light' : 'dark') + ' theme');
  cancelAnimationFrame(animation);
  requestAnimationFrame(drawWires);
}

function executionDelay() {
  return speedDelays[Number(speed.value)];
}

function updateSpeed() {
  const delay = executionDelay();
  const label = delay === 0 ? 'Maximum' : delay < 1000 ? delay + ' ms / instruction' : delay / 1000 + ' s / instruction';
  $('speed-label').textContent = label;
  speed.setAttribute('aria-valuetext', label);
  if (playing) {
    clearTimeout(runTimer);
    runTimer = setTimeout(runTick, delay);
  }
}

function renderFlags() {
  const info = regInfo(cpu.config.flags, mode);
  setText('flags-name', info.name);
  setText('flags-value', regText(cpu.value(info), info.width));
  const list = $('flag-list');
  const scroll = list.scrollTop;
  const rows = Object.entries(flagBits).filter(([, [bit]]) => mode !== 16 || bit <= 11).map(([name, [bit, description]]) => {
    const on = cpu.flag(name);
    const row = node('div', '', 'reg-row flag-row');
    if (cpu.last?.flags.includes(name)) row.classList.add('changed');
    row.title = description + ' · bit ' + bit;
    row.append(node('strong', name), node('span', description, 'flag-label'), node('code', String(on), 'flag-bit' + (on ? ' on' : '')));
    return row;
  });
  list.replaceChildren(...rows);
  list.scrollTop = scroll;
}

function renderMemory() {
  const list = $('memory-list');
  const rows = [];
  for (let base = memoryBase; base < Math.min(0x100000, memoryBase + 64); base += 8) {
    const row = node('div', '', 'mem-row');
    row.append(node('span', hex(BigInt(base), 20), 'address'));
    for (let address = base; address < base + 8; address++) {
      const byte = cpu.memory.get(address) ?? 0;
      const cell = node('span', byte.toString(16).toUpperCase().padStart(2, '0'));
      cell.title = hex(BigInt(address)) + ' = ' + String(byte);
      if (byte) cell.classList.add('populated');
      if (cpu.last?.memory.has(address)) cell.classList.add('written');
      row.append(cell);
    }
    rows.push(row);
  }
  list.replaceChildren(...rows);
  $('memory-error').hidden = !memoryNotice;
  setText('memory-error', memoryNotice);
}

function renderInspector() {
  if (tab === 'registers') renderRegisters();
  else if (tab === 'flags') renderFlags();
  else renderMemory();
  const hint = {
    registers: groupSelect.value === 'General' ? 'Select a register to inspect its bits' : 'Select a register for details',
    flags: 'Highlighted flags changed on the last step',
    memory: 'Bytes shown in address order',
  }[tab];
  $('inspector-foot').firstElementChild.textContent = hint;
}

function selectTab(name, focus = false) {
  tab = name;
  for (const button of tabs) {
    const selected = button.id === 'tab-' + name;
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
    $(button.getAttribute('aria-controls')).hidden = !selected;
    if (selected && focus) button.focus();
  }
  renderInspector();
}

function registerDetails(name) {
  const info = [...groups.values()].flat().find(reg => reg.name === name);
  if (!info) return;
  pause();
  setText('register-title', info.name);
  const description = node('p', info.description + ' · ' + info.width + ' bits');
  const detail = $('register-detail');
  detail.replaceChildren(description);
  if (info.reference) {
    detail.append(node('p', 'This register is available as an architectural reference.'));
  } else {
    const value = cpu.value(info);
    detail.append(node('code', hex(value, info.width) + ' · ' + value.toString() + ' unsigned', 'detail-value'));
    if (info.width <= 64) {
      const bits = node('div', '', 'bit-grid');
      for (let bit = info.width - 1; bit >= 0; bit--) {
        const on = (value >> BigInt(bit)) & 1n;
        const item = node('span', String(bit), 'bit' + (on ? ' on' : ''));
        item.append(node('b', String(on)));
        item.setAttribute('aria-label', 'Bit ' + bit + ' is ' + on);
        bits.append(item);
      }
      detail.append(bits);
    }
    for (const alias of aliases(info, mode).filter(alias => alias.name !== info.name)) {
      const row = node('div', '', 'alias-row');
      row.append(node('strong', alias.name), node('code', hex(cpu.value(alias), alias.width)));
      detail.append(row);
    }
  }
  $('register-dialog').showModal();
}

function primaryWrite(event) {
  return event?.writes.find(write => write.group !== 'Control' && write.name !== cpu.config.stack) ?? event?.writes[0];
}

function primaryRead(event, write) {
  if (!event) return undefined;
  const relevant = event.reads.filter(read => read.key !== write?.key || read.group !== write?.group || !read.key);
  return relevant.at(-1) ?? event.reads.at(-1);
}

function displayOperand(operand) {
  return operand ? regText(operand.value, operand.group === 'Immediate' ? 0 : operand.width) : '—';
}

function opClass(op) {
  if (!op) return 'IDLE';
  if (/^(J|LOOP|CALL|RET)/.test(op)) return 'CONTROL';
  if (['PUSH', 'POP', 'LEAVE'].some(name => op.startsWith(name))) return 'STACK';
  if (/^(V?P(XOR|AND|OR|ADD|SUB)|MOV[QD]|KMOV)/.test(op)) return 'VECTOR';
  if (/^(MOV|XCHG|LEA)/.test(op)) return 'TRANSFER';
  if (['NOP', 'HLT'].includes(op)) return 'CONTROL';
  if (['CLC', 'STC', 'CMC', 'CLD', 'STD', 'SAHF', 'LAHF'].includes(op)) return 'FLAGS';
  return 'ALU';
}

function renderFlow() {
  const executed = cpu.last;
  const event = executed ?? preview;
  const instruction = executed?.instruction ?? cpu.current;
  const write = primaryWrite(event);
  const read = primaryRead(event, write);
  const access = event && [...event.writes, ...event.reads].find(operand => operand.group === 'Memory');
  const destination = $('flow-target');
  setText('flow-instruction-label', executed ? 'Last instruction' : 'Next instruction');
  setText('flow-code', instruction ? instruction.op + (instruction.operands.length ? ' ' + instruction.operands.join(', ') : '') : 'No instruction');
  setText('flow-op', instruction?.op ?? '—');
  setText('flow-core-label', opClass(instruction?.op));
  setText('flow-read-name', read?.name ?? '—');
  setText('flow-read-value', displayOperand(read));
  $('flow-source').title = event?.reads.map(operand => operand.name + ' = ' + displayOperand(operand)).join('\n') ?? '';
  setText('flow-write-name', write?.name ?? (event?.branch ? cpu.config.address : '—'));
  let destinationText = event?.branch && !write ? hex(BigInt(executed ? event.next : event.pc), mode)
    : write && !executed ? displayOperand({ ...write, value: write.before }) : displayOperand(write);
  if (!instruction) destinationText = '—';
  setText('flow-write-value', destinationText);
  destination.title = executed?.writes.map(operand => operand.name + ' = ' + displayOperand(operand)).join('\n') ?? '';
  setText('flow-flag-value', executed?.flags.length ? executed.flags.join(' · ') : 'No changes');
  setText('flow-memory-value', executed && access ? access.name : 'No access');
  drawWires();
}

function summary(event) {
  const write = primaryWrite(event);
  const parts = [];
  if (write) parts.push(write.name + ' ← ' + displayOperand(write));
  if (event.branch) parts.push(event.branch.taken ? 'Jump to ' + event.branch.label : 'Branch skipped');
  if (event.flags.length) parts.push(event.flags.join(', ') + ' changed');
  if (event.instruction.op === 'HLT') parts.push('CPU halted');
  if (event.outputChange) parts.push(event.outputChange + ' bytes to console');
  if (!parts.length) parts.push('No register or flag changes');
  return parts.join(' · ');
}

function traceRow(step, instruction, effect, state, line, cssState = '') {
  const row = node('button', '', 'trace-grid trace-row ' + cssState);
  row.type = 'button';
  if (line) row.dataset.line = String(line);
  else row.disabled = true;
  row.title = effect;
  row.append(node('span', String(step).padStart(2, '0')), node('span', instruction, 'trace-op'),
    node('span', effect), node('span', state, 'trace-state ' + cssState));
  return row;
}

function renderTrace() {
  setText('trace-counter', cpu.cycles + (cpu.cycles === 1 ? ' instruction executed' : ' instructions executed'));
  const list = $('trace-rows');
  const rows = [];
  const errors = failure ? [...program.errors, ...(!program.errors.includes(failure) ? [failure] : [])] : [];
  for (const error of errors.slice(0, 32)) {
    rows.push(traceRow('—', error.line ? 'Line ' + error.line : 'Program', error.message, 'Error', error.line, 'error'));
  }
  if (cpu.history.length) {
    for (const event of cpu.history.slice(-80).reverse()) rows.push(traceRow(event.cycle, event.instruction.text, summary(event), 'Executed', event.instruction.line));
  } else if (!rows.length) {
    const [current, next] = program.instructions;
    if (current) rows.push(traceRow(1, current.text, preview ? summary(preview) : 'Ready for first step', 'Next', current.line, 'next'));
    if (next) rows.push(traceRow(2, next.text, 'Waiting for previous instruction', 'Queued', next.line));
    if (!current) rows.push(traceRow('—', 'No instructions', 'Enter assembly in the source editor.', 'Idle'));
  }
  list.replaceChildren(...rows);
  list.scrollTop = 0;
  $('console-output').hidden = !cpu.output;
  setText('output', cpu.output ?? '');
}

function drawWires() {
  if (!wireContext) return;
  const rect = flowView.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const scale = Math.min(devicePixelRatio, 2);
  const width = Math.round(rect.width * scale), height = Math.round(rect.height * scale);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const ctx = wireContext;
  const palette = getComputedStyle(document.documentElement);
  const wire = palette.getPropertyValue('--wire').trim();
  const activeWire = palette.getPropertyValue('--wire-active').trim();
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.clearRect(0, 0, rect.width, rect.height);
  const measure = id => {
    const box = $(id).getBoundingClientRect();
    const left = box.left - rect.left, top = box.top - rect.top;
    return { left, top, right: left + box.width, bottom: top + box.height, x: left + box.width / 2, y: top + box.height / 2 };
  };
  const core = measure('flow-core');
  const input = measure('flow-instruction');
  const source = measure('flow-source'), target = measure('flow-target');
  const flags = measure('flow-flags'), memory = measure('flow-memory');
  const connections = [
    { points: [[input.x, input.bottom], [core.x, core.top]], at: 0, active: true },
    { points: [[source.right, source.y], [core.left, core.y]], at: .23, active: activeEvent?.reads.length },
    { points: [[core.right, core.y], [target.left, target.y]], at: .5, active: activeEvent?.writes.length || activeEvent?.branch },
    { points: [[core.x - 13, core.bottom], [core.x - 13, flags.top - 10], [flags.x, flags.top - 10], [flags.x, flags.top]], at: .57, active: activeEvent?.flags.length },
    { points: [[core.x + 13, core.bottom], [core.x + 13, memory.top - 10], [memory.x, memory.top - 10], [memory.x, memory.top]], at: .57, active: activeEvent?.memory.size || activeEvent?.reads.some(read => read.group === 'Memory') },
  ];
  const stroke = (points, color, thickness = 1) => {
    ctx.beginPath();
    points.forEach(([x, y], index) => index ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
    ctx.strokeStyle = color;
    ctx.lineWidth = thickness;
    ctx.stroke();
  };
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const duration = Math.max(1, Math.min(1200, executionDelay() * .87));
  const progress = motion.matches ? 1 : Math.max(0, Math.min(1, (performance.now() - animationStarted) / duration));
  const horizontal = [source, target];
  for (const box of horizontal) {
    const side = box === source ? box.left : box.right;
    const edge = box === source ? 10 : rect.width - 10;
    const sign = box === source ? 1 : -1;
    stroke([[side, box.y - 13], [edge + sign * 5, box.y - 13], [edge, box.y - 18], [edge, input.y + 12]], wire);
    stroke([[side, box.y + 13], [edge + sign * 5, box.y + 13], [edge, box.y + 18], [edge, flags.y + 8]], wire);
  }
  for (let offset = -24; offset <= 24; offset += 8) {
    stroke([[core.x + offset, core.top], [core.x + offset, core.top - 5]], wire);
    stroke([[core.x + offset, core.bottom], [core.x + offset, core.bottom + 5]], wire);
  }
  for (let offset = -16; offset <= 16; offset += 8) {
    stroke([[core.left, core.y + offset], [core.left - 5, core.y + offset]], wire);
    stroke([[core.right, core.y + offset], [core.right + 5, core.y + offset]], wire);
  }
  for (const { points, at, active } of connections) {
    const lit = Boolean(activeEvent && active && progress >= at);
    stroke(points, lit ? activeWire : wire, lit ? 1.5 : 1);
    const [endX, endY] = points.at(-1);
    ctx.fillStyle = lit ? activeWire : wire;
    ctx.fillRect(endX - 1.5, endY - 1.5, 3, 3);
    const amount = (progress - at) / .4;
    if (!lit || amount < 0 || amount >= 1) continue;
    const lengths = points.slice(1).map(([x, y], i) => Math.hypot(x - points[i][0], y - points[i][1]));
    let remaining = lengths.reduce((sum, length) => sum + length, 0) * amount;
    for (const [i, length] of lengths.entries()) {
      if (remaining > length) { remaining -= length; continue; }
      const [x, y] = points[i];
      const [toX, toY] = points[i + 1];
      const ratio = length ? remaining / length : 1;
      ctx.beginPath();
      ctx.arc(x + (toX - x) * ratio, y + (toY - y) * ratio, 3, 0, Math.PI * 2);
      ctx.shadowBlur = 0;
      ctx.fill();
      ctx.shadowBlur = 0;
      break;
    }
  }
  if (activeEvent && progress < 1) {
    setPhase(Math.min(3, Math.floor(progress * 4)));
    animation = requestAnimationFrame(drawWires);
  } else setPhase(activeEvent ? 3 : 0);
}

function setPhase(index) {
  if (index === phase) return;
  phase = index;
  stages.forEach((stage, number) => {
    stage.classList.toggle('active', index === number);
    stage.classList.toggle('passed', index > number);
  });
}

function renderControls() {
  const empty = !editor.value.trim();
  $('step').disabled = empty || playing || (!sourceDirty && !failure && cpu.done);
  $('run').disabled = empty && !playing;
  $('back').disabled = !cpu.history.length || playing;
  const label = playing ? 'Pause' : cpu.done && cpu.cycles ? 'Run again' : 'Run program';
  $('run').querySelector('span').textContent = label;
  $('run').querySelector('use').setAttribute('href', playing ? '#i-pause' : '#i-play');
  const status = sourceDirty ? ['edited', 'Edited'] : failure ? ['error', 'Error'] : playing ? ['running', 'Running'] : cpu.done && cpu.cycles ? ['complete', cpu.halted ? 'Halted' : 'Complete'] : reachedRunLimit ? ['limit', 'Step limit'] : cpu.cycles ? ['paused', 'Paused'] : ['ready', 'Ready'];
  const element = $('cpu-status');
  if (element.dataset.state !== status[0]) {
    element.dataset.state = status[0];
    element.replaceChildren(node('i'), document.createTextNode(status[1]));
  }
}

function render(follow = false) {
  renderEditor(follow);
  renderControls();
  renderInspector();
  renderWatch();
  renderFlow();
  renderTrace();
}

function pause(update = true) {
  clearTimeout(runTimer);
  playing = false;
  if (update) renderControls();
}

function rebuild() {
  pause(false);
  reachedRunLimit = false;
  cancelAnimationFrame(animation);
  activeEvent = null;
  const next = buildMachine(editor.value, mode);
  cpu?.close();
  ({ program, cpu } = next);
  sourceDirty = false;
  failure = program.errors[0];
  preview = null;
  if (!failure && !cpu.done) {
    try { preview = cpu.step(); cpu.back(); }
    catch { /* The actual execution displays this diagnostic. */ }
  }
  resetGroups();
  const message = $('program-message');
  message.hidden = !failure && !program.notices?.length;
  message.dataset.error = String(Boolean(failure));
  message.textContent = failure ? (failure.line ? 'Line ' + failure.line + ' · ' : '') + failure.message
    : (program.notices ?? []).join(' ');
  render();
}

function editSource() {
  pause(false);
  sourceDirty = true;
  failure = undefined;
  $('program-message').hidden = true;
  renderEditor();
  renderControls();
  saveWorkspace();
}

function advance(batch = 1) {
  if (sourceDirty || failure) rebuild();
  if (failure || cpu.done) return;
  reachedRunLimit = false;
  cancelAnimationFrame(animation);
  try {
    for (let i = 0; i < batch && !cpu.done; i++) {
      activeEvent = cpu.step();
      if (playing) runSteps++;
    }
    animationStarted = performance.now();
    setPhase(0);
    const destination = $('flow-target');
    destination.classList.remove('flash');
    if (activeEvent?.writes.length) {
      void destination.offsetWidth;
      destination.classList.add('flash');
    }
    if (cpu.done) pause(false);
  } catch (error) {
    failure = { line: error.line, message: error.message };
    $('program-message').hidden = false;
    $('program-message').dataset.error = 'true';
    $('program-message').textContent = (error.line ? 'Line ' + error.line + ' · ' : '') + error.message;
    pause(false);
  }
  render(true);
}

function reverse() {
  if (playing || !cpu.history.length) return;
  cancelAnimationFrame(animation);
  reachedRunLimit = false;
  if (!program.errors.length) failure = undefined;
  cpu.back();
  activeEvent = cpu.last;
  animationStarted = -1000;
  render(true);
}

function run() {
  if (!buildMachine || !cpu) {
    $('program-message').hidden = false;
    $('program-message').dataset.error = 'true';
    $('program-message').textContent = 'The CPU engine is starting. If this message persists, open x86 Lab.exe from its complete app folder.';
    return;
  }
  if (playing) { pause(); return; }
  if (sourceDirty || failure) rebuild();
  if (failure || !program.instructions.length) return;
  if (cpu.done) rebuild();
  playing = true;
  runSteps = 0;
  runTick();
}

function runTick() {
  if (!playing) return;
  const limit = 100000;
  if (runSteps === limit) {
    reachedRunLimit = true;
    pause();
    return;
  }
  advance(executionDelay() === 0 ? Math.min(100, limit - runSteps) : 1);
  if (playing) runTimer = setTimeout(runTick, executionDelay());
}

function setMemoryBase(address) {
  if (address < 0n || address >= 0x100000n) {
    memoryNotice = 'Address must be between 0x0 and 0xFFFFF.';
  } else {
    memoryNotice = '';
    memoryBase = Number(address & ~7n);
    $('memory-address').value = hex(BigInt(memoryBase), 16);
  }
  renderMemory();
}

modeSelect.value = String(mode);
if (Number.isInteger(saved.speedIndex) && saved.speedIndex >= 0 && saved.speedIndex < speedDelays.length) speed.value = saved.speedIndex;
applyTheme();
updateSpeed();
editor.value = typeof saved.source === 'string' ? saved.source : programs.transfer.source;
editor.setSelectionRange(0, 0);
for (const [id, example] of Object.entries(programs)) exampleSelect.add(new Option(example.name, id));
for (const [title, instructions, description] of instructionGroups) {
  const section = node('div', '', 'guide-group');
  const mnemonics = node('div');
  mnemonics.append(...instructions.split(' ').map(name => node('code', name)));
  section.append(node('h3', title), node('p', description), mnemonics);
  $('guide-groups').append(section);
}

$('run').addEventListener('click', run);
$('step').addEventListener('click', () => advance());
$('back').addEventListener('click', reverse);
$('reset').addEventListener('click', rebuild);
$('reference').addEventListener('click', () => { pause(); $('guide-dialog').showModal(); });
$('format').addEventListener('click', () => {
  cancelAnimationFrame(animation);
  decimal = !decimal;
  setText('format-prefix', decimal ? '10' : '0x');
  setText('format-name', decimal ? 'DEC' : 'HEX');
  renderInspector();
  renderWatch();
  renderFlow();
  renderTrace();
});
editor.addEventListener('input', editSource);
editor.addEventListener('scroll', syncEditor);
editor.addEventListener('select', syncEditor);
editor.addEventListener('keyup', syncEditor);
editor.addEventListener('click', syncEditor);
editor.addEventListener('keydown', event => {
  if (event.key !== 'Tab' || event.shiftKey) return;
  // Escape leaves the editor immediately. Tab otherwise inserts indentation.
  if (editor.dataset.leave === 'yes') { delete editor.dataset.leave; return; }
  event.preventDefault();
  editor.setRangeText('    ', editor.selectionStart, editor.selectionEnd, 'end');
  editSource();
});
editor.addEventListener('keydown', event => {
  if (event.key === 'Escape') editor.dataset.leave = 'yes';
  else if (event.key !== 'Tab') delete editor.dataset.leave;
});
groupSelect.addEventListener('change', renderInspector);
speed.addEventListener('input', () => { updateSpeed(); saveWorkspace(); });
$('theme-toggle').addEventListener('click', () => { theme = theme === 'dark' ? 'light' : 'dark'; applyTheme(); saveWorkspace(); });
$('register-width').addEventListener('change', renderRegisters);
$('register-search').addEventListener('input', renderRegisters);
$('watch-manage').addEventListener('click', () => {
  if (!groups) return;
  renderWatchOptions();
  $('watch-dialog').showModal();
});
$('watch-search').addEventListener('input', renderWatchOptions);
$('watch-options').addEventListener('change', event => {
  const name = event.target.dataset.watch;
  if (name) toggleWatch(name);
});
$('watch-cards').addEventListener('click', event => {
  const name = event.target.closest('[data-unwatch]')?.dataset.unwatch;
  if (name) toggleWatch(name);
});
modeSelect.addEventListener('change', () => {
  mode = Number(modeSelect.value);
  rebuild();
  saveWorkspace();
});
exampleSelect.addEventListener('change', () => {
  const example = programs[exampleSelect.value];
  if (!example) return;
  mode = example.mode;
  modeSelect.value = String(mode);
  editor.value = example.source;
  editor.setSelectionRange(0, 0);
  editor.scrollTop = 0;
  exampleSelect.value = '';
  groupSelect.value = 'All';
  rebuild();
  saveWorkspace();
});
for (const [index, button] of tabs.entries()) {
  const name = button.id.slice(4);
  button.addEventListener('click', () => selectTab(name));
  button.addEventListener('keydown', event => {
    const offset = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
    if (!offset) return;
    event.preventDefault();
    selectTab(tabs[(index + offset + tabs.length) % tabs.length].id.slice(4), true);
  });
}
$('register-list').addEventListener('click', event => {
  const pin = event.target.closest('[data-pin]')?.dataset.pin;
  if (pin) { toggleWatch(pin); return; }
  const name = event.target.closest('[data-register]')?.dataset.register;
  if (name) registerDetails(name);
});
$('memory-form').addEventListener('submit', event => {
  event.preventDefault();
  const address = integer($('memory-address').value);
  if (address === null) { memoryNotice = 'Enter a hexadecimal or decimal address.'; renderMemory(); }
  else setMemoryBase(address);
});
$('memory-stack').addEventListener('click', () => {
  const info = regInfo(cpu.config.stack, mode);
  setMemoryBase(BigInt(cpu.physical(cpu.value(info), 'SS')[0]));
});
$('trace-rows').addEventListener('click', event => {
  focusSource(Number(event.target.closest('[data-line]')?.dataset.line));
});
$('trace-toggle').addEventListener('click', () => {
  const collapsed = !$('trace-body').hidden;
  $('trace-body').hidden = collapsed;
  $('trace-toggle').setAttribute('aria-expanded', String(!collapsed));
  $('trace-toggle').setAttribute('aria-label', (collapsed ? 'Expand' : 'Collapse') + ' execution trace');
});
document.addEventListener('keydown', event => {
  if (!cpu || document.querySelector('dialog[open]') || event.ctrlKey || event.altKey || event.metaKey) return;
  if (event.key === 'F8') {
    event.preventDefault();
    if (event.shiftKey) reverse();
    else if (!playing) advance();
  }
  if (event.key === 'F9') { event.preventDefault(); run(); }
});
new ResizeObserver(() => {
  cancelAnimationFrame(animation);
  drawWires();
}).observe(flowView);

try {
  buildMachine = machineBuilder(...await Promise.all([MUnicorn(), MKeystone(), MCapstone()]));
  rebuild();
} catch (error) {
  console.error(error);
  setText('cpu-status', 'Engine unavailable');
  $('cpu-status').dataset.state = 'error';
  $('trace-rows').append(traceRow('—', 'App startup', 'The local x86 engine could not start. Reopen the app.', 'Error', 0, 'error'));
}
