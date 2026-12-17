import fs from 'node:fs';

// Entrega as linhas completas (terminadas em \n) a partir de startOffset.
// `end` é o offset logo depois do \n. Bytes finais sem \n nunca são entregues.
export async function* readLines(filePath, startOffset = 0, { chunkSize = 1 << 20 } = {}) {
  const fh = await fs.promises.open(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(chunkSize);
    let pos = startOffset;
    let parts = []; // pedaços da linha em andamento; um único concat quando achar o \n
    for (;;) {
      const { bytesRead } = await fh.read(buf, 0, chunkSize, pos);
      if (bytesRead === 0) return;
      let from = 0;
      for (;;) {
        const nl = buf.indexOf(0x0a, from);
        if (nl === -1 || nl >= bytesRead) break;
        parts.push(Buffer.from(buf.subarray(from, nl)));
        const line = parts.length === 1 ? parts[0] : Buffer.concat(parts);
        parts = [];
        yield { line, end: pos + nl + 1 };
        from = nl + 1;
      }
      if (from < bytesRead) parts.push(Buffer.from(buf.subarray(from, bytesRead)));
      pos += bytesRead;
    }
  } finally {
    await fh.close();
  }
}
