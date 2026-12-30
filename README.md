# x86 Lab

x86 Lab is a Windows assembly playground built by [Amir Ehsani](https://amir-ehsani.xyz). Write Intel-syntax assembly, execute it on an emulated CPU, and inspect registers, flags, memory, and the execution trace.

The portable Windows executable runs without installation. The launcher extracts its runtime into a temporary folder. Builds created with `npm run portable:win` appear in `release`, with names such as `x86-Lab-1.2.0-Portable.exe`.

The default mode is x86-64. Use the theme button for light or dark appearance. Star a register in the inspector, or choose registers above the editor, to watch its value and low bits. Filter by register width or search for a name. The speed slider ranges from one instruction every 30 seconds to maximum speed. Preferences and register selections are saved locally.

Choose 16-bit real mode, 32-bit IA-32, or 64-bit x86. Write Intel-syntax assembly or load a program from the example menu. **F8** advances one emulator step, **Shift+F8** reverses it, and **F9** runs or pauses. The inspector shows register aliases, flags, and memory. The execution trace links back to source lines.

Keystone assembles source into machine code, Capstone decodes the instructions, and Unicorn runs the bytes locally. The memory sandbox is 1 MiB. The console provides Linux-style write and exit calls and a few DOS console services. Running OS-dependent programs, native binaries, and programs that use unsupported extensions requires a different environment. The inspector labels registers available as architecture references.

## Develop or rebuild

Run `npm ci`, then `npm start` to open the desktop window. Run `npm run portable:win` to rebuild the portable Windows x64 executable.

Use Node.js 22.12 or newer for the build tooling. The repository includes the source and dependency lockfile. Generated executables, dependencies, local test profiles, and screenshots are excluded from Git.

The light and dark themes use neutral surfaces and blue accents based on [Primer's color guidance](https://primer.style/product/getting-started/foundations/color-usage/).

The app uses [Keystone.js](https://github.com/AlexAltea/keystone.js), [Capstone.js](https://github.com/AlexAltea/capstone.js), and [Unicorn.js](https://github.com/AlexAltea/unicorn.js). Their licenses and source links remain with their packages.
