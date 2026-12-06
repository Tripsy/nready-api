import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, jest } from '@jest/globals';
import { Configuration, type SettingsKey } from '@/config/settings.config';
import { BadRequestError } from '@/exceptions';
import ImageEntity, {
	ImageMimeEnum,
	ImageSectionEnum,
	type ImageStatus,
	ImageStatusEnum,
	ImageStorageEnum,
	ImageTypeEnum,
} from '@/features/image/image.entity';
import {
	getImageEntityMock,
	imageInputPayloads,
	imageOutputPayloads,
} from '@/features/image/image.mock';
import type { ImageQuery } from '@/features/image/image.repository';
import { ImageService } from '@/features/image/image.service';
import type { ImageValidator } from '@/features/image/image.validator';
import { ImageContentRepository } from '@/features/image/image-content.repository';
import {
	registerTargetImagesChangedHandler,
	type TargetImagesChangedPayload,
} from '@/shared/registries/target-image.registry';
import { StorageDriverEnum } from '@/shared/types/storage.type';
import {
	createMockRepository,
	setupTransactionMock,
	testServiceDelete,
	testServiceFindByFilter,
	testServiceFindById,
	testServiceUpdateStatus,
} from '@/tests/jest-service.setup';
import { mockId } from '@/tests/mocks/uuid.mock';

describe('ImageService', () => {
	beforeEach(() => {
		jest.restoreAllMocks();
	});

	const mockImage = createMockRepository<ImageEntity, ImageQuery>();
	const serviceImage = new ImageService(mockImage.repository);

	it('should create entry inside transaction and save content', async () => {
		const entity = getImageEntityMock();
		const createData = imageOutputPayloads.create;

		const { transaction } = setupTransactionMock(mockImage.repository);

		mockImage.repository.save.mockResolvedValue(entity);

		jest.spyOn(ImageContentRepository, 'saveContent').mockResolvedValue(
			undefined,
		);

		const result = await serviceImage.create(createData);

		expect(transaction).toHaveBeenCalled();

		expect(mockImage.repository.save).toHaveBeenCalledWith({
			section: createData.section,
			entity_id: createData.entity_id,
			image_type: createData.image_type,
			storage: createData.storage,
			path: createData.path,
			properties: createData.properties,
			sort_order: createData.sort_order,
		});

		expect(result).toBe(entity);
	});

	testServiceUpdateStatus<ImageEntity, ImageStatus>(
		serviceImage,
		mockImage.repository,
		{
			good: {
				from: ImageStatusEnum.INACTIVE,
				to: ImageStatusEnum.ACTIVE,
			},
			bad: undefined,
		},
	);

	it('updateOrder - success', async () => {
		const orderData = imageOutputPayloads.orderUpdate;

		const { transaction } = setupTransactionMock(mockImage.repository);

		// The service loads the images by id, rejects the request if any is missing, then
		// saves them back with their new sort_order - so the builder has to return one
		// image per requested position.
		const images = orderData.positions.map((position) => ({
			...getImageEntityMock(),
			id: position.id,
			sort_order: 0,
		}));

		mockImage.queryBuilder.getMany.mockResolvedValue(images);

		await serviceImage.updateOrder(
			orderData.section,
			orderData.entity_id,
			orderData.positions,
		);

		expect(transaction).toHaveBeenCalled();

		expect(mockImage.repository.save).toHaveBeenCalledWith(
			orderData.positions.map((position) =>
				expect.objectContaining({
					id: position.id,
					sort_order: position.sort_order,
				}),
			),
		);
	});

	/*
	 * A target caches its page with its images in it, so every write that changes what a target
	 * shows tells it after the write lands. Content (alt text) is not among them.
	 */
	describe('announces the target', () => {
		const entity = getImageEntityMock();
		const target: TargetImagesChangedPayload = {
			section: entity.section,
			entityIds: [entity.entity_id],
		};

		const listen = () => {
			const onChanged = jest.fn(
				async (_payload: TargetImagesChangedPayload) => {},
			);

			registerTargetImagesChangedHandler('test', onChanged);

			return onChanged;
		};

		afterEach(() => {
			registerTargetImagesChangedHandler('test', null);
		});

		it('on create', async () => {
			setupTransactionMock(mockImage.repository);
			mockImage.repository.save.mockResolvedValue(entity);
			jest.spyOn(ImageContentRepository, 'saveContent').mockResolvedValue(
				undefined,
			);
			const onChanged = listen();

			await serviceImage.create(imageOutputPayloads.create);

			expect(onChanged).toHaveBeenCalledWith(target);
		});

		it('on a status change', async () => {
			mockImage.repository.save.mockResolvedValue(entity);
			const onChanged = listen();

			await serviceImage.updateStatus(
				{ ...entity, status: ImageStatusEnum.ACTIVE },
				ImageStatusEnum.INACTIVE,
			);

			expect(onChanged).toHaveBeenCalledWith(target);
		});

		it('on a reorder', async () => {
			setupTransactionMock(mockImage.repository);
			mockImage.queryBuilder.getMany.mockResolvedValue([
				{ ...entity, id: mockId(1) },
			]);
			const onChanged = listen();

			await serviceImage.updateOrder(entity.section, entity.entity_id, [
				{ id: mockId(1), sort_order: 1 },
			]);

			expect(onChanged).toHaveBeenCalledWith(target);
		});

		it('on delete', async () => {
			mockImage.query.firstOrFail.mockResolvedValue(entity);
			mockImage.query.delete.mockResolvedValue(1);
			jest.spyOn(serviceImage, 'removeFiles').mockResolvedValue();
			const onChanged = listen();

			await serviceImage.delete(entity.id);

			expect(onChanged).toHaveBeenCalledWith(target);
		});

		it('not on a content update', async () => {
			setupTransactionMock(mockImage.repository);
			jest.spyOn(ImageContentRepository, 'saveContent').mockResolvedValue(
				undefined,
			);
			const onChanged = listen();

			await serviceImage.updateDataWithContent(
				entity,
				imageOutputPayloads.update,
			);

			expect(onChanged).not.toHaveBeenCalled();
		});
	});

	testServiceFindById<ImageEntity, ImageQuery>(mockImage.query, serviceImage);

	testServiceFindByFilter<ImageEntity, ImageQuery, ImageValidator>(
		mockImage.query,
		serviceImage,
		imageInputPayloads.find,
	);

	// `image` hard-deletes (`.delete(false)`) rather than soft-deleting.
	testServiceDelete<ImageEntity, ImageQuery>(mockImage.query, serviceImage, [
		false,
	]);

	describe('getPrimaryByTargets', () => {
		it('should keep the highest sort_order per target', async () => {
			const first = {
				...getImageEntityMock(),
				id: mockId(10),
				entity_id: mockId(7),
				sort_order: 5,
			};
			const later = {
				...getImageEntityMock(),
				id: mockId(11),
				entity_id: mockId(7),
				sort_order: 0,
			};
			const other = {
				...getImageEntityMock(),
				id: mockId(12),
				entity_id: mockId(8),
				sort_order: 2,
			};

			// The query orders `sort_order DESC`, so the service sees them in this order and the
			// first one it meets for a target is the one that stands for it.
			mockImage.query.all.mockResolvedValue([
				first,
				later,
				other,
			] as unknown as [ImageEntity[], number]);

			const primary = await serviceImage.getPrimaryByTargets(
				ImageSectionEnum.ARTICLE,
				ImageTypeEnum.GALLERY,
				[mockId(7), mockId(8)],
			);

			expect(primary.get(mockId(7))?.id).toBe(mockId(10));
			expect(primary.get(mockId(8))?.id).toBe(mockId(12));
			expect(primary.size).toBe(2);
		});

		/*
		 * The direction itself, not just the picking. The rows above arrive pre-sorted from a
		 * mocked query, so nothing there would notice the `orderBy` flipping - and flipping it is
		 * exactly how the cover silently becomes the image an editor dragged to the *end* of the
		 * gallery. The manager stamps `length - index` and lists descending, so the highest number
		 * is the one it shows first.
		 */
		it('should ask the database for the highest sort_order first', async () => {
			mockImage.query.orderBy.mockClear();
			mockImage.query.all.mockResolvedValue(
				[] as unknown as [ImageEntity[], number],
			);

			await serviceImage.getPrimaryByTargets(
				ImageSectionEnum.ARTICLE,
				ImageTypeEnum.GALLERY,
				[mockId(7)],
			);

			expect(mockImage.query.orderBy).toHaveBeenCalledWith(
				'image.sort_order',
				'DESC',
			);
		});

		it('should leave a target with no image of that type out of the map', async () => {
			mockImage.query.all.mockResolvedValue(
				[] as unknown as [ImageEntity[], number],
			);

			const primary = await serviceImage.getPrimaryByTargets(
				ImageSectionEnum.ARTICLE,
				ImageTypeEnum.GALLERY,
				[mockId(7)],
			);

			expect(primary.has(mockId(7))).toBe(false);
		});

		// An `IN ()` would be a syntax error, so the guard has to come before the query.
		it('should not query for an empty set of ids', async () => {
			mockImage.query.all.mockClear();

			const primary = await serviceImage.getPrimaryByTargets(
				ImageSectionEnum.ARTICLE,
				ImageTypeEnum.GALLERY,
				[],
			);

			expect(primary.size).toBe(0);
			expect(mockImage.query.all).not.toHaveBeenCalled();
		});
	});

	describe('file storage (local)', () => {
		// A 1x1 PNG
		const png = Buffer.from(
			'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
			'base64',
		);
		const entityId = mockId(7);

		let root: string;

		beforeAll(async () => {
			root = await mkdtemp(path.join(os.tmpdir(), 'image-storage-'));
		});

		afterAll(async () => {
			await rm(root, { recursive: true, force: true });
		});

		beforeEach(() => {
			// One spy for both keys; the local backend reads its root once, when first built.
			const originalGet = Configuration.get;

			jest.spyOn(Configuration, 'get').mockImplementation(((
				key: SettingsKey,
			) => {
				if (key === 'storage.local.root') {
					return root;
				}

				if (key === 'storage.driver') {
					return StorageDriverEnum.LOCAL;
				}

				return originalGet(key);
			}) as typeof Configuration.get);
		});

		const store = () =>
			serviceImage.storeUpload({
				section: ImageSectionEnum.PRODUCT,
				entity_id: entityId,
				buffer: png,
			});

		it('storeUpload - files a PNG under its entity with properties read from the bytes', async () => {
			const result = await store();

			expect(result.storage).toBe(ImageStorageEnum.LOCAL);
			expect(result.path).toMatch(
				new RegExp(`^product/${entityId}/[0-9a-f-]{36}\\.png$`),
			);
			expect(result.properties).toEqual({
				width: 1,
				height: 1,
				size: png.length,
				mime: ImageMimeEnum.PNG,
			});
			await expect(
				readFile(path.join(root, result.path)),
			).resolves.toEqual(png);
		});

		it.each([
			[
				'an SVG',
				'<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><script>alert(1)</script></svg>',
			],
			['plain text', 'not an image'],
		])('storeUpload - refuses %s with 415', async (_label, content) => {
			await expect(
				serviceImage.storeUpload({
					section: ImageSectionEnum.PRODUCT,
					entity_id: entityId,
					buffer: Buffer.from(content),
				}),
			).rejects.toMatchObject({ statusCode: 415 });
		});

		it('isEntityUploadPath - holds a path to its section and entity on the configured backend', () => {
			const check = (
				section:
					| typeof ImageSectionEnum.PRODUCT
					| typeof ImageSectionEnum.ARTICLE,
				storage:
					| typeof ImageStorageEnum.LOCAL
					| typeof ImageStorageEnum.S3,
				stored: string,
			) =>
				serviceImage.isEntityUploadPath(
					section,
					entityId,
					storage,
					stored,
				);

			expect(
				check(
					ImageSectionEnum.PRODUCT,
					ImageStorageEnum.LOCAL,
					`product/${entityId}/x.png`,
				),
			).toBe(true);
			expect(
				check(
					ImageSectionEnum.ARTICLE,
					ImageStorageEnum.LOCAL,
					`product/${entityId}/x.png`,
				),
			).toBe(false);
			expect(
				check(
					ImageSectionEnum.PRODUCT,
					ImageStorageEnum.LOCAL,
					`product/${mockId(8)}/x.png`,
				),
			).toBe(false);
			expect(
				check(
					ImageSectionEnum.PRODUCT,
					ImageStorageEnum.S3,
					`product/${entityId}/x.png`,
				),
			).toBe(false);
		});

		it('discardUpload - removes an unused upload', async () => {
			const { path: stored } = await store();

			jest.spyOn(serviceImage, 'isPathInUse').mockResolvedValue(false);

			await serviceImage.discardUpload(stored);

			await expect(stat(path.join(root, stored))).rejects.toMatchObject({
				code: 'ENOENT',
			});
		});

		it('discardUpload - refuses a file a row still points at', async () => {
			const { path: stored } = await store();

			jest.spyOn(serviceImage, 'isPathInUse').mockResolvedValue(true);

			await expect(
				serviceImage.discardUpload(stored),
			).rejects.toMatchObject({ statusCode: 409 });
			await expect(stat(path.join(root, stored))).resolves.toBeTruthy();
		});

		it('resolveUploadOwner - reads the entity an upload was filed under', () => {
			expect(
				serviceImage.resolveUploadOwner(
					ImageSectionEnum.PRODUCT,
					`product/${entityId}/x.png`,
				),
			).toEqual({ entity_id: entityId });
		});

		it.each([
			['another section', `article/${mockId(7)}/x.png`],
			['a nested path', `product/${mockId(7)}/sub/x.png`],
			['a traversal', `product/${mockId(7)}/../../x.png`],
		])('resolveUploadOwner - refuses %s', (_label, stored) => {
			expect(() =>
				serviceImage.resolveUploadOwner(
					ImageSectionEnum.PRODUCT,
					stored,
				),
			).toThrow(BadRequestError);
		});

		it('removeFiles - keeps a file another row still references, removes the rest', async () => {
			const kept = await store();
			const removed = await store();

			jest.spyOn(serviceImage, 'isPathInUse').mockImplementation(
				async (_storage, stored) => stored === kept.path,
			);

			await serviceImage.removeFiles([
				{ ...getImageEntityMock(), ...kept },
				{ ...getImageEntityMock(), ...removed },
			]);

			await expect(
				stat(path.join(root, kept.path)),
			).resolves.toBeTruthy();
			await expect(
				stat(path.join(root, removed.path)),
			).rejects.toMatchObject({ code: 'ENOENT' });
		});

		it('removeFiles - does not throw when storage fails', async () => {
			jest.spyOn(serviceImage, 'isPathInUse').mockRejectedValue(
				new Error('database down'),
			);

			await expect(
				serviceImage.removeFiles([getImageEntityMock()]),
			).resolves.toBeUndefined();
		});

		it('delete - removes the file of the deleted row', async () => {
			const stored = await store();

			mockImage.query.firstOrFail.mockResolvedValue({
				...getImageEntityMock(),
				...stored,
			});
			mockImage.query.delete.mockResolvedValue(1);
			jest.spyOn(serviceImage, 'isPathInUse').mockResolvedValue(false);

			await serviceImage.delete(mockId(1));

			await expect(
				stat(path.join(root, stored.path)),
			).rejects.toMatchObject({ code: 'ENOENT' });
		});
	});
});
