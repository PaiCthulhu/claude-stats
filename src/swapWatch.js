import fs from 'node:fs';
import path from 'node:path';

const msg = (err) => (err instanceof Error ? err.message : String(err));

// Vigia o log do claude-swap: depois de uma troca de conta, chama onChange uma vez, só quando o log fica quieto.
// Vigia a pasta (não o arquivo): o arquivo pode ser recriado, e o fs.watch dele perderia o inode.
export function watchSwapLog({ file, onChange, debounceMs = 5000, watchFn = fs.watch, logError = console.error }) {
  const dir = path.dirname(file);
  const names = new Set([path.basename(file).toLowerCase(), 'side-history.jsonl']);
  let timer = null;
  let watcher = null;
  let closed = false;

  const cancel = () => {
    clearTimeout(timer);
    timer = null;
  };

  const close = () => {
    if (closed) return;
    closed = true;
    cancel();
    try {
      watcher?.close();
    } catch {
      // vigia já fechado
    }
  };

  try {
    watcher = watchFn(dir, (_type, filename) => {
      if (closed) return;
      // O Windows às vezes entrega o evento sem nome: na dúvida, conta.
      if (filename != null && !names.has(String(filename).toLowerCase())) return;
      cancel();
      timer = setTimeout(() => {
        timer = null;
        try {
          onChange();
        } catch (err) {
          logError(`[stats] leitura após troca falhou: ${msg(err)}`);
        }
      }, debounceMs);
    });
    watcher.on('error', (err) => {
      logError(`[stats] vigia do log do claude-swap falhou: ${msg(err)}`);
      close();
    });
  } catch (err) {
    logError(`[stats] não foi possível vigiar ${dir}: ${msg(err)}`);
    close();
  }
  return { close };
}
