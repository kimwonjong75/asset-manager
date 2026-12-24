import LZString from 'lz-string';

export function encodePortfolio(content: string, compressed = true): string {
  return compressed ? LZString.compressToUTF16(content) : content;
}

export function decodePortfolio(raw: string): string {
  const text = raw.replace(/^\uFEFF/, '');
  if (/^\s*[[{]/.test(text)) {
    try { JSON.parse(text); return text; } catch { /* The first compressed character can also look like JSON. */ }
  }
  const decoded = LZString.decompressFromUTF16(text);
  if (!decoded || !/^\s*[[{]/.test(decoded)) throw new SyntaxError('손상된 포트폴리오 파일');
  return decoded;
}
