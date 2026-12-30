<div align="center">

# x86 Lab

### Write assembly. Watch the CPU execute it.

A Windows assembly playground with live register watches, CPU dataflow, and reversible stepping.

**Windows x64** · **Portable executable** · **16 / 32 / 64-bit x86**

[Releases](https://github.com/Amir-Ehsani/x86-lab/releases) · [Getting started](#getting-started) · [Build from source](#build-from-source) · [Amir Ehsani](https://amir-ehsani.xyz)

</div>

![x86 Lab in dark mode with source editor, register watches, CPU dataflow, and execution trace](docs/images/workspace-dark.png)

<details>
<summary>View the light theme</summary>

![x86 Lab in light mode](docs/images/workspace-light.png)

</details>

## Follow every instruction

Enter Intel-syntax assembly and step through its execution. Watch register values, flags, and memory change together. Pin the registers you care about above the editor and follow their values and low bits as the program runs.

| Workspace | What you can do |
| --- | --- |
| Source editor | Write your own programs or load a built-in example. |
| CPU dataflow | Follow decoded operands, memory accesses, and register changes. |
| Register watch | Star registers to keep their values and bit patterns above the editor. |
| Inspector | Search by name, filter by bit width, and inspect aliases, flags, and memory. |
| Execution trace | Review each executed instruction and jump to its source line. |
| Speed control | Choose a pace from one instruction every 30 seconds to maximum speed. |
| Console | Display output through supported Linux and DOS console services. |

The workspace starts in **x86-64** mode. You can also select **IA-32** or **16-bit real mode**. Light and dark themes, CPU mode, source code, speed, and watched registers are saved locally.

## Getting started

1. Open [Releases](https://github.com/Amir-Ehsani/x86-lab/releases) and select the Windows x64 portable asset.
2. Run `x86-Lab-1.2.0-Portable.exe`.
3. Enter a program, then press **F8** to step or **F9** to run.

The single executable contains the app and its runtime. It extracts into a temporary folder when launched and runs without installation. You can move the executable to another folder and launch it there.

```asm
; Load 57 into RBX, then copy it into RAX.
mov rbx, 0x39
mov rax, rbx
hlt
```

After two steps, both `RBX` and `RAX` contain `0x39`. Use the stars beside registers or **Choose registers** to add them to the watch area.

### Keyboard controls

| Shortcut | Action |
| --- | --- |
| `F8` | Execute one step |
| `Shift + F8` | Reverse the previous step |
| `F9` | Run or pause |
| `Tab` in the editor | Insert indentation |
| `Esc`, then `Tab` | Move keyboard focus out of the editor |

## Build from source

Use **Node.js 22.12 or newer**, npm, and Windows for the Windows build.

```sh
git clone https://github.com/Amir-Ehsani/x86-lab.git
cd x86-lab
npm ci
npm start
```

Create the portable executable with

```sh
npm run portable:win
```

The build writes `x86-Lab-1.2.0-Portable.exe` to `release/`. Dependencies, generated builds, local test profiles, and temporary screenshots are excluded from Git.

## Execution model

[Keystone](https://github.com/AlexAltea/keystone.js) assembles the source, [Unicorn](https://github.com/AlexAltea/unicorn.js) executes the machine code, and [Capstone](https://github.com/AlexAltea/capstone.js) decodes instructions for the visualizer.

Programs use **1 MiB of sandbox memory**. The console supports Linux-style `write` and `exit`, plus DOS interrupt `21h` print and exit services. Instruction coverage depends on the assembler, emulator, and selected CPU mode. Some specialized register families are labeled **Reference** in the inspector. Programs that require a complete operating system, firmware, hardware devices, or additional CPU extensions need an environment providing those services.

The light and dark themes follow [Primer's color guidance](https://primer.style/product/getting-started/foundations/color-usage/). Third-party licenses and source links are retained with the dependencies.

---

Built by [Amir Ehsani](https://amir-ehsani.xyz).
