import type { NextFunction, Request, RequestHandler, Response } from 'express';
import multer from 'multer';
import { lang } from '@/config/message.setup';
import { Configuration } from '@/config/settings.config';
import { BadRequestError, CustomError } from '@/exceptions';

/**
 * Parses a `multipart/form-data` body holding one file under `field`, kept in memory as
 * `req.file.buffer`; the other form fields land on `req.body` as strings.
 *
 * Mounted per route rather than app-wide: every other route takes JSON, and a multipart
 * parser in front of them would only widen what they accept. Memory storage is bounded by
 * the size limit, and the bytes have to be read whole anyway to check what they are.
 *
 * Multer's own errors are turned into `CustomError`s here so `errorHandler` answers with a
 * client status instead of a masked 500.
 */
export function singleFileUpload(field: string): RequestHandler {
	const parse = multer({
		storage: multer.memoryStorage(),
		limits: {
			fileSize: Configuration.get('storage.maxSizeBytes'),
			files: 1,
			fields: 10,
		},
	}).single(field);

	return (req: Request, res: Response, next: NextFunction): void => {
		parse(req, res, (error: unknown) => {
			if (!error) {
				next();

				return;
			}

			if (error instanceof multer.MulterError) {
				next(
					error.code === 'LIMIT_FILE_SIZE'
						? new CustomError(
								413,
								lang('shared.error.upload_too_large'),
							)
						: new BadRequestError(
								lang('shared.error.upload_invalid'),
							),
				);

				return;
			}

			next(error);
		});
	};
}
