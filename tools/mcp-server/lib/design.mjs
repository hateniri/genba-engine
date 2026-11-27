// 設計 LandXML の読み込みと、画面と同じ診断・計算ロックの適用。
// 解析は app/v2/landxml.js の parseLandXml をそのまま使い、DOMParser だけを
// Node 用の @xmldom/xmldom に差し替える。SHA-256 は loadLandXml と同じく
// ファイルのバイト列から計算する。
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { createHash } from 'node:crypto';
import { DOMParser } from '@xmldom/xmldom';
import {
    LANDXML_SETTINGS, parseLandXml, diagnoseLandXml, tinPermissions,
} from '../../../app/v2/landxml.js';

export async function loadDesign(path) {
    const bytes = await readFile(path);
    if (bytes.length > LANDXML_SETTINGS.bytes) {
        throw new Error(`ファイルサイズ（${LANDXML_SETTINGS.bytes / (1024 * 1024)} MiB） の上限を超えています。設計を分割して出力してください。`);
    }
    let source;
    try {
        source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
        throw new Error('UTF-8 の LandXML として再出力してください。');
    }
    const design = parseLandXml(source, new DOMParser());
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    return { ...design, name: basename(path), sha256, versionKnown: true };
}

// 画面の Surface 選択と同じ規則：明示がなければ、読み込める TIN が1つだけのときに限る。
export function selectSurface(design, surfaceOrder) {
    if (surfaceOrder != null) {
        const found = design.surfaces.find(surface => surface.order === surfaceOrder);
        if (!found) throw new Error(`Surface #${surfaceOrder} がありません。`);
        if (found.error) throw new Error(found.error);
        if (!found.triangles) throw new Error(`Surface #${surfaceOrder} は TIN として読み込めません。`);
        return found;
    }
    const candidates = design.surfaces.filter(surface => surface.triangles);
    if (candidates.length === 1) return candidates[0];
    if (!candidates.length) {
        throw new Error('読み込める TIN の Surface がありません。標準 LandXML 1.2 の TIN を再出力してください。');
    }
    throw new Error(`Surface が複数あります（${candidates.map(s => `#${s.order} ${s.name}`).join('、')}）。surface 引数で選択してください。`);
}

// 画面のチェックボックス（座標確認・有効面確認・警告了承）を、ツールの confirm 引数に対応させる。
// override は表示専用の解除であり、計算には使わないため常に false。
export function confirmationFrom(args) {
    const confirm = args?.confirm ?? {};
    return {
        coordinates: Boolean(confirm.coordinates),
        faces: Boolean(confirm.faces),
        warnings: Boolean(confirm.warnings),
        override: false,
    };
}

// 画面と同じ計算ロック（tinPermissions）。ロック中は診断と不足している確認を添えて止める。
// 了承は呼び出し側が confirm で明示したものだけが結果オブジェクトの check に記録される。
export function requireCalculation(design, surface, cloud, confirmation) {
    const diagnosis = diagnoseLandXml(design, surface, cloud);
    const permissions = tinPermissions(surface, diagnosis, confirmation);
    if (!permissions.calculationLocked) return diagnosis;
    const missing = [];
    if (!confirmation.coordinates) missing.push('coordinates（座標の照合確認）');
    if (diagnosis.acknowledgments.length && !confirmation.warnings) missing.push('warnings（警告の了承）');
    if (surface.ignored.length && !confirmation.faces) missing.push('faces（有効面の確認）');
    const error = new Error('計算はロック中です。設計面の座標確認と了承を行ってください。');
    error.details = {
        blockers: diagnosis.blockers,
        acknowledgments: diagnosis.acknowledgments,
        warnings: diagnosis.warnings,
        uncertain: surface.uncertain,
        missingConfirmations: missing,
        note: 'blockers がある場合と uncertain な項目がある場合は、確認では解除できません（画面でも同じ）。了承できる項目だけを confirm 引数で明示して再実行してください。',
    };
    throw error;
}

// 結果オブジェクトの inputs.design に渡す形（画面のパネルと同じ項目）。
export function designInfo(design, surface) {
    return {
        name: design.name, sha256: design.sha256,
        surfaceName: surface.name, surfaceIndex: surface.order,
    };
}

// 土量パネルと同じ CRS 表記の組み立て。
export function crsFields(diagnosis, cloudWkt) {
    const code = diagnosis.cloudCode ?? diagnosis.inputCode;
    return {
        crs: code == null ? cloudWkt ?? '不明' : /^\d+$/.test(code) ? `EPSG:${code}` : String(code),
        crsSource: diagnosis.cloudCode != null ? '点群'
            : diagnosis.inputCode != null ? '設計' : cloudWkt != null ? '点群' : null,
    };
}
