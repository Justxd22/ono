import { useEffect, useState } from 'react';

const MAX_DIMENSION = 2_048;
const MAX_PIXELS = 4_194_304;

export function SafeCreativeImage({
  bytes,
  kind,
  alt,
}: {
  bytes: number[] | Uint8Array;
  kind: 'icon' | 'banner';
  alt: string;
}) {
  const [source, setSource] = useState<string>();
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    let objectUrl: string | undefined;
    void (async () => {
      try {
        const sanitized = await sanitizeCreativeImage(
          Uint8Array.from(bytes),
          kind === 'icon' ? 32 * 1_024 : 192 * 1_024,
        );
        objectUrl = URL.createObjectURL(new Blob([sanitized.bytes], { type: sanitized.mime }));
        if (active) setSource(objectUrl);
        else URL.revokeObjectURL(objectUrl);
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : String(cause));
      }
    })();
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [bytes]);

  if (error)
    return (
      <small className="creative-media-error" role="status">
        {kind.toUpperCase()} HIDDEN · {error}
      </small>
    );
  if (!source)
    return (
      <span className={`creative-media-placeholder ${kind}`} aria-label={`Decoding ${kind}`} />
    );
  return <img className={`creative-media ${kind}`} src={source} alt={alt} decoding="async" />;
}

export function creativeImageMime(bytes: Uint8Array): 'image/png' | 'image/webp' | undefined {
  if (
    bytes.length >= 8 &&
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((value, index) => bytes[index] === value)
  )
    return 'image/png';
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP')
    return 'image/webp';
  return undefined;
}

export function containsAnimation(bytes: Uint8Array, mime: 'image/png' | 'image/webp'): boolean {
  const marker = mime === 'image/png' ? 'acTL' : 'ANIM';
  const secondMarker = mime === 'image/webp' ? 'ANMF' : undefined;
  for (let index = 0; index + 4 <= bytes.length; index += 1) {
    const chunk = ascii(bytes, index, index + 4);
    if (chunk === marker || chunk === secondMarker) return true;
  }
  return false;
}

export async function sanitizeCreativeImage(
  encoded: Uint8Array,
  maxEncodedBytes: number,
): Promise<{ bytes: ArrayBuffer; mime: 'image/png' | 'image/webp' }> {
  if (encoded.byteLength > maxEncodedBytes) throw new Error('Artwork exceeds its encoded limit');
  const mime = creativeImageMime(encoded);
  if (!mime) throw new Error('Artwork is not a supported PNG or WebP image');
  if (containsAnimation(encoded, mime)) throw new Error('Animated artwork is not permitted');
  const bitmap = await createImageBitmap(new Blob([encoded.slice().buffer], { type: mime }));
  try {
    if (
      bitmap.width < 1 ||
      bitmap.height < 1 ||
      bitmap.width > MAX_DIMENSION ||
      bitmap.height > MAX_DIMENSION ||
      bitmap.width * bitmap.height > MAX_PIXELS
    )
      throw new Error('Artwork dimensions exceed the 2048×2048 / 16 MiB pixel limit');
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d', { alpha: true });
    if (!context) throw new Error('Browser image isolation is unavailable');
    context.drawImage(bitmap, 0, 0);
    const sanitized = await canvasBlob(canvas, mime);
    if (sanitized.size > maxEncodedBytes)
      throw new Error('Sanitized artwork exceeds its encoded limit');
    return { bytes: await sanitized.arrayBuffer(), mime };
  } finally {
    bitmap.close();
  }
}

function ascii(bytes: Uint8Array, start: number, end: number): string {
  return String.fromCharCode(...bytes.slice(start, end));
}

function canvasBlob(canvas: HTMLCanvasElement, mime: string): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('Artwork sanitization failed'))),
      mime,
      0.9,
    ),
  );
}
