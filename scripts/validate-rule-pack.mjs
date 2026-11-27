import { readFile, stat } from 'node:fs/promises';
import { BUILTIN_RULE_PACK, RULE_PACK_LIMIT_BYTES, validateRulePack } from '../app/v2/rule-pack.js';

try {
    const file = process.argv[2] ?? BUILTIN_RULE_PACK;
    if ((await stat(file)).size > RULE_PACK_LIMIT_BYTES) throw new Error('パックは256 KiB以下にしてください。');
    const bytes = await readFile(file);
    if (bytes.length > RULE_PACK_LIMIT_BYTES) throw new Error('パックは256 KiB以下にしてください。');
    const pack = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    const errors = validateRulePack(pack);
    if (errors.length) throw new Error(errors.join('\n'));
    console.log(`${pack.packId} ／ 版 ${pack.version} ／ ${pack.rules.length} 件`);
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
