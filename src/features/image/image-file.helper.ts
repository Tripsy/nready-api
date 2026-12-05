import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { Response } from 'express';
import { Configuration } from '@/config/settings.config';
import type ImageEntity from '@/features/image/image.entity';
import { getErrorMessage } from '@/helpers/system.helper';
import { getSystemLogger } from '@/providers/logger.provider';
import type { StorageReadTarget } from '@/shared/types/storage.type';

/**
 * Content type by the stored key's extension, which the server chose at upload. Rows written
 * by the UI's former upload route carry the MIME subtype as extension (`jpeg`, `svg+xml`),
 * so those spellings are listed too. Anything else is served as opaque bytes.
 */
const CONTENT_TYPES: Readonly<Record<string, string>> = {
	jpg: 'image/jpeg',
	jpeg: 'image/jpeg',
	png: 'image/png',
	gif: 'image/gif',
	webp: 'image/webp',
	svg: 'image/svg+xml',
	'svg+xml': 'image/svg+xml',
};

function contentTypeOf(storedPath: string): string {
	const extension = path.extname(storedPath).slice(1).toLowerCase();

	return CONTENT_TYPES[extension] ?? 'application/octet-stream';
}

/**
 * Answers an image file request from what the storage backend resolved.
 *
 * `sandbox` in the CSP is for SVGs stored before uploads were restricted to raster formats:
 * opened directly, such a file renders as a document on this origin, and the sandbox keeps
 * any script in it from running. Raster images are unaffected.
 */
export async function sendImageFile(
	res: Response,
	target: StorageReadTarget,
	entry: Pick<ImageEntity, 'path'>,
): Promise<void> {
	if (target.kind === 'redirect') {
		res.set('Cache-Control', 'private, no-store');
		res.redirect(302, target.url);

		return;
	}

	res.set({
		'Content-Type': contentTypeOf(entry.path),
		'Content-Length': String(target.size),
		'Cache-Control': `private, max-age=${Configuration.get('storage.local.cacheMaxAge')}`,
		'Content-Security-Policy': "default-src 'none'; sandbox",
		'X-Content-Type-Options': 'nosniff',
	});

	try {
		await pipeline(target.stream, res);
	} catch (error) {
		/*
		 * The headers are already out, so there is no error response left to give. A client
		 * that went away mid-transfer (a premature close) is routine; a read failure is not.
		 */
		if (
			(error as NodeJS.ErrnoException).code !==
			'ERR_STREAM_PREMATURE_CLOSE'
		) {
			getSystemLogger().warn(
				{ err: error, path: entry.path },
				`Image file stream failed: ${getErrorMessage(error)}`,
			);
		}
	}
}
