// Architectural metadata shared by the emulator interface and register inspector.
export const modes = {
  16: { name: '8086', address: 'IP', stack: 'SP', flags: 'FLAGS', stackBase: 0xFF00 },
  32: { name: 'IA-32', address: 'EIP', stack: 'ESP', flags: 'EFLAGS', stackBase: 0x10000 },
  64: { name: 'x86-64', address: 'RIP', stack: 'RSP', flags: 'RFLAGS', stackBase: 0x10000 },
};

export const flagBits = {
  CF: [0, 'Carry'], PF: [2, 'Parity'], AF: [4, 'Auxiliary carry'],
  ZF: [6, 'Zero'], SF: [7, 'Sign'], TF: [8, 'Trap'],
  IF: [9, 'Interrupt enable'], DF: [10, 'Direction'], OF: [11, 'Overflow'],
  IOPL: [12, 'I/O privilege level', 2], NT: [14, 'Nested task'],
  RF: [16, 'Resume'], VM: [17, 'Virtual 8086'], AC: [18, 'Alignment check'],
  VIF: [19, 'Virtual interrupt enable'], VIP: [20, 'Virtual interrupt pending'], ID: [21, 'CPUID identification'],
};

const legacy = [
  ['RAX', 'EAX', 'AX', 'AL', 'AH', 'Accumulator'],
  ['RBX', 'EBX', 'BX', 'BL', 'BH', 'Base register'],
  ['RCX', 'ECX', 'CX', 'CL', 'CH', 'Count register'],
  ['RDX', 'EDX', 'DX', 'DL', 'DH', 'Data register'],
  ['RSI', 'ESI', 'SI', 'SIL', null, 'Source index'],
  ['RDI', 'EDI', 'DI', 'DIL', null, 'Destination index'],
  ['RBP', 'EBP', 'BP', 'BPL', null, 'Base pointer'],
  ['RSP', 'ESP', 'SP', 'SPL', null, 'Stack pointer'],
];

const registers = new Map();
function register(name, key, width, min, description, group, shift = 0) {
  registers.set(name, { name, key, width, min, description, group, shift });
}
for (const [wide, dword, word, low, high, title] of legacy) {
  register(wide, wide, 64, 64, title, 'General');
  register(dword, wide, 32, 32, title, 'General');
  register(word, wide, 16, 16, title, 'General');
  register(low, wide, 8, high ? 16 : 64, title, 'General');
  if (high) register(high, wide, 8, 16, title, 'General', 8);
}
for (let i = 8; i < 16; i++) {
  const name = 'R' + i;
  for (const [suffix, width] of [['', 64], ['D', 32], ['W', 16], ['B', 8]]) {
    register(name + suffix, name, width, 64, 'General-purpose register', 'General');
  }
}
for (const name of ['CS', 'DS', 'SS', 'ES', 'FS', 'GS']) {
  const description = { CS: 'Code', DS: 'Data', SS: 'Stack', ES: 'Extra data', FS: 'FS', GS: 'GS' }[name];
  register(name, name, 16, ['FS', 'GS'].includes(name) ? 32 : 16, description + ' segment selector', 'Segments');
}
for (const [name, width] of [['IP', 16], ['EIP', 32], ['RIP', 64]]) {
  register(name, 'IP', width, width, 'Instruction pointer', 'Control');
}
for (const [name, width] of [['FLAGS', 16], ['EFLAGS', 32], ['RFLAGS', 64]]) {
  register(name, 'FLAGS', width, width, 'Status and control flags', 'Control');
}
for (let i = 0; i < 32; i++) {
  for (const [prefix, width] of [['XMM', 128], ['YMM', 256], ['ZMM', 512]]) {
    const min = i >= 8 || width === 512 ? 64 : 32;
    register(prefix + i, 'ZMM' + i, width, min, width + '-bit vector register', 'Vector');
  }
}
for (let i = 0; i < 8; i++) register('K' + i, 'K' + i, 64, 64, 'AVX-512 opmask register', 'Vector');

const catalog = [
  ['FPU / MMX', 32, [
    ...Array.from({ length: 8 }, (_, i) => ['ST(' + i + ')', 80, 'x87 register stack']),
    ...Array.from({ length: 8 }, (_, i) => ['MM' + i, 64, 'MMX alias of x87 data register']),
    ['FCW', 16, 'x87 control word'], ['FSW', 16, 'x87 status word'], ['FTW', 16, 'x87 tag word'],
    ['FIP', 64, 'x87 instruction pointer'], ['FDP', 64, 'x87 data pointer'],
    ['FOP', 11, 'Last x87 opcode'], ['MXCSR', 32, 'SIMD control and status register'],
  ]],
  ['System', 32, [
    ...[0, 2, 3, 4, 8].map(i => ['CR' + i, 64, 'Control register']),
    ...[0, 1, 2, 3, 6, 7].map(i => ['DR' + i, 64, 'Debug register']),
    ['GDTR', 80, 'Global descriptor-table register'], ['IDTR', 80, 'Interrupt descriptor-table register'],
    ['LDTR', 16, 'Local descriptor-table selector'], ['TR', 16, 'Task register'],
    ['IA32_EFER', 64, 'Extended feature enable MSR'], ['IA32_FS_BASE', 64, 'FS segment base MSR'],
    ['IA32_GS_BASE', 64, 'GS segment base MSR'], ['IA32_KERNEL_GS_BASE', 64, 'Kernel GS base MSR'],
    ['IA32_STAR', 64, 'System call segment selectors'], ['IA32_LSTAR', 64, '64-bit system call entry point'],
    ['IA32_FMASK', 64, 'System call flag mask'], ['IA32_TSC', 64, 'Time-stamp counter'],
    ['IA32_APIC_BASE', 64, 'Local APIC base MSR'], ['XCR0', 64, 'Extended state enable register'],
    ['PKRU', 32, 'User protection key permissions'], ['SSP', 64, 'CET shadow stack pointer'],
  ]],
  ['Extensions', 64, [
    ...Array.from({ length: 16 }, (_, i) => ['R' + (16 + i), 64, 'APX extended general-purpose register']),
    ...Array.from({ length: 8 }, (_, i) => ['TMM' + i, 8192, 'AMX tile data register']),
    ['TILECFG', 512, 'AMX tile configuration'],
    ...Array.from({ length: 4 }, (_, i) => ['BND' + i, 128, 'MPX bounds register']),
    ['BNDCFGU', 64, 'MPX user configuration'], ['BNDSTATUS', 64, 'MPX status register'],
  ]],
];

export const instructionGroups = [
  ['Data transfer', 'MOV MOVZX MOVSX MOVSXD LEA XCHG', 'Copy, extend, address, or exchange data.'],
  ['Arithmetic', 'ADD ADC SUB SBB INC DEC NEG CMP MUL IMUL DIV IDIV', 'Perform integer arithmetic and comparisons.'],
  ['Bitwise', 'AND OR XOR NOT TEST SHL SAL SHR SAR ROL ROR', 'Combine, shift, and rotate bits.'],
  ['Branches', 'JMP JE JZ JNE JNZ JC JB JNAE JNC JAE JNB JA JNBE JBE JNA JL JNGE JGE JNL JG JNLE JLE JNG JS JNS JO JNO JP JPE JNP JPO JCXZ JECXZ JRCXZ LOOP LOOPE LOOPZ LOOPNE LOOPNZ', 'Jump to a label based on flags or the count register.'],
  ['Stack', 'PUSH POP PUSHF POPF PUSHFD POPFD PUSHFQ POPFQ CALL RET LEAVE', 'Save data, flags, and return addresses.'],
  ['Flags and control', 'CLC STC CMC CLD STD LAHF SAHF CBW CWD CWDE CDQ CDQE CQO NOP HLT', 'Update flag bits, sign-extend implicit operands, or stop execution.'],
  ['SIMD', 'MOVD MOVQ MOVDQA MOVDQU PXOR PAND POR PADDB PADDW PADDD PADDQ PSUBB PSUBW PSUBD PSUBQ VPXOR VPAND VPOR VPADDB VPADDW VPADDD VPADDQ VPSUBB VPSUBW VPSUBD VPSUBQ KMOVB KMOVW KMOVD KMOVQ', 'Inspect packed integer lanes and XMM, YMM, and opmask register values.'],
];
export const mnemonics = new Set(instructionGroups.flatMap(([, names]) => names.split(' ')));
export function integer(token) {
  const raw = token.trim();
  if (/^'.'$/u.test(raw) || /^"."$/u.test(raw)) return BigInt(raw.codePointAt(1));
  const value = raw.replaceAll('_', '');
  if (/^[+-]?\d+$/.test(value)) return BigInt(value);
  const sign = value[0] === '-' ? -1n : 1n;
  const clean = value.replace(/^[+-]/, '');
  if (/^0(x[\da-f]+|b[01]+|o[0-7]+)$/i.test(clean)) return sign * BigInt(clean);
  if (/^[\da-f]+h$/i.test(clean) && /^\d/.test(clean)) return sign * BigInt('0x' + clean.slice(0, -1));
  if (/^[01]+b$/i.test(clean)) return sign * BigInt('0b' + clean.slice(0, -1));
  return null;
}

export function hex(value, width = 0) {
  return '0x' + value.toString(16).toUpperCase().padStart(Math.ceil(width / 4), '0');
}

export function regInfo(name, mode) {
  const info = registers.get(name.toUpperCase());
  return info?.min <= mode ? info : undefined;
}

export function registerGroups(mode) {
  const wide = legacy.map(row => regInfo(row[{ 16: 2, 32: 1, 64: 0 }[mode]], mode));
  if (mode === 64) for (let i = 8; i < 16; i++) wide.push(regInfo('R' + i, mode));
  const group = name => [...registers.values()].filter(info => info.group === name && info.min <= mode);
  const articles = catalog.filter(([, min]) => min <= mode).map(([name, , rows]) => [
    name, rows.filter(([reg]) => mode === 64 || !['CR8', 'IA32_LSTAR', 'IA32_FMASK', 'SSP'].includes(reg))
      .map(([name, width, description]) => ({
        name, width: mode === 32 && /^(CR|DR|[GI]DTR|F[ID]P)/.test(name) ? (width === 80 ? 48 : 32) : width,
        description, reference: true,
      })),
  ]);
  return [
    ['General', [...wide, regInfo(modes[mode].address, mode), regInfo(modes[mode].flags, mode)]],
    ['Register aliases', group('General').filter(info => !wide.some(reg => reg.name === info.name))],
    ['Segments', group('Segments')],
    ...(mode === 16 ? [] : [['Vector', group('Vector')]]),
    ...articles,
  ];
}

export function aliases(info, mode) {
  return info.key ? [...registers.values()].filter(reg => reg.key === info.key && reg.min <= mode) : [];
}
