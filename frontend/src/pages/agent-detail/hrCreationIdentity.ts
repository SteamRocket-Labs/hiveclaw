// v3 w3 (ask, item 3): mirror backend/app/services/hr_provisioning_runner.py:468:
//   deterministic_agent_id = uuid.uuid5(uuid.NAMESPACE_URL, f"hive://hr-creation/{draft.id}")
// so the waiting name card wears the exact same avatar tone and glyph that the created colleague
// will wear in the roster and header after joining.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// RFC 4122 NAMESPACE_URL = 6ba7b811-9dad-11d1-80b4-00c04fd430c8.
const NAMESPACE_URL_BYTES = [
  0x6b, 0xa7, 0xb8, 0x11, 0x9d, 0xad, 0x11, 0xd1,
  0x80, 0xb4, 0x00, 0xc0, 0x4f, 0xd4, 0x30, 0xc8,
] as const;

const HR_CREATION_URI_PREFIX = 'hive://hr-creation/';

function rotl(value: number, bits: number): number {
  return ((value << bits) | (value >>> (32 - bits))) >>> 0;
}

function sha1(bytes: Uint8Array): Uint8Array {
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const data = new Uint8Array(paddedLen);
  data.set(bytes);
  data[bytes.length] = 0x80;
  const view = new DataView(data.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;
  const w = new Uint32Array(80);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 80; i += 1) w[i] = rotl(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    for (let i = 0; i < 80; i += 1) {
      const f = i < 20 ? ((b & c) | (~b & d))
        : i < 40 ? (b ^ c ^ d)
          : i < 60 ? ((b & c) | (b & d) | (c & d))
            : (b ^ c ^ d);
      const k = i < 20 ? 0x5a827999 : i < 40 ? 0x6ed9eba1 : i < 60 ? 0x8f1bbcdc : 0xca62c1d6;
      const temp = (rotl(a, 5) + f + e + k + w[i]) >>> 0;
      e = d;
      d = c;
      c = rotl(b, 30);
      b = a;
      a = temp;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
  }

  const out = new Uint8Array(20);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  return out;
}

/**
 * Predict the deterministic agent UUID the backend will assign when an HR creation draft is confirmed.
 * Returns undefined for non-UUID values (e.g. synthetic test draft ids), letting callers fall back.
 */
export function predictedHrCreatedAgentId(blueprintId?: string | null): string | undefined {
  const normalized = typeof blueprintId === 'string' ? blueprintId.trim().toLowerCase() : '';
  if (!UUID_RE.test(normalized)) return undefined;
  const name = `${HR_CREATION_URI_PREFIX}${normalized}`;
  const input = new Uint8Array(NAMESPACE_URL_BYTES.length + name.length);
  input.set(NAMESPACE_URL_BYTES, 0);
  for (let i = 0; i < name.length; i += 1) input[NAMESPACE_URL_BYTES.length + i] = name.charCodeAt(i);
  const digest = sha1(input);
  digest[6] = (digest[6] & 0x0f) | 0x50;
  digest[8] = (digest[8] & 0x3f) | 0x80;
  const hex = Array.from(digest.subarray(0, 16), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
