// The offline verifier page. Everything happens in the browser; the files go nowhere.
import { reportLines, verifyExportText } from '../../packages/shared/src/verify-export.js';

/** One download, or two in either order: the one with more history is checked against the other. */
async function check(texts: string[]): Promise<{ ok: boolean; lines: string[] }> {
  // Browsers only offer hashing to pages from https, localhost or a saved file.
  if (!globalThis.crypto?.subtle) {
    return {
      ok: false,
      lines: ['This browser cannot check files here. Save this page and open the saved file.'],
    };
  }
  try {
    let [newer, older] = texts as [string, string?];
    if (older !== undefined) {
      const [a, b] = await Promise.all([verifyExportText(newer), verifyExportText(older)]);
      if ((b.head?.seq ?? 0) > (a.head?.seq ?? 0)) [newer, older] = [older, newer];
    }
    const report = await verifyExportText(newer, { previous: older });
    return { ok: report.ok, lines: reportLines(report) };
  } catch (err) {
    return { ok: false, lines: [err instanceof Error ? err.message : String(err)] };
  }
}

Object.assign(globalThis, { hhaCheck: check });

if (typeof document !== 'undefined') {
  const input = document.getElementById('files') as HTMLInputElement;
  const drop = document.getElementById('drop')!;
  const result = document.getElementById('result')!;

  const show = async (files: FileList) => {
    if (files.length < 1 || files.length > 2) {
      result.className = 'bad';
      result.textContent = 'Choose one download, or two to compare them.';
      return;
    }
    result.className = '';
    result.textContent = 'Checking…';
    const { ok, lines } = await check(await Promise.all([...files].map((f) => f.text())));
    result.className = ok ? 'good' : 'bad';
    result.textContent = `${ok ? '✓' : '✗'} ${lines.join('\n')}`;
  };

  input.addEventListener('change', () => void show(input.files!));
  document.addEventListener('dragover', (e) => {
    e.preventDefault();
    drop.classList.add('over');
  });
  document.addEventListener('dragleave', () => drop.classList.remove('over'));
  document.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('over');
    if (e.dataTransfer) void show(e.dataTransfer.files);
  });
}
