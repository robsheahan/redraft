import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

function inline(markdown) {
  const code = [];
  let html = markdown.replace(/`([^`]+)`/g, (_, value) => {
    const token = `\u0000CODE${code.length}\u0000`;
    code.push(`<code>${escapeHtml(value)}</code>`);
    return token;
  });

  html = escapeHtml(html)
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '<a href="$2">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(/(^|[\s(])(https?:\/\/[^\s<]+)(?=$|[\s).,])/g, '$1<a href="$2">$2</a>');

  return code.reduce((value, replacement, index) => (
    value.replace(`\u0000CODE${index}\u0000`, replacement)
  ), html);
}

function escapeHtml(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function tableRow(line) {
  return line.trim().replace(/^\||\|$/g, '').split('|').map(cell => cell.trim());
}

function markdownToHtml(markdown) {
  const lines = markdown.replaceAll('\r\n', '\n').split('\n');
  const output = [];

  for (let index = 0; index < lines.length;) {
    const line = lines[index];
    if (!line.trim()) {
      index += 1;
      continue;
    }

    if (line.startsWith('```')) {
      const language = line.slice(3).trim();
      const block = [];
      index += 1;
      while (index < lines.length && !lines[index].startsWith('```')) {
        block.push(lines[index]);
        index += 1;
      }
      index += 1;
      output.push(`<pre><code class="language-${escapeHtml(language)}">${escapeHtml(block.join('\n'))}</code></pre>`);
      continue;
    }

    const heading = /^(#{1,3})\s+(.+)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      output.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      index += 1;
      continue;
    }

    if (/^---+$/.test(line.trim())) {
      output.push('<hr>');
      index += 1;
      continue;
    }

    if (line.trim().startsWith('|') && index + 1 < lines.length && /^\s*\|?[\s:|-]+\|/.test(lines[index + 1])) {
      const headings = tableRow(line);
      index += 2;
      const rows = [];
      while (index < lines.length && lines[index].trim().startsWith('|')) {
        rows.push(tableRow(lines[index]));
        index += 1;
      }
      output.push(
        `<table><thead><tr>${headings.map(cell => `<th>${inline(cell)}</th>`).join('')}</tr></thead>` +
        `<tbody>${rows.map(row => `<tr>${row.map(cell => `<td>${inline(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table>`,
      );
      continue;
    }

    const ordered = /^\d+\.\s+/.test(line);
    const unordered = /^-\s+/.test(line);
    if (ordered || unordered) {
      const tag = ordered ? 'ol' : 'ul';
      const pattern = ordered ? /^\d+\.\s+(.+)$/ : /^-\s+(.+)$/;
      const items = [];
      while (index < lines.length) {
        const match = pattern.exec(lines[index]);
        if (!match) break;
        items.push(`<li>${inline(match[1])}</li>`);
        index += 1;
      }
      output.push(`<${tag}>${items.join('')}</${tag}>`);
      continue;
    }

    const paragraph = [line.trim()];
    index += 1;
    while (
      index < lines.length &&
      lines[index].trim() &&
      !/^(#{1,3})\s+/.test(lines[index]) &&
      !/^---+$/.test(lines[index].trim()) &&
      !/^```/.test(lines[index]) &&
      !/^\d+\.\s+/.test(lines[index]) &&
      !/^-\s+/.test(lines[index]) &&
      !lines[index].trim().startsWith('|')
    ) {
      paragraph.push(lines[index].trim());
      index += 1;
    }
    output.push(`<p>${inline(paragraph.join(' '))}</p>`);
  }

  return output.join('\n');
}

function handoverDocument(markdown) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>ProofReady — Canvas LTI 1.3 integration handover</title>
  <style>
    @page { size: A4; margin: 18mm; }
    * { box-sizing: border-box; }
    body {
      margin: 0; color: #222; font: 10.5pt/1.52 Arial, Helvetica, sans-serif;
      -webkit-print-color-adjust: exact; print-color-adjust: exact;
    }
    h1 { font-size: 18pt; line-height: 1.2; margin: 0 0 12px; padding-bottom: 7px; border-bottom: 1.5px solid #222; }
    h2 { font-size: 13pt; line-height: 1.25; margin: 20px 0 11px; break-after: avoid; }
    h3 { font-size: 11pt; margin: 16px 0 8px; break-after: avoid; }
    p { margin: 0 0 11px; }
    hr { border: 0; border-top: 1px solid #ccc; margin: 17px 0; }
    ol, ul { margin: 6px 0 13px 22px; padding-left: 10px; }
    li { margin: 1px 0; }
    a { color: #06c; text-decoration: none; }
    code { background: #f1f1f1; border-radius: 3px; font: 9.5pt Menlo, Consolas, monospace; padding: 1px 4px; }
    pre {
      margin: 9px 0 14px; padding: 12px; background: #f6f6f6; border-radius: 4px;
      font: 7.5pt/1.35 Menlo, Consolas, monospace; white-space: pre-wrap; overflow-wrap: anywhere;
      break-inside: avoid-page;
    }
    pre code { padding: 0; background: transparent; font: inherit; }
    pre + hr + h2 { break-before: page; }
    table { width: 100%; margin: 9px 0 13px; border-collapse: collapse; break-inside: avoid-page; }
    th, td { border: 1px solid #c9c9c9; padding: 7px; text-align: left; vertical-align: top; }
    th { background: #f2f2f2; font-weight: 700; }
  </style>
</head>
<body>${markdownToHtml(markdown)}</body>
</html>`;
}

async function printPdf(source, target, profileDir) {
  const startedAt = Date.now();
  rmSync(target, { force: true });
  const child = spawn(chrome, [
    '--headless',
    '--disable-gpu',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-default-apps',
    '--disable-extensions',
    '--disable-sync',
    '--no-pdf-header-footer',
    `--user-data-dir=${profileDir}`,
    '--virtual-time-budget=3000',
    `--print-to-pdf=${target}`,
    pathToFileURL(source).href,
  ], { stdio: 'ignore' });

  await new Promise((resolvePromise, reject) => {
    let lastSize = -1;
    let stableChecks = 0;
    const timer = setInterval(() => {
      if (Date.now() - startedAt > 20_000) {
        clearInterval(timer);
        child.kill('SIGTERM');
        reject(new Error(`Timed out rendering ${target}`));
        return;
      }

      if (!existsSync(target)) return;
      const size = statSync(target).size;
      stableChecks = size > 0 && size === lastSize ? stableChecks + 1 : 0;
      lastSize = size;
      if (stableChecks < 4) return;

      clearInterval(timer);
      child.kill('SIGTERM');
      resolvePromise();
    }, 250);

    child.once('error', error => {
      clearInterval(timer);
      reject(error);
    });
    child.once('exit', code => {
      if (code === 0 && existsSync(target) && statSync(target).size > 0) {
        clearInterval(timer);
        resolvePromise();
      }
    });
  });
}

const workDir = mkdtempSync(join(tmpdir(), 'proofready-pdfs-'));
try {
  const handoverHtml = join(workDir, 'canvas-lti-handover.html');
  writeFileSync(
    handoverHtml,
    handoverDocument(readFileSync(join(root, 'pitch/canvas-lti-handover.md'), 'utf8')),
  );
  const qaHtml = join(workDir, 'qa.html');
  const banner = readFileSync(join(root, 'public/proofreadybanner.png')).toString('base64');
  writeFileSync(
    qaHtml,
    readFileSync(join(root, 'pitch/qa.html'), 'utf8')
      .replace(/\s*<link href="https:\/\/fonts\.googleapis\.com\/[^>]+>/, '')
      .replace('../public/proofreadybanner.png', `data:image/png;base64,${banner}`),
  );

  const handoverPdf = join(workDir, 'canvas-lti-handover.pdf');
  const qaPdf = join(workDir, 'qa.pdf');
  await printPdf(handoverHtml, handoverPdf, join(workDir, 'chrome-handover'));
  await printPdf(qaHtml, qaPdf, join(workDir, 'chrome-qa'));
  // Replace tracked artifacts only after both renders succeed.
  renameSync(handoverPdf, join(root, 'pitch/canvas-lti-handover.pdf'));
  renameSync(qaPdf, join(root, 'pitch/qa.pdf'));
} finally {
  rmSync(workDir, { recursive: true, force: true });
}
