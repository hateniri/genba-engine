import { createSha256 } from './package-sha256.js';

const digest = createSha256();
self.onmessage = ({ data }) => {
    if (data === null) self.postMessage(digest.hex());
    else {
        digest.update(data);
        self.postMessage(null);
    }
};
