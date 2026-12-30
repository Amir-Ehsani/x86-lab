import { flagBits, hex, integer, modes, regInfo, registerGroups } from './cpu.js';

const memorySize = 0x100000;
const imageBase = 0x8000;
const marker = '.L__lab_line_';
const assemblyWidths = { db: '.byte', dw: '.short', dd: '.long', dq: '.quad' };
const allocationWidths = { resb: 1, resw: 2, resd: 4, resq: 8 };
const registers = /\b(?:\w+\([0-7]\)|[a-z][a-z0-9]*)\b/gi;
const split = /,(?=(?:[^"'\[\]]|"[^"]*"|'[^']*'|\[[^\]]*\])*$)/;
const decoder = new TextDecoder();
const names = { FCW: 'FPCW', FSW: 'FPSW', FTW: 'FPTAG', IA32_FS_BASE: 'FS_BASE', IA32_GS_BASE: 'GS_BASE' };

const littleEndian = bytes => bytes.reduceRight((value, byte) => (value << 8n) | BigInt(byte), 0n);
const mask = (value, width) => BigInt.asUintN(width, value);

function diagnostic(line, message) {
  return Object.assign(new Error(message), { line });
}

function sourceWithoutComment(source) {
  return (source.match(/^(?:"[^"]*"|'[^']*'|[^;#"'])*/)?.[0] ?? '').trim();
}

function assembleSource(source, mode) {
  const text = [], data = [], rows = [];
  const lines = source.replaceAll('\r', '').split('\n');
  if (source.length > 100000 || lines.length > 5000) throw diagnostic(0, 'Keep the program under 100,000 characters and 5,000 lines.');
  let output = text;
  for (const [index, lineText] of lines.entries()) {
    const line = index + 1;
    let input = sourceWithoutComment(lineText);
    if (!input) continue;
    input = input.replace(/^move\b/i, 'mov');
    if (input.includes('.L__lab_')) throw diagnostic(line, 'The .L__lab_ prefix is reserved for source mapping.');
    const directive = input.match(/^\[?(bits|section|segment)\s+([\w.]+)\]?$/i);
    if (directive) {
      const [, type, value] = directive;
      if (type.toLowerCase() === 'bits') {
        if (Number(value) !== mode) throw diagnostic(line, 'Switch to ' + value + '-bit mode to match BITS.');
      } else {
        if (!/^\.(text|data|rodata|bss)$/i.test(value)) throw diagnostic(line, 'Use .text, .data, .rodata, or .bss.');
        output = value.toLowerCase() === '.text' ? text : data;
      }
      continue;
    }
    if (/^\.(text|data|rodata|bss)$/i.test(input)) {
      output = input.toLowerCase() === '.text' ? text : data;
      continue;
    }
    if (/^(?:\.?glob(?:al|l)|\.type|\.size|\.intel_syntax|default\s+(?:abs|rel))\b/i.test(input)) continue;
    if (/^(?:%|\.(?:include|incbin|section|pushsection|popsection|org|code\d+|att_syntax)\b|(?:org|incbin|extern)\b)/i.test(input)) {
      throw diagnostic(line, 'Use self-contained Intel syntax with inline labels and data.');
    }
    let label = input.match(/^([.$\w]+):\s*/);
    if (!label) label = input.match(/^([.$\w]+)\s+(?=(?:db|dw|dd|dq|res[bwdq])\b)/i);
    if (label) {
      output.push({ asm: label[1] + ':', line });
      input = input.slice(label[0].length).trim();
      if (!input) continue;
    }
    const equ = input.match(/^([.$\w]+)\s+equ\s+(.+)$/i);
    if (equ) input = '.equ ' + equ[1] + ', ' + (equ[2].trim() === '$' ? '.' : equ[2].replace(/^\$\s*-/, '. -'));
    const literal = input.match(/^(db|dw|dd|dq)\s+(.+)$/i);
    const reserve = input.match(/^(res[bwdq])\s+(.+)$/i);
    const repeat = input.match(/^times\s+([^\s]+)\s+(db|dw|dd|dq)\s+(.+)$/i);
    if (literal) {
      const width = literal[1].toLowerCase();
      for (const item of literal[2].split(split)) {
        const value = item.trim();
        const string = value.match(/^(["'])(.*)\1$/);
        const asm = width === 'db' && string ? '.ascii ' + JSON.stringify(string[2]) : assemblyWidths[width] + ' ' + value;
        output.push({ asm, line });
      }
      continue;
    }
    if (reserve || repeat) {
      const count = integer(reserve ? reserve[2] : repeat[1]);
      const size = reserve ? allocationWidths[reserve[1].toLowerCase()] : allocationWidths['res' + repeat[2].toLowerCase()[1]];
      if (count === null || count < 0n || count * BigInt(size) > 0x6000n) throw diagnostic(line, 'Use a constant data count within 24 KiB.');
      output.push({ asm: '.fill ' + count + ', ' + size + ', ' + (reserve ? '0' : repeat[3]), line });
      continue;
    }
    if (/^align\s/i.test(input)) input = input.replace(/^align\s/i, '.balign ');
    // Keep the byte stream in one section. Source labels survive the flat layout.
    if (/^\.[a-z]/i.test(input)) {
      if (!/^\.(?:byte|short|word|long|quad|ascii|asciz|string|fill|zero|space|set|equ|balign|p2align)\b/i.test(input)) {
        throw diagnostic(line, 'Unsupported assembler directive ' + input.split(/\s/, 1)[0] + '.');
      }
      if (/^\.(?:fill|zero|space|balign|p2align)\b/i.test(input)) {
        const count = integer(input.replace(/^\.\w+\s+/, '').split(',')[0]);
        const limit = /^\.p2align/i.test(input) ? 12n : 24576n;
        if (count === null || count < 0n || count > limit) throw diagnostic(line, 'Use a bounded numeric size for this directive.');
        if (/^\.fill/i.test(input)) {
          const size = integer(input.split(',')[1] ?? '1');
          if (size === null || size < 0n || size > 8n || count * size > 24576n) throw diagnostic(line, 'The fill must fit within 24 KiB.');
        }
      }
      output.push({ asm: input, line });
      continue;
    }
    const row = { line, text: input, name: marker + index };
    rows.push(row);
    input = input
      .replace(/\b(byte|word|dword|qword|tbyte|oword|xmmword|ymmword|zmmword)\s*(?=\[)/gi, '$1 ptr ')
      .replace(/\[\s*rel\s+/gi, '[rip + ')
      .replace(/\[\s*abs\s+/gi, '[')
      .replace(/^(j\w+|call)\s+(?:near|short)\s+/i, '$1 ')
      .replace(/'([^'])'/gu, (_, char) => hex(BigInt(char.codePointAt(0))))
      .replace(/(?<![\w.])([0-9][0-9a-f]*)h\b/gi, '0x$1')
      .replace(/(?<![\w.])([01]+)b\b/gi, '0b$1')
      .replace(/(?<![\w.$])([0-9]+)(?![\w.$])/g, (_, digits) => hex(BigInt(digits)));
    output.push({ asm: row.name + ':', line }, { asm: input, line, code: true });
  }
  const symbols = new Set([...text, ...data].flatMap(({ asm }) => {
    const name = asm.match(/^([.$\w]+):$/);
    const equ = asm.match(/^\.equ\s+([.$\w]+),/);
    return name || equ ? [(name ?? equ)[1]] : [];
  }));
  for (const item of [...text, ...data]) {
    if (!item.code) continue;
    const move = item.asm.match(/^(mov\s+[a-z0-9]+,\s*)offset\s+([.$\w]+)$/i);
    if (move && symbols.has(move[2])) item.asm = move[1] + move[2];
  }
  return {
    rows,
    statements: [
      ...text, { asm: '.L__lab_code_end:' }, ...data,
      { asm: '.long .L__lab_code_end' + (rows.length ? ', ' + rows.map(row => row.name).join(', ') : '') },
    ],
    entry: symbols.has('_start') ? '_start' : null,
  };
}

function programFor(assembler, ks, source, mode) {
  try {
    const { rows, statements, entry } = assembleSource(source, mode);
    if (!rows.length) return { instructions: [], errors: [], addresses: new Map(), bytes: new Uint8Array(), end: imageBase, start: imageBase };
    if (entry) statements.push({ asm: '.long ' + entry });
    const result = assembler.asm(statements.map(({ asm }) => asm).join('\n'), imageBase);
    if (result.failed) {
      const errorCode = assembler.errno();
      const reason = ks.strerror?.(errorCode) ?? 'Assembler rejected the instruction or operand.';
      const suspect = statements.filter(statement => statement.code).slice(0, 256).find(statement => {
        try {
          const probe = assembler.asm(statement.asm, imageBase);
          return probe.failed && assembler.errno() === errorCode && !/symbol|fixup/i.test(reason);
        } catch { return false; }
      });
      throw diagnostic(suspect?.line, reason.replace(/\s*\(KS_ERR_[^)]+\)$/, ''));
    }
    const payloadLength = result.mc.length - 4 * (rows.length + 1 + Number(Boolean(entry)));
    if (payloadLength <= 0) throw diagnostic(statements.at(-2)?.line, 'The assembler produced no executable instructions.');
    const bytes = result.mc.slice(0, payloadLength);
    if (imageBase + bytes.length >= 0xF000) throw diagnostic(0, 'The assembled program and data exceed the code region.');
    const map = new DataView(result.mc.buffer, result.mc.byteOffset + payloadLength);
    const end = map.getUint32(0, true);
    const start = entry ? map.getUint32((rows.length + 1) * 4, true) : imageBase;
    if (end < imageBase || end > imageBase + payloadLength || start < imageBase || start >= end) {
      throw diagnostic(0, 'The assembled program has no valid entry point in .text.');
    }
    const addresses = new Map();
    for (const [index, row] of rows.entries()) {
      const address = map.getUint32((index + 1) * 4, true);
      if (address < imageBase || address >= imageBase + payloadLength) continue;
      const [, op = '', args = ''] = row.text.match(/^(\S+)\s*(.*)$/) ?? [];
      addresses.set(address, { ...row, address, op: op.toUpperCase(), operands: args ? args.split(split).map(value => value.trim()) : [] });
    }
    const notices = /^\s*move\b/im.test(source) ? ['MOVE was interpreted as MOV, the x86 instruction spelling.'] : [];
    return { instructions: [...addresses.values()].filter(row => row.address < end).sort((a, b) => a.address - b.address),
      errors: [], notices, addresses, bytes, end, start };
  } catch (error) {
    return { instructions: [], errors: [{ line: error.line, message: error.message || String(error) }],
      addresses: new Map(), bytes: new Uint8Array(), end: imageBase, start: imageBase };
  }
}

function ucName(name) {
  return names[name] ?? name.replace(/^ST\(([0-7])\)$/, 'ST$1').replace(/^MM([0-7])$/, 'FP$1');
}

export function inspectorGroups(mode) {
  return registerGroups(mode).map(([group, infos]) => [group, infos.map(info => {
    if (group === 'FPU / MMX' && /^(?:ST\([0-7]\)|MM[0-7]|FCW|FSW|FTW|FIP|FDP|FOP|MXCSR)$/.test(info.name)) {
      return { ...info, key: info.name.replace(/^MM(\d)$/, 'ST($1)'), group, reference: false, shift: 0 };
    }
    if (group === 'Vector' && !/^(?:[XY]MM(?:[0-9]|1[0-5]))$/.test(info.name)) return { ...info, reference: true };
    if (group === 'System' && (/^(?:CR[02348]|DR[012367])$/.test(info.name)
        || (mode === 64 && /^IA32_[FG]S_BASE$/.test(info.name)))) {
      return { ...info, key: info.name, group, reference: false, shift: 0 };
    }
    return info;
  })]);
}

export function machineBuilder(uc, ks, cs) {
  const toolchains = new Map();
  return (source, mode) => {
    let chain = toolchains.get(mode);
    if (!chain) {
      const disassembler = new cs.Capstone(cs.ARCH_X86, cs['MODE_' + mode]);
      chain = { disassembler };
      toolchains.set(mode, chain);
    }
    const assembler = new ks.Keystone(ks.ARCH_X86, ks['MODE_' + mode]);
    let program;
    try { program = programFor(assembler, ks, source, mode); }
    finally { assembler.close(); }
    return { program, cpu: new Machine(uc, chain.disassembler, program, mode) };
  };
}

class Machine {
  constructor(uc, disassembler, program, mode) {
    this.uc = uc;
    this.mode = mode;
    this.config = modes[mode];
    this.history = [];
    this.cycles = 0;
    this.halted = false;
    this.output = '';
    this.program = program;
    this.disassembler = disassembler;
    this.groups = inspectorGroups(mode);
    this.engine = new uc.Unicorn(uc.ARCH_X86, uc['MODE_' + mode]);
    const access = (engine, type, address, size) => this.access(type, Number(address), size);
    this.engine.mem_map(0, memorySize, uc.PROT_ALL);
    if (program.bytes.length) this.engine.mem_write(imageBase, program.bytes);
    this.writeReg(this.config.address, BigInt(program.start), mode);
    this.writeReg(this.config.stack, BigInt(this.config.stackBase), mode);
    this.hooks = [
      this.engine.hook_add(uc.HOOK_MEM_READ, access),
      this.engine.hook_add(uc.HOOK_MEM_WRITE, access),
      this.engine.hook_add(uc.HOOK_INTR, (engine, number) => {
        this.interrupt = number;
        engine.emu_stop();
      }),
    ];
    this.memory = { get: address => this.readMemory(address, 1)[0] };
    this.lastIp = program.start;
    this.refresh();
  }

  close() {
    for (const event of this.history) this.engine.context_free(event.context);
    for (const hook of this.hooks) this.engine.hook_del(hook);
    this.engine.close();
  }

  get pc() { return this.lastIp; }
  get done() { return this.halted || this.pc === this.program.end || !this.program.instructions.length; }
  get last() { return this.history.at(-1); }
  get current() {
    if (this.done) return undefined;
    return this.program.addresses.get(this.pc) ?? this.decoded();
  }

  decoded() {
    if (this.pc < 0 || this.pc >= memorySize) return undefined;
    const instruction = this.disassembler.disasm(this.readMemory(this.pc, Math.min(15, memorySize - this.pc)), this.pc, 1)[0];
    if (!instruction) return undefined;
    const { mnemonic, op_str, size } = instruction;
    return { op: mnemonic.toUpperCase(), operands: op_str ? op_str.split(split).map(value => value.trim()) : [], text: mnemonic + (op_str ? ' ' + op_str : ''), size };
  }

  readReg(name, width) {
    const id = this.uc['X86_REG_' + ucName(name)];
    return id ? mask(littleEndian(this.engine.reg_read(id, Math.max(32, Math.ceil(width / 8)))), width) : 0n;
  }

  writeReg(name, value, width) {
    const size = Math.ceil(width / 8);
    const bytes = Array.from({ length: size }, (_, i) => Number((value >> BigInt(i * 8)) & 255n));
    this.engine.reg_write(this.uc['X86_REG_' + name], bytes);
  }

  readMemory(address, size) {
    if (!size || address < 0 || address + size > memorySize) return new Uint8Array(size);
    return this.engine.mem_read(address, size);
  }

  physical(offset, segment) {
    const base = this.mode === 16 ? this.readReg(segment, 16) * 16n : 0n;
    return [Number((offset + base) & (this.mode === 16 ? 0xFFFFFn : 0xFFFFFFFFFFFFn))];
  }

  refresh() {
    this.lastIp = Number(this.readReg(this.config.address, this.mode));
    const state = new Map();
    for (const [, group] of this.groups) {
      for (const info of group) {
        if (info.reference) continue;
        state.set(info.name, this.readReg(info.name, info.width));
      }
    }
    this.state = state;
  }

  value(info, state = this.state) {
    if (state.has(info.name)) return state.get(info.name);
    const group = this.groups.find(([name]) => name === info.group)?.[1] ?? [];
    const parent = group.find(reg => reg.key === info.key && state.has(reg.name) && reg.width >= info.width);
    if (parent) return mask(state.get(parent.name) >> BigInt(info.shift ?? 0), info.width);
    return 0n;
  }

  flag(name) {
    const [bit, , width = 1] = flagBits[name];
    return mask((this.state.get(this.config.flags) ?? 0n) >> BigInt(bit), width);
  }

  access(type, address, size) {
    if (!this.event || address < 0 || address + size > memorySize) return;
    const bytes = this.readMemory(address, size);
    if (type === this.uc.MEM_READ) {
      this.event.reads.push({ name: '[' + hex(BigInt(address)) + ']', group: 'Memory', address, width: size * 8, value: littleEndian(bytes) });
      return;
    }
    for (let i = 0; i < size; i++) {
      if (!this.event.memory.has(address + i)) this.event.memory.set(address + i, bytes[i]);
    }
    this.event.memoryWrites.set(address, Math.max(size, this.event.memoryWrites.get(address) ?? 0));
  }

  readOperands(decoded, event) {
    const op = decoded.op;
    const read = [];
    for (const [index, token] of decoded.operands.entries()) {
      const pure = regInfo(token, this.mode);
      if (!pure || index || !/^(?:MOV|LEA|POP|SET|CMOV|V)/.test(op)) {
        for (const match of token.matchAll(registers)) {
          const info = regInfo(match[0], this.mode);
          if (info) read.push({ ...info, value: this.value(info, event.previous) });
        }
      }
      // Capstone prints small literals in decimal and larger literals with a 0x prefix.
      const value = integer(token);
      if (value !== null && !/^(J\w+|CALL|LOOP\w*)$/.test(op)) {
        read.push({ name: 'Immediate', group: 'Immediate', width: 0, value });
      }
    }
    return read;
  }

  serializeWrites(event, decoded) {
    const words = new Map();
    for (const [address, size] of event.memoryWrites) {
      event.writes.push({
        name: '[' + hex(BigInt(address)) + ']', group: 'Memory', address, width: size * 8,
        before: littleEndian(Array.from({ length: size }, (_, i) => event.memory.get(address + i) ?? 0)),
        value: littleEndian(this.readMemory(address, size)),
      });
    }
    for (const operand of decoded.operands) {
      const info = regInfo(operand, this.mode);
      if (info && !words.has(info.key)) words.set(info.key, info);
    }
    const written = new Set();
    for (const [, group] of this.groups) for (const info of group) {
      if (info.reference || info.name === this.config.address || written.has(info.key)) continue;
      if (this.value(info, event.previous) === this.value(info)) continue;
      const explicit = words.get(info.key);
      const useOperand = explicit && (this.value(explicit, event.previous) !== this.value(explicit)
        || (decoded.op.startsWith('MOV') && explicit === regInfo(decoded.operands[0], this.mode)));
      const operand = useOperand ? explicit : info;
      event.writes.push({ ...operand, before: this.value(operand, event.previous), value: this.value(operand), changed: true });
      written.add(info.key);
    }
    const target = regInfo(decoded.operands[0] ?? '', this.mode);
    if (target && !written.has(target.key) && /^(?:MOV|LEA|POP|SET)/.test(decoded.op)) {
      event.writes.unshift({ ...target, before: this.value(target, event.previous), value: this.value(target) });
    }
    if (event.memory.size) {
      // Present the explicit register first for loads and the memory write first for stores.
      if (target && /^(?:MOV|POP)/.test(decoded.op)) {
        event.writes.sort((a, b) => Number(b.key === target.key) - Number(a.key === target.key));
      }
    }
  }

  emit(address, length) {
    if (address < 0n || address >= BigInt(memorySize) || length < 0n || length > 65536n || address + length > BigInt(memorySize)) {
      throw new Error('Output must reference up to 64 KiB of mapped memory.');
    }
    const bytes = this.readMemory(Number(address), Number(length));
    this.output = (this.output + decoder.decode(bytes)).slice(-65536);
    this.event.outputChange = bytes.length;
  }

  systemCall(decoded) {
    const op = decoded.op;
    const operand = decoded.operands[0];
    const linux64 = op === 'SYSCALL' && this.mode === 64;
    const linux32 = op === 'INT' && operand === '0x80' && this.mode === 32;
    const dos = op === 'INT' && operand === '0x21' && this.mode === 16;
    if (!linux64 && !linux32 && !dos) return false;
    const next = BigInt(this.pc + decoded.size);
    if (dos) {
      const number = this.readReg('AH', 8);
      if (number === 0x4Cn) this.halted = true;
      else if (number === 2n) this.output += String.fromCharCode(Number(this.readReg('DL', 8)));
      else if (number === 9n) {
        const address = this.physical(this.readReg('DX', 16), 'DS')[0];
        const chunk = this.readMemory(address, Math.min(65536, memorySize - address));
        const end = chunk.indexOf(36);
        if (end < 0) throw new Error('DOS service 09h needs a string ending in $ in mapped memory.');
        this.emit(BigInt(address), BigInt(end));
      } else throw new Error('DOS service ' + hex(number) + ' is outside the supported console services.');
    } else {
      const accumulator = linux64 ? 'RAX' : 'EAX';
      const number = this.readReg(accumulator, this.mode);
      if (number === (linux64 ? 60n : 1n) || number === (linux64 ? 231n : 252n)) {
        this.halted = true;
      } else if (number === (linux64 ? 1n : 4n)) {
        const fd = this.readReg(linux64 ? 'RDI' : 'EBX', this.mode);
        if (fd !== 1n && fd !== 2n) throw new Error('The console supports writes to stdout and stderr.');
        const length = this.readReg(linux64 ? 'RDX' : 'EDX', this.mode);
        this.emit(this.readReg(linux64 ? 'RSI' : 'ECX', this.mode), length);
        this.writeReg(accumulator, length, this.mode);
      } else throw new Error('System call ' + number + ' is outside the supported console services.');
      if (linux64) {
        this.writeReg('RCX', next, 64);
        this.writeReg('R11', this.state.get('RFLAGS'), 64);
      }
    }
    this.writeReg(this.config.address, next, this.mode);
    return true;
  }

  restore(event) {
    this.engine.context_restore(event.context);
    this.engine.context_free(event.context);
    for (const [address, value] of event.memory) this.engine.mem_write(address, [value]);
    this.output = event.previousOutput;
    this.halted = event.halted;
    this.refresh();
  }

  step() {
    if (this.done) return null;
    const decoded = this.decoded();
    const instruction = this.current;
    if (!decoded) throw diagnostic(instruction?.line, 'No valid x86 instruction at ' + hex(BigInt(this.pc)) + '.');
    const context = this.engine.context_alloc();
    this.engine.context_save(context);
    const event = {
      context, instruction, pc: this.pc, previous: this.state, previousOutput: this.output, halted: this.halted,
      memory: new Map(), memoryWrites: new Map(), writes: [], reads: [], branch: null, cycle: this.cycles + 1,
    };
    this.event = event;
    this.interrupt = null;
    try {
      if (this.pc < imageBase || this.pc >= this.program.end) throw new Error('Instruction pointer left the program’s code region.');
      event.reads = this.readOperands(decoded, event);
      if (!this.systemCall(decoded)) {
        if (['SYSCALL', 'SYSENTER', 'IN', 'OUT', 'INSB', 'INSW', 'INSD', 'OUTSB', 'OUTSW', 'OUTSD'].includes(decoded.op)) {
          throw new Error('This instruction requires system or hardware services.');
        }
        const begin = this.pc + (this.mode === 16 ? Number(this.readReg('CS', 16)) * 16 : 0);
        this.engine.emu_start(begin, this.program.end, 0, 1);
        if (this.interrupt !== null) throw new Error('The CPU raised interrupt ' + hex(BigInt(this.interrupt)) + '.');
      }
      this.halted ||= decoded.op === 'HLT';
      this.refresh();
      event.flags = Object.keys(flagBits).filter(name => {
        const [bit, , width = 1] = flagBits[name];
        return mask(event.previous.get(this.config.flags) >> BigInt(bit), width) !== this.flag(name);
      });
      this.serializeWrites(event, decoded);
      if (/^(J\w+|CALL|RET\w*|LOOP\w*)$/.test(decoded.op)) {
        const taken = this.pc !== event.pc + decoded.size || /^(JMP|CALL|RET)/.test(decoded.op);
        event.branch = { taken, target: this.pc, label: taken ? hex(BigInt(this.pc)) : instruction.operands[0] ?? '' };
      }
      event.next = this.pc;
      this.history.push(event);
      if (this.history.length > 512) this.engine.context_free(this.history.shift().context);
      this.cycles++;
      return event;
    } catch (error) {
      this.restore(event);
      const message = (error.message ?? String(error)).split('\n').at(-1);
      throw diagnostic(instruction?.line, message);
    } finally {
      this.event = null;
    }
  }

  back() {
    const event = this.history.pop();
    if (!event) return null;
    this.restore(event);
    this.cycles--;
    return event;
  }
}
