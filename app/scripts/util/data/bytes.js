const Bytes = {
    toUint8Array(data) {
        if (data instanceof Uint8Array) {
            return new Uint8Array(data);
        }
        if (data instanceof ArrayBuffer) {
            return new Uint8Array(data);
        }
        if (ArrayBuffer.isView(data)) {
            return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        }
        if (Array.isArray(data)) {
            return Uint8Array.from(data);
        }
        if (typeof data === 'string') {
            return new TextEncoder().encode(data);
        }
        if (data && typeof data === 'object' && typeof data.length === 'number') {
            return Uint8Array.from(data);
        }
        return new Uint8Array(0);
    },

    bytesToHex(data) {
        const bytes = this.toUint8Array(data);
        let hex = '';
        for (let i = 0; i < bytes.length; i++) {
            hex += bytes[i].toString(16).padStart(2, '0');
        }
        return hex;
    },

    hexToBytes(hex) {
        const length = Math.floor(String(hex).length / 2);
        const bytes = new Uint8Array(length);
        for (let i = 0; i < length; i++) {
            bytes[i] = parseInt(String(hex).substr(i * 2, 2), 16);
        }
        return bytes;
    },

    concat(chunks) {
        const arrays = chunks.map((chunk) => this.toUint8Array(chunk));
        const total = arrays.reduce((sum, arr) => sum + arr.length, 0);
        const result = new Uint8Array(total);
        let offset = 0;
        for (const arr of arrays) {
            result.set(arr, offset);
            offset += arr.length;
        }
        return result;
    }
};

export { Bytes };
