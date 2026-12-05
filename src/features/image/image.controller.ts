import type { Request, Response } from 'express';
import { lang } from '@/config/message.setup';
import { BadRequestError, NotAllowedError } from '@/exceptions';
import ImageEntity, {
	ImageStatusEnum,
	PUBLIC_IMAGE_SECTIONS,
} from '@/features/image/image.entity';
import { type ImagePolicy, imagePolicy } from '@/features/image/image.policy';
import {
	type ImageService,
	imageService,
} from '@/features/image/image.service';
import { ImageValidator } from '@/features/image/image.validator';
import { sendImageFile } from '@/features/image/image-file.helper';
import asyncHandler from '@/helpers/async.handler';
import { type CacheProvider, cacheProvider } from '@/providers/cache.provider';
import { BaseController } from '@/shared/abstracts/controller.abstract';

class ImageController extends BaseController {
	constructor(
		private policy: ImagePolicy,
		private validator: ImageValidator,
		private cache: CacheProvider,
		private imageService: ImageService,
	) {
		super();
	}

	public create = asyncHandler(async (req: Request, res: Response) => {
		this.policy.canCreate(res.locals.auth);

		const data = this.validate(
			this.validator.create,
			{
				...req.body,
				section: req.params.section,
				entity_id: req.params.entity_id,
			},
			res,
		);

		// `storage` and `path` name a file `upload` stored for this entity; anything else would
		// point the new row at a file it does not own.
		if (
			!this.imageService.isEntityUploadPath(
				data.section,
				data.entity_id,
				data.storage,
				data.path,
			)
		) {
			throw new BadRequestError(lang('image.error.invalid_path'));
		}

		const entry = await this.imageService.create(data);

		res.locals.output.data(entry);
		res.locals.output.message(lang('image.success.create'));

		res.status(201).json(res.locals.output);
	});

	/**
	 * Stores one file (`multipart/form-data`: `file`, `section`, `entity_id`) and answers with
	 * `{ storage, path, properties }`, which the client then sends to `create`. Storing a file
	 * for a row is an edit of that row, so it is authorized as the section's `update`.
	 */
	public upload = asyncHandler(async (req: Request, res: Response) => {
		this.policy.requiredAuth(res.locals.auth);

		const data = this.validate(this.validator.upload, req.body, res);

		this.policy.checkSectionPermission(
			res.locals.auth,
			data.section,
			'update',
		);

		if (!req.file) {
			throw new BadRequestError(lang('image.error.missing_file'));
		}

		const stored = await this.imageService.storeUpload({
			section: data.section,
			entity_id: data.entity_id,
			buffer: req.file.buffer,
		});

		res.locals.output.data(stored);

		res.status(201).json(res.locals.output);
	});

	/**
	 * Takes back an upload whose image row failed to save. Authorized as the upload was - the
	 * section's `update` - or as an `image.delete`, the dashboard image list's own permission.
	 */
	public discardUpload = asyncHandler(async (req: Request, res: Response) => {
		this.policy.requiredAuth(res.locals.auth);

		const data = this.validate(this.validator.discardUpload, req.body, res);

		this.imageService.resolveUploadOwner(data.section, data.path);

		if (
			!this.policy.hasSectionPermission(
				res.locals.auth,
				data.section,
				'update',
			) &&
			!this.policy.hasPermission(
				res.locals.auth,
				ImageEntity.NAME,
				'delete',
			)
		) {
			throw new NotAllowedError();
		}

		await this.imageService.discardUpload(data.path);

		res.json(res.locals.output);
	});

	/**
	 * The file behind an image row: streamed for local storage, a redirect to a presigned URL
	 * for S3. An active image in a public section is what the storefront shows, so anyone may
	 * read it; any other is a read of the entity it belongs to.
	 *
	 * Caching stays `private`: for a non-public image the response depends on who asks, and a
	 * public one is served through CloudFront in production rather than from here.
	 */
	public file = asyncHandler(async (req: Request, res: Response) => {
		const data = this.validate(this.validator.file, req.params, res);

		const entry = await this.imageService.findById(data.id);

		const isPublic =
			PUBLIC_IMAGE_SECTIONS.includes(entry.section) &&
			entry.status === ImageStatusEnum.ACTIVE;

		if (!isPublic) {
			this.policy.checkSectionPermission(
				res.locals.auth,
				entry.section,
				'read',
			);
		}

		await sendImageFile(
			res,
			await this.imageService.openFile(entry),
			entry,
		);
	});

	public read = asyncHandler(async (req: Request, res: Response) => {
		this.policy.canRead(res.locals.auth);

		const data = this.validate(
			this.validator.read,
			{
				...req.query,
				id: req.params.id,
			},
			res,
		);

		const cacheKey = this.cache.buildKey(
			ImageEntity.NAME,
			data.id.toString(),
			data.language ?? '',
			'read',
		);

		const cacheGetResults = await this.cache.get(cacheKey, () =>
			this.imageService.getEntryData({
				id: data.id,
				language: data.language,
			}),
		);

		res.locals.output.meta(cacheGetResults.isCached, 'isCached');
		res.locals.output.data(cacheGetResults.data);

		res.json(res.locals.output);
	});

	public update = asyncHandler(async (req: Request, res: Response) => {
		this.policy.canUpdate(res.locals.auth);

		const data = this.validate(
			this.validator.update,
			{
				...req.body,
				id: req.params.id,
			},
			res,
		);

		const existingEntry = await this.imageService.findById(data.id);

		const entry = await this.imageService.updateDataWithContent(
			existingEntry,
			data,
		);

		res.locals.output.message(lang('image.success.update'));
		res.locals.output.data(entry);

		res.json(res.locals.output);
	});

	public delete = asyncHandler(async (req: Request, res: Response) => {
		this.policy.canDelete(res.locals.auth);

		const data = this.validate(this.validator.delete, req.params, res);

		await this.imageService.delete(data.id);

		res.locals.output.message(lang('image.success.delete'));

		res.json(res.locals.output);
	});

	public find = asyncHandler(async (req: Request, res: Response) => {
		this.policy.canFind(res.locals.auth);

		const data = this.validate(this.validator.find, req.query, res);

		const [entries, total] = await this.imageService.findByFilter(data);

		res.locals.output.data({
			entries: entries,
			pagination: {
				page: data.page,
				limit: data.limit,
				total: total,
			},
			query: data,
		});

		res.json(res.locals.output);
	});

	public statusUpdate = asyncHandler(async (req: Request, res: Response) => {
		this.policy.canUpdate(res.locals.auth);

		const data = this.validate(
			this.validator.statusUpdate,
			req.params,
			res,
		);

		const existingEntry = await this.imageService.findById(data.id);

		await this.imageService.updateStatus(existingEntry, data.status);

		res.locals.output.message(lang('image.success.status_update'));

		res.json(res.locals.output);
	});

	public orderUpdate = asyncHandler(async (req: Request, res: Response) => {
		this.policy.canUpdate(res.locals.auth);

		const data = this.validate(
			this.validator.orderUpdate,
			{
				...req.body,
				section: req.params.section,
				entity_id: req.params.entity_id,
			},
			res,
		);

		await this.imageService.updateOrder(
			data.section,
			data.entity_id,
			data.positions,
		);

		res.locals.output.message(lang('image.success.order_update'));

		res.json(res.locals.output);
	});
}

export const imageController = new ImageController(
	imagePolicy,
	new ImageValidator('image'),
	cacheProvider,
	imageService,
);
