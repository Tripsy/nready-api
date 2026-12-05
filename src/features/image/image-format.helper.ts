import { imageSize } from 'image-size';
import { type ImageMime, ImageMimeEnum } from '@/features/image/image.entity';

/**
 * The raster formats an upload may be. Keyed by the type name `image-size` reports, which it
 * derives from the file's header bytes - the declared content type and file name play no part.
 * SVG is deliberately absent (see `ImageService.storeUpload`).
 */
const ACCEPTED_FORMATS: Readonly<
	Record<string, { mime: ImageMime; extension: string }>
> = {
	jpg: { mime: ImageMimeEnum.JPEG, extension: 'jpg' },
	png: { mime: ImageMimeEnum.PNG, extension: 'png' },
	gif: { mime: ImageMimeEnum.GIF, extension: 'gif' },
	webp: { mime: ImageMimeEnum.WEBP, extension: 'webp' },
};

export type ImageFormat = {
	mime: ImageMime;
	extension: string;
	width: number;
	height: number;
};

/**
 * Reads an upload's format and dimensions from its bytes, or `null` when it is not one of the
 * accepted formats - including bytes `image-size` cannot parse at all.
 *
 * Dimensions are the stored ones: an EXIF rotation on a JPEG is not applied, so a portrait
 * phone photo can report landscape width and height.
 */
export function readImageFormat(buffer: Buffer): ImageFormat | null {
	let result: ReturnType<typeof imageSize>;

	try {
		result = imageSize(buffer);
	} catch {
		return null;
	}

	const format = result.type ? ACCEPTED_FORMATS[result.type] : undefined;

	if (!format || !result.width || !result.height) {
		return null;
	}

	return { ...format, width: result.width, height: result.height };
}
