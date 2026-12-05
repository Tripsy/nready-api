import {
	ImageSectionEnum,
	ImageStatusEnum,
} from '@/features/image/image.entity';
import { singleFileUpload } from '@/middleware/upload.middleware';
import {
	validateParamsWhenEnum,
	validateParamsWhenId,
} from '@/middleware/validate-params.middleware';
import type { FeatureRoutesModule } from '@/shared/types/routes.type';

export default async () => {
	const { imageController } = await import(
		'@/features/image/image.controller'
	);

	const config: FeatureRoutesModule<typeof imageController> = {
		basePath: '/images',
		controller: imageController,
		routes: {
			// Ahead of `/:section/:entity_id`, which would otherwise take `upload` for a section
			upload: {
				path: '/upload',
				method: 'post',
				handlers: [singleFileUpload('file')],
			},
			discardUpload: {
				path: '/upload',
				method: 'delete',
			},
			file: {
				path: '/:id/file',
				method: 'get',
				handlers: [validateParamsWhenId('id')],
			},
			create: {
				path: '/:section/:entity_id',
				method: 'post',
				handlers: [
					validateParamsWhenEnum({
						section: Object.values(ImageSectionEnum),
					}),
					validateParamsWhenId('entity_id'),
				],
			},
			read: {
				path: '/:id',
				method: 'get',
				handlers: [validateParamsWhenId('id')],
			},
			update: {
				path: '/:id',
				method: 'put',
				handlers: [validateParamsWhenId('id')],
			},
			delete: {
				path: '/:id',
				method: 'delete',
				handlers: [validateParamsWhenId('id')],
			},
			find: {
				path: '',
				method: 'get',
			},
			statusUpdate: {
				path: '/:id/status/:status',
				method: 'patch',
				handlers: [
					validateParamsWhenId('id'),
					validateParamsWhenEnum({
						status: Object.values(ImageStatusEnum),
					}),
				],
			},
			orderUpdate: {
				path: '/:section/:entity_id/order',
				method: 'patch',
				handlers: [
					validateParamsWhenEnum({
						section: Object.values(ImageSectionEnum),
					}),
					validateParamsWhenId('entity_id'),
				],
			},
		},
	};

	return config;
};
