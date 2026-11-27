export const PLUGIN_API_VERSION: 1;
export const RESULT_WRITER_API_VERSION: 1;

export type Position = readonly [east: number, north: number, elevation: number];
export type Bounds = { readonly min: Position; readonly max: Position };
export interface North {
    readonly available: boolean;
    readonly gridNorthAvailable: boolean;
    readonly reason: string;
    readonly basis: 'local-enu' | 'projected' | null;
    readonly crsLabel: string | null;
    readonly latDeg: number | null;
    readonly lonDeg: number | null;
    readonly convergenceDeg: number | null;
    readonly trueNorthGridBearingDeg: number | null;
}
export interface Metadata {
    readonly pointCloud: (DataMetadata & { readonly north: North }) | null;
    readonly design: DataMetadata | null;
}
export interface DataMetadata {
    readonly id: string | null;
    readonly bounds: Bounds;
    readonly hasCrs: boolean;
}
/** Code manifests. The reserved rulepack kind is data only and has no setup. Use loadRulePackFile. */
export type Manifest = {
    id: string; name: string; apiVersion: 1; kind: 'overlay' | 'writer';
};
export type OutputChunk = string | Uint8Array;
export type Output = OutputChunk | Iterable<OutputChunk> | AsyncIterable<OutputChunk>;
export type Result = { kind: string; version: number; computedAt: string; [field: string]: unknown };
export interface Writer {
    apiVersion?: 1;
    version: number;
    format: string;
    label: string;
    extension: string;
    mediaType: string;
    fileBase(result: Result): string;
    combined?: boolean;
    bom?: boolean;
    stream?: boolean;
    header?: string | readonly string[];
    write(result: Result): Output | Promise<Output>;
}
export type OverlayState = {
    triangles?: readonly { vertices: readonly Position[]; color: number }[];
    label?: string;
    basis?: string | null;
    reason?: string;
};
export interface Context {
    readMetadata(): Metadata;
    onDataChange(listener: (metadata: Metadata) => void | Promise<void>): void;
    registerOverlay(options: { label: string }): {
        update(state?: OverlayState): void;
        setVisible(visible: boolean): void;
    };
    registerWriter(resultKind: string, writer: Writer): void;
}
export type Registration = { ok: true } | { ok: false; reason: string };
export type Setup = (context: Context) => void | Promise<void>;
export function registerPlugin(manifest: Manifest, setup: Setup): Promise<Registration>;
export function registerResultWriter(resultKind: string, writer: Writer): () => void;
export function validateRulePack(pack: unknown): string[];
export function loadRulePackFile(file: Blob): Promise<unknown>;
export function computeNorth(options: {
    wkt?: string | null; epsgCode?: string | number | null; frame?: string | null;
    geoOrigin?: { lat: number; lon: number } | null; center?: readonly [number, number];
}): North;
