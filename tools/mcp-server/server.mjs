#!/usr/bin/env node
// Genba Engine MCP サーバー（stdio）初版。
// 計画書 7.3「操作の共通化（コマンド層）」の最初の具体化で、画面と同じ
// app/v2 コアモジュールを使い、結果オブジェクト（版1）を返す。
// ジョブの投入・照会は server.py の API を使う。設計は docs/MCP-DESIGN.md。
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { COMPARE_CONFIRMATION_KEYS } from '../../app/v2/compare-core.js';
import { pointcloudInfo, sectionExtract, volumeCompute, designDifference, epochDifference, jobSubmit, jobStatus, jobResult, jobConfirm } from './lib/tools.mjs';

import { registeredFormats } from '../../app/v2/result-export.js';

const formats = registeredFormats();
const formatProperty = {
    type: 'string', enum: formats, default: 'json',
    description: `登録済みの出力形式: ${formats.join('、')}。対応形式は結果種類と版によります。設計差の JSON は結果テキストです。`,
};
const boundsProperty = {
    type: 'object',
    properties: {
        minE: { type: 'number' }, minN: { type: 'number' },
        maxE: { type: 'number' }, maxN: { type: 'number' },
    },
    required: ['minE', 'minN', 'maxE', 'maxN'],
    description: '対象範囲（E/N、最大側は含まない）',
};
const confirmProperty = {
    type: 'object',
    properties: {
        coordinates: { type: 'boolean', description: '座標の照合を確認した' },
        faces: { type: 'boolean', description: '反映されない項目がある面の扱いを確認した' },
        warnings: { type: 'boolean', description: '診断の警告を了承した' },
    },
    description: '画面の計算ロックに対応する確認。了承した項目だけ true にする。不足すると診断つきでロックエラーになる',
};
const comparisonConfirm = {
    type: 'object', additionalProperties: false,
    properties: Object.fromEntries(['zone', 'height', 'unit', 'site', 'acknowledged']
        .map(key => [key, { type: 'boolean', default: false }])),
    description: '系番号・水平基準と軸順、標高基準、単位、既知点と現場の確認、および警告の了承',
};
const comparisonProperties = {
    bounds: boundsProperty,
    cellSize: { type: 'number', minimum: 0.25, maximum: 20, default: 1 },
    filterClass: { type: 'integer', minimum: 0, maximum: 255 },
    densityThreshold: { type: 'number', exclusiveMinimum: 0, description: '点/m²。省略時は予備判定なし' },
    confirm: comparisonConfirm,
};

const designProperties = {
    landxml: { type: 'string', description: '設計 LandXML 1.2（TIN）のローカルファイルパス' },
    surface: { type: 'integer', description: 'Surface の順序番号。省略時は読み込める TIN が1つだけの場合のみ自動選択' },
    confirm: confirmProperty,
};

const pathInput = {
    type: 'object', properties: { path: { type: 'string' } }, required: ['path'],
};
const cloudInput = {
    oneOf: [
        { ...pathInput, additionalProperties: false },
        { type: 'object', properties: { dataset: { type: 'string' } },
            required: ['dataset'], additionalProperties: false },
    ],
};
const jobIdInput = {
    type: 'object', properties: { jobId: { type: 'string' } }, required: ['jobId'],
};

const tools = [
    {
        name: 'job_submit',
        description: '点群のデータセット識別を指定するか、経路を変換 API で解決し、自動土量、地表面抽出、分類候補、変化検出、設計との差の全点走査を投入する。自動土量と設計との差には設計 LandXML が必要。地表面抽出と分類候補の結果は予備確認（参考値）で、採用には担当者の確認と job_confirm による記録が必要。params でフィルタのしきい値、セル寸法や窓などを設定できる。',
        inputSchema: {
            type: 'object',
            properties: {
                kind: { type: 'string', enum: ['volume', 'ground-extraction', 'classification-candidates', 'epoch-difference', 'design-difference'] },
                inputs: {
                    type: 'object', properties: { pointCloud: cloudInput, design: pathInput, pointCloudA: cloudInput, pointCloudB: cloudInput },
                },
                parameters: {
                    type: 'object',
                    description: '設計との差では bounds、surface、confirm、rulePack のみ指定できます。',
                    properties: {
                        hagMethod: { type: 'string', enum: ['delaunay', 'nn'] },
                        rules: { type: 'object', properties: {
                            lowPointBelow: { type: 'number' }, lowVegFrom: { type: 'number' },
                            lowVegBelow: { type: 'number' }, midVegBelow: { type: 'number' },
                        } },
                        bounds: { anyOf: [boundsProperty, { type: 'null' }] },
                        cellSize: { type: 'number', minimum: 0.25, maximum: 20, default: 1 },
                        groundClass: { type: ['integer', 'null'], minimum: 0, maximum: 255 },
                        surface: { type: ['integer', 'null'], minimum: 1 },
                        rulePack: { enum: [null, 'mlit-dekigata-dokou-kussaku-menkanri'] },
                        confirm: { anyOf: [confirmProperty, comparisonConfirm] },
                        filterClass: { type: ['integer', 'null'], minimum: 0, maximum: 255 },
                        densityThreshold: { type: ['number', 'null'], exclusiveMinimum: 0 },
                        includeCellDetail: { type: 'boolean' },
                        spec: { type: ['object', 'null'], required: ['low', 'high', 'source'],
                            properties: { low: { type: 'number' }, high: { type: 'number' }, source: { type: 'string' } } },
                        filter: { type: 'string', enum: ['csf', 'smrf', 'pmf'] },
                        params: { type: 'object', description: 'フィルタ別の任意設定。CSF: smooth, step, threshold, hdiff, resolution, rigidness, iterations。SMRF: cell, slope, scalar, threshold, cut, window。PMF: cell_size, exponential, initial_distance, max_distance, max_window_size, slope。' },
                        groundOnly: { type: 'boolean' },
                    },
                },
            },
            required: ['kind', 'inputs'],
            if: { properties: { kind: { const: 'epoch-difference' } } },
            then: { properties: { inputs: { required: ['pointCloudA', 'pointCloudB'] } } },
            else: { properties: { inputs: { required: ['pointCloud'] } } },
        },
    },
    {
        name: 'job_status',
        description: 'ジョブの状態、段、進捗と固定した入力の版を取得する。',
        inputSchema: jobIdInput,
    },
    {
        name: 'job_result',
        description: '完了したジョブの結果オブジェクトと成果物の取得経路を返す。地表面抽出と分類候補の結果は予備確認（参考値）で、採用状態は結果の confirmation で確認する。',
        inputSchema: jobIdInput,
    },
    {
        name: 'job_confirm',
        description: '担当者が実際に確認した結果を記録する。確認者名は必須。地表面抽出と分類候補の派生データセット識別は、省略すると結果から確定し、指定する場合は結果と一致させる。変化検出ではチェックリストの6項目が必要。',
        inputSchema: {
            ...jobIdInput,
            properties: {
                ...jobIdInput.properties,
                person: { type: 'string', minLength: 1, maxLength: 256, pattern: '\\S' },
                items: { type: 'object', additionalProperties: false, required: COMPARE_CONFIRMATION_KEYS,
                    properties: Object.fromEntries(COMPARE_CONFIRMATION_KEYS.map(key => [key, { const: true }])) },
                dataset: { type: 'string', description: '地表面抽出または分類候補で採用する派生データセットの識別' },
            },
            required: ['jobId', 'person'],
            additionalProperties: false,
        },
    },
    {
        name: 'pointcloud_info',
        description: '点群ファイル（COPC、または LAS）の点数・範囲・座標系・版情報（ETag、サイズ、更新時刻）を返す。LAS はヘッダー情報のみ。',
        inputSchema: {
            type: 'object',
            properties: { path: { type: 'string', description: '点群ファイルのローカルパス' } },
            required: ['path'],
        },
    },
    {
        name: 'section_extract',
        description: '指定したライン（E/N の折れ線）に沿う断面を全詳細で抽出し、断面の結果オブジェクト（版1、状態は予備確認（参考値））を返す。結果が応答サイズの上限（8 MiB）を超える場合は、抽出幅やラインを狭めるよう案内するエラーになる。',
        inputSchema: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'COPC ファイルのローカルパス' },
                points: {
                    type: 'array', minItems: 2,
                    items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
                    description: 'ラインの頂点 [E, N] の配列',
                },
                halfWidthM: { type: 'number', default: 1, description: 'ライン両側の抽出幅（m）' },
                format: formatProperty,
            },
            required: ['path', 'points'],
        },
    },
    {
        name: 'volume_compute',
        description: '設計 LandXML の TIN と点群から、範囲内の土量（メッシュ法・点高法）を計算し、土量の結果オブジェクト（版1、状態は予備確認（参考値））を返す。範囲省略時は TIN と点群ヘッダー外接矩形の交差を使う。座標確認と了承が不足する場合は画面と同じ計算ロックで止まる。',
        inputSchema: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'COPC ファイルのローカルパス' },
                ...designProperties,
                bounds: boundsProperty,
                cellSize: { type: 'number', default: 1, description: 'メッシュのセルサイズ（m、0.25〜20）' },
                groundClass: { type: ['integer', 'null'], description: '地表クラスのみを対象にする場合の LAS 分類コード。省略時は全点' },
                format: formatProperty,
            },
            required: ['path', 'landxml'],
        },
    },
    {
        name: 'design_difference',
        description: '点群の各点と設計 LandXML の TIN との鉛直差を全詳細で集計し、設計差の結果オブジェクト（版1、状態は予備確認（参考値））を返す。点密度も併記し、密度が評価できない場合は規格内率を出さない。座標確認と了承が不足する場合は画面と同じ計算ロックで止まる。',
        inputSchema: {
            type: 'object',
            properties: {
                path: { type: 'string', description: 'COPC ファイルのローカルパス' },
                ...designProperties,
                bounds: boundsProperty,
                specLowMm: { type: 'number', description: '規格の下限（mm、設計より下を負で表す）。specHighMm と specSource とそろえて指定' },
                specHighMm: { type: 'number', description: '規格の上限（mm）' },
                specSource: { type: 'string', description: '規格値の出典' },
                densityThreshold: { type: 'number', default: 1, description: '密度の閾値（点/m2）。この値未満のセルを不足として数える' },
                format: formatProperty,
            },
            required: ['path', 'landxml'],
        },
    },
    {
        name: 'epoch_difference',
        description: '時期Aと時期Bの COPC を比較し、ΔZ・体積変化・密度を集計する。画面と同じ座標照合と走査予算を適用する。',
        inputSchema: {
            type: 'object', additionalProperties: false,
            properties: {
                pathA: { type: 'string' }, pathB: { type: 'string' },
                ...comparisonProperties,
                specLowMm: { type: 'number' }, specHighMm: { type: 'number' }, specSource: { type: 'string' },
                format: formatProperty,
            },
            required: ['pathA', 'pathB'],
        },
    },
];

const handlers = {
    job_submit: jobSubmit,
    job_status: jobStatus,
    job_result: jobResult,
    job_confirm: jobConfirm,
    pointcloud_info: pointcloudInfo,
    section_extract: sectionExtract,
    volume_compute: volumeCompute,
    design_difference: designDifference,
    epoch_difference: epochDifference,
};

const validateJobConfirm = new AjvJsonSchemaValidator().getValidator(
    tools.find(tool => tool.name === 'job_confirm').inputSchema,
);

const server = new Server(
    { name: 'genba-engine', version: '0.1.0' },
    { capabilities: { tools: {} } },
);
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
server.setRequestHandler(CallToolRequestSchema, async request => {
    const handler = handlers[request.params.name];
    if (!handler) {
        return {
            content: [{ type: 'text', text: `未登録のツールです（${request.params.name}）。` }],
            isError: true,
        };
    }
    const args = request.params.arguments ?? {};
    if (request.params.name === 'job_confirm') {
        const normalized = typeof args.person === 'string' ? { ...args, person: args.person.trim() } : args;
        const validation = validateJobConfirm(normalized);
        if (!validation.valid) return {
            isError: true,
            content: [{ type: 'text', text: validation.errorMessage.includes('person')
                ? `確認者名は必須です。256文字以内で指定してください（${validation.errorMessage}）。`
                : `確認の引数が無効です（${validation.errorMessage}）。` }],
        };
        return handler(normalized);
    }
    return handler(args);
});

await server.connect(new StdioServerTransport());
