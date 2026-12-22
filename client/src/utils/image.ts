/**
 * Reads an image file and returns a compressed, square-cropped Data URL that is
 * small enough to live in localStorage / the zustand playlist snapshot.
 */

export async function fileToCompressedDataUrl(
  file: File,
  { size = 512, quality = 0.82 }: { size?: number; quality?: number } = {},
): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Please choose an image file (PNG, JPG, WebP or GIF).');
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error('Could not read that image.'));
      element.src = objectUrl;
    });
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Image editing is not supported in this browser.');
    const min = Math.min(image.naturalWidth || image.width, image.naturalHeight || image.height);
    const sx = Math.max(0, ((image.naturalWidth || image.width) - min) / 2);
    const sy = Math.max(0, ((image.naturalHeight || image.height) - min) / 2);
    context.drawImage(image, sx, sy, min, min, 0, 0, size, size);
    return canvas.toDataURL('image/jpeg', quality);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
