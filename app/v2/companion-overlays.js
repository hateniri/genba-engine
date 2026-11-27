import { addMarker, clearGroup, insideExpandedBounds, photoFrameGate, validTriple } from './overlay-utils.js';
import { toOriginal, toScene } from './rtc.js';

export function createPhotos({ $, registry, camera, requestRender }) {
    const group = new THREE.Group();
    const list = $('photoList');
    const dialog = $('photoModal');
    const image = $('photoModalImg');
    const raycaster = new THREE.Raycaster();
    let summary = { total: 0, pinned: 0, unpinned: 0, reason: '' };
    registry.register('photos', { label: '写真ピン', group, state: () => ({ ...summary }),
        gate: () => ({ allowed: summary.pinned > 0 || !summary.reason, reason: summary.pinned ? '' : summary.reason }) });

    let request = 0;
    let observer;
    async function openPhoto(photo, getUrl) {
        const selected = ++request;
        try {
            const url = await getUrl();
            if (selected === request) showPhoto(photo, url);
        } catch (error) {
            if (selected === request) $('photoSummary').textContent = `写真の読み込みエラー：${error.message}`;
        }
    }

    function showPhoto(photo, url) {
        if (url) image.src = url;
        else image.removeAttribute('src');
        image.hidden = !url;
        $('photoModalName').textContent = photo.file;
        $('photoModalMeta').textContent = [
            `撮影時刻：${photo.time || '—'}`, `緯度：${photo.lat ?? '—'}`,
            `経度：${photo.lon ?? '—'}`, `標高：${photo.alt == null ? '—' : `${photo.alt} m`}`,
        ].join(' / ');
        dialog.showModal();
    }

    $('photoModalClose').addEventListener('click', () => dialog.close());
    dialog.addEventListener('click', event => {
        if (event.target === dialog) dialog.close();
    });
    dialog.addEventListener('close', () => {
        if (!dialog.open) image.removeAttribute('src');
    });

    async function load(companions, trajectoryJson, meta, center, bounds, radius, isCurrent) {
        try {
            const [data, trajectory] = await Promise.all([
                companions.getJson('photos.json'), trajectoryJson.catch(() => null),
            ]);
            if (!isCurrent() || !Array.isArray(data?.photos)) return;
            const photos = data.photos.filter(photo => photo && typeof photo.file === 'string');
            const usedCenter = trajectory?.center_offset_used;
            const frame = photoFrameGate(trajectory, meta);
            const horizontalBounds = { axes: [0, 1], minMargin: 100 };
            const reasons = new Set();
            const thumbnails = document.createDocumentFragment();
            const pendingThumbnails = new Map();
            if (companions.lazyPhotos) {
                observer = new IntersectionObserver(entries => {
                    for (const entry of entries) {
                        if (!entry.isIntersecting || !isCurrent()) continue;
                        const thumbnail = entry.target;
                        observer.unobserve(thumbnail);
                        const getUrl = pendingThumbnails.get(thumbnail);
                        pendingThumbnails.delete(thumbnail);
                        void Promise.resolve(getUrl()).then(url => {
                            if (isCurrent() && url) thumbnail.src = url;
                        }).catch(error => {
                            if (isCurrent()) thumbnail.title = error.message;
                        });
                    }
                });
            }
            for (const photo of photos) {
                const url = companions.lazyPhotos ? null : companions.getPhotoUrl(photo.url);
                const getUrl = () => companions.lazyPhotos ? companions.getPhotoUrl(photo.url) : url;
                let original;
                if (!frame.allowed) {
                    reasons.add(frame.reason);
                } else if (!validTriple(usedCenter)) {
                    reasons.add(trajectory ? '軌跡の中心オフセットが不正です' : 'trajectory.json がありません、または読み込めません');
                } else if (photo.positioned && validTriple(photo.p)) {
                    const candidate = toOriginal(...photo.p, usedCenter);
                    if (insideExpandedBounds(candidate, bounds, horizontalBounds)) original = candidate;
                    else reasons.add('写真の水平位置が点群の拡張範囲外のため一覧のみ');
                } else {
                    reasons.add('有効な位置情報がない写真があります');
                }

                if (original) {
                    const marker = addMarker(group, toScene(...original, center), radius, 0xaf52de);
                    marker.userData = { photo, getUrl, original };
                } else {
                    const button = document.createElement('button');
                    button.type = 'button';
                    button.title = photo.file;
                    button.addEventListener('click', () => openPhoto(photo, getUrl));
                    if (url || companions.lazyPhotos) {
                        const thumbnail = document.createElement('img');
                        if (url) thumbnail.src = url;
                        else pendingThumbnails.set(thumbnail, getUrl);
                        thumbnail.alt = photo.file;
                        thumbnail.loading = 'lazy';
                        button.append(thumbnail);
                    } else {
                        button.textContent = photo.file;
                    }
                    thumbnails.append(button);
                }
            }
            list.append(thumbnails);
            for (const thumbnail of pendingThumbnails.keys()) observer.observe(thumbnail);
            const pinned = group.children.length;
            const reason = [...reasons].join(' / ');
            summary = { total: photos.length, pinned, unpinned: photos.length - pinned, reason };
            $('photoSummary').textContent = `ピン表示 ${pinned} 件／位置なし ${summary.unpinned} 件${reason ? `（${reason}）` : ''}`;
            requestRender();
        } catch (error) {
            if (isCurrent()) $('photoSummary').textContent = `写真の読み込みエラー：${error.message}`;
        }
    }

    return {
        load,
        clear() {
            request++;
            observer?.disconnect();
            observer = undefined;
            clearGroup(group);
            dialog.close();
            image.removeAttribute('src');
            list.replaceChildren();
            summary = { total: 0, pinned: 0, unpinned: 0, reason: '' };
            $('photoSummary').textContent = 'ピン表示 0 件／位置なし 0 件';
        },
        click(x, y) {
            if (!group.visible || !group.children.length) return;
            camera.updateMatrixWorld();
            group.updateMatrixWorld(true);
            raycaster.setFromCamera({ x, y }, camera);
            const hit = raycaster.intersectObjects(group.children)[0];
            if (hit) {
                const { photo, getUrl } = hit.object.userData;
                void openPhoto(photo, getUrl);
            }
        },
        hook: {
            summary: () => ({ ...summary }),
            pins: () => group.children.map(({ userData }) => ({
                file: userData.photo.file, original: userData.original.slice(),
            })),
        },
    };
}

export function createMesh({ $, registry, requestRender }) {
    const group = new THREE.Group();
    const toggle = $('chkMesh');
    const info = $('infoMesh');
    const empty = { present: false, aligned: false, triangles: 0, note: '' };
    let state = empty;
    group.visible = toggle.checked;
    registry.register('mesh', { label: 'OBJメッシュ', group,
        state: () => ({ ...state }), gate: () => ({ allowed: state.aligned, reason: state.aligned ? '' : state.note }),
        setVisible(visible) { group.visible = toggle.checked = visible; },
    });
    toggle.addEventListener('change', () => registry.setVisible('mesh', toggle.checked));

    async function load(companions, center, isCurrent) {
        let warnings = '';
        function show(note, label = note) {
            state.note = note;
            info.textContent = label + warnings;
        }
        try {
            const data = await companions.getJson('mesh.json');
            if (!data || !isCurrent()) return;
            const triangles = data.triangle_count;
            state = { present: true, aligned: data.aligned === true,
                triangles: Number.isInteger(triangles) && triangles >= 0 ? triangles : 0, note: '' };
            warnings = data.warning_count ? ` (警告 ${data.warning_count.toLocaleString('ja-JP')} 件)` : '';
            if (triangles === 0) {
                show('表示できる面がありません');
                return;
            }
            if (!state.aligned) {
                show(data.coord_note || '位置合わせできないため重ね表示しません');
                return;
            }
            const buffer = await companions.getBinary('mesh.bin');
            if (!isCurrent()) return;
            if (!buffer) throw new Error('mesh.bin が読めません');
            if (!Number.isInteger(triangles) || triangles < 0 || buffer.byteLength !== triangles * 36) {
                throw new Error('mesh.bin のサイズが不正です');
            }
            if (!validTriple(data.center_offset_used)) throw new Error('OBJ の中心オフセットが不正です');

            const geometry = new THREE.BufferGeometry();
            const source = new DataView(buffer);
            const positions = new Float32Array(buffer.byteLength / 4);
            for (let i = 0; i < positions.length; i++) positions[i] = source.getFloat32(i * 4, true);
            geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
            const material = new THREE.MeshBasicMaterial({ color: 0x0a84ff, transparent: true,
                opacity: 0.35, side: THREE.DoubleSide, depthWrite: false });
            const mesh = new THREE.Mesh(geometry, material);
            // Both frames use the same axes. Transforming the source origin gives the translation for all vertices.
            mesh.position.fromArray(toScene(...toOriginal(0, 0, 0, data.center_offset_used), center));
            group.add(mesh);
            registry.setVisible('mesh', toggle.checked);
            toggle.disabled = false;
            show(data.coord_note || '', `${data.source_file} (三角形 ${triangles.toLocaleString('ja-JP')})`);
            requestRender();
        } catch (error) {
            if (!isCurrent()) return;
            state = { ...state, aligned: false };
            show(`読み込みエラー：${error.message}`);
        }
    }

    return {
        load,
        clear() {
            clearGroup(group);
            state = empty;
            toggle.disabled = true;
            info.textContent = 'なし';
        },
        hook: { state: () => ({ ...state }) },
    };
}
