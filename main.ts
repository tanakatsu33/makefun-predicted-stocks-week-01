import { mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

try {
  const source = join(process.env.MAKEFUN_BOT_DIR || '/bot', 'PREDICTED.json');
  const output = process.env.MAKEFUN_OUTPUT_DIR || '/output';
  if ((await stat(source)).size > 16384) throw new Error('PREDICTED.json exceeds 16384 bytes');
  const receipt = await readFile(source);
  if (receipt.byteLength > 16384) throw new Error('PREDICTED.json exceeds 16384 bytes');
  JSON.parse(receipt.toString('utf8'));
  await mkdir(output, { recursive: true });
  await writeFile(join(output, 'PREDICTED.json'), receipt);
} catch (error) {
  console.error(`Cannot copy PREDICTED.json: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
