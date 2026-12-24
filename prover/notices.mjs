// Lists the Rust libraries compiled into the package, with the notice each one asks to be passed on. Run it after a change to
// Cargo.lock: node prover/notices.mjs
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const metadata = JSON.parse(
  execFileSync(
    'cargo',
    [
      'metadata',
      '--format-version',
      '1',
      '--locked',
      '--filter-platform',
      'wasm32-unknown-unknown',
    ],
    { cwd: import.meta.dirname, maxBuffer: 1 << 28 },
  ).toString(),
);
const packages = new Map(metadata.packages.map((p) => [p.id, p]));
const nodes = new Map(metadata.resolve.nodes.map((n) => [n.id, n]));

/** What the library needs while it runs: not its macros, build scripts or tests, whose code stays behind. */
const linked = new Set();
const visit = (id) => {
  if (linked.has(id)) return;
  linked.add(id);
  for (const { pkg, dep_kinds } of nodes.get(id).deps) {
    const isMacro = packages.get(pkg).targets.some((t) => t.kind.includes('proc-macro'));
    if (!isMacro && dep_kinds.some(({ kind }) => kind === null)) visit(pkg);
  }
};
visit(metadata.resolve.root);
linked.delete(metadata.resolve.root);

/** The MIT text where a library offers a choice, without the padding that would make equal texts differ. */
function notice({ name, license, manifest_path }) {
  if (!/\bMIT\b/.test(license)) throw new Error(`${name} is under ${license}, not MIT`);
  const folder = dirname(manifest_path);
  const files = readdirSync(folder).filter((file) => /^licen[cs]e/i.test(file));
  const file = files.find((f) => /mit/i.test(f)) ?? files.find((f) => !/apache|bsd|zlib/i.test(f));
  if (!file) throw new Error(`${name} comes without its licence text`);
  return readFileSync(join(folder, file), 'utf8').replace(/\r/g, '').trim();
}

const byText = new Map();
for (const p of [...linked].map((id) => packages.get(id))) {
  const text = notice(p);
  byText.set(text, [...(byText.get(text) ?? []), `${p.name} ${p.version}`]);
}
const sections = [...byText]
  .map(([text, names]) => [names.sort().join(', '), text])
  .sort(([a], [b]) => (a < b ? -1 : 1))
  .map(([names, text]) => `## ${names}\n\n\`\`\`text\n${text}\n\`\`\`\n`);
writeFileSync(
  join(import.meta.dirname, '../THIRD-PARTY-NOTICES.md'),
  `# Third-party notices

The WebAssembly inside this package is compiled from prover/ with the Rust libraries below. All of them allow use under the
MIT License. Made by prover/notices.mjs.

${sections.join('\n')}`,
);
