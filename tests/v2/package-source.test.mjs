import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { createSha256 } from '../../app/v2/package-sha256.js';
import { openPackage, readZip, isPackageSource, packageCompanions } from '../../app/v2/package-source.js';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function crc32(bytes) {
    let value = 0xffffffff;
    for (const byte of bytes) {
        value ^= byte;
        for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
    }
    return (value ^ 0xffffffff) >>> 0;
}

function fixture(mode) {
    const cloud = 'data/pointcloud.copc.laz';
    const payloads = new Map([[cloud, Buffer.from('LASFtest-copc')], ['companions/meta.json', Buffer.from('{"test": true}')],
        ['extra.dat', Buffer.from('known bytes')]]);
    if (mode === 'source') payloads.set('data/source.las', Buffer.alloc(2 * 1024 * 1024, 31));
    if (mode === 'conflict') payloads.set('extra.dat/child', Buffer.of(1));
    if (mode === 'budget') {
        const prior = [...payloads].filter(([name]) => name !== cloud)
            .reduce((total, [, data]) => total + Math.max(data.length, deflateRawSync(data).length), 0);
        payloads.set('large.dat', Buffer.alloc(64 * 1024 * 1024 - prior, 1));
        payloads.set('annotations/photos/site.jpg', Buffer.from('photo'));
        payloads.set('design/design.xml', Buffer.from('<LandXML/>'));
        payloads.set('annotations/annotations.json', Buffer.from('{"notes":[]}'));
    }
    const manifest = Buffer.from(JSON.stringify({
        format: mode === 'genba-alias' ? 'genba-package' : 'lrtk-package', formatVersion: 2, packageId: 'fixture', dataset: { pointCount: 1 },
        future: { unknown: true }, files: [...payloads].map(([path, bytes]) => ({
            path, role: path === cloud ? 'pointcloud' : path === 'data/source.las' ? 'source' : 'future', size: bytes.length, sha256: hash(bytes),
        })),
    }));
    payloads.set('manifest.json', manifest);
    if (mode !== 'no-digest') {
        payloads.set('manifest.sha256', Buffer.from(hash(mode === 'manifest-error' ? Buffer.from('wrong') : manifest)));
    }
    if (mode === 'payload-error') payloads.set('extra.dat', Buffer.from('wrong bytes'));
    const offsetOnly = mode === 'zip64-offset';
    const zip64 = mode === 'zip64' || offsetOnly;
    const descriptor = mode === 'descriptor';
    const baseOffset = offsetOnly ? 2 ** 32 + 4096 : 0;
    const locals = [], directory = [];
    let offset = baseOffset;
    for (const [path, bytes] of payloads) {
        const packed = ((path === cloud && mode !== 'copc-deflated') || path === 'data/source.las' || path === 'large.dat')
            ? bytes : deflateRawSync(bytes);
        const method = mode === 'unsupported' && path === 'extra.dat' ? 77 : packed === bytes ? 0 : 8;
        const name = Buffer.from(path);
        const crc = path === 'large.dat' ? 0 : crc32(bytes);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(method, 8);
        if (descriptor) local.writeUInt16LE(8, 6);
        else {
            local.writeUInt32LE(crc, 14);
            local.writeUInt32LE(packed.length, 18);
            local.writeUInt32LE(bytes.length, 22);
        }
        local.writeUInt16LE(name.length, 26);
        locals.push(local, name, packed);
        if (descriptor) {
            const trailer = Buffer.alloc(16);
            trailer.writeUInt32LE(0x08074b50, 0);
            trailer.writeUInt32LE(crc, 4);
            trailer.writeUInt32LE(packed.length, 8);
            trailer.writeUInt32LE(bytes.length, 12);
            locals.push(trailer);
        }
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        if (descriptor) central.writeUInt16LE(8, 8);
        central.writeUInt16LE(method, 10);
        central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(zip64 && !offsetOnly ? 0xffffffff : packed.length, 20);
        central.writeUInt32LE(zip64 && !offsetOnly ? 0xffffffff : bytes.length, 24);
        central.writeUInt16LE(name.length, 28);
        central.writeUInt32LE(zip64 ? 0xffffffff : offset, 42);
        directory.push(central, name);
        if (zip64) {
            const extra = Buffer.alloc(offsetOnly ? 12 : 28);
            central.writeUInt16LE(extra.length, 30);
            extra.writeUInt16LE(1, 0);
            extra.writeUInt16LE(extra.length - 4, 2);
            if (!offsetOnly) {
                extra.writeBigUInt64LE(BigInt(bytes.length), 4);
                extra.writeBigUInt64LE(BigInt(packed.length), 12);
            }
            extra.writeBigUInt64LE(BigInt(offset), offsetOnly ? 4 : 20);
            directory.push(extra);
        }
        offset += local.length + name.length + packed.length + (descriptor ? 16 : 0);
    }
    const cd = Buffer.concat(directory);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(zip64 ? 65535 : payloads.size, 8);
    end.writeUInt16LE(zip64 ? 65535 : payloads.size, 10);
    end.writeUInt32LE(zip64 ? 0xffffffff : cd.length, 12);
    end.writeUInt32LE(zip64 ? 0xffffffff : offset, 16);
    if (!zip64) return Buffer.concat([...locals, cd, end]);
    const wideEnd = Buffer.alloc(56), locator = Buffer.alloc(20);
    wideEnd.writeUInt32LE(0x06064b50, 0);
    wideEnd.writeBigUInt64LE(44n, 4);
    wideEnd.writeBigUInt64LE(BigInt(payloads.size), 24);
    wideEnd.writeBigUInt64LE(BigInt(payloads.size), 32);
    wideEnd.writeBigUInt64LE(BigInt(cd.length), 40);
    wideEnd.writeBigUInt64LE(BigInt(offset), 48);
    locator.writeUInt32LE(0x07064b50, 0);
    locator.writeBigUInt64LE(BigInt(offset + cd.length), 8);
    locator.writeUInt32LE(1, 16);
    const raw = Buffer.concat([...locals, cd, wideEnd, locator, end]);
    if (!baseOffset) return raw;
    return { size: baseOffset + raw.length, async getRange(begin, end) {
        const result = Buffer.alloc(end - begin);
        if (end > baseOffset) raw.copy(result, Math.max(0, baseOffset - begin),
            Math.max(0, begin - baseOffset), end - baseOffset);
        return result;
    } };
}
const source = raw => ({ size: raw.length, async getRange(begin, end) {
    assert.ok(begin >= 0 && begin <= end && end <= raw.length);
    return raw.slice(begin, end);
} });

test('SHA-256 incrementally matches the independent Node implementation at padding boundaries', () => {
    for (const size of [0, 1, 55, 56, 63, 64, 65, 129, 1000]) {
        const raw = Buffer.from(Array.from({ length: size }, (_, i) => i));
        const digest = createSha256();
        for (let i = 0; i < raw.length; i += 7) digest.update(raw.subarray(i, i + 7));
        assert.equal(digest.hex(), createHash('sha256').update(raw).digest('hex'));
    }
});

test('ZIP and ZIP64 map Stored COPC ranges and verify Deflate payloads and unknown data', async () => {
    for (const mode of ['classic', 'zip64', 'zip64-offset', 'descriptor', 'genba-alias']) {
        const archive = fixture(mode);
        const input = archive.getRange ? archive : source(archive);
        assert.equal(await isPackageSource(input), mode !== 'zip64-offset');
        const pkg = await openPackage(input);
        assert.equal(pkg.manifestVerified, true);
        assert.equal(pkg.manifest.formatVersion, 2);
        assert.deepEqual(pkg.manifest.future, { unknown: true });
        assert.deepEqual(pkg.extraEntries, ['companions/meta.json', 'extra.dat']);
        assert.equal(Buffer.from(await pkg.pointCloud.getRange(0, 4)).toString(), 'LASF');
        assert.equal(Buffer.from(await pkg.readEntry('companions/meta.json')).toString(), '{"test": true}');
        await pkg.verifyCopc();
        await assert.rejects(pkg.pointCloud.getRange(0, 999), /範囲/);
    }
});

test('A missing manifest checksum is readable but invalid packages and checksums are rejected', async () => {
    assert.equal((await openPackage(source(fixture('no-digest')))).manifestVerified, false);
    await assert.rejects(openPackage(source(fixture('manifest-error'))), /manifest.json の SHA-256/);
    await assert.rejects(openPackage(source(fixture('payload-error'))), /SHA-256.*extra.dat/);
    await assert.rejects(openPackage(source(fixture('copc-deflated'))), /圧縮された COPC/);
    const zip = fixture('classic');
    await assert.rejects(readZip(source(zip.slice(0, -1))), /終了レコード/);
    assert.equal(await isPackageSource(source(Buffer.from('LASF'))), false);
});

test('opening a package skips the source bytes and explicit verification reads them', async () => {
    const input = source(fixture('source'));
    let transferred = 0;
    const pkg = await openPackage({ size: input.size, async getRange(begin, end) {
        transferred += end - begin;
        return input.getRange(begin, end);
    } });
    assert.ok(transferred <= 70 * 1024, `opening transferred ${transferred} B`);
    assert.deepEqual(pkg.deferredEntries, ['data/source.las']);
    await pkg.verifyDeferred();
    assert.ok(transferred >= 2 * 1024 * 1024);
});

test('unknown compression is reported while COPC remains available and path collisions are refused', async () => {
    const pkg = await openPackage(source(fixture('unsupported')));
    assert.deepEqual(pkg.unsupportedEntries, ['extra.dat']);
    assert.equal(Buffer.from(await pkg.pointCloud.getRange(0, 4)).toString(), 'LASF');
    await assert.rejects(pkg.readEntry('extra.dat'), /圧縮方式/);
    await assert.rejects(readZip(source(fixture('conflict'))), /ファイルとディレクトリが衝突/);
});

test('deferred design, annotations and photo can all be retrieved after the bounded opening', async () => {
    const input = source(fixture('budget'));
    let transferred = 0;
    const pkg = await openPackage({ size: input.size, async getRange(begin, end) {
        transferred += end - begin;
        return input.getRange(begin, end);
    } });
    const companions = packageCompanions(pkg);
    try {
        const openedBytes = transferred;
        assert.ok(openedBytes < 64 * 1024 * 1024 + 70 * 1024, `opening transferred ${openedBytes} B`);
        for (const name of ['annotations/photos/site.jpg', 'design/design.xml', 'annotations/annotations.json']) {
            assert.ok(pkg.deferredEntries.includes(name), name);
        }
        assert.equal(await (await companions.getLandXml()).text(), '<LandXML/>');
        assert.equal(await companions.getAnnotations(), '{"notes":[]}');
        const url = await companions.getPhotoUrl('photos/site.jpg');
        assert.equal(await (await fetch(url)).text(), 'photo');
        assert.equal(await companions.getPhotoUrl('photos/site.jpg'), url);
        assert.ok(transferred > openedBytes);
    } finally {
        companions.dispose();
    }
});

test('package design and annotation reads retry after transient failures', async () => {
    const attempts = new Map();
    const companions = packageCompanions({ unsupportedEntries: [], async readEntry(name) {
        const count = (attempts.get(name) ?? 0) + 1;
        attempts.set(name, count);
        if (count === 1) throw new Error('temporary failure');
        return new TextEncoder().encode(name.endsWith('.xml') ? '<LandXML/>' : '{}');
    } });
    await assert.rejects(companions.getLandXml(), /temporary failure/);
    await assert.rejects(companions.getAnnotations(), /temporary failure/);
    assert.equal(await (await companions.getLandXml()).text(), '<LandXML/>');
    assert.equal(await companions.getAnnotations(), '{}');
});

test('the fixed legacy package verifies its manifest, cloud and opaque entry', async () => {
    const raw = await readFile(new URL('../fixtures/package/s20a-compat.zip', import.meta.url));
    const pkg = await openPackage(source(raw));
    assert.equal(pkg.manifest.format, 'lrtk-package');
    assert.equal(pkg.manifestVerified, true);
    assert.equal(pkg.pointCloud.copcSha256, pkg.manifest.files.find(file => file.role === 'pointcloud').sha256);
    assert.deepEqual(pkg.extraEntries, ['future/layer.bin']);
    await pkg.verifyCopc();
    assert.deepEqual(Buffer.from(await pkg.readEntry('future/layer.bin')), Buffer.from('667574757265206c6179657200ff', 'hex'));
});
