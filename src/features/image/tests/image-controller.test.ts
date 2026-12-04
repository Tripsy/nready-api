import { Readable } from 'node:stream';
import { jest } from '@jest/globals';
import type { Express } from 'express';
import request from 'supertest';
import { createApp } from '@/app';
import type ImageEntity from '@/features/image/image.entity';
import {
	ImageMimeEnum,
	ImageSectionEnum,
	ImageStatusEnum,
	ImageStorageEnum,
} from '@/features/image/image.entity';
import {
	getImageEntityMock,
	imageInputPayloads,
} from '@/features/image/image.mock';
import { imagePolicy } from '@/features/image/image.policy';
import imageRoutes from '@/features/image/image.routes';
import { imageService } from '@/features/image/image.service';
import type { ImageValidator } from '@/features/image/image.validator';
import {
	testControllerCreate,
	testControllerDeleteSingle,
	testControllerFind,
	testControllerRead,
	testControllerStatusUpdate,
	testControllerUpdateWithContent,
	withDebugResponse,
} from '@/tests/jest-controller.setup';
import { authorizedSpy, notAuthorizedSpy } from '@/tests/mocks/policies.mock';
import { mockId } from '@/tests/mocks/uuid.mock';

let app: Express;

beforeAll(async () => {
	app = await createApp();
});

beforeEach(() => {
	jest.restoreAllMocks();
});

const controller = 'ImageController';
const basePath = (await imageRoutes()).basePath;

testControllerCreate<ImageEntity, ImageValidator>({
	controller: controller,
	// Images are created under their owning entity: POST /images/:section/:entity_id
	route: `${basePath}/${getImageEntityMock().section}/${getImageEntityMock().entity_id}`,
	entityMock: getImageEntityMock(),
	policy: imagePolicy,
	service: imageService,
	createData: imageInputPayloads.create,
});

testControllerUpdateWithContent<ImageEntity, ImageValidator>({
	controller: controller,
	route: `${basePath}/${getImageEntityMock().id}`,
	entityMock: getImageEntityMock(),
	policy: imagePolicy,
	service: imageService,
	updateData: imageInputPayloads.update,
});

testControllerRead<ImageEntity>({
	controller: controller,
	route: `${basePath}/${getImageEntityMock().id}`,
	entityMock: getImageEntityMock(),
	policy: imagePolicy,
});

testControllerDeleteSingle({
	controller: controller,
	route: `${basePath}/${getImageEntityMock().id}`,
	policy: imagePolicy,
	service: imageService,
});

testControllerFind<ImageEntity, ImageValidator>({
	controller: controller,
	route: basePath,
	entityMock: getImageEntityMock(),
	policy: imagePolicy,
	service: imageService,
	findData: imageInputPayloads.find,
});

testControllerStatusUpdate<ImageEntity>({
	controller: controller,
	route: `${basePath}/${getImageEntityMock().id}/status/active`,
	entityMock: getImageEntityMock(),
	policy: imagePolicy,
	service: imageService,
});

describe(`${controller} - orderUpdate`, () => {
	// PATCH /images/:section/:entity_id/order - `section`, not `image_type`, and the
	// entity_id segment is required.
	const route = `${basePath}/${getImageEntityMock().section}/${getImageEntityMock().entity_id}/order`;

	it('should fail if not authenticated', async () => {
		const response = await request(app).patch(route).send();

		withDebugResponse(() => {
			expect(response.status).toBe(401);
		}, response);
	});

	it("should fail if it doesn't have proper permission", async () => {
		notAuthorizedSpy(imagePolicy);

		const response = await request(app).patch(route).send();

		withDebugResponse(() => {
			expect(response.status).toBe(403);
		}, response);
	});

	it('should return success', async () => {
		authorizedSpy(imagePolicy);

		jest.spyOn(imageService, 'updateOrder').mockResolvedValue();

		const response = await request(app)
			.patch(route)
			.send(imageInputPayloads.orderUpdate);

		withDebugResponse(() => {
			expect(response.status).toBe(200);
			expect(response.body).toHaveProperty('success', true);
		}, response);
	});
});

describe(`${controller} - upload`, () => {
	const route = `${basePath}/upload`;
	// A 1x1 PNG
	const png = Buffer.from(
		'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
		'base64',
	);

	const send = () =>
		request(app)
			.post(route)
			.field('section', ImageSectionEnum.PRODUCT)
			.field('entity_id', mockId(1))
			.attach('file', png, 'pixel.png');

	it('should fail if not authenticated', async () => {
		const response = await send();

		withDebugResponse(() => {
			expect(response.status).toBe(401);
		}, response);
	});

	it("should fail without the section's update permission", async () => {
		notAuthorizedSpy(imagePolicy);

		const response = await send();

		withDebugResponse(() => {
			expect(response.status).toBe(403);
		}, response);
	});

	it('should fail without a file', async () => {
		authorizedSpy(imagePolicy);

		const response = await request(app)
			.post(route)
			.field('section', ImageSectionEnum.PRODUCT)
			.field('entity_id', mockId(1));

		withDebugResponse(() => {
			expect(response.status).toBe(400);
		}, response);
	});

	it('should store the file and answer with what create takes', async () => {
		authorizedSpy(imagePolicy);

		const stored = {
			storage: ImageStorageEnum.LOCAL,
			path: `product/${mockId(1)}/x.png`,
			properties: {
				width: 1,
				height: 1,
				size: png.length,
				mime: ImageMimeEnum.PNG,
			},
		};

		const storeUpload = jest
			.spyOn(imageService, 'storeUpload')
			.mockResolvedValue(stored);

		const response = await send();

		withDebugResponse(() => {
			expect(response.status).toBe(201);
			expect(response.body.data).toEqual(stored);
			expect(storeUpload).toHaveBeenCalledWith(
				expect.objectContaining({
					section: ImageSectionEnum.PRODUCT,
					entity_id: mockId(1),
				}),
			);
		}, response);
	});
});

describe(`${controller} - discardUpload`, () => {
	const route = `${basePath}/upload`;
	const body = {
		section: ImageSectionEnum.PRODUCT,
		path: `product/${mockId(1)}/x.png`,
	};

	it('should fail if not authenticated', async () => {
		const response = await request(app).delete(route).send(body);

		withDebugResponse(() => {
			expect(response.status).toBe(401);
		}, response);
	});

	it('should fail without permission', async () => {
		notAuthorizedSpy(imagePolicy);

		const response = await request(app).delete(route).send(body);

		withDebugResponse(() => {
			expect(response.status).toBe(403);
		}, response);
	});

	it('should refuse a path outside the section', async () => {
		authorizedSpy(imagePolicy);

		const response = await request(app)
			.delete(route)
			.send({ ...body, path: `article/${mockId(1)}/x.png` });

		withDebugResponse(() => {
			expect(response.status).toBe(400);
		}, response);
	});

	it('should discard the upload', async () => {
		authorizedSpy(imagePolicy);

		const discardUpload = jest
			.spyOn(imageService, 'discardUpload')
			.mockResolvedValue();

		const response = await request(app).delete(route).send(body);

		withDebugResponse(() => {
			expect(response.status).toBe(200);
			expect(discardUpload).toHaveBeenCalledWith(body.path);
		}, response);
	});
});

describe(`${controller} - file`, () => {
	const route = `${basePath}/${getImageEntityMock().id}/file`;

	const mockEntry = (overrides: Partial<ImageEntity>) =>
		jest
			.spyOn(imageService, 'findById')
			.mockResolvedValue({ ...getImageEntityMock(), ...overrides });

	it('should serve an active image of a public section without signing in', async () => {
		mockEntry({
			section: ImageSectionEnum.PRODUCT,
			status: ImageStatusEnum.ACTIVE,
		});
		jest.spyOn(imageService, 'openFile').mockResolvedValue({
			kind: 'stream',
			stream: Readable.from([Buffer.from('bytes')]),
			size: 5,
		});

		const response = await request(app).get(route);

		withDebugResponse(() => {
			expect(response.status).toBe(200);
			expect(response.headers['x-content-type-options']).toBe('nosniff');
		}, response);
	});

	it.each([
		['a private section', ImageSectionEnum.BRAND, ImageStatusEnum.ACTIVE],
		[
			'an inactive image',
			ImageSectionEnum.PRODUCT,
			ImageStatusEnum.INACTIVE,
		],
	])('should require signing in for %s', async (_label, section, status) => {
		mockEntry({ section, status });

		const response = await request(app).get(route);

		withDebugResponse(() => {
			expect(response.status).toBe(401);
		}, response);
	});

	it('should redirect to a presigned URL for S3', async () => {
		authorizedSpy(imagePolicy);
		mockEntry({
			section: ImageSectionEnum.BRAND,
			storage: ImageStorageEnum.S3,
		});
		jest.spyOn(imageService, 'openFile').mockResolvedValue({
			kind: 'redirect',
			url: 'https://bucket.s3.eu-central-1.amazonaws.com/brand/x.png?X-Amz-Signature=abc',
		});

		const response = await request(app).get(route);

		withDebugResponse(() => {
			expect(response.status).toBe(302);
			expect(response.headers.location).toContain('X-Amz-Signature');
			expect(response.headers['cache-control']).toBe('private, no-store');
		}, response);
	});
});
