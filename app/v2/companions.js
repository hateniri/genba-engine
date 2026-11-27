export function urlCompanions(base) {
    async function read(name, method) {
        try {
            const response = await fetch(new URL(name, base));
            return response.ok ? await response[method]() : null;
        } catch {
            return null;
        }
    }

    return {
        getJson: name => read(name, 'json'),
        getBinary: name => read(name, 'arrayBuffer'),
        getPhotoUrl(path) {
            if (typeof path !== 'string' || !path) return null;
            try {
                // The converter writes literal filenames under photos/.
                const url = new URL(path.startsWith('photos/')
                    ? path.split('/').map(encodeURIComponent).join('/') : path, base);
                return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
            } catch {
                return null;
            }
        },
        dispose() {},
    };
}

export function folderCompanions(files, copcName) {
    const urls = new Map();
    return {
        getLandXml() {
            if (!copcName) return null;
            const stem = copcName.replace(/\.copc\.laz$/i, '');
            for (const extension of ['landxml', 'xml']) {
                for (const [path, file] of files) {
                    if (path.replace(/\.[^.]+$/, '') === stem
                        && path.slice(stem.length + 1).toLowerCase() === extension) return file;
                }
            }
            return null;
        },
        async getJson(name) {
            const file = files.get(name);
            return file ? JSON.parse(await file.text()) : null;
        },
        async getBinary(name) {
            return await files.get(name)?.arrayBuffer() ?? null;
        },
        getPhotoUrl(path) {
            const file = files.get(path);
            if (!file) return null;
            if (!urls.has(path)) urls.set(path, URL.createObjectURL(file));
            return urls.get(path);
        },
        dispose() {
            for (const url of urls.values()) URL.revokeObjectURL(url);
            urls.clear();
        },
    };
}

export const fileCompanions = folderCompanions(new Map());
